import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { type FormEvent, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { api } from "../api/client";
import { keys, useCameras, useFolders, useUnits } from "../api/queries";
import type { Folder } from "../api/types";
import { folderPath, folderSubtree, folderTree, flattenFolders } from "../lib/folders";
import { errorText } from "../lib/errors";
import { useUi } from "../lib/store";
import { ChannelTag } from "./CameraTile";
import { FolderSelect } from "./FolderSelect";
import { Confirm, Modal } from "./Modal";

function useRefresh() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: keys.folders });
    qc.invalidateQueries({ queryKey: keys.allCameras });
    qc.invalidateQueries({ queryKey: keys.devices });
  };
}

/** A new folder (in a unit or inside another folder), or a folder renamed and moved. */
export function FolderModal({
  unitId,
  parentId = null,
  folder,
  onClose,
}: {
  unitId: string;
  parentId?: string | null;
  folder?: Folder;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const refresh = useRefresh();
  const notify = useUi((s) => s.notify);
  const { data: units = [] } = useUnits();
  const { data: folders = [] } = useFolders();
  const [name, setName] = useState(folder?.name ?? "");
  const [parent, setParent] = useState<string | null>(folder ? folder.parent_id : parentId);
  const [error, setError] = useState("");
  const unitName = units.find((u) => u.id === unitId)?.name ?? "";
  // A folder cannot go inside itself or anything below it.
  const exclude = useMemo(() => {
    if (!folder) return undefined;
    const node = flattenFolders(folderTree(folders)).find((f) => f.id === folder.id);
    return new Set(node ? folderSubtree(node) : [folder.id]);
  }, [folders, folder]);

  const save = useMutation({
    mutationFn: () =>
      folder
        ? api.updateFolder(folder.id, { name: name.trim(), parent_id: parent })
        : api.createFolder({ org_unit_id: unitId, parent_id: parent, name: name.trim() }),
    onSuccess: () => {
      refresh();
      notify(t(folder ? "folders.saved" : "folders.created"));
      onClose();
    },
    onError: (e) => setError(errorText(t, e)),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) save.mutate();
  };

  return (
    <Modal
      title={folder ? t("folders.editTitle") : parentId ? t("folders.newSub") : t("folders.new")}
      onClose={onClose}
      narrow
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button className="btn btn-primary" type="submit" form="folder-form" disabled={save.isPending || !name.trim()}>
            {t("common.save")}
          </button>
        </>
      }
    >
      <form id="folder-form" className="form-grid" onSubmit={submit}>
        <label className="field">
          <span>{t("folders.name")}</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} />
        </label>
        <label className="field">
          <span>{t("folders.parent")}</span>
          <FolderSelect
            folders={folders}
            unitId={unitId}
            value={parent}
            onChange={setParent}
            exclude={exclude}
            noneLabel={t("folders.unitRoot", { unit: unitName })}
          />
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}

/** Ticks the unit's cameras that belong in the folder; unticked ones leave it. */
export function FolderCamerasModal({ folder, onClose }: { folder: Folder; onClose: () => void }) {
  const { t } = useTranslation();
  const refresh = useRefresh();
  const notify = useUi((s) => s.notify);
  const { data: units = [] } = useUnits();
  const { data: folders = [] } = useFolders();
  const { data: subtree = [], isSuccess } = useCameras(folder.org_unit_id);
  const cameras = useMemo(
    () =>
      subtree
        .filter((c) => c.org_unit_id === folder.org_unit_id)
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })),
    [subtree, folder.org_unit_id],
  );
  const initial = useMemo(() => new Set(cameras.filter((c) => c.folder_id === folder.id).map((c) => c.id)), [cameras, folder.id]);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const chosen = picked ?? initial;
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const unitName = units.find((u) => u.id === folder.org_unit_id)?.name ?? "";
  const recorders = useMemo(() => {
    const count = new Map<string, number>();
    for (const c of cameras) count.set(c.device_id, (count.get(c.device_id) ?? 0) + 1);
    return new Set([...count].filter(([, n]) => n > 1).map(([id]) => id));
  }, [cameras]);
  const q = query.trim().toLowerCase();
  const shown = q ? cameras.filter((c) => c.name.toLowerCase().includes(q)) : cameras;

  const save = useMutation({
    mutationFn: async () => {
      const add = [...chosen].filter((id) => !initial.has(id));
      const remove = [...initial].filter((id) => !chosen.has(id));
      if (add.length) await api.moveToFolder(add, folder.id);
      if (remove.length) await api.moveToFolder(remove, null);
    },
    onSuccess: () => {
      refresh();
      notify(t("folders.saved"));
      onClose();
    },
    onError: (e) => setError(errorText(t, e)),
  });

  const toggle = (id: string, on: boolean) => {
    const next = new Set(chosen);
    if (on) next.add(id);
    else next.delete(id);
    setPicked(next);
  };

  return (
    <Modal
      title={t("folders.fillTitle", { name: folder.name })}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button className="btn btn-primary" onClick={() => save.mutate()} disabled={save.isPending || picked === null}>
            {t("common.save")}
          </button>
        </>
      }
    >
      <p className="hint m-0 folder-fill-hint">{t("folders.fillHint", { unit: unitName })}</p>
      {isSuccess && cameras.length === 0 ? (
        <p className="hint">{t("cameras.noCameras")}</p>
      ) : (
        <div className="access">
          <div className="access-head">
            <div className="search">
              <Search size={15} />
              <input className="input" placeholder={t("common.search")} value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
            <span className="access-count num">{t("users.camerasPicked", { count: chosen.size })}</span>
          </div>
          <div className="access-list">
            {shown.map((c) => {
              const elsewhere = c.folder_id && c.folder_id !== folder.id ? folderPath(folders, c.folder_id) : "";
              return (
                <label key={c.id} className={`access-cam${chosen.has(c.id) ? " on" : ""}`}>
                  <input type="checkbox" checked={chosen.has(c.id)} onChange={(e) => toggle(c.id, e.target.checked)} />
                  {recorders.has(c.device_id) && <ChannelTag channel={c.channel} />}
                  <span>{c.name}</span>
                  {elsewhere && <small className="access-elsewhere">{t("folders.inOther", { name: elsewhere })}</small>}
                </label>
              );
            })}
          </div>
        </div>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}

export function DeleteFolder({ folder, onClose }: { folder: Folder; onClose: () => void }) {
  const { t } = useTranslation();
  const refresh = useRefresh();
  const notify = useUi((s) => s.notify);
  const [error, setError] = useState("");
  const remove = useMutation({
    mutationFn: () => api.deleteFolder(folder.id),
    onSuccess: () => {
      refresh();
      notify(t("folders.deleted"));
      onClose();
    },
    onError: (e) => setError(errorText(t, e)),
  });
  return (
    <Confirm
      text={t("folders.deleteConfirm", { name: folder.name })}
      confirmLabel={t("folders.delete")}
      onConfirm={() => remove.mutate()}
      onClose={onClose}
      busy={remove.isPending}
      error={error}
    />
  );
}
