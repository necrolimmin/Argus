"""Attendance: when an employee came, went out, came back and left.

Built from the faces the cameras recognized. Cameras marked "entry" or
"exit" are the doors; every other camera is a place where someone can be
seen (a warehouse, a corridor). A day runs from local midnight to midnight
in `settings.timezone`.

Nothing is invented: when the doors saw two entries in a row, an exit was
missed somewhere between them, and that pass is flagged instead of guessed.

Going out and leaving look the same at the door. An exit someone came back
from is time out; the last exit of a finished day is leaving. Today, an exit
with no return yet stays "went out" until the end of the working day by the
schedule (or midnight without one), and only then counts as leaving.
"""

from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone
from functools import lru_cache
from zoneinfo import ZoneInfo

from app.config import get_settings
from app.models import Direction
from app.services.outages import aware

# The same door seeing someone again within this is one pass, not two.
REPEAT = timedelta(minutes=5)
# Sightings on one camera closer than this are one visit.
VISIT_GAP = timedelta(minutes=10)


@lru_cache
def zone() -> ZoneInfo:
    return ZoneInfo(get_settings().timezone)


def day_bounds(day: date) -> tuple[datetime, datetime]:
    """The day's start and end as UTC moments."""
    start = datetime.combine(day, time.min, tzinfo=zone())
    end = datetime.combine(day + timedelta(days=1), time.min, tzinfo=zone())
    return start.astimezone(timezone.utc), end.astimezone(timezone.utc)


def local_day(at: datetime) -> date:
    return aware(at).astimezone(zone()).date()


def today() -> date:
    return datetime.now(zone()).date()


WEEKDAYS = (1, 2, 3, 4, 5)


@dataclass
class Plan:
    """When the schedule expects someone on a given day."""

    start: datetime
    end: datetime


def plan_for(day: date, work_start: str | None, work_end: str | None, work_days: list | None) -> Plan | None:
    if not work_start or not work_end or day.isoweekday() not in (work_days or WEEKDAYS):
        return None

    def at(hhmm: str) -> datetime:
        h, m = (int(x) for x in hhmm.split(":"))
        return datetime.combine(day, time(h, m), tzinfo=zone()).astimezone(timezone.utc)

    return Plan(at(work_start), at(work_end))


@dataclass
class Seen:
    at: datetime
    camera_id: object
    camera_name: str
    direction: Direction
    image_path: str = ""


@dataclass
class Pass:
    """Someone going through a door."""

    # arrive: the first entry of the day; back: any later entry;
    # out: an exit they came back from (or not yet); leave: the last exit.
    kind: str
    at: datetime
    camera_id: object
    camera_name: str
    image_path: str
    # The pass before it was through the same direction: one in between was not seen.
    missed: bool = False
    # On "back" after an "out": how long they were away.
    away_ms: int | None = None


@dataclass
class Visit:
    """Being seen by a camera that is not a door, once or many times in a row."""

    start: datetime
    end: datetime
    camera_id: object
    camera_name: str
    count: int
    image_path: str


@dataclass
class Day:
    day: date
    first_seen: datetime | None = None
    last_seen: datetime | None = None
    arrived: Pass | None = None
    left: Pass | None = None
    # True or False only when the doors say so, and only for today.
    on_site: bool | None = None
    present_ms: int | None = None
    away_ms: int = 0
    away_count: int = 0
    missed: int = 0
    passes: list[Pass] = field(default_factory=list)
    visits: list[Visit] = field(default_factory=list)
    # Times out; the end is None for one still going on.
    aways: list[tuple[datetime, datetime | None]] = field(default_factory=list)
    plan: Plan | None = None
    late_ms: int = 0
    early_ms: int = 0
    out_since: datetime | None = None


def _ms(delta: timedelta) -> int:
    return max(0, int(delta.total_seconds() * 1000))


def _doors(seen: list[Seen]) -> list[Seen]:
    """Door sightings with repeats folded: the first of a run of entries
    (when they came in) and the last of a run of exits (when they left)."""
    out: list[Seen] = []
    for s in seen:
        if s.direction == Direction.none:
            continue
        prev = out[-1] if out else None
        if prev and prev.direction == s.direction and s.at - prev.at < REPEAT:
            if s.direction == Direction.exit:
                out[-1] = s
            continue
        out.append(s)
    return out


def visits(seen: list[Seen]) -> list[Visit]:
    by_camera: dict = {}
    for s in seen:
        if s.direction != Direction.none:
            continue
        runs = by_camera.setdefault((s.camera_id, s.camera_name), [])
        if runs and s.at - runs[-1].end < VISIT_GAP:
            runs[-1].end = s.at
            runs[-1].count += 1
        else:
            runs.append(Visit(s.at, s.at, s.camera_id, s.camera_name, 1, s.image_path))
    return sorted((v for runs in by_camera.values() for v in runs), key=lambda v: v.start)


def build_day(day: date, seen: list[Seen], now: datetime, plan: Plan | None = None) -> Day:
    """One employee's day from everything the cameras saw of them that day."""
    seen = sorted(seen, key=lambda s: s.at)
    result = Day(day=day, plan=plan)
    if not seen:
        return result
    result.first_seen, result.last_seen = seen[0].at, seen[-1].at
    result.visits = visits(seen)

    doors = _doors(seen)
    for i, s in enumerate(doors):
        prev = doors[i - 1] if i else None
        missed = prev is not None and prev.direction == s.direction
        if s.direction == Direction.entry:
            kind = "arrive" if result.arrived is None else "back"
            p = Pass(kind, s.at, s.camera_id, s.camera_name, s.image_path, missed)
            if prev is not None and prev.direction == Direction.exit:
                p.away_ms = _ms(s.at - prev.at)
                result.aways.append((prev.at, s.at))
                result.away_ms += p.away_ms
                result.away_count += 1
            if result.arrived is None:
                result.arrived = p
        else:
            last = i == len(doors) - 1
            p = Pass("leave" if last else "out", s.at, s.camera_id, s.camera_name, s.image_path, missed)
            if last:
                result.left = p
        result.missed += missed
        result.passes.append(p)

    is_today = day == local_day(now)
    if doors and doors[-1].direction == Direction.exit:
        # Out with no return yet: leaving only once the working day is over.
        over = not is_today or (plan is not None and now >= plan.end)
        if not over:
            last = result.passes[-1]
            last.kind = "out"
            result.left = None
            result.out_since = last.at
            result.aways.append((last.at, None))
            result.away_ms += _ms(now - last.at)
            result.away_count += 1
    if doors and is_today:
        result.on_site = doors[-1].direction == Direction.entry
    if result.arrived is not None:
        if result.left is not None and result.left.at > result.arrived.at:
            result.present_ms = _ms(result.left.at - result.arrived.at)
        elif is_today:
            result.present_ms = _ms(now - result.arrived.at)

    if plan is not None:
        grace = timedelta(minutes=get_settings().attendance_grace_minutes)
        if result.arrived is not None and result.arrived.at - plan.start > grace:
            result.late_ms = _ms(result.arrived.at - plan.start)
        if result.left is not None and plan.end - result.left.at > grace:
            result.early_ms = _ms(plan.end - result.left.at)
    return result
