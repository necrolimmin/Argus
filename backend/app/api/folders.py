"""Camera folders: an order inside a unit, kept by admins.

Folders nest to any depth (up to MAX_DEPTH) and never leave their unit; a
camera can only be put into a folder of its own unit. Who sees a camera is
still decided by its unit, except that a viewer may be given a whole folder.
"""

import uuid
from collections import Counter

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import func, or_, select

from app.deps import AdminUser, CurrentUser, Session, scope_path, viewer_cameras
from app.models import Camera, CameraFolder, OrgUnit, UserCamera, UserFolder, UserRole
from app.schemas import FolderCreate, FolderMove, FolderOut, FolderUpdate
from app.services.folders import MAX_DEPTH, depth, folder_of_unit, folder_path
from app.services.org import get_unit_in_scope, path_ids

router = APIRouter(prefix="/folders", tags=["folders"])


def _out(folder: CameraFolder, counts: Counter) -> FolderOut:
    return FolderOut(
        id=folder.id,
        org_unit_id=folder.org_unit_id,
        parent_id=folder.parent_id,
        name=folder.name,
        camera_count=counts[folder.id],
    )


async def _subtree(session, folder: CameraFolder) -> list[CameraFolder]:
    """The folder and everything below it."""
    return list((await session.scalars(select(CameraFolder).where(CameraFolder.path.startswith(folder.path)))).all())


async def _get(session, folder_id: uuid.UUID) -> CameraFolder:
    folder = await session.get(CameraFolder, folder_id)
    if folder is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "folder_not_found")
    return folder


@router.get("", response_model=list[FolderOut])
async def list_folders(user: CurrentUser, session: Session):
    """Flat list of the folders the user may see; the client builds the tree.

    A viewer gets the folders given to them with everything below, and the
    folders leading to each camera they may watch.
    """
    query = select(CameraFolder).order_by(CameraFolder.name)
    cams = select(Camera.folder_id, func.count()).where(Camera.folder_id.is_not(None)).group_by(Camera.folder_id)
    if user.role == UserRole.viewer:
        cams = cams.where(viewer_cameras(user))
        counts = Counter(dict((await session.execute(cams)).all()))
        shown = select(CameraFolder.path).where(CameraFolder.id.in_(list(counts)))
        ids = {i for p in (await session.scalars(shown)).all() for i in path_ids(p)}
        conds = [CameraFolder.id.in_(ids)] + [CameraFolder.path.startswith(p) for p in user.folder_paths]
        query = query.where(or_(*conds))
    else:
        prefix = scope_path(user)
        if prefix is not None:
            query = query.join(OrgUnit, OrgUnit.id == CameraFolder.org_unit_id).where(OrgUnit.path.startswith(prefix))
        counts = Counter(dict((await session.execute(cams)).all()))
    folders = (await session.scalars(query)).all()
    return [_out(f, counts) for f in folders]


@router.post("", response_model=FolderOut, status_code=status.HTTP_201_CREATED)
async def create_folder(body: FolderCreate, user: AdminUser, session: Session):
    await get_unit_in_scope(session, user, body.org_unit_id)
    parent = await folder_of_unit(session, body.parent_id, body.org_unit_id) if body.parent_id else None
    folder_id = uuid.uuid4()
    path = folder_path(parent, folder_id)
    if depth(path) > MAX_DEPTH:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "folder_too_deep")
    folder = CameraFolder(
        id=folder_id,
        org_unit_id=body.org_unit_id,
        parent_id=parent.id if parent else None,
        name=body.name.strip(),
        path=path,
    )
    session.add(folder)
    await session.commit()
    return _out(folder, Counter())


@router.put("/{folder_id}", response_model=FolderOut)
async def update_folder(folder_id: uuid.UUID, body: FolderUpdate, _: AdminUser, session: Session):
    """Renames a folder, or moves it under another folder of the same unit."""
    folder = await _get(session, folder_id)
    folder.name = body.name.strip()
    if body.parent_id != folder.parent_id:
        parent = await folder_of_unit(session, body.parent_id, folder.org_unit_id) if body.parent_id else None
        if parent is not None and parent.path.startswith(folder.path):
            raise HTTPException(status.HTTP_409_CONFLICT, "folder_into_itself")
        subtree = await _subtree(session, folder)
        old, new = folder.path, folder_path(parent, folder.id)
        deepest = max(depth(f.path) for f in subtree) - depth(old)
        if depth(new) + deepest > MAX_DEPTH:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "folder_too_deep")
        for f in subtree:
            f.path = new + f.path[len(old):]
        folder.parent_id = parent.id if parent else None
    await session.commit()
    count = await session.scalar(select(func.count()).select_from(Camera).where(Camera.folder_id == folder.id))
    return _out(folder, Counter({folder.id: count}))


@router.delete("/{folder_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_folder(folder_id: uuid.UUID, _: AdminUser, session: Session):
    """Removes only the folder: its cameras and subfolders move up a level.

    A viewer who was given this folder keeps what it held: its subfolders
    and cameras are given to them one by one.
    """
    folder = await _get(session, folder_id)
    parent = await session.get(CameraFolder, folder.parent_id) if folder.parent_id else None
    children = [f for f in await _subtree(session, folder) if f.id != folder.id]
    direct = [f for f in children if f.parent_id == folder.id]
    cameras = (await session.scalars(select(Camera).where(Camera.folder_id == folder.id))).all()

    grants = (await session.scalars(select(UserFolder).where(UserFolder.folder_id == folder.id))).all()
    for grant in grants:
        have_f = set((await session.scalars(select(UserFolder.folder_id).where(UserFolder.user_id == grant.user_id))).all())
        have_c = set((await session.scalars(select(UserCamera.camera_id).where(UserCamera.user_id == grant.user_id))).all())
        session.add_all(UserFolder(user_id=grant.user_id, folder_id=f.id) for f in direct if f.id not in have_f)
        session.add_all(UserCamera(user_id=grant.user_id, camera_id=c.id) for c in cameras if c.id not in have_c)
        await session.delete(grant)

    prefix = parent.path if parent else "/"
    for f in children:
        f.path = prefix + f.path[len(folder.path):]
    for f in direct:
        f.parent_id = folder.parent_id
    for cam in cameras:
        cam.folder_id = folder.parent_id
    await session.flush()
    await session.delete(folder)
    await session.commit()


@router.post("/move", status_code=status.HTTP_204_NO_CONTENT)
async def move_cameras(body: FolderMove, _: AdminUser, session: Session):
    """Puts cameras into a folder of their unit, or takes them out of folders."""
    ids = list(dict.fromkeys(body.camera_ids))
    cams = (await session.scalars(select(Camera).where(Camera.id.in_(ids)))).unique().all()
    if len(cams) != len(ids):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "camera_not_found")
    folder = await _get(session, body.folder_id) if body.folder_id else None
    if folder is not None and any(c.org_unit_id != folder.org_unit_id for c in cams):
        raise HTTPException(status.HTTP_409_CONFLICT, "folder_other_unit")
    for cam in cams:
        cam.folder_id = folder.id if folder else None
    await session.commit()
