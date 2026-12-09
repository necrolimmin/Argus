from typing import Annotated

from fastapi import Depends, Header, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.db import get_session
from app.models import Camera, CameraFolder, User, UserRole
from app.security import decode_access_token

Session = Annotated[AsyncSession, Depends(get_session)]

_bearer = HTTPBearer(auto_error=False)


async def user_from_token(session: AsyncSession, token: str | None) -> User | None:
    user_id = decode_access_token(token) if token else None
    if user_id is None:
        return None
    user = await session.get(User, user_id)
    return user if user and user.is_active else None


async def get_current_user(
    session: Session,
    creds: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
) -> User:
    user = await user_from_token(session, creds.credentials if creds else None)
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "not_authenticated")
    return user


CurrentUser = Annotated[User, Depends(get_current_user)]


async def require_admin(user: CurrentUser) -> User:
    if user.role != UserRole.admin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "admin_only")
    return user


AdminUser = Annotated[User, Depends(require_admin)]


def scope_path(user: User) -> str | None:
    """Path prefix the user may see, or None for everything (admins)."""
    if user.role == UserRole.admin:
        return None
    # An operator without a unit, or a viewer, sees no unit; "//" matches no real path.
    if user.role == UserRole.viewer:
        return "//"
    return user.org_unit.path if user.org_unit else "//"


def in_scope(user: User, path: str) -> bool:
    prefix = scope_path(user)
    return prefix is None or path.startswith(prefix)


def can_watch(user: User, camera) -> bool:
    """Viewers watch the cameras and folders given to them; others, the cameras of their units."""
    if user.role == UserRole.viewer:
        if camera.id in user.camera_ids:
            return True
        folder = camera.folder
        return folder is not None and any(folder.path.startswith(p) for p in user.folder_paths)
    return in_scope(user, camera.org_unit.path)


def viewer_cameras(user: User):
    """SQL condition on Camera for what a viewer may watch: given cameras, and
    every camera in a given folder or below it, including ones put there later."""
    conds = [Camera.id.in_(user.camera_ids)]
    paths = user.folder_paths
    if paths:
        folders = select(CameraFolder.id).where(or_(*[CameraFolder.path.startswith(p) for p in paths]))
        conds.append(Camera.folder_id.in_(folders))
    return or_(*conds)


async def require_service(x_service_token: Annotated[str | None, Header()] = None) -> None:
    if x_service_token != get_settings().service_token:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "bad_service_token")
