import { useQuery } from "@tanstack/react-query";
import { Activity as ActivityIcon, Download, Search, WifiOff } from "lucide-react";
import { type MouseEvent, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { api } from "../api/client";
import { useUnits } from "../api/queries";
import type { ActivityDevice } from "../api/types";
import { type Stat, StatFilter } from "../components/StatFilter";
import { EmptyState, ErrorState, Skeleton } from "../components/States";
import { intlLocale } from "../i18n";
import { ancestry, buildTree, flatten, unitPath } from "../lib/tree";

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

const ms = (iso: string) => new Date(iso).getTime();

export function ActivityPage() {
  const { t } = useTranslation();
  const [hours, setHours] = useState<number>(24);
  const [filter, setFilter] = useState<Filter>("all");
  const [unitId, setUnitId] = useState("");
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(JOURNAL_PAGE);
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null);
  const { data: units = [] } = useUnits();
  const unitOptions = useMemo(() => flatten(buildTree(units)), [units]);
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

  // Unit and search narrow everything below them, the figures included.
  const scoped = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter(
      (r) =>
        (!unitId || ancestry(units, r.unitId).includes(unitId)) &&
        (!q || `${r.title} ${r.sub}`.toLowerCase().includes(q)),
    );
  }, [rows, unitId, units, query]);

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

  // Offline first, then the ones that were down longest.
  const listed = [...groups[filter]].sort(
    (a, b) =>
      Number(b.state === "offline") - Number(a.state === "offline") || b.downMs - a.downMs || a.title.localeCompare(b.title),
  );
  const downNow = groups.offline.slice().sort((a, b) => (a.offlineSince ?? 0) - (b.offlineSince ?? 0));

  const journal = useMemo(
    () =>
      groups[filter]
        .flatMap((r) => r.dev.outages.map((o) => ({ row: r, start: ms(o.start), end: o.end ? ms(o.end) : null })))
        .sort((a, b) => b.start - a.start),
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
          <p className="page-lead">{t("activity.lead")}</p>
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
          <StatFilter stats={stats} value={filter} onChange={setFilter} label={t("activity.statsLabel")} />

          <div className="filters">
            <div className="search grow-search">
              <Search size={15} />
              <input className="input" placeholder={t("common.search")} value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
            <select className="select fit narrow" value={unitId} onChange={(e) => setUnitId(e.target.value)}>
              <option value="">{t("devices.allUnits")}</option>
              {unitOptions.map((u) => (
                <option key={u.id} value={u.id}>
                  {" ".repeat(u.depth)}
                  {u.name}
                </option>
              ))}
            </select>
          </div>

          {downNow.length > 0 && (
            <section className="card down-now" aria-labelledby="down-now-title">
              <h2 id="down-now-title">
                <WifiOff size={16} aria-hidden />
                {t("activity.downNow")}
                <span className="num muted">{cameras(downNow)}</span>
              </h2>
              <ul>
                {downNow.map((r) => (
                  <li key={r.dev.id}>
                    <span className="down-name">
                      <strong>{r.title}</strong>
                      <small title={r.sub}>{r.sub}</small>
                    </span>
                    <span className="muted down-unit" title={unitPath(units, r.unitId)}>
                      {unitNames.get(r.unitId)}
                    </span>
                    {r.offlineSince ? (
                      <span className="down-since">
                        {t("activity.downSince", { time: fmtTime(r.offlineSince) })}
                        <span className="num">{fmtDur(Date.now() - r.offlineSince)}</span>
                      </span>
                    ) : (
                      <span className="down-since">{t("activity.neverSeen")}</span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="card timeline" aria-labelledby="timeline-title">
            <div className="section-head">
              <h2 id="timeline-title">{t("activity.timeline")}</h2>
              <span className="hint">{t("activity.timelineHint")}</span>
            </div>
            {listed.length === 0 ? (
              <EmptyState icon={Search} title={t("activity.noMatches")} />
            ) : (
              <div className="tl" onMouseLeave={() => setTip(null)}>
                <div className="tl-row tl-axis" aria-hidden>
                  <span />
                  <div className="tl-ticks">
                    {ticks.map((k) => (
                      <span key={k.at} style={{ left: pct(k.at) }}>
                        {k.label}
                      </span>
                    ))}
                  </div>
                  <span className="tl-uptime-head" title={t("activity.uptimeTitle")}>
                    {t("activity.uptime")}
                  </span>
                </div>
                {listed.map((r) => (
                  <div key={r.dev.id} className={`tl-row ${r.state}`}>
                    <div className="tl-label">
                      <span className={`dot ${r.state}`} aria-hidden />
                      <span className="tl-name">
                        <strong title={r.title}>{r.title}</strong>
                        <small title={r.sub}>
                          {unitNames.get(r.unitId)} · {r.sub}
                        </small>
                      </span>
                    </div>
                    <div className="tl-bar">
                      {ticks.map((k) => (
                        <i key={k.at} className="tl-grid" style={{ left: pct(k.at) }} />
                      ))}
                      {r.knownFrom > start && (
                        <span
                          className="tl-seg unknown"
                          style={{ left: 0, width: width(start, r.knownFrom) }}
                          onMouseMove={(e) => showTip(e, t("activity.notAdded"))}
                        />
                      )}
                      {r.spans.map((s) => (
                        <span
                          key={s.from}
                          className={`tl-seg down${s.open ? " open" : ""}`}
                          style={{ left: pct(s.from), width: width(s.from, s.to) }}
                          onMouseMove={(e) =>
                            showTip(
                              e,
                              t("activity.outageTip", {
                                from: fmtTime(s.from),
                                // The same day is not repeated after the dash.
                                to: s.open
                                  ? t("activity.now")
                                  : new Date(s.from).toDateString() === new Date(s.to).toDateString()
                                    ? new Date(s.to).toLocaleTimeString(intlLocale(), { timeStyle: "short" })
                                    : fmtTime(s.to),
                                dur: fmtDur(s.to - s.from),
                              }),
                            )
                          }
                        />
                      ))}
                    </div>
                    <span className={`tl-uptime num${r.uptime !== null && r.uptime < 0.99 ? " low" : ""}`}>
                      {r.uptime === null ? "—" : `${(Math.floor(r.uptime * 1000) / 10).toLocaleString(intlLocale())}%`}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="card journal" aria-labelledby="journal-title">
            <div className="section-head">
              <h2 id="journal-title">{t("activity.journal")}</h2>
              <span className="num muted">{journal.length}</span>
              <span className="spacer" />
              {journal.length > 0 && (
                <button className="btn btn-sm" onClick={download}>
                  <Download size={14} aria-hidden />
                  {t("activity.download")}
                </button>
              )}
            </div>
            {journal.length === 0 ? (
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
