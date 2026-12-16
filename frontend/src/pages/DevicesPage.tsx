import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ChevronRight,
  Cloud,
  FileSpreadsheet,
  Folder as FolderIcon,
  Globe,
  KeyRound,
  Pencil,
  Plus,
  Power,
  PowerOff,
  Radar,
  RefreshCw,
  ScanFace,
  Router,
  Search,
  Settings2,
  Trash2,
} from "lucide-react";
import { Fragment, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Navigate } from "react-router-dom";

import { api } from "../api/client";
import { keys, useDevices, useFolders, useUnits } from "../api/queries";
import type { Camera, Device, Vendor } from "../api/types";
import { DirectionBadge } from "../components/DirectionBadge";
import { MenuButton } from "../components/MenuButton";
import { Confirm } from "../components/Modal";
import { type RowAction, RowActions } from "../components/RowActions";
import { type Stat, StatFilter } from "../components/StatFilter";
import { EmptyState, ErrorState, Skeleton } from "../components/States";
import { intlLocale } from "../i18n";
import { codeText, errorText } from "../lib/errors";
import { isAdmin, useAuth, useUi } from "../lib/store";
import { folderPath } from "../lib/folders";
import { buildTree, flatten, unitPath } from "../lib/tree";
import { CameraModal } from "./CameraModal";
import { AddDeviceModal } from "./devices/AddDeviceModal";
import { CloudModal, useCloudInfo } from "./devices/CloudModal";
import { CredentialsModal } from "./devices/CredentialsModal";
import { DeviceModal } from "./devices/DeviceModal";
import { ImportModal } from "./devices/ImportModal";
import { IsupModal, useIsupInfo } from "./devices/IsupModal";
import { ScanModal } from "./devices/ScanModal";
import { SyncModal } from "./devices/SyncModal";

// "novideo" is about channels: the device answers, but a channel sends no picture.
type Status = "all" | "online" | "offline" | "unknown" | "novideo";
type Dialog =
  | { kind: "add"; preset?: { vendor: Vendor; host: string; http_port?: number | null } }
  | { kind: "scan" }
  | { kind: "import" }
  | { kind: "isup"; deviceId?: string }
  | { kind: "cloud" }
  | { kind: "creds" }
  | { kind: "device"; device: Device }
  | { kind: "sync"; device: Device }
  | { kind: "camera"; camera: Camera }
  | { kind: "deleteDevice"; device: Device }
  | { kind: "deleteCamera"; camera: Camera };

function statusOf(d: Device): Exclude<Status, "all" | "novideo"> {
  // An ISUP device that has never connected is waiting, not broken.
  if (d.vendor === "isup" && !d.last_seen_at) return "unknown";
  return d.online === null ? "unknown" : d.online ? "online" : "offline";
}

/** A channel the device answers for but that sends no video: usually an empty recorder input. */
const noVideo = (d: Device, c: Camera) => d.online === true && c.enabled && c.video_ok === false;

export function DevicesPage() {
  const { t } = useTranslation();
  const admin = isAdmin(useAuth((s) => s.user));
  const notify = useUi((s) => s.notify);
  const qc = useQueryClient();
  const list = useDevices();
  const devices = list.data ?? [];
  // react-query keeps the last good data when a refresh fails.
  const hasData = list.data !== undefined;
  const { data: units = [] } = useUnits();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<Status>("all");
  const [vendor, setVendor] = useState("");
  const [unitId, setUnitId] = useState("");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const isupInfo = useIsupInfo();
  const refused = isupInfo.data?.refused ?? [];
  const cloudInfo = useCloudInfo(admin);
  // Accounts that cannot log in, and cloud cameras that will not play.
  const cloudTrouble = (cloudInfo.data?.accounts ?? []).filter((a) => a.error || a.problems.length);

  const unitOptions = useMemo(() => flatten(buildTree(units)), [units]);
  const unitNames = useMemo(() => new Map(units.map((u) => [u.id, u.name])), [units]);
  const { data: folders = [] } = useFolders();
  // The folder under the unit, where a camera sits on the Cameras page.
  const folderOf = (c: Camera) =>
    c.folder_id ? (
      <span className="cell-folder" title={folderPath(folders, c.folder_id)}>
        <FolderIcon size={12} aria-hidden />
        <span>{folderPath(folders, c.folder_id)}</span>
      </span>
    ) : null;

  // A unit filter matches devices placed in it or below, or with a camera there.
  const inUnit = useMemo(() => {
    if (!unitId) return () => true;
    const below = new Set<string>([unitId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const u of units)
        if (u.parent_id && below.has(u.parent_id) && !below.has(u.id)) {
          below.add(u.id);
          grew = true;
        }
    }
    return (d: Device) => below.has(d.org_unit_id) || d.cameras.some((c) => below.has(c.org_unit_id));
  }, [unitId, units]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return devices.filter(
      (d) =>
        (status === "all" ||
          (status === "novideo" ? d.cameras.some((c) => noVideo(d, c)) : statusOf(d) === status)) &&
        (!vendor || d.vendor === vendor) &&
        inUnit(d) &&
        (!q ||
          `${d.name} ${d.host} ${d.model} ${d.serial} ${d.cameras.map((c) => c.name).join(" ")}`
            .toLowerCase()
            .includes(q)),
    );
  }, [devices, query, status, vendor, inUnit]);

  const vendorsPresent = useMemo(() => [...new Set(devices.map((d) => d.vendor))], [devices]);

  // The channels a device row lists: with "no video" chosen, only those, so that
  // "select all" picks exactly the empty inputs.
  const channelsOf = (d: Device) => (status === "novideo" ? d.cameras.filter((c) => noVideo(d, c)) : d.cameras);
  const noVideoCount = devices.reduce((n, d) => n + d.cameras.filter((c) => noVideo(d, c)).length, 0);
  // Ticked channels count only while their row is on screen, so a filter change cannot act on hidden ones.
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // The "no video" view is about channels, so it opens every device; a click folds one.
  const isOpen = (d: Device) => (status === "novideo" ? !open.has(d.id) : open.has(d.id));
  const shownChannels = rows.filter(isOpen).flatMap(channelsOf);
  const pickedShown = shownChannels.filter((c) => picked.has(c.id));
  const pick = (id: string) =>
    setPicked((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: keys.devices });
    qc.invalidateQueries({ queryKey: keys.allCameras });
    qc.invalidateQueries({ queryKey: keys.units });
  };
  const removeDevice = useMutation({
    mutationFn: (id: string) => api.deleteDevice(id),
    onSuccess: () => {
      refresh();
      setDialog(null);
      notify(t("devices.deleted"));
    },
  });
  const removeCamera = useMutation({
    mutationFn: (id: string) => api.deleteCamera(id),
    onSuccess: () => {
      refresh();
      setDialog(null);
      notify(t("devices.cameraDeleted"));
    },
  });

  const switchPicked = useMutation({
    mutationFn: async (enabled: boolean) => {
      // Only the channels that actually change are worth counting in the message.
      const changing = pickedShown.filter((c) => c.enabled !== enabled);
      await api.setCamerasEnabled(
        changing.map((c) => c.id),
        enabled,
      );
      return changing.length;
    },
    onSuccess: (count, enabled) => {
      refresh();
      setPicked(new Set());
      notify(t(enabled ? "devices.pickedEnabled" : "devices.pickedDisabled", { count }));
    },
    onError: (e) => notify(errorText(t, e), "error"),
  });

  if (!admin) return <Navigate to="/cameras" replace />;

  const toggle = (id: string) =>
    setOpen((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const filtered = query !== "" || status !== "all" || vendor !== "" || unitId !== "";
  // Rows fold back and ticks clear: "no video" opens devices by default, the other views do not.
  const chooseStatus = (s: Status) => {
    setStatus(s);
    setOpen(new Set());
    setPicked(new Set());
  };
  const resetFilters = () => {
    setQuery("");
    chooseStatus("all");
    setVendor("");
    setUnitId("");
  };
  const offline = devices.filter((d) => statusOf(d) === "offline").length;
  const stats: Stat<Status>[] = (["all", "online", "offline", "unknown"] as const).map((s) => ({
    key: s,
    label: s === "all" ? t("devices.title") : t(`devices.status.${s}`),
    count: s === "all" ? devices.length : devices.filter((d) => statusOf(d) === s).length,
    dot: s === "all" ? undefined : s,
    attention: s === "offline",
  }));
  // Counted in channels, not devices: the figure is how many inputs to look at.
  if (noVideoCount > 0 || status === "novideo")
    stats.push({
      key: "novideo",
      label: t("devices.status.novideo"),
      count: noVideoCount,
      dot: "novideo",
      attention: true,
      title: t("devices.noVideoTitle"),
    });
  const headers = [
    t("devices.colName"),
    t("devices.colType"),
    t("devices.colModel"),
    t("devices.colAddress"),
    t("devices.colUnit"),
    t("devices.colStatus"),
  ];

  const lastSeen = (d: Device) =>
    d.last_seen_at
      ? t("devices.lastSeen", {
          time: new Date(d.last_seen_at).toLocaleString(intlLocale(), { dateStyle: "short", timeStyle: "short" }),
        })
      : "";

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-title">
          <h1>{t("devices.title")}</h1>
          <p className="page-lead">{t("devices.lead")}</p>
        </div>
        <span className="spacer" />
        <button className="btn btn-ghost" onClick={() => setDialog({ kind: "creds" })}>
          <KeyRound size={16} />
          {t("devices.credentials")}
        </button>
        {/* One way in, three ways to add: the toolbar keeps a single main action. */}
        <MenuButton
          label={
            <>
              <Plus size={16} />
              {t("devices.add")}
            </>
          }
          items={[
            {
              icon: Plus,
              label: t("devices.addByIp"),
              hint: t("devices.addByIpHint"),
              onClick: () => setDialog({ kind: "add" }),
            },
            {
              icon: Globe,
              label: t("devices.isup.addMenu"),
              hint: t("devices.isup.addMenuHint"),
              onClick: () => setDialog({ kind: "isup" }),
            },
            {
              icon: Cloud,
              label: t("devices.cloud.addMenu"),
              hint: t("devices.cloud.addMenuHint"),
              onClick: () => setDialog({ kind: "cloud" }),
            },
            {
              icon: Radar,
              label: t("devices.scanNetwork"),
              hint: t("devices.scanHint"),
              onClick: () => setDialog({ kind: "scan" }),
            },
            {
              icon: FileSpreadsheet,
              label: t("devices.import"),
              hint: t("devices.importHint"),
              onClick: () => setDialog({ kind: "import" }),
            },
          ]}
        />
      </div>

      {/* Devices dialling in with a Device ID Argus does not know, or a wrong key. */}
      {refused.length > 0 && (
        <div className="notice isup-refused" role="status">
          <strong>{t("devices.isup.refusedTitle", { count: refused.length })}</strong>
          <ul>
            {refused.slice(0, 5).map((r) => (
              <li key={r.device_id}>
                <span className="num">{r.device_id}</span>
                <span className="muted">{t(`devices.isup.reasons.${r.reason}`, { defaultValue: r.reason })}</span>
                {r.reason === "unknown" && (
                  <button className="btn btn-ghost btn-sm" onClick={() => setDialog({ kind: "isup", deviceId: r.device_id })}>
                    <Plus size={14} />
                    {t("devices.isup.accept")}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {cloudTrouble.length > 0 && (
        <div className="notice isup-refused" role="status">
          <strong>{t("devices.cloud.troubleTitle", { count: cloudTrouble.length })}</strong>
          <ul>
            {cloudTrouble.slice(0, 5).map((a) => (
              <li key={a.id}>
                <span>{a.name || a.login}</span>
                <span className="muted">
                  {a.error
                    ? codeText(t, a.error)
                    : t("devices.cloud.problemCount", { count: a.problems.length })}
                </span>
                <button className="btn btn-ghost btn-sm" onClick={() => setDialog({ kind: "cloud" })}>
                  {t("devices.cloud.open")}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {devices.length > 0 && (
        <StatFilter
          label={t("devices.colStatus")}
          value={status}
          onChange={chooseStatus}
          stats={stats}
        />
      )}

      {devices.length > 0 && (
        <div className="filters">
          <div className="search grow-search">
            <Search size={15} />
            <input
              className="input"
              placeholder={t("common.search")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          {/* Only offer a choice when there is one to make. */}
          {vendorsPresent.length > 1 && (
            <select className="select fit" value={vendor} onChange={(e) => setVendor(e.target.value)}>
              <option value="">{t("devices.allVendors")}</option>
              {vendorsPresent.map((v) => (
                <option key={v} value={v}>
                  {t(`devices.vendors.${v}`)}
                </option>
              ))}
            </select>
          )}
          <select className="select fit narrow" value={unitId} onChange={(e) => setUnitId(e.target.value)}>
            <option value="">{t("devices.allUnits")}</option>
            {unitOptions.map((u) => (
              <option key={u.id} value={u.id}>
                {" ".repeat(u.depth)}
                {u.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* A failed refresh keeps the last good table and says so above it. */}
      {list.isError && hasData && (
        <div className="card table-alert">
          <ErrorState
            title={t("devices.loadFailed")}
            lastOk={list.dataUpdatedAt}
            onRetry={() => list.refetch()}
            retrying={list.isFetching}
          />
        </div>
      )}

      {/* Ticked channels, or the "no video" view: what can be done to them together. */}
      {(pickedShown.length > 0 || (status === "novideo" && shownChannels.length > 0)) && (
        <div className="pick-bar" role="region" aria-label={t("devices.pickedTitle")}>
          {pickedShown.length > 0 ? (
            <span className="pick-count">{t("devices.picked", { count: pickedShown.length })}</span>
          ) : (
            <span className="muted">{t("devices.noVideoLead")}</span>
          )}
          <span className="spacer" />
          {pickedShown.length < shownChannels.length && (
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => setPicked(new Set(shownChannels.map((c) => c.id)))}
            >
              {t("devices.pickAll", { count: shownChannels.length })}
            </button>
          )}
          {pickedShown.length > 0 && (
            <>
              <button className="btn btn-ghost btn-sm" onClick={() => setPicked(new Set())}>
                {t("devices.pickNone")}
              </button>
              {pickedShown.some((c) => !c.enabled) && (
                <button
                  className="btn btn-sm"
                  disabled={switchPicked.isPending}
                  onClick={() => switchPicked.mutate(true)}
                >
                  <Power size={14} />
                  {t("devices.enablePicked")}
                </button>
              )}
              {pickedShown.some((c) => c.enabled) && (
                <button
                  className="btn btn-sm"
                  disabled={switchPicked.isPending}
                  onClick={() => switchPicked.mutate(false)}
                >
                  <PowerOff size={14} />
                  {t("devices.disablePicked")}
                </button>
              )}
            </>
          )}
        </div>
      )}

      <div className="card">
        {list.isPending ? (
          <Skeleton rows={6} columns={[64, 96, 180, 96, 110, 72]} headers={headers} />
        ) : list.isError && !hasData ? (
          <ErrorState
            title={t("devices.loadFailed")}
            lastOk={list.dataUpdatedAt}
            onRetry={() => list.refetch()}
            retrying={list.isFetching}
          />
        ) : devices.length === 0 ? (
          <EmptyState
            icon={Router}
            title={t("devices.empty")}
            action={
              <button className="btn btn-primary btn-sm" onClick={() => setDialog({ kind: "add" })}>
                <Plus size={14} />
                {t("devices.add")}
              </button>
            }
          />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={Search}
            title={status === "novideo" && noVideoCount === 0 ? t("devices.noVideoNone") : t("devices.noMatches")}
            action={
              <button className="btn btn-sm" onClick={resetFilters}>
                {t("states.resetFilters")}
              </button>
            }
          />
        ) : (
          <div className="table-wrap">
            <table className="table devices-table">
              <colgroup>
                <col className="col-caret" />
                <col className="col-name" />
                <col className="col-type" />
                <col className="col-model" />
                <col className="col-address" />
                <col className="col-unit" />
                <col className="col-status" />
                <col className="col-actions" />
              </colgroup>
              <thead>
                <tr>
                  <th />
                  <th>{t("devices.colName")}</th>
                  <th>{t("devices.colType")}</th>
                  <th>{t("devices.colModel")}</th>
                  <th>{t("devices.colAddress")}</th>
                  <th>{t("devices.colUnit")}</th>
                  <th>{t("devices.colStatus")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((d) => {
                  const expanded = isOpen(d);
                  const single = d.cameras.length === 1 && d.kind === "camera";
                  const st = statusOf(d);
                  const path = unitPath(units, d.org_unit_id);
                  return (
                    <Fragment key={d.id}>
                      <tr
                        className={expanded ? "open" : undefined}
                        onClick={() => toggle(d.id)}
                        aria-expanded={expanded}
                      >
                        <td>
                          <ChevronRight size={15} className={`caret${expanded ? " open" : ""}`} />
                        </td>
                        <td>
                          <span className="device-name">{d.name}</span>
                        </td>
                        <td className="muted">
                          {t(`devices.kind.${d.kind}`)}
                          {d.kind === "recorder" && (
                            <>
                              , <span className="num">{d.cameras.length}</span>
                            </>
                          )}
                        </td>
                        <td className="muted cell-model">
                          {t(`devices.vendors.${d.vendor}`)} {d.model && <span className="num">{d.model}</span>}
                        </td>
                        <td
                          className="num"
                          title={
                            d.vendor === "isup"
                              ? t("devices.isup.deviceId")
                              : d.vendor === "cloud"
                                ? t("devices.cloud.serial")
                                : undefined
                          }
                        >
                          {d.vendor === "isup" ? d.isup_id : d.vendor === "cloud" ? d.serial : d.host}
                        </td>
                        {/* The unit itself; where it sits is in the tooltip. */}
                        <td className="muted cell-unit" title={path}>
                          {unitNames.get(d.org_unit_id)}
                          {single && folderOf(d.cameras[0])}
                        </td>
                        <td title={lastSeen(d)}>
                          <span className={`status-dot ${st}`}>
                            {d.vendor === "isup" && !d.last_seen_at ? t("devices.isup.waiting") : t(`devices.status.${st}`)}
                          </span>
                        </td>
                        <td className="actions">
                          <RowActions
                            actions={
                              [
                                single && {
                                  icon: Settings2,
                                  label: t("devices.camera.title"),
                                  onClick: () => setDialog({ kind: "camera", camera: d.cameras[0] }),
                                },
                                d.kind === "recorder" && {
                                  icon: RefreshCw,
                                  label: t("devices.refreshChannels"),
                                  onClick: () => setDialog({ kind: "sync", device: d }),
                                },
                                {
                                  icon: Pencil,
                                  label: t("devices.editDevice"),
                                  onClick: () => setDialog({ kind: "device", device: d }),
                                },
                                {
                                  icon: Trash2,
                                  label: t("common.delete"),
                                  danger: true,
                                  onClick: () => setDialog({ kind: "deleteDevice", device: d }),
                                },
                              ].filter(Boolean) as RowAction[]
                            }
                          />
                        </td>
                      </tr>
                      {expanded &&
                        channelsOf(d).map((c) => (
                          <tr
                            key={c.id}
                            className={`sub-row${picked.has(c.id) ? " picked" : ""}`}
                            onClick={() => setDialog({ kind: "camera", camera: c })}
                          >
                            <td className="pick-cell" onClick={(e) => e.stopPropagation()}>
                              <input
                                type="checkbox"
                                checked={picked.has(c.id)}
                                onChange={() => pick(c.id)}
                                aria-label={t("devices.pickChannel", { name: c.name })}
                              />
                            </td>
                            <td>
                              <span className="channel-no num">{c.channel}</span>
                              <span className={c.enabled ? undefined : "muted"}>{c.name}</span>
                              {c.missing && <span className="badge warn">{t("devices.missing")}</span>}
                            </td>
                            <td colSpan={3}>
                              {c.face_recognition && (
                                <span className="inline-meta">
                                  <ScanFace size={14} aria-hidden />
                                  {t("devices.camera.faceRecognition")}
                                  <DirectionBadge direction={c.direction} />
                                </span>
                              )}
                            </td>
                            <td className="muted cell-unit" title={unitPath(units, c.org_unit_id)}>
                              {unitNames.get(c.org_unit_id)}
                              {folderOf(c)}
                            </td>
                            <td>
                              {!c.enabled ? (
                                <span className="status-dot unknown">{t("devices.channelOff")}</span>
                              ) : noVideo(d, c) ? (
                                <span className="status-dot novideo" title={t("devices.noVideoTitle")}>
                                  {t("devices.status.novideo")}
                                </span>
                              ) : null}
                            </td>
                            <td className="actions">
                              <RowActions
                                actions={[
                                  {
                                    icon: Settings2,
                                    label: t("devices.camera.title"),
                                    onClick: () => setDialog({ kind: "camera", camera: c }),
                                  },
                                  {
                                    icon: Trash2,
                                    label: t("common.delete"),
                                    danger: true,
                                    onClick: () => setDialog({ kind: "deleteCamera", camera: c }),
                                  },
                                ]}
                              />
                            </td>
                          </tr>
                        ))}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
            <div className="table-foot">
              <span>{t("devices.shownOf", { shown: rows.length, count: devices.length })}</span>
              {offline > 0 && (
                <span className="status-dot offline">
                  {t("devices.status.offline")}: <span className="num">{offline}</span>
                </span>
              )}
              {filtered && (
                <button className="btn btn-ghost btn-sm" onClick={resetFilters}>
                  {t("states.resetFilters")}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {dialog?.kind === "add" && (
        <AddDeviceModal defaultUnitId={unitId || null} preset={dialog.preset} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === "scan" && (
        <ScanModal
          defaultUnitId={unitId || null}
          onAddOne={(f, v) => setDialog({ kind: "add", preset: { vendor: v, host: f.ip, http_port: f.http_port } })}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "import" && <ImportModal onClose={() => setDialog(null)} />}
      {dialog?.kind === "isup" && (
        <IsupModal defaultUnitId={unitId || null} deviceId={dialog.deviceId} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === "cloud" && <CloudModal defaultUnitId={unitId || null} onClose={() => setDialog(null)} />}
      {dialog?.kind === "creds" && <CredentialsModal onClose={() => setDialog(null)} />}
      {dialog?.kind === "device" && <DeviceModal device={dialog.device} onClose={() => setDialog(null)} />}
      {dialog?.kind === "sync" && <SyncModal device={dialog.device} onClose={() => setDialog(null)} />}
      {dialog?.kind === "camera" && <CameraModal camera={dialog.camera} onClose={() => setDialog(null)} />}
      {dialog?.kind === "deleteDevice" && (
        <Confirm
          text={t("devices.deleteConfirm", { name: dialog.device.name, count: dialog.device.cameras.length })}
          confirmLabel={t("common.delete")}
          onConfirm={() => removeDevice.mutate(dialog.device.id)}
          onClose={() => setDialog(null)}
          busy={removeDevice.isPending}
          error={removeDevice.error ? errorText(t, removeDevice.error) : undefined}
        />
      )}
      {dialog?.kind === "deleteCamera" && (
        <Confirm
          text={t("devices.deleteCameraConfirm", { name: dialog.camera.name })}
          confirmLabel={t("common.delete")}
          onConfirm={() => removeCamera.mutate(dialog.camera.id)}
          onClose={() => setDialog(null)}
          busy={removeCamera.isPending}
          error={removeCamera.error ? errorText(t, removeCamera.error) : undefined}
        />
      )}
    </div>
  );
}
