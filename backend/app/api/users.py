import uuid

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import func, select

from app.deps import AdminUser, Session
from app.models import Camera, CameraFolder, OrgUnit, User, UserCamera, UserFolder, UserRole
from app.schemas import UserCreate, UserOut, UserUpdate
from app.security import hash_password

router = APIRouter(prefix="/users", tags=["users"])


async def _check_unit(session, unit_id: uuid.UUID | None) -> None:
    if unit_id is not None and await session.get(OrgUnit, unit_id) is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "org_unit_not_found")


async def _set_cameras(session, user: User, camera_ids: list[uuid.UUID]) -> None:
    """Only viewers keep a camera list; other roles see cameras through their unit."""
    wanted = list(dict.fromkeys(camera_ids)) if user.role == UserRole.viewer else []
    if wanted:
        found = set((await session.scalars(select(Camera.id).where(Camera.id.in_(wanted)))).all())
        if len(found) != len(wanted):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "camera_not_found")
    keep = set(wanted)
    links = [link for link in user.camera_links if link.camera_id in keep]
    have = {link.camera_id for link in links}
    user.camera_links = links + [UserCamera(camera_id=cid) for cid in wanted if cid not in have]


async def _set_folders(session, user: User, folder_ids: list[uuid.UUID]) -> None:
    """Whole folders for a viewer, with the cameras put into them later."""
    wanted = list(dict.fromkeys(folder_ids)) if user.role == UserRole.viewer else []
    if wanted:
        found = set((await session.scalars(select(CameraFolder.id).where(CameraFolder.id.in_(wanted)))).all())
        if len(found) != len(wanted):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "folder_not_found")
    keep = set(wanted)
    links = [link for link in user.folder_links if link.folder_id in keep]
    have = {link.folder_id for link in links}
    user.folder_links = links + [UserFolder(folder_id=fid) for fid in wanted if fid not in have]


async def _active_admins(session) -> int:
    return await session.scalar(
        select(func.count()).select_from(User).where(User.role == UserRole.admin, User.is_active)
    )


@router.get("", response_model=list[UserOut])
async def list_users(_: AdminUser, session: Session):
    return (await session.scalars(select(User).order_by(User.username))).all()


@router.post("", response_model=UserOut, status_code=status.HTTP_201_CREATED)
async def create_user(body: UserCreate, _: AdminUser, session: Session):
    await _check_unit(session, body.org_unit_id)
    if await session.scalar(select(User).where(User.username == body.username)):
        raise HTTPException(status.HTTP_409_CONFLICT, "username_taken")
    user = User(
        username=body.username,
        full_name=body.full_name,
        password_hash=hash_password(body.password),
        role=body.role,
        org_unit_id=body.org_unit_id if body.role == UserRole.operator else None,
    )
    await _set_cameras(session, user, body.camera_ids)
    await _set_folders(session, user, body.folder_ids)
    session.add(user)
    await session.commit()
    await session.refresh(user)
    return user


@router.patch("/{user_id}", response_model=UserOut)
async def update_user(user_id: uuid.UUID, body: UserUpdate, me: AdminUser, session: Session):
    user = await session.get(User, user_id)
    if user is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "user_not_found")

    data = body.model_dump(exclude_unset=True)
    demoting = user.role == UserRole.admin and (
        data.get("role") not in (None, UserRole.admin) or data.get("is_active") is False
    )
    if demoting and await _active_admins(session) <= 1:
        raise HTTPException(status.HTTP_409_CONFLICT, "last_admin")

    if "password" in data:
        password = data.pop("password")
        if password:
            user.password_hash = hash_password(password)
    if "org_unit_id" in data:
        await _check_unit(session, data["org_unit_id"])
    camera_ids = data.pop("camera_ids", None)
    folder_ids = data.pop("folder_ids", None)
    for key, value in data.items():
        setattr(user, key, value)
    if camera_ids is not None or user.role != UserRole.viewer:
        await _set_cameras(session, user, camera_ids if camera_ids is not None else [])
    if folder_ids is not None or user.role != UserRole.viewer:
        await _set_folders(session, user, folder_ids if folder_ids is not None else [])

    if user.role != UserRole.operator:
        user.org_unit_id = None
    elif user.org_unit_id is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "operator_requires_org_unit")

    await session.commit()
    await session.refresh(user)
    return user


@router.delete("/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_user(user_id: uuid.UUID, me: AdminUser, session: Session):
    user = await session.get(User, user_id)
    if user is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "user_not_found")
    if user.id == me.id:
        raise HTTPException(status.HTTP_409_CONFLICT, "cannot_delete_self")
    await session.delete(user)
    await session.commit()
