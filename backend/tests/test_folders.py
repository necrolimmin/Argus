from tests.conftest import add_camera, device_body, login


def folder(client, admin, unit_id, name, parent=None, status=201):
    r = client.post("/api/folders", json={"org_unit_id": unit_id, "parent_id": parent, "name": name}, headers=admin)
    assert r.status_code == status, r.text
    return r.json()


def move(client, admin, camera_ids, folder_id, status=204):
    r = client.post("/api/folders/move", json={"camera_ids": camera_ids, "folder_id": folder_id}, headers=admin)
    assert r.status_code == status, r.text
    return r


def folders(client, headers):
    return {f["name"]: f for f in client.get("/api/folders", headers=headers).json()}


def test_folders_nest_and_hold_cameras_of_their_unit(client, admin, tree):
    unit = tree["section"]["id"]
    a = add_camera(client, admin, unit, "A", host="10.0.0.1")
    b = add_camera(client, admin, tree["branch_b"]["id"], "B", host="10.0.0.2")
    gates = folder(client, admin, unit, "Gates")
    north = folder(client, admin, unit, "North", parent=gates["id"])

    move(client, admin, [a["id"]], north["id"])
    assert client.get(f"/api/cameras/{a['id']}", headers=admin).json()["folder_id"] == north["id"]
    # A folder only holds cameras of its own unit.
    move(client, admin, [b["id"]], north["id"], status=409)
    # Nor can a subfolder sit in another unit's folder.
    folder(client, admin, tree["branch_b"]["id"], "X", parent=gates["id"], status=409)

    listed = folders(client, admin)
    assert listed["North"]["parent_id"] == gates["id"]
    assert listed["North"]["camera_count"] == 1
    assert listed["Gates"]["camera_count"] == 0

    move(client, admin, [a["id"]], None)
    assert client.get(f"/api/cameras/{a['id']}", headers=admin).json()["folder_id"] is None


def test_moving_a_folder_keeps_its_subtree_and_refuses_cycles(client, admin, tree):
    unit = tree["section"]["id"]
    top = folder(client, admin, unit, "Top")
    mid = folder(client, admin, unit, "Mid", parent=top["id"])
    low = folder(client, admin, unit, "Low", parent=mid["id"])
    other = folder(client, admin, unit, "Other")

    r = client.put(f"/api/folders/{top['id']}", json={"name": "Top", "parent_id": low["id"]}, headers=admin)
    assert r.status_code == 409 and r.json()["detail"] == "folder_into_itself"

    r = client.put(f"/api/folders/{mid['id']}", json={"name": "Middle", "parent_id": other["id"]}, headers=admin)
    assert r.status_code == 200, r.text
    listed = folders(client, admin)
    assert listed["Middle"]["parent_id"] == other["id"]
    assert listed["Low"]["parent_id"] == mid["id"]

    # A viewer given "Other" now sees the camera that sits in the moved "Low".
    cam = add_camera(client, admin, unit, "Deep", host="10.0.0.9")
    move(client, admin, [cam["id"]], low["id"])
    client.post("/api/users", json={"username": "eye", "password": "secret1", "role": "viewer",
                                    "folder_ids": [other["id"]]}, headers=admin)
    viewer = login(client, "eye", "secret1")
    assert [c["name"] for c in client.get("/api/cameras", headers=viewer).json()] == ["Deep"]


def test_folder_depth_is_limited(client, admin, tree):
    unit = tree["section"]["id"]
    parent = None
    for i in range(10):
        parent = folder(client, admin, unit, f"L{i}", parent=parent)["id"]
    r = client.post("/api/folders", json={"org_unit_id": unit, "parent_id": parent, "name": "L10"}, headers=admin)
    assert r.status_code == 422 and r.json()["detail"] == "folder_too_deep"


def test_deleting_a_folder_moves_its_contents_up(client, admin, tree):
    unit = tree["section"]["id"]
    top = folder(client, admin, unit, "Top")
    mid = folder(client, admin, unit, "Mid", parent=top["id"])
    low = folder(client, admin, unit, "Low", parent=mid["id"])
    cam = add_camera(client, admin, unit, "A", host="10.0.0.1")
    move(client, admin, [cam["id"]], mid["id"])

    assert client.delete(f"/api/folders/{mid['id']}", headers=admin).status_code == 204
    listed = folders(client, admin)
    assert "Mid" not in listed
    assert listed["Low"]["parent_id"] == top["id"]
    assert client.get(f"/api/cameras/{cam['id']}", headers=admin).json()["folder_id"] == top["id"]
    # The moved folder can still take a subfolder: its path was rewritten.
    folder(client, admin, unit, "Lower", parent=low["id"])


def test_viewer_given_a_folder_sees_cameras_added_later(client, admin, tree):
    unit = tree["section"]["id"]
    a = add_camera(client, admin, unit, "A", host="10.0.0.1")
    b = add_camera(client, admin, unit, "B", host="10.0.0.2")
    c = add_camera(client, admin, unit, "C", host="10.0.0.3")
    hall = folder(client, admin, unit, "Hall")
    side = folder(client, admin, unit, "Side", parent=hall["id"])
    move(client, admin, [a["id"]], hall["id"])

    r = client.post("/api/users", json={"username": "eye", "password": "secret1", "role": "viewer",
                                        "folder_ids": [hall["id"]], "camera_ids": [c["id"]]}, headers=admin)
    assert r.status_code == 201, r.text
    assert r.json()["folder_ids"] == [hall["id"]]
    viewer = login(client, "eye", "secret1")

    def names():
        return sorted(x["name"] for x in client.get("/api/cameras", headers=viewer).json())

    assert names() == ["A", "C"]
    assert client.get(f"/api/cameras/{b['id']}", headers=viewer).status_code == 404
    # Put into a subfolder later: now visible.
    move(client, admin, [b["id"]], side["id"])
    assert names() == ["A", "B", "C"]
    assert client.get(f"/api/cameras/{b['id']}", headers=viewer).status_code == 200
    assert set(folders(client, viewer)) == {"Hall", "Side"}

    # Deleting the given folder keeps what it held.
    client.delete(f"/api/folders/{hall['id']}", headers=admin)
    assert names() == ["A", "B", "C"]

    # Taking the folders away leaves only the camera given by itself.
    r = client.patch(f"/api/users/{r.json()['id']}", json={"folder_ids": [], "camera_ids": [c["id"]]}, headers=admin)
    assert r.status_code == 200, r.text
    assert names() == ["C"]


def test_only_admins_manage_folders(client, admin, tree):
    unit = tree["section"]["id"]
    client.post("/api/users", json={"username": "oper", "password": "secret1", "role": "operator",
                                    "org_unit_id": tree["branch_a"]["id"]}, headers=admin)
    op = login(client, "oper", "secret1")
    r = client.post("/api/folders", json={"org_unit_id": unit, "name": "X"}, headers=op)
    assert r.status_code == 403
    folder(client, admin, unit, "Mine")
    folder(client, admin, tree["other"]["id"], "Theirs")
    # An operator sees the folders of their own units only.
    assert set(folders(client, op)) == {"Mine"}


def test_camera_settings_keep_or_drop_the_folder(client, admin, tree):
    unit = tree["section"]["id"]
    cam = add_camera(client, admin, unit, "A", host="10.0.0.1")
    f = folder(client, admin, unit, "Hall")
    move(client, admin, [cam["id"]], f["id"])
    keys = ("name", "org_unit_id", "face_recognition", "direction", "schedule",
            "recognition_stream", "enabled", "rtsp_main", "rtsp_sub")
    body = {k: cam[k] for k in keys}

    # Saving without a folder field (an older client) keeps the folder.
    r = client.put(f"/api/cameras/{cam['id']}", json={**body, "name": "A2"}, headers=admin)
    assert r.json()["folder_id"] == f["id"]
    # A folder of another unit is refused.
    other = folder(client, admin, tree["branch_b"]["id"], "Far")
    r = client.put(f"/api/cameras/{cam['id']}", json={**body, "folder_id": other["id"]}, headers=admin)
    assert r.status_code == 409
    # Moving the camera to another unit drops the folder.
    r = client.put(f"/api/cameras/{cam['id']}", json={**body, "org_unit_id": tree["branch_b"]["id"]}, headers=admin)
    assert r.json()["folder_id"] is None
    # Unit and folder together.
    r = client.put(f"/api/cameras/{cam['id']}", json={**body, "org_unit_id": tree["branch_b"]["id"],
                                                      "folder_id": other["id"]}, headers=admin)
    assert r.json()["folder_id"] == other["id"]


def test_device_is_added_straight_into_a_folder(client, admin, tree):
    unit = tree["section"]["id"]
    f = folder(client, admin, unit, "Hall")
    body = device_body(unit, "NVR", channels=[
        {"channel": 1, "name": "One"},
        {"channel": 2, "name": "Two", "org_unit_id": tree["enterprise"]["id"]},
    ], folder_id=f["id"])
    r = client.post("/api/devices", json=body, headers=admin)
    assert r.status_code == 201, r.text
    cams = {c["name"]: c for c in r.json()["cameras"]}
    assert cams["One"]["folder_id"] == f["id"]
    # A channel sent to another unit does not follow the device's folder.
    assert cams["Two"]["folder_id"] is None

    bad = device_body(unit, "Cam", host="10.0.0.7", channels=[{"channel": 1, "name": "X", "folder_id": f["id"],
                                                                "org_unit_id": tree["enterprise"]["id"]}])
    assert client.post("/api/devices", json=bad, headers=admin).status_code == 409


def test_deleting_a_unit_removes_its_folders(client, admin, tree):
    folder(client, admin, tree["section"]["id"], "Hall")
    assert client.delete(f"/api/org-units/{tree['section']['id']}", headers=admin).status_code == 204
    assert folders(client, admin) == {}
