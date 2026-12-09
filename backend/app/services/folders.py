import uuid

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import CameraFolder

# Each level adds 33 characters to the path, which holds 400.
MAX_DEPTH = 10


def folder_path(parent: CameraFolder | None, folder_id: uuid.UUID) -> str:
    return f"{parent.path if parent else '/'}{folder_id.hex}/"


def depth(path: str) -> int:
    return path.strip("/").count("/") + 1


async def folder_of_unit(session: AsyncSession, folder_id: uuid.UUID, org_unit_id: uuid.UUID) -> CameraFolder:
    """The folder, if it belongs to the unit; a camera is only filed inside its own unit."""
    folder = await session.get(CameraFolder, folder_id)
    if folder is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "folder_not_found")
    if folder.org_unit_id != org_unit_id:
        raise HTTPException(status.HTTP_409_CONFLICT, "folder_other_unit")
    return folder
