from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="ARGUS_", env_file=".env", extra="ignore")

    database_url: str = "postgresql+asyncpg://argus:argus@db:5432/argus"

    # Signs JWTs and media links. Must be long and random in production.
    secret_key: str = "change-me"
    # Fernet key for camera passwords. Derived from secret_key when empty,
    # but set it explicitly so rotating secret_key does not lose passwords.
    encryption_key: str = ""
    access_token_minutes: int = 12 * 60

    # First administrator, created on startup if no users exist.
    admin_username: str = "admin"
    admin_password: str = "admin"

    # Sign-in: a picture of digits to type, and a pause after too many wrong passwords.
    captcha_enabled: bool = True
    login_max_failures: int = 10
    login_lock_minutes: int = 10

    go2rtc_url: str = "http://go2rtc:1984"
    # go2rtc's RTSP restream as the backend reaches it (video checks). With a
    # password on go2rtc's RTSP server it goes in here: rtsp://user:pass@go2rtc:8554
    go2rtc_rtsp_url: str = "rtsp://go2rtc:8554"
    # The same restream as the recognizer reaches it, when the recognizer runs
    # on another server (rtsp://user:pass@<this server>:8554). Empty = go2rtc_rtsp_url.
    recognizer_rtsp_url: str = ""
    recognizer_url: str = "http://recognizer:8100"
    # Network discovery service (Docker: host networking). Empty = run
    # discovery inside the backend, which is what development on one PC uses.
    scanner_url: str = ""
    # Shared secret between backend and recognizer for /api/internal.
    service_token: str = "change-me-too"

    media_dir: Path = Path("/data/media")

    # Face pictures and unknown faces.
    retention_days: int = 15
    # Who was seen where and when, without the picture: the attendance
    # report needs months, and a row is a few hundred bytes.
    attendance_retention_days: int = 180
    # Coming this much after the start of the working day is not yet late.
    attendance_grace_minutes: int = 5
    # Outages are small; they are kept longer than the face pictures.
    outage_retention_days: int = 90
    dedup_seconds: int = 60
    match_threshold: float = 0.45
    timezone: str = "Asia/Tashkent"

    cors_origins: list[str] = []

    # Hikvision devices that connect by themselves (ISUP 5.0) through the
    # isup-bridge service. Off while isup_public_ip is empty.
    isup_public_ip: str = ""
    isup_port: int = 17660
    isup_bridge_url: str = "http://isup-bridge:8091"
    # A main stream nobody watches is closed after this long; sub streams stay.
    isup_main_idle_seconds: int = 60

    # Cameras from Hik-Connect / EZVIZ accounts: video through cloud-bridge.
    cloud_bridge_url: str = "http://cloud-bridge:8092"
    # A cloud stream nobody watches is closed after this long.
    cloud_idle_seconds: int = 60


@lru_cache
def get_settings() -> Settings:
    return Settings()
