import { Building2, ChevronRight, FolderClosed, FolderOpen, FolderPlus, ListChecks, Pencil, Trash2 } from "lucide-react";
import { type DragEvent, type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import type { Camera, Folder, OrgUnit } from "../api/types";
import { type FolderNode, folderTree } from "../lib/folders";
import { GroupCheck } from "./CameraAccess";
import { RowActions } from "./RowActions";

const CLOSED_KEY = "argus.treeClosed";

function loadClosed(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(CLOSED_KEY) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true });

export type CameraState = "online" | "unknown" | "novideo" | "offline" | "off";

/**
 * What the list says about a camera: switched off here, its device out of
 * reach, the device answering but no video from this channel, not checked
 * yet, or working.
 */
export function cameraState(c: Camera): CameraState {
  if (!c.enabled) return "off";
  if (c.online === null) return "unknown";
  if (!c.online) return "offline";
  return c.video_ok === false ? "novideo" : "online";
}

// Working cameras come first, then those not checked yet, those without
// video, those out of reach, and last the ones switched off; by name within each.
const RANK: Record<CameraState, number> = { online: 0, unknown: 1, novideo: 2, offline: 3, off: 4 };
export const byStateThenName = (a: Camera, b: Camera) => RANK[cameraState(a)] - RANK[cameraState(b)] || byName(a, b);

interface Props {
  /** The cameras to lay out: a unit with everything below it, or a viewer's own. */
  cameras: Camera[];
  units: OrgUnit[];
  /** The unit the list is for; null for a viewer, who has folders but no units. */
  rootUnitId: string | null;
  folders: Folder[];
  admin: boolean;
  isOn: (id: string) => boolean;
  setOn: (ids: string[], on: boolean) => void;
  renderCamera: (c: Camera) => ReactNode;
  /** The drag type camera rows carry. */
  dragType: string;
  onNewFolder: (unitId: string, parentId: string | null) => void;
  onEditFolder: (f: Folder) => void;
  onFillFolder: (f: Folder) => void;
  onDeleteFolder: (f: Folder) => void;
  /** A camera dropped on a folder (or on its unit, for no folder). */
  onMove: (camera: Camera, folder: Folder | null, unitId: string | null) => void;
}

/**
 * The camera list as it is filed: the unit's folders (nested), the cameras
 * in no folder, then the units below, each laid out the same way. A group's
 * tick puts all of its cameras on the wall. Admins file cameras by dragging
 * them onto a folder.
 */
export function CameraTree(props: Props) {
  const { cameras, units, rootUnitId, folders, admin, isOn, setOn, renderCamera, dragType } = props;
  const { t } = useTranslation();
  const [closed, setClosed] = useState(loadClosed);
  const [dropKey, setDropKey] = useState<string | null>(null);

  const toggleOpen = (key: string) =>
    setClosed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      localStorage.setItem(CLOSED_KEY, JSON.stringify([...next]));
      return next;
    });

  const model = useMemo(() => {
    const folderIds = new Set(folders.map((f) => f.id));
    const inFolder = new Map<string, Camera[]>();
    const loose = new Map<string, Camera[]>();
    for (const c of cameras) {
      if (c.folder_id && folderIds.has(c.folder_id)) inFolder.set(c.folder_id, [...(inFolder.get(c.folder_id) ?? []), c]);
      else {
        const key = rootUnitId === null ? "" : c.org_unit_id;
        loose.set(key, [...(loose.get(key) ?? []), c]);
      }
    }
    const roots = new Map<string, FolderNode[]>();
    if (rootUnitId === null) roots.set("", folderTree(folders));
    else {
      const byUnit = new Map<string, Folder[]>();
      for (const f of folders) byUnit.set(f.org_unit_id, [...(byUnit.get(f.org_unit_id) ?? []), f]);
      for (const [unitId, list] of byUnit) roots.set(unitId, folderTree(list));
    }
    // Cameras of a folder with everything below it.
    const deep = new Map<string, string[]>();
    const collect = (n: FolderNode): string[] => {
      const ids = [...(inFolder.get(n.id) ?? []).map((c) => c.id), ...n.children.flatMap(collect)];
      deep.set(n.id, ids);
      return ids;
    };
    roots.forEach((list) => list.forEach(collect));
    const children = new Map<string, OrgUnit[]>();
    for (const u of units) if (u.parent_id) children.set(u.parent_id, [...(children.get(u.parent_id) ?? []), u]);
    children.forEach((list) => list.sort(byName));
    // Cameras of a unit with everything below it.
    const unitDeep = new Map<string, string[]>();
    const unitFolders = new Map<string, boolean>();
    const walk = (id: string): string[] => {
      const ids = [
        ...(roots.get(id) ?? []).flatMap((n) => deep.get(n.id) ?? []),
        ...(loose.get(id) ?? []).map((c) => c.id),
        ...(children.get(id) ?? []).flatMap((u) => walk(u.id)),
      ];
      unitDeep.set(id, ids);
      unitFolders.set(id, (roots.get(id)?.length ?? 0) > 0 || (children.get(id) ?? []).some((u) => unitFolders.get(u.id)));
      return ids;
    };
    if (rootUnitId) walk(rootUnitId);
    inFolder.forEach((list) => list.sort(byStateThenName));
    loose.forEach((list) => list.sort(byStateThenName));
    return { inFolder, loose, roots, deep, children, unitDeep, unitFolders };
  }, [cameras, folders, units, rootUnitId]);

  const byId = useMemo(() => new Map(cameras.map((c) => [c.id, c])), [cameras]);

  // Dropping a camera: the innermost group under the pointer takes it.
  const dropZone = (key: string, folder: Folder | null, unitId: string | null) =>
    admin
      ? {
          onDragOver: (e: DragEvent) => {
            if (!e.dataTransfer.types.includes(dragType)) return;
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = "move";
            setDropKey(key);
          },
          onDrop: (e: DragEvent) => {
            const cam = byId.get(e.dataTransfer.getData(dragType));
            if (!cam) return;
            e.preventDefault();
            e.stopPropagation();
            setDropKey(null);
            if ((cam.folder_id ?? null) !== (folder?.id ?? null) || (!folder && cam.org_unit_id !== unitId))
              props.onMove(cam, folder, unitId);
          },
        }
      : {};

  const groupHead = (
    key: string,
    open: boolean,
    ids: string[],
    icon: ReactNode,
    name: string,
    extra: ReactNode,
    cls: string,
  ) => {
    const on = ids.filter(isOn).length;
    const state = ids.length === 0 ? "none" : on === ids.length ? "all" : on > 0 ? "some" : "none";
    return (
      <div className={`tree-row ${cls}${dropKey === key ? " drop" : ""}`}>
        <button
          type="button"
          className="tree-toggle"
          onClick={() => toggleOpen(key)}
          aria-expanded={open}
          aria-label={open ? t("folders.collapse") : t("folders.expand")}
          title={open ? t("folders.collapse") : t("folders.expand")}
        >
          <ChevronRight size={14} aria-hidden />
        </button>
        {ids.length > 0 ? (
          <GroupCheck state={state} onChange={() => setOn(ids, state !== "all")} label={t("cameras.selectAll")} />
        ) : (
          <span className="tree-check-gap" aria-hidden />
        )}
        <span className="tree-label" onClick={() => toggleOpen(key)}>
          {icon}
          <span className="tree-name">{name}</span>
        </span>
        {ids.length > 0 && (
          <span className="tree-count num">
            {on}/{ids.length}
          </span>
        )}
        {extra}
      </div>
    );
  };

  const renderFolder = (n: FolderNode): ReactNode => {
    const ids = model.deep.get(n.id) ?? [];
    if (!admin && ids.length === 0) return null;
    const key = `f:${n.id}`;
    const open = !closed.has(key);
    const own = model.inFolder.get(n.id) ?? [];
    const actions = admin ? (
      <span className="tree-actions">
        <RowActions
          actions={[
            { icon: ListChecks, label: t("folders.fill"), onClick: () => props.onFillFolder(n) },
            { icon: FolderPlus, label: t("folders.newSub"), onClick: () => props.onNewFolder(n.org_unit_id, n.id) },
            { icon: Pencil, label: t("folders.edit"), onClick: () => props.onEditFolder(n) },
            { icon: Trash2, label: t("folders.delete"), danger: true, onClick: () => props.onDeleteFolder(n) },
          ]}
        />
      </span>
    ) : null;
    const Icon = open ? FolderOpen : FolderClosed;
    return (
      <div key={key} className="tree-group" {...dropZone(key, n, n.org_unit_id)}>
        {groupHead(key, open, ids, <Icon size={15} className="tree-icon folder" aria-hidden />, n.name, actions, "folder")}
        {open && (
          <div className="tree-children">
            {n.children.map(renderFolder)}
            {own.map(renderCamera)}
            {admin && ids.length === 0 && n.children.length === 0 && <p className="tree-empty">{t("folders.empty")}</p>}
          </div>
        )}
      </div>
    );
  };

  const unitBody = (unitId: string) => (
    <>
      {(model.roots.get(unitId) ?? []).map(renderFolder)}
      {(model.loose.get(unitId) ?? []).map(renderCamera)}
      {rootUnitId !== null && (model.children.get(unitId) ?? []).map(renderUnit)}
    </>
  );

  const renderUnit = (u: OrgUnit): ReactNode => {
    const ids = model.unitDeep.get(u.id) ?? [];
    if (ids.length === 0 && !(admin && model.unitFolders.get(u.id))) return null;
    const key = `u:${u.id}`;
    const open = !closed.has(key);
    const add = admin ? (
      <button
        type="button"
        className="icon-btn sm tree-add"
        onClick={() => props.onNewFolder(u.id, null)}
        title={t("folders.new")}
        aria-label={t("folders.new")}
      >
        <FolderPlus size={14} />
      </button>
    ) : null;
    return (
      <div key={key} className="tree-group unit" {...dropZone(key, null, u.id)}>
        {groupHead(key, open, ids, <Building2 size={14} className="tree-icon" aria-hidden />, u.name, add, "unit")}
        {open && <div className="tree-children">{unitBody(u.id)}</div>}
      </div>
    );
  };

  const rootKey = `u:${rootUnitId ?? ""}`;
  return (
    <div
      className={`camera-tree${dropKey === rootKey ? " drop" : ""}`}
      {...(rootUnitId ? dropZone(rootKey, null, rootUnitId) : {})}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropKey(null);
      }}
      onDragEnd={() => setDropKey(null)}
    >
      {unitBody(rootUnitId ?? "")}
    </div>
  );
}
