import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Download, Search, TriangleAlert, UserRound } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { api } from "../api/client";
import { useUnits } from "../api/queries";
import type { AttEmployee, AttSummary } from "../api/types";
import { ArrivedValue, EmployeeDayModal, LeftValue } from "../components/Attendance";
import { Thumb } from "../components/NoImage";
import { StatFilter } from "../components/StatFilter";
import { EmptyState, ErrorState, Skeleton } from "../components/States";
import { addDays, daysBetween, fmtClock, fmtDay, fmtSpan, localDay } from "../lib/attendance";
import { buildTree, flatten } from "../lib/tree";

type Filter = "all" | "onsite" | "late" | "early" | "outnow";

interface Line {
  employee: AttEmployee;
  day: AttSummary;
}

const OUTS_SHOWN = 3;

function initials(name: string) {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
}

export function AttendancePage() {
  const { t } = useTranslation();
  const [from, setFrom] = useState(localDay());
  const [to, setTo] = useState(localDay());
  const [unitId, setUnitId] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [open, setOpen] = useState<{ employee: AttEmployee; day?: string } | null>(null);
  const { data: units = [] } = useUnits();
  const unitOptions = useMemo(() => flatten(buildTree(units)), [units]);

  const data = useQuery({
    queryKey: ["attendance", from, to, unitId, query.trim()],
    queryFn: () => api.attendance({ date_from: from, date_to: to, org_unit_id: unitId || null, q: query.trim() }),
    placeholderData: keepPreviousData,
    // Today keeps changing: people come and go.
    refetchInterval: 60_000,
  });
  const today = data.data?.today ?? localDay();
  const single = from === to;
  const length = daysBetween(from, to);
  const hasToday = from <= today && today <= to;

  const lines = useMemo<Line[]>(() => {
    if (!data.data) return [];
    // Newest day first, people by name within a day.
    const rows = [...data.data.rows].sort(
      (a, b) => b.day.date.localeCompare(a.day.date) || a.employee.full_name.localeCompare(b.employee.full_name),
    );
    return rows;
  }, [data.data]);

  const groups: Record<Filter, Line[]> = {
    all: lines,
    onsite: lines.filter((l) => l.day.on_site),
    late: lines.filter((l) => l.day.late_ms > 0),
    early: lines.filter((l) => l.day.early_ms > 0),
    outnow: lines.filter((l) => l.day.out_since),
  };
  // A time out as "13:02–13:48 · 46 min"; one still going on ends in "…".
  const outText = (a: { start: string; end: string | null }) =>
    `${fmtClock(a.start)}–${a.end ? fmtClock(a.end) : "…"} · ${fmtSpan(t, (a.end ? Date.parse(a.end) : Date.now()) - Date.parse(a.start))}`;
  const planText = (l: Line) =>
    l.day.plan_start && l.day.plan_end
      ? `${fmtClock(l.day.plan_start)}–${fmtClock(l.day.plan_end)}`
      : l.employee.work_start
        ? t("attendance.dayOff")
        : "";
  const shown = groups[filter];

  const setRange = (a: string, b: string) => {
    setFrom(a);
    setTo(b);
  };
  const shift = (dir: number) => {
    const n = (length + 1) * dir;
    setRange(addDays(from, n), addDays(to, n));
  };

  const download = () => {
    const head = [
      t("attendance.colDate"),
      t("attendance.colEmployee"),
      t("employee.personnelNumber"),
      t("employee.position"),
      t("employee.unit"),
      t("attendance.colSchedule"),
      t("attendance.colArrived"),
      t("attendance.csvLate"),
      t("attendance.colLeft"),
      t("attendance.csvEarly"),
      t("attendance.colOut"),
      t("attendance.csvOutTotal"),
    ];
    const csvLines = shown.map((l) => {
      const { employee: e, day: d } = l;
      return [
        d.date,
        e.full_name,
        e.personnel_number ?? "",
        e.position,
        e.org_unit,
        planText(l),
        d.arrived ? fmtClock(d.arrived.at) : d.first_seen ? `${fmtClock(d.first_seen)} (${t("attendance.firstSeen")})` : "",
        d.late_ms ? fmtSpan(t, d.late_ms) : "",
        d.on_site
          ? t("attendance.onSite")
          : d.out_since
            ? t("attendance.outNowAt", { at: fmtClock(d.out_since) })
            : d.left
              ? fmtClock(d.left.at)
              : d.last_seen
                ? `${fmtClock(d.last_seen)} (${t("attendance.lastSeen")})`
                : "",
        d.early_ms ? fmtSpan(t, d.early_ms) : "",
        d.aways.map(outText).join("; "),
        d.away_count ? fmtSpan(t, d.away_ms) : "",
      ];
    });
    const csv = [head, ...csvLines].map((l) => l.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(";")).join("\r\n");
    const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = single ? `argus-attendance-${from}.csv` : `argus-attendance-${from}_${to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const stats = [
    { key: "all" as const, label: t("attendance.statAll"), count: groups.all.length },
    ...(hasToday
      ? [
          {
            key: "onsite" as const,
            label: t("attendance.statOnSite"),
            count: groups.onsite.length,
            dot: "online" as const,
            title: t("attendance.statOnSiteHint"),
          },
        ]
      : []),
    { key: "late" as const, label: t("attendance.statLate"), count: groups.late.length, attention: true },
    { key: "early" as const, label: t("attendance.statEarly"), count: groups.early.length, attention: true },
    ...(hasToday
      ? [{ key: "outnow" as const, label: t("attendance.statOutNow"), count: groups.outnow.length, title: t("attendance.statOutNowHint") }]
      : []),
  ];

  return (
    <div className="page attendance-page">
      <div className="page-head">
        <div className="page-title">
          <h1>{t("attendance.title")}</h1>
          <p className="page-lead">{t("attendance.lead")}</p>
        </div>
        <span className="spacer" />
        <div className="att-range">
          <button className="icon-btn" onClick={() => shift(-1)} aria-label={t("attendance.prev")} title={t("attendance.prev")}>
            <ChevronLeft size={16} />
          </button>
          <input
            className="input"
            type="date"
            value={from}
            max={to}
            aria-label={t("attendance.from")}
            onChange={(e) => {
              const v = e.target.value;
              if (!v) return;
              // A period of at most a month, as the server allows.
              setRange(v, daysBetween(v, to) > 30 || v > to ? v : to);
            }}
          />
          <span aria-hidden>–</span>
          <input
            className="input"
            type="date"
            value={to}
            min={from}
            max={addDays(from, 30)}
            aria-label={t("attendance.to")}
            onChange={(e) => e.target.value && setTo(e.target.value)}
          />
          <button
            className="icon-btn"
            onClick={() => shift(1)}
            disabled={to >= today}
            aria-label={t("attendance.next")}
            title={t("attendance.next")}
          >
            <ChevronRight size={16} />
          </button>
        </div>
        <div className="segmented" role="group" aria-label={t("attendance.period")}>
          <button aria-pressed={single && from === today} onClick={() => setRange(today, today)}>
            {t("attendance.presets.today")}
          </button>
          <button aria-pressed={single && from === addDays(today, -1)} onClick={() => setRange(addDays(today, -1), addDays(today, -1))}>
            {t("attendance.presets.yesterday")}
          </button>
          <button aria-pressed={length === 6 && to === today} onClick={() => setRange(addDays(today, -6), today)}>
            {t("attendance.presets.week")}
          </button>
        </div>
      </div>

      {data.data && data.data.door_cameras === 0 && <p className="notice att-notice">{t("attendance.noDoors")}</p>}

      <StatFilter stats={stats} value={filter} onChange={setFilter} label={t("attendance.statsLabel")} />

      <div className="filters">
        <div className="search grow-search">
          <Search size={15} />
          <input className="input" placeholder={t("common.search")} value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <select className="select fit narrow" value={unitId} onChange={(e) => setUnitId(e.target.value)} aria-label={t("employee.unit")}>
          <option value="">{t("org.allEmployees")}</option>
          {unitOptions.map((u) => (
            <option key={u.id} value={u.id}>
              {"  ".repeat(u.depth)}
              {u.name}
            </option>
          ))}
        </select>
        <span className="spacer" />
        {shown.length > 0 && (
          <button className="btn btn-sm" onClick={download}>
            <Download size={14} aria-hidden />
            {t("attendance.download")}
          </button>
        )}
      </div>

      <div className="card">
        {data.isPending ? (
          <Skeleton rows={6} columns={[200, 80, 80, 80, 90, 160]} />
        ) : data.isError && !data.data ? (
          <ErrorState title={t("attendance.loadFailed")} onRetry={() => data.refetch()} retrying={data.isFetching} />
        ) : lines.length === 0 ? (
          <EmptyState icon={query ? Search : UserRound} title={query ? t("attendance.noMatches") : t("attendance.empty")} />
        ) : shown.length === 0 ? (
          <EmptyState icon={UserRound} title={t("attendance.noMatches")} />
        ) : (
          <div className="table-wrap">
            <table className="table att-table">
              <thead>
                <tr>
                  <th>{t("attendance.colEmployee")}</th>
                  {!single && <th>{t("attendance.colDate")}</th>}
                  <th>{t("attendance.colSchedule")}</th>
                  <th>{t("attendance.colArrived")}</th>
                  <th>{t("attendance.colLeft")}</th>
                  <th>{t("attendance.colOut")}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((l) => {
                  const { employee: e, day: d } = l;
                  const plan = planText(l);
                  return (
                    <tr key={`${e.id}-${d.date}`} onClick={() => setOpen({ employee: e, day: d.date })} title={t("attendance.openDay")}>
                      <td>
                        <span className="person">
                          {e.photo_url ? (
                            <Thumb className="avatar" src={e.photo_url} compact />
                          ) : (
                            <span className="avatar">{initials(e.full_name)}</span>
                          )}
                          <span className="att-person">
                            <span className="person-name" title={e.full_name}>
                              {e.full_name}
                            </span>
                            <small className="muted" title={[e.position, e.org_unit].filter(Boolean).join(" · ")}>
                              {e.position || e.org_unit}
                            </small>
                          </span>
                        </span>
                      </td>
                      {!single && <td className="num">{fmtDay(d.date)}</td>}
                      <td className={`num${d.plan_start ? "" : " muted"}`}>{plan || "—"}</td>
                      <td>
                        <ArrivedValue day={d} />
                      </td>
                      <td>
                        <LeftValue day={d} today={today} />
                      </td>
                      <td>
                        {d.aways.length === 0 ? (
                          <span className="muted">—</span>
                        ) : (
                          <ul className="att-outs">
                            {d.aways.slice(0, OUTS_SHOWN).map((a) => (
                              <li key={a.start} className={`num${a.end ? "" : " open"}`}>
                                {outText(a)}
                              </li>
                            ))}
                            {d.aways.length > OUTS_SHOWN && (
                              <li className="muted">{t("attendance.moreOuts", { n: d.aways.length - OUTS_SHOWN })}</li>
                            )}
                            {d.aways.length > 1 && (
                              <li className="att-outs-total num">{t("attendance.outTotal", { dur: fmtSpan(t, d.away_ms) })}</li>
                            )}
                          </ul>
                        )}
                        {d.missed > 0 && (
                          <span
                            className="att-warn"
                            role="img"
                            title={t("attendance.missedHint", { n: d.missed })}
                            aria-label={t("attendance.missedHint", { n: d.missed })}
                          >
                            <TriangleAlert size={13} aria-hidden />
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {open && <EmployeeDayModal employee={open.employee} day={open.day} onClose={() => setOpen(null)} />}
    </div>
  );
}
