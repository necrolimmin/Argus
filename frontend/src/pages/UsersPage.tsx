import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Search, Trash2, UserRound } from "lucide-react";
import { type FormEvent, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Navigate } from "react-router-dom";

import { api } from "../api/client";
import { keys, useFolders, useUnits } from "../api/queries";
import type { Role, User } from "../api/types";
import { CameraAccess, FolderAccess, useFolderCameras } from "../components/CameraAccess";
import { Confirm, Modal } from "../components/Modal";
import { RowActions } from "../components/RowActions";
import { EmptyState, ErrorState, Skeleton } from "../components/States";
import { UnitSelect } from "../components/UnitSelect";
import { errorText } from "../lib/errors";
import { isAdmin, useAuth, useUi } from "../lib/store";
import { unitPath } from "../lib/tree";

export function UsersPage() {
  const { t } = useTranslation();
  const me = useAuth((s) => s.user);
  const qc = useQueryClient();
  const { data: units = [] } = useUnits();
  const list = useQuery({ queryKey: keys.users, queryFn: api.users, enabled: isAdmin(me) });
  const users = useMemo(() => list.data ?? [], [list.data]);
  const hasData = list.data !== undefined;
  const [query, setQuery] = useState("");
  const [role, setRole] = useState<Role | "all">("all");
  const [editing, setEditing] = useState<User | "new" | null>(null);
  const [deleting, setDeleting] = useState<User | null>(null);

  const remove = useMutation({
    mutationFn: (id: string) => api.deleteUser(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.users });
      setDeleting(null);
    },
  });

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return users.filter(
      (u) => (role === "all" || u.role === role) && (!q || `${u.username} ${u.full_name}`.toLowerCase().includes(q)),
    );
  }, [users, query, role]);
  const filtered = query !== "" || role !== "all";
  const resetFilters = () => {
    setQuery("");
    setRole("all");
  };
  const unitName = (id: string | null) => (id ? (units.find((u) => u.id === id)?.name ?? "") : "");
  const headers = [t("users.username"), t("users.fullName"), t("users.role"), t("users.unit"), t("org.status")];

  if (!isAdmin(me)) return <Navigate to="/cameras" replace />;

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-title">
          <h1>{t("users.title")}</h1>
          <p className="page-lead">{t("users.lead")}</p>
        </div>
        <span className="spacer" />
        <button className="btn btn-primary" onClick={() => setEditing("new")}>
          <Plus size={16} />
          {t("users.add")}
        </button>
      </div>

      {hasData && users.length > 0 && (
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
          <div className="segmented" role="group" aria-label={t("users.role")}>
            {(["all", "admin", "operator", "viewer"] as const).map((r) => (
              <button key={r} aria-pressed={role === r} onClick={() => setRole(r)}>
                {r === "all" ? t("common.all") : t(`users.roles.${r}`)}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="card">
        {list.isPending ? (
          <Skeleton rows={3} columns={[72, 140, 110, 140, 96]} headers={headers} />
        ) : list.isError && !hasData ? (
          <ErrorState
            title={t("users.loadFailed")}
            lastOk={list.dataUpdatedAt}
            onRetry={() => list.refetch()}
            retrying={list.isFetching}
          />
        ) : users.length === 0 ? (
          <EmptyState icon={UserRound} title={t("users.empty")} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={Search}
            title={t("org.noMatches")}
            action={
              <button className="btn btn-sm" onClick={resetFilters}>
                {t("states.resetFilters")}
              </button>
            }
          />
        ) : (
          <div className="table-wrap">
            {list.isError && (
              <ErrorState
                title={t("users.loadFailed")}
                lastOk={list.dataUpdatedAt}
                onRetry={() => list.refetch()}
                retrying={list.isFetching}
              />
            )}
            <table className="table users-table">
              <colgroup>
                <col className="col-login" />
                <col className="col-name" />
                <col className="col-role" />
                <col className="col-unit" />
                <col className="col-status" />
                <col className="col-actions" />
              </colgroup>
              <thead>
                <tr>
                  {headers.map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((u) => (
                  <tr key={u.id} className={u.is_active ? undefined : "inactive"} onClick={() => setEditing(u)}>
                    <td className="num">{u.username}</td>
                    <td title={u.full_name}>{u.full_name}</td>
                    <td>{t(`users.roles.${u.role}`)}</td>
                    <td className="muted" title={u.org_unit_id ? unitPath(units, u.org_unit_id) : undefined}>
                      {u.role === "viewer"
                        ? [
                            t("users.camerasCount", { count: u.camera_ids.length }),
                            u.folder_ids.length ? t("users.foldersPicked", { count: u.folder_ids.length }) : "",
                          ]
                            .filter(Boolean)
                            .join(" · ")
                        : unitName(u.org_unit_id)}
                    </td>
                    <td>
                      <span className={`status${u.is_active ? "" : " off"}`}>
                        {u.is_active ? t("users.active") : t("users.blocked")}
                      </span>
                    </td>
                    <td className="actions">
                      {u.id !== me?.id && (
                        <RowActions
                          actions={[
                            { icon: Trash2, label: t("common.delete"), danger: true, onClick: () => setDeleting(u) },
                          ]}
                        />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="table-foot">
              <span>{t("users.shownOf", { shown: rows.length, count: users.length })}</span>
              {filtered && (
                <button className="btn btn-ghost btn-sm" onClick={resetFilters}>
                  {t("states.resetFilters")}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
      {editing && <UserModal user={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} />}
      {deleting && (
        <Confirm
          text={t("users.deleteConfirm", { name: deleting.username })}
          confirmLabel={t("common.delete")}
          onConfirm={() => remove.mutate(deleting.id)}
          onClose={() => setDeleting(null)}
          busy={remove.isPending}
          error={remove.error ? errorText(t, remove.error) : undefined}
        />
      )}
    </div>
  );
}

function UserModal({ user, onClose }: { user?: User; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const notify = useUi((s) => s.notify);
  const { data: units = [] } = useUnits();
  const [username, setUsername] = useState(user?.username ?? "");
  const [fullName, setFullName] = useState(user?.full_name ?? "");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<Role>(user?.role ?? "operator");
  const [unitId, setUnitId] = useState(user?.org_unit_id ?? "");
  const [active, setActive] = useState(user?.is_active ?? true);
  const [cameraIds, setCameraIds] = useState<string[]>(user?.camera_ids ?? []);
  const [folderIds, setFolderIds] = useState<string[]>(user?.folder_ids ?? []);
  const { data: folders = [] } = useFolders();
  const covered = useFolderCameras(folderIds);
  const [error, setError] = useState("");
  const hint = useMemo(() => t(`users.roleHint.${role}`), [t, role]);

  const save = useMutation({
    mutationFn: () => {
      const org_unit_id = role === "operator" ? unitId || null : null;
      if (user) {
        return api.updateUser(user.id, {
          full_name: fullName,
          role,
          org_unit_id,
          is_active: active,
          camera_ids: role === "viewer" ? cameraIds.filter((id) => !covered.has(id)) : [],
          folder_ids: role === "viewer" ? folderIds : [],
          ...(password ? { password } : {}),
        });
      }
      return api.createUser({
        username: username.trim(),
        full_name: fullName,
        password,
        role,
        org_unit_id,
        camera_ids: role === "viewer" ? cameraIds.filter((id) => !covered.has(id)) : [],
        folder_ids: role === "viewer" ? folderIds : [],
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.users });
      notify(t("users.saved"));
      onClose();
    },
    onError: (e) => setError(errorText(t, e)),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };

  return (
    <Modal
      title={user ? user.username : t("users.add")}
      onClose={onClose}
      wide={role === "viewer"}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button className="btn btn-primary" type="submit" form="user-form" disabled={save.isPending}>
            {t("common.save")}
          </button>
        </>
      }
    >
      <form id="user-form" className="form-grid" onSubmit={submit}>
        <label className="field">
          <span>{t("users.username")}</span>
          <input
            className="input"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            disabled={!!user}
            required
            minLength={3}
            pattern="[A-Za-z0-9_.\-]+"
            autoComplete="off"
          />
        </label>
        <label className="field">
          <span>{t("users.fullName")}</span>
          <input className="input" value={fullName} onChange={(e) => setFullName(e.target.value)} maxLength={200} />
        </label>
        <label className="field wide">
          <span>{t("users.password")}</span>
          <input
            className="input"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required={!user}
            minLength={6}
            autoComplete="new-password"
          />
          {user && <span className="hint">{t("users.passwordKeep")}</span>}
        </label>
        <div className="field wide">
          <span>{t("users.role")}</span>
          <div className="segmented" role="group">
            {(["viewer", "operator", "admin"] as Role[]).map((r) => (
              <button type="button" key={r} aria-pressed={role === r} onClick={() => setRole(r)}>
                {t(`users.roles.${r}`)}
              </button>
            ))}
          </div>
          <span className="hint">{hint}</span>
        </div>
        {role === "operator" && (
          <label className="field wide">
            <span>{t("users.unit")}</span>
            <UnitSelect units={units} value={unitId} onChange={setUnitId} required />
          </label>
        )}
        {role === "viewer" && folders.length > 0 && (
          <div className="field wide">
            <span>
              {t("users.foldersTitle")}{" "}
              {folderIds.length > 0 && <span className="muted num">· {t("users.foldersPicked", { count: folderIds.length })}</span>}
            </span>
            <FolderAccess value={folderIds} onChange={setFolderIds} />
            <span className="hint">{t("users.foldersHint")}</span>
          </div>
        )}
        {role === "viewer" && (
          <div className="field wide">
            <span>{t("users.cameras")}</span>
            <CameraAccess value={cameraIds} onChange={setCameraIds} covered={covered} />
          </div>
        )}
        {user && (
          <label className="check wide">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            <span>{t("users.active")}</span>
          </label>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}
