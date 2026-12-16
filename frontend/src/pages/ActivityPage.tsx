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
import { ActivityDash, type DashData, level, Meter, pctText, Stopwatch } from "../components/ActivityDash";
import { CameraStatusModal } from "../components/CameraStatusModal";
import { FloatTip } from "../components/FloatTip";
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
// Groups the user opened by hand; the rest stay closed. A new key, so groups
// that used to open by themselves start closed again.
const OPEN_KEY = "argus.activityOpen.v2";
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true });

function loadChoices(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(OPEN_KEY) ?? "{}") as Record<string, boolean>;
  } catch {
    return {};
  }
}

const DOWN_SHOWN = 4;

/** The average share connected of some cameras, those with nothing known left out. */
function average(list: CamEntry[]): number | null {
  const known = list.map((e) => e.row.uptime).filter((u): u is number => u !== null);
  return known.length ? known.reduce((a, u) => a + u, 0) / known.length : null;
}

export function ActivityPage() {
  const { t } = useTranslation();
  const [hours, setHours] = useState<number>(24);
  const [filter, setFilter] = useState<Filter>("all");
  const [tab, setTab] = useState<"timeline" | "journal">("timeline");
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(JOURNAL_PAGE);
  const [tip, setTip] = useState<{ x: number; y: number; node: ReactNode } | null>(null);
  // The camera whose card is open.
  const [card, setCard] = useState<string | null>(null);
  const { data: units = [] } = useUnits();
  const { data: folders = [] } = useFolders();
  const [choices, setChoices] = useState(loadChoices);
  const [passing, setPassing] = useState<{ mode: string; open: Record<string, boolean> }>({ mode: "", open: {} });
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

  const showTip = (e: MouseEvent, node: ReactNode) => setTip({ x: e.clientX, y: e.clientY, node });
  const indent = (depth: number) => ({ "--depth": depth }) as CSSProperties;
  const searching = q !== "";
  const outageText = (o: { start: string; end: string | null }) => {
    const a0 = ms(o.start);
    const b0 = o.end ? ms(o.end) : Date.now();
    const sameDay = new Date(a0).toDateString() === new Date(b0).toDateString();
    return t("activity.tipLast", {
      from: fmtTime(a0),
      to: !o.end
        ? t("activity.now")
        : sameDay
          ? new Date(b0).toLocaleTimeString(intlLocale(), { timeStyle: "short" })
          : fmtTime(b0),
      dur: fmtDur(b0 - a0),
    });
  };

  // A little more on hover: where it is, how it is now, how the period went, the last outage.
  const camTip = (e: CamEntry, avg: number | null) => {
    const r = e.row;
    const last = r.dev.outages[r.dev.outages.length - 1];
    return (
      <>
        <strong>{e.cam.name}</strong>
        <span className="muted">
          {e.cam.name !== r.dev.name ? `${r.dev.name} · ` : ""}
          {unitPath(units, e.cam.org_unit_id)}
        </span>
        <span className={`tip-state ${r.state}`}>
          {r.state === "online"
            ? t("activity.tipOnline")
            : r.state === "offline"
              ? r.offlineSince
                ? t("activity.tipOffline", { time: fmtTime(r.offlineSince), dur: fmtDur(Date.now() - r.offlineSince) })
                : t("activity.neverSeen")
              : t("activity.dashUnknown")}
        </span>
        <span>
          {t("activity.tipUptime", { pct: pctText(r.uptime) })} · {t("activity.tipDown", { dur: fmtDur(r.downMs) })} ·{" "}
          {t("activity.tipCount", { n: r.dev.outages.length })}
        </span>
        {avg !== null && <span className="muted">{t("activity.tipAvg", { pct: pctText(avg) })}</span>}
        <span className="muted">{last ? outageText(last) : t("activity.tipNoOutages")}</span>
        <span className="tip-hint">{t("activity.card.open")}</span>
      </>
    );
  };

  const openCard = (id: string) => {
    setTip(null);
    setCard(id);
  };

  const cameraRow = (e: CamEntry, depth: number, avg: number | null) => (
    <div
      key={e.cam.id}
      className={`cam-row ${e.row.state}`}
      style={indent(depth)}
      role="button"
      tabIndex={0}
      aria-haspopup="dialog"
      onClick={() => openCard(e.cam.id)}
      onKeyDown={(ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          openCard(e.cam.id);
        }
      }}
      onMouseMove={(ev) => showTip(ev, camTip(e, avg))}
      onMouseLeave={() => setTip(null)}
    >
      <div className="cam-row-head">
        <span className={`dot ${e.row.state}`} aria-hidden />
        <strong className="cam-row-name">{e.cam.name}</strong>
        <span className={`cam-row-pct num ${level(e.row.uptime)}`}>{pctText(e.row.uptime)}</span>
        <span className="spacer" />
        <span title={t("activity.downTitle")}>
          <Stopwatch ms={e.row.downMs} />
        </span>
      </div>
      <Meter value={e.row.uptime} avg={avg} />
    </div>
  );

  // Without a search or a state filter every group, the top one too, stays
  // closed until opened by hand, and that is remembered. With one, everything it
  // found starts open; groups still open and close, but only until the filter
  // or the search changes.
  const expandAll = searching || filter !== "all";
  const mode = `${filter}|${q}`;
  const isOpen = (key: string) =>
    expandAll ? ((passing.mode === mode ? passing.open[key] : undefined) ?? true) : (choices[key] ?? false);
  const toggle = (key: string) => {
    const open = !isOpen(key);
    if (!expandAll) setOpen(key, open);
    else setPassing((prev) => ({ mode, open: { ...(prev.mode === mode ? prev.open : {}), [key]: open } }));
  };

  const groupRows = (
    key: string,
    icon: (open: boolean) => ReactNode,
    name: string,
    depth: number,
    body: (avg: number | null) => ReactNode,
  ) => {
    const all = tree.deep.get(key) ?? [];
    if (all.length === 0) return null;
    const on = all.filter((e) => e.row.state === "online").length;
    const avg = average(all);
    const open = isOpen(key);
    const toggleOpen = () => toggle(key);
    return (
      <div key={key} className={`grp${open ? " open" : ""}`} role="group" aria-label={name} style={indent(depth)}>
        <div className="grp-head">
          <button
            type="button"
            className="tree-toggle"
            aria-expanded={open}
            onClick={toggleOpen}
            aria-label={open ? t("folders.collapse") : t("folders.expand")}
            title={open ? t("folders.collapse") : t("folders.expand")}
          >
            <ChevronRight size={14} aria-hidden />
          </button>
          {icon(open)}
          <strong className="grp-name" title={name} onClick={toggleOpen}>
            {name}
          </strong>
          <span className="grp-count num" title={t("activity.groupCount", { on, all: all.length })}>
            {on}
            <small> / {all.length}</small>
          </span>
          <span className="spacer" />
          <span className={`cam-row-pct num ${level(avg)}`}>{pctText(avg)}</span>
        </div>
        <Meter value={avg} thin />
        {open && <div className="grp-body">{body(avg)}</div>}
      </div>
    );
  };

  // The cameras of one group, split by how they are doing: fine first, then
  // dropped during the period, offline, not known. Each part opens on its own.
  const stateRows = (parent: string, list: CamEntry[], avg: number | null): ReactNode => {
    if (list.length === 0) return null;
    const parts: { key: string; dot: string; label: string; cams: CamEntry[] }[] = [
      { key: "online", dot: "online", label: t("activity.statOnline"), cams: [] },
      { key: "dropped", dot: "dropped", label: t("activity.statDropped"), cams: [] },
      { key: "offline", dot: "offline", label: t("activity.statOffline"), cams: [] },
      { key: "unknown", dot: "", label: t("activity.stateUnknown"), cams: [] },
    ];
    for (const e of list) {
      const r = e.row;
      const i = r.state === "offline" ? 2 : r.spans.length > 0 ? 1 : r.state === "online" ? 0 : 3;
      parts[i].cams.push(e);
    }
    return parts
      .filter((p) => p.cams.length > 0)
      .map((p) => {
        const key = `${parent}:${p.key}`;
        const open = isOpen(key);
        return (
          <div key={key} className={`st-grp ${p.key}${open ? " open" : ""}`}>
            <button
              type="button"
              className="st-head"
              aria-expanded={open}
              onClick={() => toggle(key)}
              title={open ? t("folders.collapse") : t("folders.expand")}
            >
              <ChevronRight size={14} className="st-chevron" aria-hidden />
              <span className={`dot ${p.dot}`} aria-hidden />
              <span className="st-name">{p.label}</span>
              <span className="st-count num">{p.cams.length}</span>
            </button>
            {open && <div className="st-body">{p.cams.map((e) => cameraRow(e, 0, avg))}</div>}
          </div>
        );
      });
  };

  const folderRows = (n: FolderNode, depth: number): ReactNode => {
    const key = `f:${n.id}`;
    const icon = (open: boolean) => {
      const Icon = open ? FolderOpen : FolderClosed;
      return <Icon size={15} className="tree-icon folder" aria-hidden />;
    };
    return groupRows(key, icon, n.name, depth, (avg) => (
      <>
        {n.children.map((c) => folderRows(c, depth + 1))}
        {stateRows(key, tree.inFolder.get(n.id) ?? [], avg)}
      </>
    ));
  };

  const unitRows = (u: OrgUnit, depth: number): ReactNode =>
    groupRows(`u:${u.id}`, () => <Building2 size={14} className="tree-icon" aria-hidden />, u.name, depth, (avg) => (
      <>
        {(tree.roots.get(u.id) ?? []).map((n) => folderRows(n, depth + 1))}
        {stateRows(`u:${u.id}`, tree.loose.get(u.id) ?? [], avg)}
        {(tree.children.get(u.id) ?? []).map((c) => unitRows(c, depth + 1))}
      </>
    ));

  // The summary on the right follows the search, not the state filter: it is the whole picture.
  const dash = useMemo<DashData>(() => {
    const cams = scoped.flatMap((r) => r.dev.cameras.map(() => r));
    let known = 0;
    let down = 0;
    for (const r of cams) {
      known += end - r.knownFrom;
      down += r.downMs;
    }
    const camEntries = scoped.flatMap((r) => r.dev.cameras.map((cam) => ({ cam, row: r })));
    // The units worth comparing: the ones under a single company, or the companies.
    const top = tree.topUnits.length === 1 ? (tree.children.get(tree.topUnits[0].id) ?? []) : tree.topUnits;
    const ranked = (top.length ? top : tree.topUnits)
      .map((u) => {
        const deepIds = new Set<string>();
        const walk = (x: OrgUnit) => {
          deepIds.add(x.id);
          (tree.children.get(x.id) ?? []).forEach(walk);
        };
        walk(u);
        const list = camEntries.filter((e) => deepIds.has(e.cam.org_unit_id));
        return { id: u.id, name: u.name, uptime: average(list), count: list.length };
      })
      .filter((u) => u.count > 0)
      .sort((a, b) => (a.uptime ?? 1) - (b.uptime ?? 1))
      .slice(0, 6);
    return {
      uptime: known > 0 ? Math.max(0, 1 - down / known) : null,
      previous: searching ? null : (data.data?.previous_uptime ?? null),
      period: PERIODS.find((p) => p.hours === hours)?.key ?? "day",
      on: cameras(scoped.filter((r) => r.state === "online")),
      off: cameras(scoped.filter((r) => r.state === "offline")),
      unknown: cameras(scoped.filter((r) => r.state === "unknown")),
      units: ranked,
      heatDays: data.data?.heat_days ?? [],
      heat: data.data?.heat ?? [],
      longest: downNow.slice(0, 5).map((r) => ({ id: r.dev.id, name: r.title, sub: r.sub, since: r.offlineSince })),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scoped, tree, units, data.data, hours, searching, end]);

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

          <div className="activity-layout">
          <div className="activity-main">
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
                      <i className="lg-on" /> {t("activity.legendOnline")}
                    </span>
                    <span>
                      <i className="lg-off" /> {t("activity.legendDown")}
                    </span>
                    <span>
                      <i className="lg-avg" /> {t("activity.legendAvg")}
                    </span>
                    <span className="spacer" />
                    <span>{t("activity.downTitle")}</span>
                  </div>
                  <div className="cam-list" onMouseLeave={() => setTip(null)}>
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
          {/* What is down right now, in one line, under the list: the good news comes first. */}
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
          </div>
          <ActivityDash data={dash} fmtDur={fmtDur} />
          </div>
        </>
      )}

      {card && (
        <CameraStatusModal
          cameraId={card}
          hours={hours}
          units={units}
          fmtDur={fmtDur}
          fmtTime={fmtTime}
          onClose={() => setCard(null)}
        />
      )}

      {tip && (
        <FloatTip x={tip.x} y={tip.y} className="cam-tip">
          {tip.node}
        </FloatTip>
      )}
    </div>
  );
}
