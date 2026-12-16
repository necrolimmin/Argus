import re
import uuid
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.models import CameraVendor, DeviceKind, Direction, EventKind, OrgLevel, StreamQuality, UserRole


class ORM(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# --- auth & users ---------------------------------------------------------


class LoginIn(BaseModel):
    username: str
    password: str
    captcha_id: str = ""
    captcha_answer: str = ""


class CaptchaOut(BaseModel):
    enabled: bool
    id: str = ""
    # An SVG picture of the digits to type.
    image: str = ""


class UserOut(ORM):
    id: uuid.UUID
    username: str
    full_name: str
    role: UserRole
    org_unit_id: uuid.UUID | None
    is_active: bool
    camera_ids: list[uuid.UUID] = []
    folder_ids: list[uuid.UUID] = []


class TokenOut(BaseModel):
    access_token: str
    user: UserOut


class PasswordChangeIn(BaseModel):
    current_password: str
    new_password: str = Field(min_length=6, max_length=128)


class UserCreate(BaseModel):
    username: str = Field(min_length=3, max_length=64, pattern=r"^[A-Za-z0-9_.\-]+$")
    full_name: str = Field(default="", max_length=200)
    password: str = Field(min_length=6, max_length=128)
    role: UserRole
    org_unit_id: uuid.UUID | None = None
    # For viewers: the cameras they may watch.
    camera_ids: list[uuid.UUID] = Field(default=[], max_length=1000)
    # For viewers: whole folders, with the cameras put into them later.
    folder_ids: list[uuid.UUID] = Field(default=[], max_length=1000)

    @model_validator(mode="after")
    def _operator_needs_unit(self):
        if self.role == UserRole.operator and self.org_unit_id is None:
            raise ValueError("operator_requires_org_unit")
        return self


class UserUpdate(BaseModel):
    full_name: str | None = Field(default=None, max_length=200)
    password: str | None = Field(default=None, min_length=6, max_length=128)
    role: UserRole | None = None
    org_unit_id: uuid.UUID | None = None
    is_active: bool | None = None
    camera_ids: list[uuid.UUID] | None = Field(default=None, max_length=1000)
    folder_ids: list[uuid.UUID] | None = Field(default=None, max_length=1000)


# --- org structure --------------------------------------------------------


class OrgUnitCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    parent_id: uuid.UUID | None = None


class OrgUnitUpdate(BaseModel):
    name: str = Field(min_length=1, max_length=200)


class OrgUnitOut(ORM):
    id: uuid.UUID
    parent_id: uuid.UUID | None
    level: OrgLevel
    name: str
    # Totals for this unit and everything below it.
    camera_count: int = 0
    employee_count: int = 0


# --- camera folders -------------------------------------------------------


class FolderCreate(BaseModel):
    org_unit_id: uuid.UUID
    parent_id: uuid.UUID | None = None
    name: str = Field(min_length=1, max_length=200)


class FolderUpdate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    # Another folder of the same unit, or None for the unit itself.
    parent_id: uuid.UUID | None = None


class FolderOut(ORM):
    id: uuid.UUID
    org_unit_id: uuid.UUID
    parent_id: uuid.UUID | None
    name: str
    # Cameras right in this folder, not counting subfolders.
    camera_count: int = 0


class FolderMove(BaseModel):
    """Puts cameras into a folder, or takes them out of any with None."""

    camera_ids: list[uuid.UUID] = Field(min_length=1, max_length=1000)
    folder_id: uuid.UUID | None = None


# --- cameras --------------------------------------------------------------

_TIME = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


class ScheduleWindow(BaseModel):
    days: list[int] = Field(min_length=1)  # ISO weekday, 1 = Monday
    start: str
    end: str

    @field_validator("days")
    @classmethod
    def _days(cls, v: list[int]) -> list[int]:
        if any(d < 1 or d > 7 for d in v):
            raise ValueError("days must be 1..7")
        return sorted(set(v))

    @field_validator("start", "end")
    @classmethod
    def _time(cls, v: str) -> str:
        if not _TIME.match(v):
            raise ValueError("time must be HH:MM")
        return v


class CameraUpdate(BaseModel):
    """Settings of one channel. Connection details live on its device."""

    name: str = Field(min_length=1, max_length=200)
    org_unit_id: uuid.UUID
    # Left out: the folder stays (dropped if the unit changes).
    folder_id: uuid.UUID | None = None
    face_recognition: bool = False
    direction: Direction = Direction.none
    schedule: list[ScheduleWindow] = []
    recognition_stream: StreamQuality = StreamQuality.sub
    enabled: bool = True
    rtsp_main: str = Field(default="", max_length=1000)
    rtsp_sub: str = Field(default="", max_length=1000)

    @model_validator(mode="after")
    def _direction_needs_faces(self):
        if not self.face_recognition:
            self.direction = Direction.none
        return self


class CamerasEnabled(BaseModel):
    """Turns several channels on or off at once, e.g. the empty ones of a recorder."""

    ids: list[uuid.UUID] = Field(min_length=1, max_length=1000)
    enabled: bool


class CameraOut(ORM):
    id: uuid.UUID
    device_id: uuid.UUID
    name: str
    channel: int
    rtsp_main: str
    rtsp_sub: str
    org_unit_id: uuid.UUID
    folder_id: uuid.UUID | None = None
    face_recognition: bool
    direction: Direction
    schedule: list[ScheduleWindow]
    recognition_stream: StreamQuality
    enabled: bool
    missing: bool
    # The device's state, as the status job last saw it; None until checked.
    online: bool | None = None
    last_seen_at: datetime | None = None
    # Whether video came from the channel at the last check; None until checked.
    video_ok: bool | None = None


# --- activity -------------------------------------------------------------


class OutageOut(BaseModel):
    start: datetime
    # None while the device is still unreachable.
    end: datetime | None


class ActivityCamera(BaseModel):
    id: uuid.UUID
    name: str
    channel: int
    enabled: bool
    org_unit_id: uuid.UUID
    folder_id: uuid.UUID | None = None


class ActivityDevice(BaseModel):
    id: uuid.UUID
    name: str
    kind: DeviceKind
    vendor: CameraVendor
    org_unit_id: uuid.UUID
    online: bool | None
    last_seen_at: datetime | None
    # Before this there is nothing to show.
    created_at: datetime
    cameras: list[ActivityCamera]
    outages: list[OutageOut]


class ActivityOut(BaseModel):
    start: datetime
    end: datetime
    # Share of camera time connected in the period of the same length before.
    previous_uptime: float | None = None
    # The last seven local days, and for each hour of them the share of
    # camera time without connection (None: the hour has not come yet).
    heat_days: list[date] = []
    heat: list[list[float | None]] = []
    devices: list[ActivityDevice]


class CameraTech(BaseModel):
    """What the device is and where it is; for admins only."""

    host: str
    model: str
    serial: str
    firmware: str
    mac: str


class ActivityDay(BaseModel):
    day: date
    # None when the device did not exist yet.
    uptime: float | None


class CameraActivityOut(BaseModel):
    camera: ActivityCamera
    device: ActivityDevice
    # The other cameras of the same device share its outages.
    siblings: int
    tech: CameraTech | None = None
    start: datetime
    end: datetime
    # The first outage the system ever recorded: before it, nothing was tracked.
    history_from: datetime | None = None
    uptime: float | None
    previous_uptime: float | None
    down_seconds: float
    outage_count: int
    longest_seconds: float
    # Local days of the period, oldest first.
    days: list[ActivityDay]
    heat_days: list[date]
    heat: list[list[float | None]]


# --- devices --------------------------------------------------------------

URL_VENDORS = (CameraVendor.rtsp, CameraVendor.http, CameraVendor.other)


class CredentialIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    username: str = Field(default="", max_length=100)
    # Empty on update keeps the stored password.
    password: str = Field(default="", max_length=200)


class CredentialOut(ORM):
    id: uuid.UUID
    name: str
    username: str
    device_count: int = 0


class Connection(BaseModel):
    """How to reach a device; shared by the check and the create calls."""

    vendor: CameraVendor
    host: str = Field(default="", max_length=255)
    rtsp_port: int = Field(default=554, ge=1, le=65535)
    http_port: int = Field(default=80, ge=1, le=65535)
    credential_id: uuid.UUID | None = None
    username: str = Field(default="", max_length=100)
    password: str = Field(default="", max_length=200)
    # Required for raw RTSP / HTTP devices.
    rtsp_main: str = Field(default="", max_length=1000)
    rtsp_sub: str = Field(default="", max_length=1000)
    # For recorders whose channel list cannot be read (e.g. XMeye).
    channel_count: int | None = Field(default=None, ge=1, le=256)

    @field_validator("host")
    @classmethod
    def _strip(cls, v: str) -> str:
        return v.strip()

    @model_validator(mode="after")
    def _target(self):
        if self.vendor in URL_VENDORS:
            if not self.rtsp_main:
                raise ValueError("rtsp_main_required")
        elif not self.host:
            raise ValueError("host_required")
        return self


class ProbeChannelOut(BaseModel):
    channel: int
    name: str
    rtsp_main: str
    rtsp_sub: str
    ip: str
    # Already in Argus: this device's own camera, or another device at the
    # IP a recorder reports for this channel.
    camera_id: uuid.UUID | None = None
    duplicate_of: str = ""


class DuplicateOut(BaseModel):
    device_id: uuid.UUID
    name: str
    reason: str  # serial | mac | host


class ProbeOut(BaseModel):
    ok: bool
    error: str
    kind: DeviceKind
    name: str
    model: str
    serial: str
    mac: str
    firmware: str
    codec: str
    rtsp_port: int | None = None
    channels: list[ProbeChannelOut]
    snapshot: str | None  # data: URL
    warnings: list[str]
    duplicates: list[DuplicateOut] = []


class ChannelIn(BaseModel):
    channel: int = Field(ge=1, le=256)
    name: str = Field(min_length=1, max_length=200)
    # Defaults to the device's unit.
    org_unit_id: uuid.UUID | None = None
    # A folder of the channel's unit.
    folder_id: uuid.UUID | None = None
    rtsp_main: str = Field(default="", max_length=1000)
    rtsp_sub: str = Field(default="", max_length=1000)


class DeviceCreate(Connection):
    name: str = Field(min_length=1, max_length=200)
    kind: DeviceKind = DeviceKind.camera
    org_unit_id: uuid.UUID
    # For channels that stay in the device's unit and name no folder of their own.
    folder_id: uuid.UUID | None = None
    model: str = Field(default="", max_length=200)
    serial: str = Field(default="", max_length=100)
    mac: str = Field(default="", max_length=32)
    firmware: str = Field(default="", max_length=200)
    channels: list[ChannelIn] = Field(min_length=1, max_length=256)


class DeviceUpdate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    org_unit_id: uuid.UUID
    host: str = Field(default="", max_length=255)
    rtsp_port: int = Field(default=554, ge=1, le=65535)
    http_port: int = Field(default=80, ge=1, le=65535)
    credential_id: uuid.UUID | None = None
    username: str = Field(default="", max_length=100)
    # Empty keeps the stored password.
    password: str = Field(default="", max_length=200)


class DeviceOut(ORM):
    id: uuid.UUID
    name: str
    kind: DeviceKind
    vendor: CameraVendor
    host: str
    rtsp_port: int
    http_port: int
    credential_id: uuid.UUID | None
    username: str
    has_password: bool = False
    org_unit_id: uuid.UUID
    model: str
    serial: str
    mac: str
    firmware: str
    online: bool | None
    last_seen_at: datetime | None
    isup_id: str | None = None
    cloud_account_id: uuid.UUID | None = None
    cameras: list[CameraOut]


class IsupCreate(BaseModel):
    """Devices that will connect by themselves: one Device ID and key each."""

    org_unit_id: uuid.UUID
    count: int = Field(default=1, ge=1, le=50)
    name: str = Field(default="", max_length=200)
    # A device already set up by the installer: its own ID and key.
    device_id: str = Field(default="", max_length=64, pattern=r"^[A-Za-z0-9_-]*$")
    key: str = Field(default="", max_length=32, pattern=r"^(|[A-Za-z0-9]{8,32})$")


class IsupCreated(BaseModel):
    device: DeviceOut
    key: str


class IsupRefusal(BaseModel):
    device_id: str
    reason: str
    at: datetime


class IsupInfo(BaseModel):
    enabled: bool
    bridge: bool
    address: str
    port: int
    refused: list[IsupRefusal]


class CloudAccountIn(BaseModel):
    provider: Literal["hik", "ezviz"]
    login: str = Field(min_length=1, max_length=200)
    password: str = Field(min_length=1, max_length=200)
    name: str = Field(default="", max_length=200)
    # One-time code the cloud sent the owner, when two-step login is on.
    code: str = Field(default="", max_length=12, pattern=r"^[0-9A-Za-z]*$")


class CloudAccountUpdate(BaseModel):
    name: str | None = Field(default=None, max_length=200)
    password: str = Field(default="", max_length=200)
    code: str = Field(default="", max_length=12, pattern=r"^[0-9A-Za-z]*$")


class CloudProblem(BaseModel):
    camera_id: uuid.UUID
    camera_name: str
    state: str


class CloudAccountOut(BaseModel):
    id: uuid.UUID
    name: str
    provider: str
    login: str
    error: str
    checked_at: datetime | None
    devices: int
    cameras: int
    problems: list[CloudProblem] = []


class CloudInfo(BaseModel):
    bridge: bool
    accounts: list[CloudAccountOut]


class CloudChannel(BaseModel):
    channel: int
    name: str
    camera_id: uuid.UUID | None = None


class CloudDevice(BaseModel):
    serial: str
    name: str
    model: str
    online: bool
    encrypted: bool
    device_id: uuid.UUID | None = None
    channels: list[CloudChannel]


class CloudPick(BaseModel):
    serial: str = Field(min_length=1, max_length=100)
    channels: list[int] = Field(min_length=1, max_length=256)


class CloudAddIn(BaseModel):
    org_unit_id: uuid.UUID
    items: list[CloudPick] = Field(min_length=1, max_length=500)


class ChannelsIn(BaseModel):
    channels: list[ChannelIn] = Field(min_length=1, max_length=256)


class BulkTarget(BaseModel):
    vendor: CameraVendor
    host: str = Field(min_length=1, max_length=255)
    rtsp_port: int = Field(default=554, ge=1, le=65535)
    http_port: int = Field(default=80, ge=1, le=65535)
    name: str = Field(default="", max_length=200)


class BulkCreate(BaseModel):
    targets: list[BulkTarget] = Field(min_length=1, max_length=500)
    org_unit_id: uuid.UUID
    credential_id: uuid.UUID | None = None
    username: str = Field(default="", max_length=100)
    password: str = Field(default="", max_length=200)


class BulkResult(BaseModel):
    host: str
    ok: bool
    error: str = ""
    device_id: uuid.UUID | None = None
    cameras: int = 0


# --- scanning -------------------------------------------------------------


class ScanRangeIn(BaseModel):
    ranges: list[str] = Field(min_length=1, max_length=32)


class FoundOut(BaseModel):
    ip: str
    vendor: str
    model: str
    name: str
    mac: str
    serial: str
    activated: bool | None
    http_port: int | None
    rtsp_port: int | None
    open_ports: list[int]
    sources: list[str]
    device_id: uuid.UUID | None = None
    device_name: str = ""


# --- import ---------------------------------------------------------------


class ImportRow(BaseModel):
    row: int
    name: str = ""
    vendor: str = ""
    host: str = ""
    port: int | None = None
    username: str = ""
    password: str = ""
    channel: int = 1
    org_path: str = ""
    org_unit_id: uuid.UUID | None = None
    face_recognition: bool = False
    direction: Direction = Direction.none
    errors: list[str] = []


class ImportIn(BaseModel):
    rows: list[ImportRow] = Field(min_length=1, max_length=2000)


# --- employees ------------------------------------------------------------


WEEKDAYS = [1, 2, 3, 4, 5]
_HHMM = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


class WorkSchedule(BaseModel):
    """When someone is expected: from `work_start` to `work_end` on `work_days`."""

    work_start: str | None = None
    work_end: str | None = None
    work_days: list[int] = Field(default_factory=lambda: list(WEEKDAYS))

    @field_validator("work_start", "work_end")
    @classmethod
    def _hhmm(cls, v: str | None) -> str | None:
        v = (v or "").strip()
        if not v:
            return None
        if not _HHMM.match(v):
            raise ValueError("bad_time")
        return v

    @field_validator("work_days")
    @classmethod
    def _days(cls, v: list[int]) -> list[int]:
        if any(d < 1 or d > 7 for d in v):
            raise ValueError("bad_weekday")
        return sorted(set(v))

    @model_validator(mode="after")
    def _both_or_none(self):
        if (self.work_start is None) != (self.work_end is None):
            raise ValueError("schedule_incomplete")
        if self.work_start is not None and self.work_end <= self.work_start:
            raise ValueError("schedule_end_before_start")
        return self


class EmployeeBase(WorkSchedule):
    full_name: str = Field(min_length=1, max_length=200)
    personnel_number: str | None = Field(default=None, max_length=50)
    position: str = Field(default="", max_length=200)
    phone: str = Field(default="", max_length=50)
    org_unit_id: uuid.UUID
    is_active: bool = True

    @field_validator("personnel_number")
    @classmethod
    def _blank_is_none(cls, v: str | None) -> str | None:
        v = (v or "").strip()
        return v or None


class ScheduleBulk(WorkSchedule):
    """One schedule for everyone the Staff page shows with these filters."""

    org_unit_id: uuid.UUID | None = None
    q: str = ""
    active: bool | None = None


class ScheduleBulkOut(BaseModel):
    updated: int


class EmployeeCreate(EmployeeBase):
    pass


class EmployeeUpdate(EmployeeBase):
    pass


class PhotoOut(BaseModel):
    id: uuid.UUID
    url: str


class EmployeeOut(ORM):
    id: uuid.UUID
    full_name: str
    personnel_number: str | None
    position: str
    phone: str
    org_unit_id: uuid.UUID
    is_active: bool
    work_start: str | None = None
    work_end: str | None = None
    work_days: list[int] = Field(default_factory=lambda: list(WEEKDAYS))
    photos: list[PhotoOut] = []


class EmployeePage(BaseModel):
    items: list[EmployeeOut]
    total: int


# --- events ---------------------------------------------------------------


class EventEmployee(BaseModel):
    id: uuid.UUID
    full_name: str
    position: str
    org_unit: str


class EventOut(BaseModel):
    id: uuid.UUID
    kind: EventKind
    camera_id: uuid.UUID | None
    camera_name: str
    direction: Direction
    occurred_at: datetime
    similarity: float | None
    image_url: str
    # Unknown only: the face crop that "add as employee" would use.
    face_url: str = ""
    employee: EventEmployee | None
    # Unknown events that an admin turned into an employee.
    linked_employee_name: str = ""


# --- keys for other systems -------------------------------------------------


class ApiKeyIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    camera_ids: list[uuid.UUID] = Field(default=[], max_length=5000)


class ApiKeyOut(ORM):
    id: uuid.UUID
    name: str
    prefix: str
    camera_ids: list[uuid.UUID]
    created_at: datetime
    last_used_at: datetime | None


class ApiKeyCreated(ApiKeyOut):
    # The key itself: in the answer to its creation and nowhere else.
    key: str = ""


class ExtCamera(BaseModel):
    """A camera as another system sees it: no address, no login."""

    id: uuid.UUID
    name: str
    unit: str
    enabled: bool
    online: bool | None
    # Paths on this server: the player to put in an <iframe>, and a still picture.
    embed_path: str
    snapshot_path: str


class ExtLink(BaseModel):
    token: str
    embed_path: str
    expires_at: datetime


# --- attendance -----------------------------------------------------------


class AttEmployee(BaseModel):
    id: uuid.UUID
    full_name: str
    personnel_number: str | None
    position: str
    org_unit_id: uuid.UUID
    org_unit: str
    photo_url: str
    work_start: str | None
    work_end: str | None
    work_days: list[int]


class AttPass(BaseModel):
    """Going through a door: arrive, out, back or leave."""

    # out: went out and came back, or has not come back yet (today).
    kind: Literal["arrive", "out", "back", "leave"]
    at: datetime
    camera_id: uuid.UUID | None
    camera_name: str
    face_url: str
    # The door before it saw the same direction: a pass in between was missed.
    missed: bool
    away_ms: int | None


class AttVisit(BaseModel):
    """Seen by a camera that is not a door."""

    start: datetime
    end: datetime
    camera_id: uuid.UUID | None
    camera_name: str
    count: int
    face_url: str


class AttPlace(BaseModel):
    camera_id: uuid.UUID | None
    camera_name: str
    count: int


class AttSpan(BaseModel):
    start: datetime
    # None: went out today and has not come back yet.
    end: datetime | None


class AttSummary(BaseModel):
    date: date
    first_seen: datetime | None
    last_seen: datetime | None
    arrived: AttPass | None
    left: AttPass | None
    # Known only for today, and only when the doors saw them.
    on_site: bool | None
    present_ms: int | None
    away_ms: int
    away_count: int
    missed: int
    places: list[AttPlace]
    # Times out, with the one still going on last.
    aways: list[AttSpan]
    # From the schedule, when the day is a working day.
    plan_start: datetime | None
    plan_end: datetime | None
    # Beyond the grace minutes only; 0 when on time.
    late_ms: int
    early_ms: int
    # Went out and not back yet, today, before the end of the working day.
    out_since: datetime | None


class AttRow(BaseModel):
    employee: AttEmployee
    day: AttSummary


class AttendanceOut(BaseModel):
    date_from: date
    date_to: date
    today: date
    # Cameras marked entry or exit that the user can see; without them
    # only the first and last sighting of a day are known.
    door_cameras: int
    rows: list[AttRow]
    # Active employees no camera saw in the whole period.
    absent: list[AttEmployee]


class AttDay(AttSummary):
    passes: list[AttPass]
    visits: list[AttVisit]


class EmployeeDaysOut(BaseModel):
    employee: AttEmployee
    date_from: date
    date_to: date
    today: date
    days: list[AttDay]
