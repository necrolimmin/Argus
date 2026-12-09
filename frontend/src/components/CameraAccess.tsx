import { FolderClosed, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useCameras, useFolders, useUnits } from "../api/queries";
import type { Camera } from "../api/types";
import { flattenFolders, folderSubtree, folderTree } from "../lib/folders";
import { unitPath } from "../lib/tree";
import { ChannelTag } from "./CameraTile";

/** A checkbox that also shows "some of these", for a group of items. */
export function GroupCheck({ state, onChange, label }: { state: "all" | "some" | "none"; onChange: () => void; label: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === "some";
  }, [state]);
  return <input ref={ref} type="checkbox" checked={state === "all"} onChange={onChange} aria-label={label} title={label} />;
}

/**
 * The cameras a viewer (or the holder of an API key) may watch, grouped by unit as they are in the
 * structure, so "everything at the warehouse" is one tick.
 */
export function CameraAccess({
  value,
  onChange,
  emptyHint,
  covered,
}: {
  value: string[];
  onChange: (ids: string[]) => void;
  /** What an empty choice means here; by default, what it means for a viewer. */
  emptyHint?: string;
  /** Cameras already open through a folder: shown ticked, not to be ticked one by one. */
  covered?: Set<string>;
}) {
  const { t } = useTranslation();
  const { data: cameras = [], isSuccess } = useCameras(null);
  const { data: units = [] } = useUnits();
  const [query, setQuery] = useState("");
  const chosen = useMemo(() => new Set(value), [value]);
  const recorders = useMemo(() => {
    const count = new Map<string, number>();
    for (const c of cameras) count.set(c.device_id, (count.get(c.device_id) ?? 0) + 1);
    return new Set([...count].filter(([, n]) => n > 1).map(([id]) => id));
  }, [cameras]);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const byUnit = new Map<string, Camera[]>();
    for (const c of cameras) {
      const path = unitPath(units, c.org_unit_id);
      if (q && !`${c.name} ${path}`.toLowerCase().includes(q)) continue;
      byUnit.set(c.org_unit_id, [...(byUnit.get(c.org_unit_id) ?? []), c]);
    }
    return [...byUnit.entries()]
      .map(([unitId, cams]) => ({ unitId, path: unitPath(units, unitId), cams }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }, [cameras, units, query]);

  const toggle = (ids: string[], on: boolean) => {
    const next = new Set(chosen);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    onChange([...next]);
  };

  if (isSuccess && cameras.length === 0) return <p className="hint">{t("users.camerasEmpty")}</p>;

  return (
    <div className="access">
      <div className="access-head">
        <div className="search">
          <Search size={15} />
          <input className="input" placeholder={t("common.search")} value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <span className={`access-count num${value.length ? "" : " none"}`}>{t("users.camerasPicked", { count: value.length })}</span>
      </div>
      <div className="access-list">
        {groups.map((g) => {
          const ids = g.cams.map((c) => c.id);
          const picked = ids.filter((id) => chosen.has(id)).length;
          const state = picked === 0 ? "none" : picked === ids.length ? "all" : "some";
          return (
            <section key={g.unitId} className="access-group">
              <label className="access-unit">
                <GroupCheck state={state} onChange={() => toggle(ids, state !== "all")} label={t("users.pickGroup")} />
                <span className="access-path">{g.path}</span>
                <span className="num muted">
                  {picked}/{ids.length}
                </span>
              </label>
              {g.cams.map((c) =>
                covered?.has(c.id) ? (
                  <label key={c.id} className="access-cam on via" title={t("users.viaFolder")}>
                    <input type="checkbox" checked disabled />
                    {recorders.has(c.device_id) && <ChannelTag channel={c.channel} />}
                    <span>{c.name}</span>
                    <small className="access-elsewhere">{t("users.viaFolder")}</small>
                  </label>
                ) : (
                  <label key={c.id} className={`access-cam${chosen.has(c.id) ? " on" : ""}`}>
                    <input type="checkbox" checked={chosen.has(c.id)} onChange={(e) => toggle([c.id], e.target.checked)} />
                    {recorders.has(c.device_id) && <ChannelTag channel={c.channel} />}
                    <span>{c.name}</span>
                  </label>
                ),
              )}
            </section>
          );
        })}
      </div>
      {value.length === 0 && !covered?.size && <span className="hint">{emptyHint ?? t("users.camerasNone")}</span>}
    </div>
  );
}

/** The cameras of the given folders and every folder below them. */
export function useFolderCameras(folderIds: string[]): Set<string> {
  const { data: folders = [] } = useFolders();
  const { data: cameras = [] } = useCameras(null);
  return useMemo(() => {
    const nodes = flattenFolders(folderTree(folders));
    const open = new Set(nodes.filter((n) => folderIds.includes(n.id)).flatMap(folderSubtree));
    return new Set(cameras.filter((c) => c.folder_id && open.has(c.folder_id)).map((c) => c.id));
  }, [folders, cameras, folderIds]);
}

/**
 * Whole folders a viewer may watch, grouped by unit. A folder brings the
 * cameras put into it later, which ticking its cameras one by one would not.
 */
export function FolderAccess({ value, onChange }: { value: string[]; onChange: (ids: string[]) => void }) {
  const { t } = useTranslation();
  const { data: folders = [] } = useFolders();
  const { data: units = [] } = useUnits();
  const chosen = useMemo(() => new Set(value), [value]);
  const groups = useMemo(() => {
    const byUnit = new Map<string, typeof folders>();
    for (const f of folders) byUnit.set(f.org_unit_id, [...(byUnit.get(f.org_unit_id) ?? []), f]);
    return [...byUnit.entries()]
      .map(([unitId, list]) => ({ unitId, path: unitPath(units, unitId), nodes: flattenFolders(folderTree(list)) }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }, [folders, units]);
  // A folder inside a ticked one is already open.
  const inherited = useMemo(() => {
    const nodes = flattenFolders(folderTree(folders));
    return new Set(nodes.filter((n) => chosen.has(n.id)).flatMap((n) => folderSubtree(n).slice(1)));
  }, [folders, chosen]);

  if (folders.length === 0) return null;
  const toggle = (id: string, on: boolean) => onChange(on ? [...value, id] : value.filter((v) => v !== id));

  return (
    <div className="access folder-access">
      <div className="access-list">
        {groups.map((g) => (
          <section key={g.unitId} className="access-group">
            <div className="access-unit">
              <span className="access-path">{g.path}</span>
            </div>
            {g.nodes.map((f) => {
              const via = inherited.has(f.id);
              return (
                <label
                  key={f.id}
                  className={`access-cam${chosen.has(f.id) || via ? " on" : ""}${via ? " via" : ""}`}
                  style={{ paddingInlineStart: `calc(var(--sp-3) + ${f.depth * 18}px)` }}
                  title={t("folders.pickFolder")}
                >
                  <input
                    type="checkbox"
                    checked={chosen.has(f.id) || via}
                    disabled={via}
                    onChange={(e) => toggle(f.id, e.target.checked)}
                  />
                  <FolderClosed size={14} className="tree-icon folder" aria-hidden />
                  <span>{f.name}</span>
                </label>
              );
            })}
          </section>
        ))}
      </div>
    </div>
  );
}
