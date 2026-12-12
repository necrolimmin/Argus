import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Building2, CalendarClock, FileSpreadsheet, ImageOff, Plus, Search, UserPlus, UserRound } from "lucide-react";
import { type FormEvent, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { api } from "../api/client";
import { keys, useUnits } from "../api/queries";
import { LEVELS, type Employee, type OrgLevel, type ScheduleInput } from "../api/types";
import { EmployeeDayModal } from "../components/Attendance";
import { EmployeeModal } from "../components/EmployeeModal";
import { MenuButton } from "../components/MenuButton";
import { Confirm, Modal } from "../components/Modal";
import { Thumb } from "../components/NoImage";
import { ScheduleFields, scheduleError, scheduleText, WEEKDAYS } from "../components/ScheduleFields";
import { StatFilter } from "../components/StatFilter";
import { EmptyState, ErrorState, Skeleton } from "../components/States";
import { UnitPicker } from "../components/UnitPicker";
import { errorText } from "../lib/errors";
import { isAdmin, useAuth, useUi } from "../lib/store";
import { type TreeNode, unitPath } from "../lib/tree";
import { EmployeeImportModal } from "./org/EmployeeImportModal";

const PAGE = 50;

type UnitDialog =
  | { kind: "create"; parentId: string | null; level: OrgLevel }
  | { kind: "rename"; unit: TreeNode }
  | { kind: "delete"; unit: TreeNode };

function initials(name: string) {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
}

/** How many people match, without loading them: one row is enough for the total. */
function useEmployeeCount(unitId: string | null, query: string, active: boolean | undefined) {
  return (
    useQuery({
      queryKey: [...keys.employees, "count", unitId, query, active],
      queryFn: () => api.employees({ org_unit_id: unitId, q: query, active, limit: 1 }),
      placeholderData: keepPreviousData,
      select: (r) => r.total,
    }).data ?? 0
  );
}

export function OrgPage() {
  const { t } = useTranslation();
  const admin = isAdmin(useAuth((s) => s.user));
  const { data: units = [], isSuccess: unitsLoaded, isPending: unitsLoading } = useUnits();
  const [unitId, setUnitId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<UnitDialog | null>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState<boolean | undefined>(undefined);
  const [limit, setLimit] = useState(PAGE);
  const [editing, setEditing] = useState<Employee | "new" | null>(null);
  const [importing, setImporting] = useState(false);
  const [moves, setMoves] = useState<Employee | null>(null);
  const [bulkSchedule, setBulkSchedule] = useState(false);

  const unitNames = useMemo(() => new Map(units.map((u) => [u.id, u.name])), [units]);

  const employees = useQuery({
    queryKey: [...keys.employees, unitId, query, active, limit],
    queryFn: () => api.employees({ org_unit_id: unitId, q: query, active, limit }),
    placeholderData: keepPreviousData,
  });
  // The figures at the top: the same unit and search, by status.
  const counts = {
    all: useEmployeeCount(unitId, query, undefined),
    active: useEmployeeCount(unitId, query, true),
    inactive: useEmployeeCount(unitId, query, false),
  };
  const items = employees.data?.items ?? [];
  const total = employees.data?.total ?? 0;
  const hasData = employees.data !== undefined;
  const filtered = query !== "" || active !== undefined;
  const resetFilters = () => {
    setQuery("");
    setActive(undefined);
    setLimit(PAGE);
  };
  const headers = [
    t("employee.fullName"),
    t("employee.personnelNumber"),
    t("employee.position"),
    t("employee.unit"),
    t("org.status"),
  ];

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-title">
          <h1>{t("nav.org")}</h1>
          <p className="page-lead">{t("org.lead")}</p>
        </div>
        <span className="spacer" />
        {admin && units.length > 0 && (
          <MenuButton
            label={
              <>
                <Plus size={16} />
                {t("org.addEmployee")}
              </>
            }
            items={[
              { icon: UserPlus, label: t("org.addOne"), hint: t("org.addOneHint"), onClick: () => setEditing("new") },
              {
                icon: FileSpreadsheet,
                label: t("org.addExcel"),
                hint: t("org.addExcelHint"),
                onClick: () => setImporting(true),
              },
            ]}
          />
        )}
      </div>

      <StatFilter
        label={t("org.status")}
        value={active === undefined ? "all" : active ? "active" : "inactive"}
        onChange={(k) => {
          setActive(k === "all" ? undefined : k === "active");
          setLimit(PAGE);
        }}
        stats={[
          { key: "all", label: t("nav.orgShort"), count: counts.all },
          { key: "active", label: t("common.active"), count: counts.active, dot: "online" },
          { key: "inactive", label: t("common.inactive"), count: counts.inactive, dot: "unknown" },
        ]}
      />

      <div className="filters">
        <UnitPicker
          variant="popover"
          units={units}
          loading={unitsLoading}
          selectedId={unitId}
          onSelect={(id) => {
            setUnitId(id);
            setLimit(PAGE);
          }}
          count="employee_count"
          allLabel={t("org.allEmployees")}
          onAddChild={
            admin
              ? (p) => setDialog({ kind: "create", parentId: p.id, level: LEVELS[LEVELS.indexOf(p.level) + 1] })
              : undefined
          }
          onRename={admin ? (u) => setDialog({ kind: "rename", unit: u }) : undefined}
          onDelete={admin ? (u) => setDialog({ kind: "delete", unit: u }) : undefined}
          footer={
            <>
              {unitsLoaded && units.length === 0 && <p className="state-text">{t("org.emptyStructure")}</p>}
              {admin && (
                <button
                  className="btn btn-sm"
                  onClick={() => setDialog({ kind: "create", parentId: null, level: "company" })}
                >
                  <Building2 size={14} />
                  {t("org.addCompany")}
                </button>
              )}
            </>
          }
        />
        <div className="search grow-search">
          <Search size={15} />
          <input
            className="input"
            placeholder={t("common.search")}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setLimit(PAGE);
            }}
          />
        </div>
        {admin && total > 0 && (
          <button className="btn btn-sm" onClick={() => setBulkSchedule(true)} title={t("schedule.bulkHint")}>
            <CalendarClock size={14} aria-hidden />
            {t("schedule.bulk")}
          </button>
        )}
      </div>

      <div className="card">
        {employees.isPending ? (
          <Skeleton rows={6} columns={[180, 64, 140, 110, 72]} headers={headers} />
        ) : employees.isError && !hasData ? (
          <ErrorState
            title={t("org.loadFailed")}
            lastOk={employees.dataUpdatedAt}
            onRetry={() => employees.refetch()}
            retrying={employees.isFetching}
          />
        ) : items.length === 0 ? (
          filtered ? (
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
            <EmptyState
              icon={UserRound}
              title={t("org.emptyEmployees")}
              action={
                admin &&
                units.length > 0 && (
                  <button className="btn btn-primary btn-sm" onClick={() => setEditing("new")}>
                    <Plus size={14} />
                    {t("org.addEmployee")}
                  </button>
                )
              }
            />
          )
        ) : (
          <div className="table-wrap">
            {employees.isError && (
              <ErrorState
                title={t("org.loadFailed")}
                lastOk={employees.dataUpdatedAt}
                onRetry={() => employees.refetch()}
                retrying={employees.isFetching}
              />
            )}
            <table className="table staff-table">
              <colgroup>
                <col className="col-person" />
                <col className="col-number" />
                <col className="col-position" />
                <col className="col-unit" />
                <col className="col-schedule" />
                <col className="col-photos" />
                <col className="col-status" />
                <col className="col-moves" />
              </colgroup>
              <thead>
                <tr>
                  <th>{t("employee.fullName")}</th>
                  <th className="num-r">{t("employee.personnelNumber")}</th>
                  <th>{t("employee.position")}</th>
                  <th>{t("employee.unit")}</th>
                  <th>{t("schedule.column")}</th>
                  <th>{t("org.photosCol")}</th>
                  <th>{t("org.status")}</th>
                  <th aria-label={t("attendance.movements")} />
                </tr>
              </thead>
              <tbody>
                {items.map((e) => (
                  <tr
                    key={e.id}
                    className={`${e.is_active ? "" : "inactive"}${admin ? "" : " readonly"}`}
                    onClick={() => admin && setEditing(e)}
                  >
                    <td>
                      <span className="person" title={e.full_name}>
                        {e.photos[0] ? (
                          <Thumb className="avatar" src={e.photos[0].url} compact />
                        ) : (
                          <span className="avatar">{initials(e.full_name)}</span>
                        )}
                        <span className="person-name">{e.full_name}</span>
                      </span>
                    </td>
                    <td className="num num-r">{e.personnel_number}</td>
                    <td title={e.position}>{e.position}</td>
                    <td className="muted" title={unitPath(units, e.org_unit_id)}>
                      {unitNames.get(e.org_unit_id)}
                    </td>
                    <td className={`num${e.work_start ? "" : " muted"}`} title={scheduleText(t, e)}>
                      {scheduleText(t, e) || "—"}
                    </td>
                    <td>
                      {/* Without a photo the person cannot be recognised: say so in the row. */}
                      {e.photos.length ? (
                        <span className="num muted">{e.photos.length}</span>
                      ) : (
                        <span className="badge warn no-photo" title={t("org.noPhotoHint")}>
                          <ImageOff size={12} aria-hidden />
                          {t("org.noPhoto")}
                        </span>
                      )}
                    </td>
                    <td>
                      <span className={`status${e.is_active ? "" : " off"}`}>
                        {e.is_active ? t("common.active") : t("common.inactive")}
                      </span>
                    </td>
                    <td className="cell-moves">
                      <button
                        className="icon-btn"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setMoves(e);
                        }}
                        aria-label={`${t("attendance.movements")}: ${e.full_name}`}
                        title={t("attendance.movements")}
                      >
                        <CalendarClock size={16} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="table-foot">
              <span>{t("org.shownOf", { shown: items.length, count: total })}</span>
              {items.length < total && (
                <button className="btn btn-ghost btn-sm" onClick={() => setLimit((l) => l + PAGE)}>
                  {t("common.loadMore")}
                </button>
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

      {dialog && (
        <UnitDialogView
          dialog={dialog}
          onClose={() => setDialog(null)}
          onCreated={setUnitId}
          onDeleted={(id) => id === unitId && setUnitId(null)}
        />
      )}
      {importing && <EmployeeImportModal onClose={() => setImporting(false)} />}
      {moves && <EmployeeDayModal employee={moves} onClose={() => setMoves(null)} />}
      {bulkSchedule && (
        <ScheduleBulkModal
          count={total}
          filter={{ org_unit_id: unitId, q: query, active }}
          onClose={() => setBulkSchedule(false)}
        />
      )}
      {editing && (
        <EmployeeModal
          employee={editing === "new" ? undefined : editing}
          defaultUnitId={unitId}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

interface UnitDialogProps {
  dialog: UnitDialog;
  onClose: () => void;
  onCreated: (id: string) => void;
  onDeleted: (id: string) => void;
}

function UnitDialogView({ dialog, onClose, onCreated, onDeleted }: UnitDialogProps) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const notify = useUi((s) => s.notify);
  const [name, setName] = useState(dialog.kind === "rename" ? dialog.unit.name : "");

  const mutation = useMutation({
    mutationFn: async () => {
      if (dialog.kind === "create") return api.createUnit(name.trim(), dialog.parentId);
      if (dialog.kind === "rename") return api.renameUnit(dialog.unit.id, name.trim());
      await api.deleteUnit(dialog.unit.id);
    },
    onSuccess: async (unit) => {
      await qc.invalidateQueries({ queryKey: keys.units });
      // Selecting the new unit expands the tree down to it, so it is visible
      // even when its parent was collapsed.
      if (dialog.kind === "create" && unit) onCreated(unit.id);
      if (dialog.kind === "delete") {
        onDeleted(dialog.unit.id);
        notify(t("org.deleted"));
      }
      onClose();
    },
  });
  const error = mutation.error ? errorText(t, mutation.error) : "";

  if (dialog.kind === "delete") {
    return (
      <Confirm
        text={t("org.deleteConfirm", { name: dialog.unit.name })}
        confirmLabel={t("common.delete")}
        onConfirm={() => mutation.mutate()}
        onClose={onClose}
        busy={mutation.isPending}
        error={error}
      />
    );
  }

  const title = dialog.kind === "create" ? t(`addChild.${dialog.level}`) : t("org.rename");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    mutation.mutate();
  };

  return (
    <Modal
      title={title}
      onClose={onClose}
      narrow
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button
            className="btn btn-primary"
            type="submit"
            form="unit-form"
            disabled={mutation.isPending || !name.trim()}
          >
            {t("common.save")}
          </button>
        </>
      }
    >
      <form id="unit-form" className="form-grid" onSubmit={submit}>
        <label className="field wide">
          <span>{t("org.newName")}</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} />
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

interface BulkProps {
  count: number;
  filter: { org_unit_id: string | null; q: string; active: boolean | undefined };
  onClose: () => void;
}

/** One schedule for everyone in the list as it is filtered now. */
function ScheduleBulkModal({ count, filter, onClose }: BulkProps) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const notify = useUi((s) => s.notify);
  const [value, setValue] = useState<ScheduleInput>({ work_start: "09:00", work_end: "18:00", work_days: WEEKDAYS });
  const save = useMutation({
    mutationFn: () => api.setSchedule({ ...value, ...filter }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: keys.employees });
      qc.invalidateQueries({ queryKey: ["attendance"] });
      notify(t("schedule.bulkDone", { n: r.updated }));
      onClose();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!scheduleError(value)) save.mutate();
  };

  return (
    <Modal
      title={t("schedule.bulkTitle")}
      onClose={onClose}
      narrow
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button className="btn btn-primary" type="submit" form="schedule-form" disabled={save.isPending || !!scheduleError(value)}>
            {t("schedule.bulkApply", { n: count })}
          </button>
        </>
      }
    >
      <form id="schedule-form" className="schedule-bulk" onSubmit={submit}>
        <p className="notice">{t("schedule.bulkScope", { n: count })}</p>
        <ScheduleFields value={value} onChange={setValue} />
        {save.error && (
          <p className="form-error" role="alert">
            {errorText(t, save.error)}
          </p>
        )}
      </form>
    </Modal>
  );
}
