import { useQuery } from "@tanstack/react-query";
import { CalendarDays, Clock, Cpu, Download, Gauge, History, ListOrdered, WifiOff } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { api } from "../api/client";
import type { OrgUnit } from "../api/types";
import { intlLocale } from "../i18n";
import { unitPath } from "../lib/tree";
import { HeatMap, level, Meter, Panel, pctText } from "./ActivityDash";
import { Modal } from "./Modal";
import { ErrorState, ListSkeleton } from "./States";

const PERIODS = [
  { hours: 24, key: "day" },
  { hours: 24 * 7, key: "week" },
  { hours: 24 * 30, key: "month" },
] as const;

const ms = (iso: string) => new Date(iso).getTime();

interface Props {
  cameraId: string;
  hours: number;
  units: OrgUnit[];
  fmtDur: (ms: number) => string;
  fmtTime: (at: number) => string;
  onClose: () => void;
}

/** One camera on the status page: how its connection went over a day, a week or a month. */
export function CameraStatusModal({ cameraId, hours: initialHours, units, fmtDur, fmtTime, onClose }: Props) {
  const { t } = useTranslation();
  const [hours, setHours] = useState(initialHours);
  const q = useQuery({
    queryKey: ["activity-camera", cameraId, hours],
    queryFn: () => api.cameraActivity(cameraId, hours),
    refetchInterval: 60_000,
    placeholderData: (prev) => prev,
  });
  const d = q.data;

  const body = () => {
    if (!d) {
      if (q.isError) return <ErrorState title={t("activity.loadFailed")} onRetry={() => q.refetch()} retrying={q.isFetching} />;
      return <ListSkeleton rows={4} />;
    }
    const start = ms(d.start);
    const end = ms(d.end);
    const created = ms(d.device.created_at);
    const from = Math.max(start, created);
    const span = Math.max(1, end - start);
    const dev = d.device;
    const open = dev.outages.find((o) => !o.end);
    const neverSeen = dev.vendor === "isup" && !dev.last_seen_at;
    const state = dev.online === null || neverSeen ? "unknown" : dev.online ? "online" : "offline";
    const offlineSince = state !== "offline" ? null : open ? ms(open.start) : dev.last_seen_at ? ms(dev.last_seen_at) : null;
    const delta = d.uptime !== null && d.previous_uptime !== null ? (d.uptime - d.previous_uptime) * 100 : null;
    const historyFrom = d.history_from ? ms(d.history_from) : null;
    const outages = dev.outages
      .map((o) => ({ from: Math.max(from, ms(o.start)), to: o.end ? Math.min(end, ms(o.end)) : end, open: !o.end }))
      .filter((o) => o.to > o.from);
    const newestFirst = outages.slice().reverse();
    const dayFmt = (day: string, opts: Intl.DateTimeFormatOptions) =>
      new Date(`${day}T12:00:00Z`).toLocaleDateString(intlLocale(), { timeZone: "UTC", ...opts });
    const axis = [0, 0.25, 0.5, 0.75, 1].map((f) => start + f * span);
    const axisText = (at: number) =>
      new Date(at).toLocaleString(intlLocale(), hours <= 24 ? { timeStyle: "short" } : { day: "numeric", month: "short" });

    const download = () => {
      const head = [t("activity.colFrom"), t("activity.colTo"), t("activity.colDur")];
      const iso = (at: number) => new Date(at).toLocaleString(intlLocale(), { dateStyle: "short", timeStyle: "short" });
      const lines = outages.map((o) => [iso(o.from), o.open ? t("activity.ongoing") : iso(o.to), fmtDur(o.to - o.from)]);
      const csv = [head, ...lines].map((l) => l.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(";")).join("\r\n");
      const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `argus-${d.camera.name.replace(/[^\p{L}\p{N}]+/gu, "-")}-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    };

    const tech = d.tech;
    const facts: [string, string][] = tech
      ? [
          [t("devices.vendor"), t(`devices.vendors.${dev.vendor}`)],
          [t("activity.card.kind"), t(`devices.kind.${dev.kind}`)],
          [t("devices.colModel"), tech.model],
          [t("activity.card.host"), tech.host],
          [t("activity.card.channel"), String(d.camera.channel)],
          [t("activity.card.serial"), tech.serial],
          [t("activity.card.firmware"), tech.firmware],
          [t("activity.card.mac"), tech.mac],
          [t("activity.card.lastSeen"), dev.last_seen_at ? fmtTime(ms(dev.last_seen_at)) : ""],
          [t("activity.card.added"), fmtTime(created)],
        ]
      : [];

    return (
      <div className="cs">
        <div className="cs-top">
          <div className="cs-where">
            <span className={`cs-state ${state}`}>
              <span className={`dot ${state}`} aria-hidden />
              {state === "online"
                ? t("activity.tipOnline")
                : state === "offline"
                  ? offlineSince
                    ? t("activity.tipOffline", { time: fmtTime(offlineSince), dur: fmtDur(Date.now() - offlineSince) })
                    : t("activity.neverSeen")
                  : t("activity.stateUnknown")}
            </span>
            <span className="muted">
              {dev.name} · {unitPath(units, d.camera.org_unit_id)}
            </span>
          </div>
          <div className="segmented" role="group" aria-label={t("activity.period")}>
            {PERIODS.map((p) => (
              <button key={p.key} aria-pressed={hours === p.hours} onClick={() => setHours(p.hours)}>
                {t(`activity.periods.${p.key}`)}
              </button>
            ))}
          </div>
        </div>

        {(d.siblings > 0 || (historyFrom !== null && historyFrom > from)) && (
          <div className="cs-notes">
            {d.siblings > 0 && <p>{t("activity.card.siblings", { n: d.siblings })}</p>}
            {historyFrom !== null && historyFrom > from && (
              <p>{t("activity.card.historyFrom", { date: fmtTime(historyFrom) })}</p>
            )}
          </div>
        )}

        <div className="cs-kpis">
          <Panel icon={<Gauge size={14} aria-hidden />} title={t("activity.uptime")}>
            <div className="kpi">
              <span className={`kpi-value num ${level(d.uptime)}`}>{pctText(d.uptime)}</span>
              {delta !== null && Math.abs(delta) >= 0.05 && (
                <span className={`kpi-delta num ${delta >= 0 ? "up" : "down"}`} title={t("activity.dashVsPrev")}>
                  {delta >= 0 ? "↑" : "↓"}{" "}
                  {t("activity.dashPoints", { n: Math.abs(delta).toLocaleString(intlLocale(), { maximumFractionDigits: 1 }) })}
                  <small>{t("activity.dashVsPrev")}</small>
                </span>
              )}
            </div>
            <Meter value={d.uptime} />
          </Panel>
          <Panel icon={<WifiOff size={14} aria-hidden />} title={t("activity.card.down")}>
            <span className={`kpi-value cs-small num${d.down_seconds > 0 ? " bad" : ""}`}>
              {d.down_seconds > 0 ? fmtDur(d.down_seconds * 1000) : "0"}
            </span>
          </Panel>
          <Panel icon={<ListOrdered size={14} aria-hidden />} title={t("activity.card.count")}>
            <span className="kpi-value cs-small num">{d.outage_count}</span>
            {d.outage_count > 0 && (
              <p className="kpi-caption">
                {t("activity.card.average", { dur: fmtDur((d.down_seconds * 1000) / d.outage_count) })}
              </p>
            )}
          </Panel>
          <Panel icon={<History size={14} aria-hidden />} title={t("activity.card.longest")}>
            <span className="kpi-value cs-small num">{d.longest_seconds > 0 ? fmtDur(d.longest_seconds * 1000) : "—"}</span>
          </Panel>
        </div>

        <Panel icon={<Clock size={14} aria-hidden />} title={t("activity.card.timeline")}>
          <div className="cs-bar" role="img" aria-label={t("activity.card.timeline")}>
            {created > start && <span className="cs-before" style={{ width: `${((created - start) / span) * 100}%` }} />}
            {outages.map((o) => (
              <span
                key={o.from}
                className={`cs-seg${o.open ? " open" : ""}`}
                style={{ left: `${((o.from - start) / span) * 100}%`, width: `max(2px, ${((o.to - o.from) / span) * 100}%)` }}
                title={t("activity.outageTip", {
                  from: fmtTime(o.from),
                  to: o.open ? t("activity.now") : fmtTime(o.to),
                  dur: fmtDur(o.to - o.from),
                })}
              />
            ))}
          </div>
          <div className="cs-axis num">
            {axis.map((at, i) => (
              <span key={i}>{i === axis.length - 1 ? t("activity.now") : axisText(at)}</span>
            ))}
          </div>
        </Panel>

        {hours > 24 && (
          <Panel icon={<CalendarDays size={14} aria-hidden />} title={t("activity.card.days")}>
            <div className="cs-days" style={{ gridTemplateColumns: `repeat(${d.days.length}, minmax(0, 1fr))` }}>
              {d.days.map((x) => (
                <div
                  key={x.day}
                  className="cs-day"
                  title={t("activity.card.dayTip", {
                    day: dayFmt(x.day, { weekday: "short", day: "numeric", month: "short" }),
                    pct: pctText(x.uptime),
                  })}
                >
                  <span className="cs-col">
                    {x.uptime !== null && (
                      <span className={`cs-fill ${level(x.uptime)}`} style={{ height: `${Math.max(2, x.uptime * 100)}%` }} />
                    )}
                  </span>
                  <span className="cs-day-label num">{dayFmt(x.day, { day: "numeric" })}</span>
                </div>
              ))}
            </div>
          </Panel>
        )}

        <Panel icon={<Clock size={14} aria-hidden />} title={t("activity.dashHeat")} note={t("activity.dashHeatNote")}>
          <HeatMap days={d.heat_days} heat={d.heat} />
        </Panel>

        <Panel
          icon={<ListOrdered size={14} aria-hidden />}
          title={t("activity.journal")}
          note={
            outages.length > 0 ? (
              <button className="btn btn-sm btn-ghost" onClick={download}>
                <Download size={14} aria-hidden /> {t("activity.download")}
              </button>
            ) : undefined
          }
        >
          {newestFirst.length === 0 ? (
            <p className="kpi-caption">{t("activity.journalEmpty")}</p>
          ) : (
            <ol className="cs-journal">
              {newestFirst.map((o) => (
                <li key={o.from}>
                  <span className="num">{fmtTime(o.from)}</span>
                  <span className="muted">–</span>
                  <span className="num">{o.open ? <span className="badge warn">{t("activity.ongoing")}</span> : fmtTime(o.to)}</span>
                  <span className="spacer" />
                  <span className="num cs-journal-dur">{fmtDur(o.to - o.from)}</span>
                </li>
              ))}
            </ol>
          )}
        </Panel>

        {tech && (
          <Panel icon={<Cpu size={14} aria-hidden />} title={t("activity.card.about")} note={t("activity.card.adminOnly")}>
            <dl className="cs-facts">
              {facts.map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd className={v ? "" : "muted"}>{v || "—"}</dd>
                </div>
              ))}
            </dl>
          </Panel>
        )}
      </div>
    );
  };

  return (
    <Modal title={d?.camera.name ?? t("activity.card.title")} onClose={onClose} className="cam-status">
      {body()}
    </Modal>
  );
}
