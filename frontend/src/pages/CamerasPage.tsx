import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, FolderPlus, Footprints, Maximize, Pencil, ScanFace, Search } from "lucide-react";
import { type CSSProperties, type DragEvent, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { api } from "../api/client";
import { keys, useCameras, useFolders, useUnits } from "../api/queries";
import type { Camera, Folder } from "../api/types";
import { GroupCheck } from "../components/CameraAccess";
import { byStateThenName, CameraTree, cameraState } from "../components/CameraTree";
import { DeleteFolder, FolderCamerasModal, FolderModal } from "../components/FolderModals";
import { CameraTile, ChannelTag, FullscreenCamera } from "../components/CameraTile";
import { StreamDebugPanel, useStreamDebug } from "../components/StreamDebug";
import { DirectionBadge } from "../components/DirectionBadge";
import { EventsDock } from "../components/EventsDock";
import { Logo } from "../components/Layout";
import { Patrol } from "../components/Patrol";
import { UnitPicker } from "../components/UnitPicker";
import { codeText, errorText } from "../lib/errors";
import { isAdmin, isViewer, type Layout, useAuth, useUi, useWall } from "../lib/store";
import { unitPath } from "../lib/tree";
import { CameraModal } from "./CameraModal";
import { AUTO_MAX, bento, bentoCells, bestFit, compact, largestFit, place, swap } from "../lib/wall";

const LAYOUTS: Exclude<Layout, "auto" | "all">[] = [1, 4, 9, 16];
// Gap between cells, as in .grid.
const GAP = 4;
// Above this many live pictures an ordinary computer starts to struggle.
const MANY = 36;
// What is being dragged onto a cell: another cell, or a camera from the list.
const SLOT = "application/x-argus-slot";
const CAMERA = "application/x-argus-camera";

function GridIcon({ n }: { n: number }) {
  const side = Math.sqrt(n);
  return (
    <span className="grid-icon" style={{ gridTemplateColumns: `repeat(${side}, 1fr)` }} aria-hidden>
      {Array.from({ length: n }, (_, i) => (
        <i key={i} />
      ))}
    </span>
  );
}

/**
 * The wall alone on the whole screen, for a big monitor: menus hidden, the
 * display kept awake, the pointer hidden when it does not move. Esc leaves.
 */
function useBigScreen() {
  const ref = useRef<HTMLElement>(null);
  const [on, setOn] = useState(false);
  const [idle, setIdle] = useState(false);

  useEffect(() => {
    const changed = () => setOn(document.fullscreenElement !== null && document.fullscreenElement === ref.current);
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);

  // Keep the screen awake while the wall is up; ask again when the tab comes back.
  useEffect(() => {
    if (!on || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let gone = false;
    const take = async () => {
      try {
        const next = await navigator.wakeLock.request("screen");
        if (gone) next.release();
        else lock = next;
      } catch {
        // Refused (battery saver, no focus): the screen may dim, the wall still works.
      }
    };
    const back = () => document.visibilityState === "visible" && take();
    take();
    document.addEventListener("visibilitychange", back);
    return () => {
      gone = true;
      document.removeEventListener("visibilitychange", back);
      lock?.release();
    };
  }, [on]);

  // The pointer disappears after a few still seconds and comes back when moved.
  useEffect(() => {
    if (!on) {
      setIdle(false);
      return;
    }
    let timer = setTimeout(() => setIdle(true), 3000);
    const moved = () => {
      setIdle(false);
      clearTimeout(timer);
      timer = setTimeout(() => setIdle(true), 3000);
    };
    window.addEventListener("mousemove", moved);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("mousemove", moved);
    };
  }, [on]);

  return {
    ref,
    on,
    idle,
    supported: typeof document !== "undefined" && document.fullscreenEnabled,
    enter: () => ref.current?.requestFullscreen().catch(() => {}),
  };
}

export function CamerasPage() {
  const { t, i18n } = useTranslation();
  const wall = useWall();
  const { data: units = [], isPending: unitsLoading } = useUnits();
  const unitList = useCameras(wall.unitId, wall.unitId !== null);
  const all = useCameras(null);
  const [query, setQuery] = useState("");
  const [fullscreen, setFullscreen] = useState<Camera | null>(null);
  const [editing, setEditing] = useState<Camera | null>(null);
  const [dropTarget, setDropTarget] = useState<number | null>(null);
  // The wall's free space, for fitting the automatic grid to it.
  const wallRef = useRef<HTMLDivElement>(null);
  const [wallSize, setWallSize] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const el = wallRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWallSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const bigScreen = useBigScreen();
  const user = useAuth((s) => s.user);
  // Where the seconds go before a picture shows: admins, with ?debug in the address.
  const streamDebug = useStreamDebug();
  const admin = isAdmin(user);
  // A viewer has no units: their list is the cameras given to them.
  const viewer = isViewer(user);
  const [patrolFrom, setPatrolFrom] = useState<number | null>(null);
  const { data: folders = [] } = useFolders();
  const [folderDialog, setFolderDialog] = useState<
    | { kind: "new"; unitId: string; parentId: string | null }
    | { kind: "edit" | "fill" | "delete"; folder: Folder }
    | null
  >(null);
  const qc = useQueryClient();
  const notify = useUi((s) => s.notify);
  const moveCamera = async (cam: Camera, folder: Folder | null, unitId: string | null) => {
    if ((folder ? folder.org_unit_id : unitId) !== cam.org_unit_id) {
      notify(codeText(t, "folder_other_unit"), "error");
      return;
    }
    try {
      await api.moveToFolder([cam.id], folder?.id ?? null);
      notify(folder ? t("folders.moved", { name: folder.name }) : t("folders.movedOut"));
    } catch (e) {
      notify(errorText(t, e), "error");
    }
    qc.invalidateQueries({ queryKey: keys.allCameras });
    qc.invalidateQueries({ queryKey: keys.folders });
  };
  // Device names and addresses tell cameras with the same name apart. The
  // device list is an administrator's; operators see unit and channel.
  const devices = useQuery({ queryKey: keys.devices, queryFn: api.devices, enabled: admin });
  const deviceById = useMemo(() => new Map((devices.data ?? []).map((d) => [d.id, d])), [devices.data]);

  const unitNames = useMemo(() => new Map(units.map((u) => [u.id, u.name])), [units]);
  const byId = useMemo(() => new Map((all.data ?? []).map((c) => [c.id, c])), [all.data]);
  // Devices with several channels (recorders): their cameras carry the channel number,
  // the same one the Devices page lists them under.
  const recorders = useMemo(() => {
    const count = new Map<string, number>();
    // Only an administrator renames cameras, so only they see the numbers.
    if (admin) for (const c of all.data ?? []) count.set(c.device_id, (count.get(c.device_id) ?? 0) + 1);
    return new Set([...count].filter(([, n]) => n > 1).map(([id]) => id));
  }, [all.data, admin]);

  // Forget cameras that were deleted or are no longer visible to this user.
  useEffect(() => {
    if (!all.data) return;
    if (wall.cameraIds.some((id) => id !== null && !byId.has(id)))
      wall.setSlots(wall.cameraIds.map((id) => (id !== null && byId.has(id) ? id : null)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all.data]);

  // Forget a remembered unit that no longer exists.
  useEffect(() => {
    if (units.length && wall.unitId && !unitNames.has(wall.unitId)) wall.setUnit(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [units]);

  // A viewer's wall starts full: on the first visit all their cameras are put up.
  const filled = useRef(false);
  useEffect(() => {
    if (!viewer || filled.current || !all.data) return;
    filled.current = true;
    if (!compact(wall.cameraIds).length && all.data.length) wall.addCameras(all.data.slice(0, AUTO_MAX).map((c) => c.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, all.data]);

  const listed = useMemo(() => {
    const q = query.trim().toLowerCase();
    const cams = (viewer ? all.data : unitList.data) ?? [];
    return (q ? cams.filter((c) => c.name.toLowerCase().includes(q)) : [...cams]).sort(byStateThenName);
  }, [viewer, all.data, unitList.data, query]);

  const selected = compact(wall.cameraIds)
    .map((id) => byId.get(id))
    .filter((c): c is Camera => !!c);
  const faceIds = selected.filter((c) => c.face_recognition).map((c) => c.id);

  // Automatic mode packs the cameras and sizes the grid to their number;
  // a fixed grid keeps each camera in the cell it was put in, gaps included.
  const auto = wall.layout === "auto";
  // Every camera at once, for a big screen: one page, the grid fitted to the space.
  const everything = wall.layout === "all";
  const fixed = typeof wall.layout === "number" ? wall.layout : null;
  const slots = auto || everything ? compact(wall.cameraIds) : wall.cameraIds;
  // Automatic mode is a bento: the first camera is featured large and the
  // others sit around it. Drag a camera onto the big cell to feature it.
  const layoutAuto = bento(Math.min(Math.max(slots.length, 1), AUTO_MAX));
  const perPage = fixed ?? (everything ? Math.max(slots.length, 1) : bentoCells(layoutAuto));
  // Up to four cameras the automatic grid is chosen for the space the wall
  // really has, so two cameras stack on a wide screen instead of leaving bands.
  const fit = auto && slots.length <= 4 && wallSize ? bestFit(Math.max(slots.length, 1), wallSize.w, wallSize.h, 4) : null;
  const grid = everything
    ? {
        ...(wallSize
          ? largestFit(perPage, wallSize.w, wallSize.h, GAP)
          : { cols: Math.ceil(Math.sqrt(perPage)), rows: Math.ceil(perPage / Math.ceil(Math.sqrt(perPage))) }),
        feature: { cols: 1, rows: 1 },
      }
    : fit
      ? { ...fit, feature: { cols: 1, rows: 1 } }
      : auto
        ? layoutAuto
        : { cols: Math.sqrt(perPage), rows: Math.sqrt(perPage), feature: { cols: 1, rows: 1 } };
  // Small cells get smaller labels, so the names do not cover the picture.
  const dense = grid.cols >= 6;
  const featured = grid.feature.cols * grid.feature.rows > 1;
  const cellCount = everything ? grid.cols * grid.rows : perPage;
  const pages = Math.max(1, Math.ceil(slots.length / perPage));
  const page = Math.min(wall.page, pages - 1);
  const first = page * perPage;
  const cells = Array.from({ length: cellCount }, (_, i) => {
    const id = i < perPage ? slots[first + i] : null;
    return id ? (byId.get(id) ?? null) : null;
  });

  // Never a second page while everything fits on the first: gaps that would
  // push cameras over are dropped.
  useEffect(() => {
    if (slots.length > perPage && selected.length <= perPage) wall.setSlots(compact(wall.cameraIds));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slots.length, perPage, selected.length]);

  const listedOn = listed.filter((c) => wall.cameraIds.includes(c.id)).length;
  const allListedSelected = listed.length > 0 && listedOn === listed.length;
  const toggleAll = () => {
    const ids = listed.map((c) => c.id);
    if (allListedSelected) wall.removeCameras(ids);
    else wall.addCameras(ids);
  };

  const acceptsDrop = (e: DragEvent) => e.dataTransfer.types.includes(SLOT) || e.dataTransfer.types.includes(CAMERA);
  const dropOn = (index: number) => ({
    onDragOver: (e: DragEvent) => {
      if (!acceptsDrop(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setDropTarget(index);
    },
    onDragLeave: () => setDropTarget((t) => (t === index ? null : t)),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      setDropTarget(null);
      const target = first + index;
      const from = e.dataTransfer.getData(SLOT);
      const camera = e.dataTransfer.getData(CAMERA);
      if (from !== "") wall.setSlots(swap(slots, Number(from), target));
      else if (camera) wall.setSlots(place(slots, camera, target));
    },
  });

  // How long a camera has been out of reach, in its largest unit: "2 ч", "3 д".
  const shortDur = (ms: number) => {
    const m = Math.max(1, Math.round(ms / 60_000));
    if (m >= 1440) return t("activity.durDays", { n: Math.floor(m / 1440) });
    if (m >= 60) return t("activity.durHours", { n: Math.floor(m / 60) });
    return t("activity.durMinutes", { n: m });
  };
  const seenAt = (iso: string) => {
    const d = new Date(iso);
    const today = d.toDateString() === new Date().toDateString();
    return d.toLocaleString(i18n.language, today ? { hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  };

  const renderCamera = (c: Camera) => {
    const dev = deviceById.get(c.device_id);
    const state = cameraState(c);
    const away = state === "offline" && c.last_seen_at ? Date.now() - new Date(c.last_seen_at).getTime() : null;
    const stateTip =
      state === "off"
        ? t("cameras.disabled")
        : state === "unknown"
          ? t("devices.status.unknown")
          : state === "online"
            ? t("devices.status.online")
            : state === "novideo"
              ? t("cameras.noVideoHint")
              : c.last_seen_at && away !== null
              ? t("activity.tipOffline", { time: seenAt(c.last_seen_at), dur: shortDur(away) })
              : t("devices.status.offline");
    const where = dev ? `${dev.name} · ${dev.host}` : viewer ? null : `${unitNames.get(c.org_unit_id)} · ${t("cameras.channelNo", { n: c.channel })}`;
    return (
      <label
        key={c.id}
        className={`cam-item cam-${state}${wall.cameraIds.includes(c.id) ? " on" : ""}`}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(CAMERA, c.id);
          e.dataTransfer.effectAllowed = "move";
        }}
      >
        <input
          type="checkbox"
          checked={wall.cameraIds.includes(c.id)}
          onChange={() => wall.toggleCamera(c.id)}
        />
        <span className="cam-item-text">
          <span className="cam-item-line">
            <span className={`cam-live ${state}`} role="img" aria-label={stateTip} title={stateTip} />
            {recorders.has(c.device_id) && <ChannelTag channel={c.channel} />}
            <span className="cam-item-name">{c.name}</span>
          </span>
          {(where || state === "offline" || state === "novideo") && (
            <span className={`cam-item-unit${dev ? " num" : ""}`} title={stateTip}>
              {state === "offline" && (
                <span className="cam-away">{away !== null ? t("cameras.offlineFor", { dur: shortDur(away) }) : t("cameras.offline")}</span>
              )}
              {state === "novideo" && <span className="cam-nopic">{t("cameras.noVideo")}</span>}
              {(state === "offline" || state === "novideo") && where && " · "}
              {where}
            </span>
          )}
        </span>
        {c.face_recognition &&
          (c.direction === "none" ? (
            <ScanFace size={15} className="muted" aria-label={t("cameras.face")} />
          ) : (
            <DirectionBadge direction={c.direction} iconOnly />
          ))}
        {admin && (
          <button
            type="button"
            className="icon-btn sm cam-item-edit"
            onClick={(e) => {
              e.preventDefault();
              setEditing(c);
            }}
            aria-label={t("common.edit")}
            title={t("common.edit")}
          >
            <Pencil size={14} />
          </button>
        )}
      </label>
    );
  };

  const scope = wall.unitId ? unitPath(units, wall.unitId) : "";
  const cellStyle = (i: number): CSSProperties | undefined =>
    featured && i === 0 ? { gridColumn: `span ${grid.feature.cols}`, gridRow: `span ${grid.feature.rows}` } : undefined;

  return (
    <div className="wall-page">
      <aside className="aside">
        {!viewer && (
        <UnitPicker
          units={units}
          loading={unitsLoading}
          selectedId={wall.unitId}
          onSelect={(id) => id && wall.setUnit(id)}
          count="camera_count"
          placeholder={t("cameras.chooseUnit")}
          defaultOpen={wall.unitId === null}
        />
        )}

        <section className="aside-section">
          {/* One tick above the column of ticks selects the whole list: no
              button label to outgrow the panel in a longer language. */}
          <div className="aside-head">
            {listed.length > 0 && (
              <GroupCheck
                state={allListedSelected ? "all" : listedOn > 0 ? "some" : "none"}
                onChange={toggleAll}
                label={allListedSelected ? t("cameras.clear") : t("cameras.selectAll")}
              />
            )}
            <h2>{viewer ? t("cameras.mine") : t("cameras.list")}</h2>
            <span className="spacer" />
            {admin && wall.unitId && (
              <button
                type="button"
                className="icon-btn sm"
                onClick={() => setFolderDialog({ kind: "new", unitId: wall.unitId!, parentId: null })}
                title={`${t("folders.new")}. ${t("folders.dropHint")}`}
                aria-label={t("folders.new")}
              >
                <FolderPlus size={15} />
              </button>
            )}
            {listed.length > 0 && (
              <span className="aside-count num">
                {listedOn}/{listed.length}
              </span>
            )}
          </div>
          {viewer && all.isSuccess && all.data.length === 0 ? (
            <p className="aside-note">{t("cameras.mineEmpty")}</p>
          ) : !viewer && wall.unitId === null ? (
            <p className="aside-note">{t("cameras.pickUnit")}</p>
          ) : (
            <>
              {((viewer ? all.data : unitList.data)?.length ?? 0) > 8 && (
                <div className="search aside-search">
                  <Search size={15} />
                  <input
                    className="input"
                    placeholder={t("common.search")}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </div>
              )}
              <div className="aside-scroll">
                {!viewer && unitList.isSuccess && unitList.data.length === 0 && (
                  <p className="aside-note tight">
                    {t("cameras.noCameras")} {t("cameras.addCamerasHint")}
                  </p>
                )}
                {query.trim() === "" ? (
                  <CameraTree
                    cameras={listed}
                    units={units}
                    rootUnitId={viewer ? null : wall.unitId}
                    folders={folders}
                    admin={admin}
                    isOn={(id) => wall.cameraIds.includes(id)}
                    setOn={(ids, on) => (on ? wall.addCameras(ids) : wall.removeCameras(ids))}
                    renderCamera={renderCamera}
                    dragType={CAMERA}
                    onNewFolder={(unitId, parentId) => setFolderDialog({ kind: "new", unitId, parentId })}
                    onEditFolder={(folder) => setFolderDialog({ kind: "edit", folder })}
                    onFillFolder={(folder) => setFolderDialog({ kind: "fill", folder })}
                    onDeleteFolder={(folder) => setFolderDialog({ kind: "delete", folder })}
                    onMove={moveCamera}
                  />
                ) : (
                  listed.map(renderCamera)
                )}
              </div>
            </>
          )}
        </section>
      </aside>

      <section className={`wall${bigScreen.on ? " big-screen" : ""}${bigScreen.idle ? " idle" : ""}`} ref={bigScreen.ref}>
        <div className="wall-toolbar">
          <div className="wall-title">
            <h1>{t("nav.cameras")}</h1>
            {scope && <span className="scope">{scope}</span>}
            <span className="wall-count">
              {t("cameras.shownOf", { shown: selected.length, count: all.data?.length ?? 0 })}
            </span>
          </div>
          <span className="spacer" />
          {selected.length > 1 && (
            <button className="btn btn-sm patrol-btn" onClick={() => setPatrolFrom(0)} title={t("cameras.patrolHint")}>
              <Footprints size={15} aria-hidden />
              {t("cameras.patrol")}
            </button>
          )}
          {pages > 1 && (
            <div className="pager">
              <button
                className="icon-btn sm"
                onClick={() => wall.setPage(page - 1)}
                disabled={page === 0}
                aria-label="‹"
              >
                <ChevronLeft size={16} />
              </button>
              <span className="num">{t("cameras.page", { page: page + 1, pages })}</span>
              <button
                className="icon-btn sm"
                onClick={() => wall.setPage(page + 1)}
                disabled={page >= pages - 1}
                aria-label="›"
              >
                <ChevronRight size={16} />
              </button>
            </div>
          )}
          {everything && selected.length > MANY && (
            <span className="wall-many" title={t("cameras.manyHint")}>
              {t("cameras.many")}
            </span>
          )}
          {everything && selected.length > 0 && bigScreen.supported && (
            <button className="btn btn-sm" onClick={bigScreen.enter} title={t("cameras.bigScreenHint")}>
              <Maximize size={15} aria-hidden />
              {t("cameras.bigScreen")}
            </button>
          )}
          <div className="segmented" role="group" aria-label={t("cameras.layout")}>
            <button aria-pressed={auto} onClick={() => wall.setLayout("auto")} title={t("cameras.autoHint")}>
              {t("cameras.auto")}
            </button>
            {LAYOUTS.map((n) => (
              <button
                key={n}
                aria-pressed={wall.layout === n}
                onClick={() => wall.setLayout(n)}
                title={`${Math.sqrt(n)}×${Math.sqrt(n)}`}
              >
                <GridIcon n={n} />
              </button>
            ))}
            <button aria-pressed={everything} onClick={() => wall.setLayout("all")} title={t("cameras.allHint")}>
              {t("cameras.all")}
            </button>
          </div>
        </div>

        <div className="wall-body" ref={wallRef}>
          {selected.length === 0 ? (
            <div className={`wall-empty${dropTarget === 0 ? " drop-target" : ""}`} {...dropOn(0)}>
              <span className="wall-empty-frame" aria-hidden>
                <Logo size={56} />
              </span>
              {viewer && all.isSuccess && all.data.length === 0 ? (
                <strong>{t("cameras.mineEmpty")}</strong>
              ) : (
                <>
                  <strong>{t("cameras.lead")}</strong>
                  <span>{t("cameras.nothingSelected")}</span>
                </>
              )}
            </div>
          ) : (
            <div
              className={`grid${dense ? " dense" : ""}`}
              style={
                {
                  gridTemplateColumns: `repeat(${grid.cols}, minmax(0, 1fr))`,
                  gridTemplateRows: `repeat(${grid.rows}, minmax(0, 1fr))`,
                  "--cols": grid.cols,
                  "--rows": grid.rows,
                } as CSSProperties
              }
            >
              {cells.map((c, i) =>
                c ? (
                  <CameraTile
                    key={c.id}
                    camera={c}
                    quality={cellCount === 1 || (featured && i === 0) ? "main" : "sub"}
                    featured={featured && i === 0}
                    channelTag={recorders.has(c.device_id)}
                    style={cellStyle(i)}
                    // On the big screen nothing opens over the wall: it would not show there.
                    onOpen={bigScreen.on ? undefined : () => setFullscreen(c)}
                    dropTarget={dropTarget === i}
                    onDragStart={(e) => {
                      e.dataTransfer.setData(SLOT, String(first + i));
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    {...dropOn(i)}
                  />
                ) : (
                  <div
                    key={`empty-${i}`}
                    className={`tile empty-slot${dropTarget === i ? " drop-target" : ""}`}
                    style={cellStyle(i)}
                    {...dropOn(i)}
                  />
                ),
              )}
            </div>
          )}
        </div>

        {!viewer && faceIds.length > 0 && <EventsDock cameraIds={faceIds} defaultUnitId={wall.unitId} />}
      </section>

      {streamDebug && <StreamDebugPanel />}
      {fullscreen && (
        <FullscreenCamera camera={fullscreen} channelTag={recorders.has(fullscreen.device_id)} onClose={() => setFullscreen(null)} />
      )}
      {editing && <CameraModal camera={editing} onClose={() => setEditing(null)} />}
      {folderDialog?.kind === "new" && (
        <FolderModal unitId={folderDialog.unitId} parentId={folderDialog.parentId} onClose={() => setFolderDialog(null)} />
      )}
      {folderDialog?.kind === "edit" && (
        <FolderModal unitId={folderDialog.folder.org_unit_id} folder={folderDialog.folder} onClose={() => setFolderDialog(null)} />
      )}
      {folderDialog?.kind === "fill" && <FolderCamerasModal folder={folderDialog.folder} onClose={() => setFolderDialog(null)} />}
      {folderDialog?.kind === "delete" && <DeleteFolder folder={folderDialog.folder} onClose={() => setFolderDialog(null)} />}
      {patrolFrom !== null && <Patrol cameras={selected} startAt={patrolFrom} onClose={() => setPatrolFrom(null)} />}
    </div>
  );
}
