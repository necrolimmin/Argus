import uuid
from datetime import datetime, timedelta, timezone

from app.db import SessionLocal
from app.models import Device, Outage
from app.services.outages import track
from tests.conftest import add_camera, login


def check(client, device_id: str, online: bool, now: datetime, seen: datetime | None = None):
    """One status check of a device, as the status job would run it."""

    async def run():
        async with SessionLocal() as session:
            dev = await session.get(Device, uuid.UUID(device_id))
            dev.online = online
            if seen is not None:
                dev.last_seen_at = seen
            if online:
                dev.last_seen_at = now
            await track(session, [dev], now)
            await session.commit()

    client.portal.call(run)


def outages(client, headers, hours=24):
    r = client.get("/api/activity", params={"hours": hours}, headers=headers)
    assert r.status_code == 200, r.text
    return {d["name"]: d for d in r.json()["devices"]}


def test_an_outage_opens_after_two_missed_checks_and_closes_when_seen(client, admin, tree):
    cam = add_camera(client, admin, tree["section"]["id"], "Gate")
    t0 = datetime.now(timezone.utc) - timedelta(minutes=30)
    check(client, cam["device_id"], True, t0)
    # One failed check is a blip, not an outage.
    check(client, cam["device_id"], False, t0 + timedelta(seconds=60))
    assert outages(client, admin)["Gate"]["outages"] == []
    check(client, cam["device_id"], True, t0 + timedelta(seconds=120))

    # Two in a row: an outage from the last time it was seen.
    seen = t0 + timedelta(seconds=120)
    check(client, cam["device_id"], False, seen + timedelta(seconds=60))
    check(client, cam["device_id"], False, seen + timedelta(seconds=120))
    check(client, cam["device_id"], False, seen + timedelta(seconds=180))
    dev = outages(client, admin)["Gate"]
    assert len(dev["outages"]) == 1
    assert dev["outages"][0]["end"] is None
    assert datetime.fromisoformat(dev["outages"][0]["start"]) == seen
    assert dev["online"] is False

    back = seen + timedelta(minutes=10)
    check(client, cam["device_id"], True, back)
    dev = outages(client, admin)["Gate"]
    assert len(dev["outages"]) == 1
    assert datetime.fromisoformat(dev["outages"][0]["end"]) == back
    assert dev["online"] is True


def test_old_outages_fall_out_of_the_period(client, admin, tree):
    cam = add_camera(client, admin, tree["section"]["id"], "Gate")
    long_ago = datetime.now(timezone.utc) - timedelta(days=3)

    async def old():
        async with SessionLocal() as session:
            session.add(Outage(device_id=uuid.UUID(cam["device_id"]), started_at=long_ago,
                               ended_at=long_ago + timedelta(hours=1)))
            await session.commit()

    client.portal.call(old)
    assert outages(client, admin, hours=24)["Gate"]["outages"] == []
    assert len(outages(client, admin, hours=24 * 7)["Gate"]["outages"]) == 1


def test_operators_see_their_units_and_viewers_nothing(client, admin, tree):
    add_camera(client, admin, tree["section"]["id"], "Mine", host="10.0.0.1")
    add_camera(client, admin, tree["other"]["id"], "Theirs", host="10.0.0.2")
    client.post("/api/users", json={"username": "oper", "password": "secret1", "role": "operator",
                                    "org_unit_id": tree["branch_a"]["id"]}, headers=admin)
    client.post("/api/users", json={"username": "eye", "password": "secret1", "role": "viewer"}, headers=admin)
    assert set(outages(client, login(client, "oper", "secret1"))) == {"Mine"}
    assert set(outages(client, admin)) == {"Mine", "Theirs"}
    r = client.get("/api/activity", headers=login(client, "eye", "secret1"))
    assert r.status_code == 403
