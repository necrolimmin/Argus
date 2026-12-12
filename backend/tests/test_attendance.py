import uuid
from datetime import datetime, timedelta, timezone

from app.db import SessionLocal
from app.models import Direction, EventKind, FaceEvent
from app.services import attendance as att
from app.services.maintenance import purge_old_events
from tests.conftest import add_camera, login

SVC = {"X-Service-Token": "svc"}


def _employee(client, admin, unit_id, name="Karimov Misha"):
    r = client.post("/api/employees", json={"full_name": name, "org_unit_id": unit_id}, headers=admin)
    assert r.status_code == 201, r.text
    return r.json()


def _seen(client, cam, emp, at: datetime):
    r = client.post(
        "/api/internal/events",
        data={"camera_id": cam["id"], "kind": "recognized", "occurred_at": at.isoformat(),
              "employee_id": emp["id"], "similarity": "0.8"},
        files={"image": ("f.jpg", b"face")},
        headers=SVC,
    )
    assert r.status_code == 201, r.text


def _at(day, hh, mm):
    start, _ = att.day_bounds(day)
    return start + timedelta(hours=hh, minutes=mm)


def test_day_from_doors_and_places():
    day = att.today() - timedelta(days=1)
    door_in, door_out, store = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()

    def s(hh, mm, cam, direction):
        return att.Seen(_at(day, hh, mm), cam, str(cam), direction)

    seen = [
        s(8, 57, door_in, Direction.entry),
        s(8, 58, door_in, Direction.entry),  # the same pass seen twice
        s(10, 15, store, Direction.none),
        s(10, 20, store, Direction.none),
        s(10, 28, store, Direction.none),
        s(13, 2, door_out, Direction.exit),
        s(13, 48, door_in, Direction.entry),
        s(15, 0, door_in, Direction.entry),  # an exit in between was not seen
        s(18, 10, door_out, Direction.exit),
        s(18, 12, door_out, Direction.exit),  # still leaving: the last one counts
    ]
    d = att.build_day(day, seen, datetime.now(timezone.utc))
    assert [p.kind for p in d.passes] == ["arrive", "out", "back", "back", "leave"]
    assert d.arrived.at == _at(day, 8, 57)
    assert d.left.at == _at(day, 18, 12)
    assert d.away_count == 1 and d.away_ms == 46 * 60 * 1000
    assert d.passes[3].missed and d.missed == 1
    assert d.present_ms == (9 * 60 + 15) * 60 * 1000
    assert d.on_site is None  # not today
    assert len(d.visits) == 1 and d.visits[0].count == 3
    assert d.visits[0].end == _at(day, 10, 28)


def test_report_and_where_someone_was(client, admin, tree):
    unit = tree["section"]["id"]
    door_in = add_camera(client, admin, unit, "Gate in", face_recognition=True, direction="entry")
    door_out = add_camera(client, admin, unit, "Gate out", host="10.0.0.6", face_recognition=True, direction="exit")
    store = add_camera(client, admin, unit, "Store", host="10.0.0.7", face_recognition=True)
    misha = _employee(client, admin, unit)
    absent = _employee(client, admin, unit, "Absent Person")

    day = att.today() - timedelta(days=1)
    _seen(client, door_in, misha, _at(day, 9, 0))
    _seen(client, store, misha, _at(day, 11, 0))
    _seen(client, door_out, misha, _at(day, 13, 0))
    _seen(client, door_in, misha, _at(day, 13, 30))
    _seen(client, door_out, misha, _at(day, 18, 0))

    r = client.get("/api/attendance", params={"date_from": day.isoformat()}, headers=admin)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["door_cameras"] == 2
    assert [e["full_name"] for e in body["absent"]] == [absent["full_name"]]
    (row,) = body["rows"]
    summary = row["day"]
    assert row["employee"]["id"] == misha["id"]
    assert datetime.fromisoformat(summary["arrived"]["at"]) == _at(day, 9, 0)
    assert datetime.fromisoformat(summary["left"]["at"]) == _at(day, 18, 0)
    assert summary["away_count"] == 1 and summary["away_ms"] == 30 * 60 * 1000
    assert summary["places"] == [{"camera_id": store["id"], "camera_name": "Store", "count": 1}]

    r = client.get(f"/api/attendance/employees/{misha['id']}", params={"date_from": day.isoformat()}, headers=admin)
    assert r.status_code == 200, r.text
    (full,) = r.json()["days"]
    assert [p["kind"] for p in full["passes"]] == ["arrive", "out", "back", "leave"]
    assert full["visits"][0]["camera_name"] == "Store" and full["visits"][0]["face_url"]

    # Where was Misha seen by the store camera this week: only that day, only that camera.
    r = client.get(
        f"/api/attendance/employees/{misha['id']}",
        params={"date_from": (day - timedelta(days=6)).isoformat(), "date_to": day.isoformat(), "camera_id": store["id"]},
        headers=admin,
    )
    days = r.json()["days"]
    assert len(days) == 1 and days[0]["passes"] == [] and len(days[0]["visits"]) == 1

    assert client.get("/api/attendance", params={"date_from": "2026-01-01", "date_to": "2026-03-01"},
                      headers=admin).json()["detail"] == "period_too_long"


def test_operators_see_their_unit_and_viewers_nothing(client, admin, tree):
    cam = add_camera(client, admin, tree["company"]["id"], "HQ gate", face_recognition=True, direction="entry")
    mine = _employee(client, admin, tree["section"]["id"], "Mine")
    other = _employee(client, admin, tree["branch_b"]["id"], "Other")
    day = att.today() - timedelta(days=1)
    _seen(client, cam, mine, _at(day, 9, 0))
    _seen(client, cam, other, _at(day, 9, 5))

    for body in (
        {"username": "oper", "password": "secret1", "role": "operator", "org_unit_id": tree["branch_a"]["id"]},
        {"username": "guard", "password": "secret1", "role": "viewer", "camera_ids": [cam["id"]]},
    ):
        assert client.post("/api/users", json=body, headers=admin).status_code == 201
    oper = login(client, "oper", "secret1")
    rows = client.get("/api/attendance", params={"date_from": day.isoformat()}, headers=oper).json()["rows"]
    # The gate belongs to the company above the operator's unit; their employee's passes still count.
    assert [r["employee"]["full_name"] for r in rows] == ["Mine"]
    assert client.get(f"/api/attendance/employees/{other['id']}", headers=oper).status_code == 404

    viewer = login(client, "guard", "secret1")
    assert client.get("/api/attendance", headers=viewer).status_code == 403


def test_old_faces_stay_as_records_without_pictures(client, admin, tree):
    cam = add_camera(client, admin, tree["section"]["id"], "Gate", face_recognition=True, direction="entry")
    emp = _employee(client, admin, tree["section"]["id"])
    now = datetime.now(timezone.utc)

    async def seed():
        async with SessionLocal() as s:
            for kind, days, who in (
                (EventKind.recognized, 30, uuid.UUID(emp["id"])),
                (EventKind.unknown, 30, None),
                (EventKind.recognized, 400, uuid.UUID(emp["id"])),
            ):
                s.add(FaceEvent(kind=kind, camera_id=uuid.UUID(cam["id"]), camera_name="Gate", org_path="x",
                                direction=Direction.entry, employee_id=who, occurred_at=now - timedelta(days=days),
                                image_path="events/old.jpg", face_path="faces/old.jpg"))
            await s.commit()

    async def left():
        async with SessionLocal() as s:
            from sqlalchemy import select

            return [(e.kind, e.image_path) for e in (await s.scalars(select(FaceEvent))).unique()]

    client.portal.call(seed)
    client.portal.call(purge_old_events)
    assert client.portal.call(left) == [(EventKind.recognized, "")]


def test_late_and_early_by_the_schedule():
    day = att.today() - timedelta(days=1)
    plan = att.Plan(_at(day, 9, 0), _at(day, 18, 0))
    gate = uuid.uuid4()

    def s(hh, mm, direction):
        return att.Seen(_at(day, hh, mm), gate, "Gate", direction)

    d = att.build_day(day, [s(9, 12, Direction.entry), s(17, 30, Direction.exit)], datetime.now(timezone.utc), plan)
    assert d.late_ms == 12 * 60 * 1000 and d.early_ms == 30 * 60 * 1000
    # Within the grace minutes is on time.
    d = att.build_day(day, [s(9, 4, Direction.entry), s(17, 57, Direction.exit)], datetime.now(timezone.utc), plan)
    assert d.late_ms == 0 and d.early_ms == 0


def test_out_today_is_leaving_only_after_the_working_day():
    now = datetime.now(timezone.utc).replace(microsecond=0)
    day = att.local_day(now)
    gate = uuid.uuid4()
    seen = [
        att.Seen(now - timedelta(minutes=50), gate, "Gate", Direction.entry),
        att.Seen(now - timedelta(minutes=30), gate, "Gate", Direction.exit),
    ]
    if att.local_day(seen[0].at) != day:
        return  # just after midnight: nothing to test today

    still_working = att.Plan(now - timedelta(hours=1), now + timedelta(hours=1))
    d = att.build_day(day, seen, now, still_working)
    assert [p.kind for p in d.passes] == ["arrive", "out"]
    assert d.left is None and d.out_since == seen[1].at and d.on_site is False
    assert d.aways == [(seen[1].at, None)] and d.away_ms == 30 * 60 * 1000

    finished = att.Plan(now - timedelta(hours=2), now - timedelta(minutes=1))
    d = att.build_day(day, seen, now, finished)
    assert [p.kind for p in d.passes] == ["arrive", "leave"]
    assert d.left.at == seen[1].at and d.out_since is None and d.away_count == 0


def test_schedule_on_employees_one_by_one_and_in_bulk(client, admin, tree):
    unit = tree["section"]["id"]
    body = {"full_name": "Shift Worker", "org_unit_id": unit, "work_start": "09:00", "work_end": "18:00",
            "work_days": [5, 1, 1, 2]}
    r = client.post("/api/employees", json=body, headers=admin)
    assert r.status_code == 201, r.text
    assert (r.json()["work_start"], r.json()["work_end"], r.json()["work_days"]) == ("09:00", "18:00", [1, 2, 5])
    bad = {**body, "work_end": "08:00"}
    assert client.post("/api/employees", json=bad, headers=admin).status_code == 422

    _employee(client, admin, unit, "Second")
    _employee(client, admin, tree["branch_b"]["id"], "Elsewhere")
    r = client.post("/api/employees/schedule",
                    json={"org_unit_id": unit, "work_start": "08:30", "work_end": "17:30", "work_days": [1, 2, 3, 4, 5, 6]},
                    headers=admin)
    assert r.status_code == 200 and r.json()["updated"] == 2
    people = {e["full_name"]: e for e in client.get("/api/employees", headers=admin).json()["items"]}
    assert people["Second"]["work_start"] == "08:30" and people["Second"]["work_days"] == [1, 2, 3, 4, 5, 6]
    assert people["Elsewhere"]["work_start"] is None and people["Elsewhere"]["work_days"] == [1, 2, 3, 4, 5]

    day = att.today() - timedelta(days=1)
    gate = add_camera(client, admin, unit, "Gate in", face_recognition=True, direction="entry")
    _seen(client, gate, people["Second"], _at(day, 9, 0))
    r = client.get("/api/attendance", params={"date_from": day.isoformat()}, headers=admin).json()
    (row,) = r["rows"]
    if day.isoweekday() <= 6:
        assert row["day"]["late_ms"] == 30 * 60 * 1000
        assert datetime.fromisoformat(row["day"]["plan_start"]) == _at(day, 8, 30)
    else:
        assert row["day"]["plan_start"] is None and row["day"]["late_ms"] == 0
