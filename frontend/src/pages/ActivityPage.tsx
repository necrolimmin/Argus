import { useQuery } from "@tanstack/react-query";
import {
  Activity as ActivityIcon,
  Building2,
  ChevronRight,
  Download,
  FolderClosed,
  FolderOpen,
  Search,
  WifiOff,
} from "lucide-react";
import { type CSSProperties, type MouseEvent, type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { api } from "../api/client";
import { useFolders, useUnits } from "../api/queries";
import type { ActivityDevice, OrgUnit } from "../api/types";
import { type Stat, StatFilter } from "../components/StatFilter";
import { EmptyState, ErrorState, Skeleton } from "../components/States";
import { intlLocale } from "../i18n";
import { type FolderNode, folderTree } from "../lib/folders";
import { unitPath } from "../lib/tree";

const PERIODS = [
  { hours: 24, key: "day" },
  { hours: 24 * 7, key: "week" },
  { hours: 24 * 30, key: "month" },
] as const;
type Filter = "all" | "online" | "offline" | "dropped";
const JOURNAL_PAGE = 100;

interface Span {
  from: number;
  to: number;
  open: boolean;
}

interface Row {
  dev: ActivityDevice;
  title: string;
  sub: string;
  unitId: string;
  state: "online" | "offline" | "unknown";
  /** Outages clipped to the period. */
  spans: Span[];
  /** Where the period starts for this device: it may have been added later. */
  knownFrom: number;
  downMs: number;
  uptime: number | null;
  offlineSince: number | null;
}

/** One camera on the timeline: it shares its device's outages. */
interface CamEntry {
  cam: ActivityDevice["cameras"][number];
  row: Row;
}

const ms = (iso: string) => new Date(iso).getTime();
// Groups the user opened or closed by hand; the rest follow whether anything in them was down.
const OPEN_KEY = "argus.activityOpen";
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true });

function loadChoices(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(OPEN_KEY) ?? "{}") as Record<string, boolean>;
  } catch {
    return {};
  }
}

const DOWN_SHOWN = 4;

/** Joins overlapping outages of several devices into stretches when something was down. */
function merge(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const sp of [...spans].sort((a, b) => a.from - b.from)) {
    const last = out[out.length - 1];
    if (last && sp.from <= last.to) {
      last.to = Math.max(last.to, sp.to);
      last.open = last.open || sp.open;
    } else out.push({ ...sp });
  }
  return out;
}

export function ActivityPage() {
  const { t } = useTranslation();
  const [hours, setHours] = useState<number>(24);
  const [filter, setFilter] = useState<Filter>("all");
  const [tab, setTab] = useState<"timeline" | "journal">("timeline");
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(JOURNAL_PAGE);
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null);
  const { data: units = [] } = useUnits();
  const { data: folders = [] } = useFolders();
  const [choices, setChoices] = useState(loadChoices);
  const setOpen = (key: string, open: boolean) =>
    setChoices((prev) => {
      const next = { ...prev, [key]: open };
      localStorage.setItem(OPEN_KEY, JSON.stringify(next));
      return next;
    });
  const unitNames = useMemo(() => new Map(units.map((u) => [u.id, u.name])), [units]);
  const data = useQuery({
    queryKey: ["activity", hours],
    queryFn: () => api.activity(hours),
    refetchInterval: 60_000,
  });

  const fmtDur = (span: number) => {
    const m = Math.round(span / 60_000);
    if (m < 1) return t("activity.lessMinute");
    const d = Math.floor(m / 1440);
    const h = Math.floor((m % 1440) / 60);
    const mm = m % 60;
    return [
      d && t("activity.durDays", { n: d }),
      h && t("activity.durHours", { n: h }),
      !d && mm && t("activity.durMinutes", { n: mm }),
    ]
      .filter(Boolean)
      .join(" ");
  };
  const fmtTime = (at: number) => {
    const day = new Date(at).toDateString() === new Date().toDateString();
    return new Date(at).toLocaleString(intlLocale(), day ? { timeStyle: "short" } : { dateStyle: "short", timeStyle: "short" });
  };

  const start = data.data ? ms(data.data.start) : 0;
  const end = data.data ? ms(data.data.end) : 0;

  const rows = useMemo<Row[]>(() => {
    if (!data.data) return [];
    return data.data.devices.map((dev) => {
      const single = dev.cameras.length === 1;
      const knownFrom = Math.max(start, ms(dev.created_at));
      const spans = dev.outages.map((o) => ({
        from: Math.max(knownFrom, ms(o.start)),
        to: o.end ? Math.min(end, ms(o.end)) : end,
        open: !o.end,
      }));
      const downMs = spans.reduce((sum, s) => sum + Math.max(0, s.to - s.from), 0);
      const known = end - knownFrom;
      const open = dev.outages.find((o) => !o.end);
      const neverSeen = dev.vendor === "isup" && !dev.last_seen_at;
      const state = dev.online === null || neverSeen ? "unknown" : dev.online ? "online" : "offline";
      return {
        dev,
        title: single ? dev.cameras[0].name : dev.name,
        sub: single ? dev.name : dev.cameras.map((c) => c.name).join(", "),
        unitId: dev.cameras[0]?.org_unit_id ?? dev.org_unit_id,
        state,
        spans,
        knownFrom,
        downMs,
        uptime: known > 0 ? Math.max(0, 1 - downMs / known) : null,
        offlineSince:
          state !== "offline" ? null : open ? ms(open.start) : dev.last_seen_at ? ms(dev.last_seen_at) : null,
      };
    });
  }, [data.data, start, end]);

  // The search narrows everything below it, the figures included.
  const scoped = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((r) => !q || `${r.title} ${r.sub}`.toLowerCase().includes(q));
  }, [rows, query]);

  const cameras = (list: Row[]) => list.reduce((n, r) => n + r.dev.cameras.length, 0);
  const groups: Record<Filter, Row[]> = {
    all: scoped,
    online: scoped.filter((r) => r.state === "online"),
    offline: scoped.filter((r) => r.state === "offline"),
    dropped: scoped.filter((r) => r.spans.length > 0),
  };
  const stats: Stat<Filter>[] = [
    { key: "all", label: t("activity.statCameras"), count: cameras(groups.all) },
    { key: "online", label: t("activity.statOnline"), count: cameras(groups.online), dot: "online" },
    { key: "offline", label: t("activity.statOffline"), count: cameras(groups.offline), dot: "offline", attention: true },
    { key: "dropped", label: t("activity.statDropped"), count: cameras(groups.dropped), title: t("activity.statDroppedHint") },
  ];

  // The timeline lists cameras, filed as on the Cameras page: unit, its
  // folders, the cameras in no folder, then the units below.
  const q = query.trim().toLowerCase();
  const entries = useMemo<CamEntry[]>(
    () =>
      groups[filter].flatMap((row) =>
        row.dev.cameras
          .filter((cam) => !q || `${cam.name} ${row.dev.name}`.toLowerCase().includes(q))
          .map((cam) => ({ cam, row })),
      ),
    [scoped, filter, q],
  );

  const tree = useMemo(() => {
    const folderIds = new Set(folders.map((f) => f.id));
    const inFolder = new Map<string, CamEntry[]>();
    const loose = new Map<string, CamEntry[]>();
    for (const e of entries) {
      const f = e.cam.folder_id;
      if (f && folderIds.has(f)) inFolder.set(f, [...(inFolder.get(f) ?? []), e]);
      else loose.set(e.cam.org_unit_id, [...(loose.get(e.cam.org_unit_id) ?? []), e]);
    }
    // Offline first, then the ones that were down longest.
    const order = (a: CamEntry, b: CamEntry) =>
      Number(b.row.state === "offline") - Number(a.row.state === "offline") ||
      b.row.downMs - a.row.downMs ||
      a.cam.name.localeCompare(b.cam.name, undefined, { numeric: true });
    inFolder.forEach((l) => l.sort(order));
    loose.forEach((l) => l.sort(order));
    const byUnit = new Map<string, typeof folders>();
    for (const f of folders) byUnit.set(f.org_unit_id, [...(byUnit.get(f.org_unit_id) ?? []), f]);
    const roots = new Map<string, FolderNode[]>();
    byUnit.forEach((list, id) => roots.set(id, folderTree(list)));
    const known = new Set(units.map((u) => u.id));
    const children = new Map<string, OrgUnit[]>();
    const topUnits: OrgUnit[] = [];
    for (const u of units) {
      if (u.parent_id && known.has(u.parent_id)) children.set(u.parent_id, [...(children.get(u.parent_id) ?? []), u]);
      else topUnits.push(u);
    }
    children.forEach((l) => l.sort(byName));
    topUnits.sort(byName);
    // Every camera of a folder or unit with everything below it.
    const deep = new Map<string, CamEntry[]>();
    const folderDeep = (n: FolderNode): CamEntry[] => {
      const all = [...(inFolder.get(n.id) ?? []), ...n.children.flatMap(folderDeep)];
      deep.set(`f:${n.id}`, all);
      return all;
    };
    const unitDeep = (u: OrgUnit): CamEntry[] => {
      const all = [
        ...(roots.get(u.id) ?? []).flatMap(folderDeep),
        ...(loose.get(u.id) ?? []),
        ...(children.get(u.id) ?? []).flatMap(unitDeep),
      ];
      deep.set(`u:${u.id}`, all);
      return all;
    };
    topUnits.forEach(unitDeep);
    return { inFolder, loose, roots, children, topUnits, deep };
  }, [entries, folders, units]);
  const downNow = groups.offline.slice().sort((a, b) => (a.offlineSince ?? 0) - (b.offlineSince ?? 0));

  const journal = useMemo(
    () =>
      groups[filter]
        .flatMap((r) => r.dev.outages.map((o) => ({ row: r, start: ms(o.start), end: o.end ? ms(o.end) : null })))
        .sort((a, b) => b.start - a.start),
    [scoped, filter],
  );

  const ticks = useMemo(() => {
    if (!end) return [];
    const out: { at: number; label: string }[] = [];
    const d = new Date(start);
    if (hours <= 24) {
      d.setMinutes(0, 0, 0);
      d.setHours(Math.ceil(d.getHours() / 3) * 3);
      for (; d.getTime() <= end; d.setHours(d.getHours() + 3))
        if (d.getTime() >= start) out.push({ at: d.getTime(), label: d.toLocaleTimeString(intlLocale(), { hour: "2-digit", minute: "2-digit" }) });
    } else {
      const step = hours <= 24 * 7 ? 1 : 5;
      d.setHours(0, 0, 0, 0);
      d.setDate(d.getDate() + 1);
      for (; d.getTime() <= end; d.setDate(d.getDate() + step))
        out.push({
          at: d.getTime(),
          label: d.toLocaleDateString(intlLocale(), step === 1 ? { weekday: "short", day: "2-digit", month: "2-digit" } : { day: "2-digit", month: "2-digit" }),
        });
    }
    return out;
  }, [start, end, hours]);

  const pct = (at: number) => `${((at - start) / Math.max(1, end - start)) * 100}%`;
  const width = (from: number, to: number) => `${(Math.max(0, to - from) / Math.max(1, end - start)) * 100}%`;
  const showTip = (e: MouseEvent, text: string) => setTip({ x: e.clientX, y: e.clientY, text });
  const spanTip = (sp: Span, key: "outageTip" | "groupTip") =>
    t(`activity.${key}`, {
      from: fmtTime(sp.from),
      // The same day is not repeated after the dash.
      to: sp.open
        ? t("activity.now")
        : new Date(sp.from).toDateString() === new Date(sp.to).toDateString()
          ? new Date(sp.to).toLocaleTimeString(intlLocale(), { timeStyle: "short" })
          : fmtTime(sp.to),
      dur: fmtDur(sp.to - sp.from),
    });

  const bar = (spans: Span[], knownFrom: number, partial: boolean) => (
    <div className="tl-bar">
      {ticks.map((k) => (
        <i key={k.at} className="tl-grid" style={{ left: pct(k.at) }} />
      ))}
      {knownFrom > start && (
        <span
          className="tl-seg unknown"
          style={{ left: 0, width: width(start, knownFrom) }}
          onMouseMove={(e) => showTip(e, t("activity.notAdded"))}
        />
      )}
      {spans.map((sp) => (
        <span
          key={sp.from}
          className={`tl-seg down${sp.open ? " open" : ""}${partial ? " partial" : ""}`}
          style={{ left: pct(sp.from), width: width(sp.from, sp.to) }}
          onMouseMove={(e) => showTip(e, spanTip(sp, partial ? "groupTip" : "outageTip"))}
        />
      ))}
    </div>
  );

  const indent = (depth: number) => ({ "--depth": depth }) as CSSProperties;
  const searching = q !== "";

  const uptimeClass = (u: number | null) => (u === null || u >= 0.9995 ? " full" : u < 0.99 ? " low" : "");

  const cameraRow = (e: CamEntry, depth: number) => (
    <div key={e.cam.id} className={`tl-row tl-cam ${e.row.state}`}>
      <div className="tl-label" style={indent(depth)}>
        <span className={`dot ${e.row.state}`} aria-hidden />
        {/* The recorder's name is in the tooltip: one line per camera. */}
        <strong className="tl-cam-name" title={e.cam.name === e.row.dev.name ? e.cam.name : `${e.cam.name} · ${e.row.dev.name}`}>
          {e.cam.name}
        </strong>
      </div>
      {bar(e.row.spans, e.row.knownFrom, false)}
      <span className={`tl-uptime num${uptimeClass(e.row.uptime)}`}>
        {e.row.uptime === null ? "—" : `${(Math.floor(e.row.uptime * 1000) / 10).toLocaleString(intlLocale())}%`}
      </span>
    </div>
  );

  const groupRows = (key: string, icon: ReactNode, name: string, depth: number, body: () => ReactNode) => {
    const all = tree.deep.get(key) ?? [];
    if (all.length === 0) return null;
    // When anything in the group was down, from every device in it once.
    const devices = new Map(all.map((e) => [e.row.dev.id, e.row]));
    const spans = merge([...devices.values()].flatMap((r) => r.spans));
    const knownFrom = Math.min(...[...devices.values()].map((r) => r.knownFrom));
    const on = all.filter((e) => e.row.state === "online").length;
    const off = all.filter((e) => e.row.state === "offline").length;
    // Open by itself only where something was down; a choice by hand wins.
    const open = searching || (choices[key] ?? (spans.length > 0 || off > 0));
    const toggleOpen = () => setOpen(key, !open);
    return (
      <div key={key} className="tl-group" role="group" aria-label={name}>
        <div className={`tl-row tl-head${off ? " has-offline" : ""}`}>
          <div className="tl-label" style={indent(depth)}>
            <button
              type="button"
              className="tree-toggle"
              aria-expanded={open}
              onClick={toggleOpen}
              aria-label={open ? t("folders.collapse") : t("folders.expand")}
              title={open ? t("folders.collapse") : t("folders.expand")}
              disabled={searching}
            >
              <ChevronRight size={14} aria-hidden />
            </button>
            {icon}
            <strong className="tl-group-name" title={name} onClick={() => !searching && toggleOpen()}>
              {name}
            </strong>
          </div>
          {bar(spans, knownFrom, true)}
          <span className={`tl-uptime num${off ? " low" : ""}`} title={t("activity.groupCount", { on, all: all.length })}>
            {on}/{all.length}
          </span>
        </div>
        {open && body()}
      </div>
    );
  };

  const folderRows = (n: FolderNode, depth: number): ReactNode => {
    const key = `f:${n.id}`;
    const Icon = searching || choices[key] !== false ? FolderOpen : FolderClosed;
    return groupRows(key, <Icon size={15} className="tree-icon folder" aria-hidden />, n.name, depth, () => (
      <>
        {n.children.map((c) => folderRows(c, depth + 1))}
        {(tree.inFolder.get(n.id) ?? []).map((e) => cameraRow(e, depth + 1))}
      </>
    ));
  };

  const unitRows = (u: OrgUnit, depth: number): ReactNode =>
    groupRows(`u:${u.id}`, <Building2 size={14} className="tree-icon" aria-hidden />, u.name, depth, () => (
      <>
        {(tree.roots.get(u.id) ?? []).map((n) => folderRows(n, depth + 1))}
        {(tree.loose.get(u.id) ?? []).map((e) => cameraRow(e, depth + 1))}
        {(tree.children.get(u.id) ?? []).map((c) => unitRows(c, depth + 1))}
      </>
    ));

  const download = () => {
    const head = [t("activity.colCamera"), t("activity.colDevice"), t("activity.colUnit"), t("activity.colFrom"), t("activity.colTo"), t("activity.colDur")];
    const iso = (at: number) => new Date(at).toLocaleString(intlLocale(), { dateStyle: "short", timeStyle: "short" });
    const lines = journal.map((j) => [
      j.row.dev.cameras.map((c) => c.name).join(", "),
      j.row.dev.name,
      unitPath(units, j.row.unitId),
      iso(j.start),
      j.end ? iso(j.end) : t("activity.ongoing"),
      fmtDur((j.end ?? Date.now()) - j.start),
    ]);
    const csv = [head, ...lines].map((l) => l.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(";")).join("\r\n");
    const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `argus-outages-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="page activity-page" onScroll={() => setTip(null)}>
      <div className="page-head">
        <div className="page-title">
          <h1>{t("activity.title")}</h1>
          <p className="page-lead" title={t("activity.lead")}>
            {t("activity.leadShort")}
          </p>
        </div>
        <span className="spacer" />
        <div className="segmented" role="group" aria-label={t("activity.period")}>
          {PERIODS.map((p) => (
            <button
              key={p.key}
              aria-pressed={hours === p.hours}
              onClick={() => {
                setHours(p.hours);
                setShown(JOURNAL_PAGE);
                setTip(null);
              }}
            >
              {t(`activity.periods.${p.key}`)}
            </button>
          ))}
        </div>
      </div>

      {data.isPending ? (
        <div className="card">
          <Skeleton rows={6} columns={[160, 420, 60]} />
        </div>
      ) : data.isError && !data.data ? (
        <div className="card">
          <ErrorState title={t("activity.loadFailed")} onRetry={() => data.refetch()} retrying={data.isFetching} />
        </div>
      ) : rows.length === 0 ? (
        <div className="card">
          <EmptyState icon={ActivityIcon} title={t("activity.empty")} />
        </div>
      ) : (
        <>
          <StatFilter stats={stats} value={filter} onChange={setFilter} label={t("activity.statsLabel")} compact />

          {/* What is down right now, in one line; nothing when all is well. */}
          {downNow.length > 0 && (
            <div className="down-alert" role="status">
              <WifiOff size={16} aria-hidden />
              <strong>{t("activity.downAlert")}</strong>
              <span className="down-alert-list">
                {downNow.slice(0, DOWN_SHOWN).map((r, i) => (
                  <span key={r.dev.id} title={`${r.sub} · ${unitPath(units, r.unitId)}`}>
                    {i > 0 && " · "}
                    {r.title}
                    <span className="num">
                      {" — "}
                      {r.offlineSince ? fmtDur(Date.now() - r.offlineSince) : t("activity.neverSeen")}
                    </span>
                  </span>
                ))}
                {downNow.length > DOWN_SHOWN && <span className="muted"> · {t("activity.moreDown", { n: downNow.length - DOWN_SHOWN })}</span>}
              </span>
              <span className="spacer" />
              <button
                className="btn btn-sm"
                onClick={() => {
                  setFilter("offline");
                  setTab("timeline");
                }}
              >
                {t("activity.showOnTimeline")}
              </button>
            </div>
          )}

          <section className="card activity-card">
            <div className="activity-tabs">
              <div className="tabs" role="tablist" aria-label={t("activity.title")}>
                <button role="tab" aria-selected={tab === "timeline"} onClick={() => setTab("timeline")}>
                  {t("activity.timeline")}
                </button>
                <button role="tab" aria-selected={tab === "journal"} onClick={() => setTab("journal")}>
                  {t("activity.journal")}
                  <span className="tab-count num">{journal.length}</span>
                </button>
              </div>
              <span className="spacer" />
              <div className="search">
                <Search size={15} />
                <input className="input" placeholder={t("common.search")} value={query} onChange={(e) => setQuery(e.target.value)} />
              </div>
              {tab === "journal" && journal.length > 0 && (
                <button className="btn btn-sm" onClick={download}>
                  <Download size={14} aria-hidden />
                  {t("activity.download")}
                </button>
              )}
            </div>

            {tab === "timeline" ? (
              entries.length === 0 ? (
                <EmptyState icon={Search} title={t("activity.noMatches")} />
              ) : (
                <>
                  <div className="tl-legend" aria-hidden>
                    <span>
                      <i className="lg-online" /> {t("activity.legendOnline")}
                    </span>
                    <span>
                      <i className="lg-down" /> {t("activity.legendDown")}
                    </span>
                    <span>
                      <i className="lg-open" /> {t("activity.legendOngoing")}
                    </span>
                    <span>
                      <i className="lg-unknown" /> {t("activity.legendNotAdded")}
                    </span>
                  </div>
                  <div className="tl" onMouseLeave={() => setTip(null)}>
                    <div className="tl-row tl-axis" aria-hidden>
                      <span />
                      <div className="tl-ticks">
                        {ticks.map((k) => (
                          <span key={k.at} style={{ left: pct(k.at) }}>
                            {k.label}
                          </span>
                        ))}
                        <span className="tl-now">{t("activity.now")}</span>
                      </div>
                      <span className="tl-uptime-head" title={t("activity.uptimeTitle")}>
                        {t("activity.uptime")}
                      </span>
                    </div>
                    {tree.topUnits.map((u) => unitRows(u, 0))}
                  </div>
                </>
              )
            ) : journal.length === 0 ? (
              <p className="hint journal-empty">{t("activity.journalEmpty")}</p>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>{t("activity.colCamera")}</th>
                      <th>{t("activity.colUnit")}</th>
                      <th>{t("activity.colFrom")}</th>
                      <th>{t("activity.colTo")}</th>
                      <th>{t("activity.colDur")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {journal.slice(0, shown).map((j) => (
                      <tr key={`${j.row.dev.id}-${j.start}`}>
                        <td>
                          <strong>{j.row.title}</strong>
                          {j.row.sub && <small className="journal-sub">{j.row.sub}</small>}
                        </td>
                        <td className="muted" title={unitPath(units, j.row.unitId)}>
                          {unitNames.get(j.row.unitId)}
                        </td>
                        <td className="num">{fmtTime(j.start)}</td>
                        <td className="num">{j.end ? fmtTime(j.end) : <span className="badge warn">{t("activity.ongoing")}</span>}</td>
                        <td className="num">{fmtDur((j.end ?? Date.now()) - j.start)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {journal.length > shown && (
                  <div className="table-foot">
                    <button className="btn btn-sm" onClick={() => setShown((n) => n + JOURNAL_PAGE)}>
                      {t("activity.showMore")}
                    </button>
                  </div>
                )}
              </div>
            )}
          </section>
        </>
      )}

      {tip && (
        <div className="tl-tip" role="tooltip" style={{ left: tip.x, top: tip.y }}>
          {tip.text}
        </div>
      )}
    </div>
  );
}
