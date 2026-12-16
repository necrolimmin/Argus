import { Building2, Clock, Gauge, PieChart, WifiOff } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { intlLocale } from "../i18n";

export type Level = "good" | "warn" | "bad" | "none";

/** 99% and up is fine, 90% and up is worth a look, below that is a problem. */
export function level(u: number | null): Level {
  if (u === null) return "none";
  return u >= 0.99 ? "good" : u >= 0.9 ? "warn" : "bad";
}

export function pctText(u: number | null): string {
  if (u === null) return "—";
  // Rounded down, so 99.96% does not read as a clean 100%.
  return `${(Math.floor(u * 1000) / 10).toLocaleString(intlLocale())}%`;
}

/** Hours big and minutes small, as a stopwatch reads: 2:15. */
export function Stopwatch({ ms }: { ms: number }) {
  const m = Math.round(ms / 60_000);
  return (
    <span className={`stopwatch num${m === 0 ? " zero" : ""}`}>
      {Math.floor(m / 60)}
      <small>:{String(m % 60).padStart(2, "0")}</small>
    </span>
  );
}

/** Connected time as a solid fill over a hatched track; the dashed mark is the group's average. */
export function Meter({ value, avg, thin = false }: { value: number | null; avg?: number | null; thin?: boolean }) {
  return (
    <span className={`meter${thin ? " thin" : ""}${value === null ? " empty" : ""}`} aria-hidden>
      {value !== null && <span className={`meter-fill ${level(value)}`} style={{ width: `${value * 100}%` }} />}
      {avg !== null && avg !== undefined && <span className="meter-avg" style={{ left: `${avg * 100}%` }} />}
    </span>
  );
}

export function Panel({ icon, title, note, children, className = "" }: { icon: ReactNode; title: string; note?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`dash-panel ${className}`}>
      <header className="dash-head">
        {icon}
        <h3>{title}</h3>
        {note && <span className="dash-note">{note}</span>}
      </header>
      {children}
    </section>
  );
}

/** A pie of the cameras by their state now, each slice hatched its own way. */
function StatePie({ parts }: { parts: { key: string; value: number }[] }) {
  const total = parts.reduce((n, p) => n + p.value, 0);
  let angle = -Math.PI / 2;
  const r = 46;
  const slices = parts
    .filter((p) => p.value > 0)
    .map((p) => {
      const a0 = angle;
      const a1 = angle + (p.value / total) * Math.PI * 2;
      angle = a1;
      if (p.value === total) return { key: p.key, d: "" };
      const large = a1 - a0 > Math.PI ? 1 : 0;
      const pt = (a: number) => `${50 + r * Math.cos(a)} ${50 + r * Math.sin(a)}`;
      return { key: p.key, d: `M50 50 L${pt(a0)} A${r} ${r} 0 ${large} 1 ${pt(a1)} Z` };
    });
  return (
    <svg className="state-pie" viewBox="0 0 100 100" aria-hidden>
      <defs>
        <pattern id="hatch-online" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="4" className="hatch online" />
        </pattern>
        <pattern id="hatch-offline" width="3" height="3" patternUnits="userSpaceOnUse">
          <line x1="0" y1="0" x2="3" y2="0" className="hatch offline" />
        </pattern>
        <pattern id="hatch-unknown" width="3" height="3" patternUnits="userSpaceOnUse">
          <line x1="0" y1="0" x2="0" y2="3" className="hatch unknown" />
        </pattern>
      </defs>
      {total === 0 && <circle cx="50" cy="50" r={r} className="pie-empty" />}
      {slices.map((s) =>
        s.d ? (
          <path key={s.key} d={s.d} fill={`url(#hatch-${s.key})`} className={`pie-slice ${s.key}`} />
        ) : (
          <circle key={s.key} cx="50" cy="50" r={r} fill={`url(#hatch-${s.key})`} className={`pie-slice ${s.key}`} />
        ),
      )}
    </svg>
  );
}

const DOTS = 20;

function Dots({ value }: { value: number | null }) {
  const on = value === null ? 0 : Math.round(value * DOTS);
  return (
    <span className={`dots ${level(value)}`} aria-hidden>
      {Array.from({ length: DOTS }, (_, i) => (
        <i key={i} className={i < on ? "on" : ""} />
      ))}
    </span>
  );
}

function heatLevel(v: number | null): string {
  if (v === null) return "future";
  if (v === 0) return "l0";
  return v < 0.05 ? "l1" : v < 0.2 ? "l2" : v < 0.5 ? "l3" : "l4";
}

/** Seven days by 24 hours: the redder, the more camera time without connection. */
export function HeatMap({ days, heat }: { days: string[]; heat: (number | null)[][] }) {
  const { t } = useTranslation();
  const weekday = (day: string) => t(`schedule.d${new Date(`${day}T12:00:00Z`).getUTCDay() || 7}`);
  return (
    <>
      <div className="heat" role="img" aria-label={t("activity.dashHeat")}>
        {heat.map((row, d) => (
          <div key={days[d]} className="heat-row">
            <span className="heat-day">{weekday(days[d])}</span>
            {row.map((v, h) => (
              <i
                key={h}
                className={heatLevel(v)}
                title={
                  v === null
                    ? undefined
                    : t("activity.heatCell", {
                        day: new Date(`${days[d]}T12:00:00Z`).toLocaleDateString(intlLocale(), {
                          timeZone: "UTC",
                          weekday: "short",
                          day: "numeric",
                          month: "short",
                        }),
                        hour: String(h).padStart(2, "0"),
                        pct: pctText(v),
                      })
                }
              />
            ))}
          </div>
        ))}
        <div className="heat-row heat-axis">
          <span />
          {[0, 6, 12, 18].map((h) => (
            <b key={h} style={{ gridColumn: `${h + 2} / span 6` }}>
              {String(h).padStart(2, "0")}
            </b>
          ))}
        </div>
      </div>
      <div className="heat-legend">
        {t("activity.heatLess")}
        {["l0", "l1", "l2", "l3", "l4"].map((l) => (
          <i key={l} className={l} />
        ))}
        {t("activity.heatMore")}
      </div>
    </>
  );
}

export interface DashData {
  uptime: number | null;
  /** Null when there is nothing fair to compare with, such as while searching. */
  previous: number | null;
  period: "day" | "week" | "month";
  on: number;
  off: number;
  unknown: number;
  units: { id: string; name: string; uptime: number | null; count: number }[];
  heatDays: string[];
  heat: (number | null)[][];
  longest: { id: string; name: string; sub: string; since: number | null }[];
}

export function ActivityDash({ data, fmtDur }: { data: DashData; fmtDur: (ms: number) => string }) {
  const { t } = useTranslation();
  const all = data.on + data.off + data.unknown;
  const delta = data.uptime !== null && data.previous !== null ? (data.uptime - data.previous) * 100 : null;
  return (
    <aside className="activity-dash" aria-label={t("activity.dashLabel")}>
      <Panel icon={<Gauge size={14} aria-hidden />} title={t(`activity.periodsFor.${data.period}`)} className="dash-kpi">
        <div className="kpi">
          <span className={`kpi-value num ${level(data.uptime)}`}>{pctText(data.uptime)}</span>
          {delta !== null && Math.abs(delta) >= 0.05 && (
            <span className={`kpi-delta num ${delta >= 0 ? "up" : "down"}`} title={t("activity.dashVsPrev")}>
              {delta >= 0 ? "↑" : "↓"} {t("activity.dashPoints", { n: Math.abs(delta).toLocaleString(intlLocale(), { maximumFractionDigits: 1 }) })}
              <small>{t("activity.dashVsPrev")}</small>
            </span>
          )}
        </div>
        <p className="kpi-caption">{t("activity.dashUptimeCaption", { on: data.on, all })}</p>
        <Meter value={data.uptime} />
      </Panel>

      <Panel icon={<PieChart size={14} aria-hidden />} title={t("activity.dashNow")} className="dash-now">
        <div className="now-body">
          <div className="now-figures">
            <span className={`kpi-value num${data.off ? " bad" : ""}`}>{data.off}</span>
            <p className="kpi-caption">{t("activity.dashOfflineNow")}</p>
            <ul className="pie-legend">
              <li>
                <i className="online" /> {t("activity.legendOnline")} <span className="num">{data.on}</span>
              </li>
              <li>
                <i className="offline" /> {t("activity.legendDown")} <span className="num">{data.off}</span>
              </li>
              {data.unknown > 0 && (
                <li>
                  <i className="unknown" /> {t("activity.dashUnknown")} <span className="num">{data.unknown}</span>
                </li>
              )}
            </ul>
          </div>
          <StatePie
            parts={[
              { key: "online", value: data.on },
              { key: "offline", value: data.off },
              { key: "unknown", value: data.unknown },
            ]}
          />
        </div>
      </Panel>

      {data.units.length > 1 && (
        <Panel icon={<Building2 size={14} aria-hidden />} title={t("activity.dashUnits")} note={t("activity.dashUnitsNote")}>
          <ul className="unit-rank">
            {data.units.map((u) => (
              <li key={u.id}>
                <span className="unit-rank-name" title={u.name}>
                  {u.name}
                </span>
                <span className={`num unit-rank-pct ${level(u.uptime)}`}>{pctText(u.uptime)}</span>
                <Dots value={u.uptime} />
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <Panel icon={<Clock size={14} aria-hidden />} title={t("activity.dashHeat")} note={t("activity.dashHeatNote")}>
        <HeatMap days={data.heatDays} heat={data.heat} />
      </Panel>

      <Panel icon={<WifiOff size={14} aria-hidden />} title={t("activity.dashLongest")}>
        {data.longest.length === 0 ? (
          <p className="kpi-caption">{t("activity.dashAllOnline")}</p>
        ) : (
          <ol className="longest">
            {data.longest.map((l) => (
              <li key={l.id} title={l.sub}>
                <span className="longest-name">{l.name}</span>
                {l.since ? (
                  <span className="num longest-dur">{fmtDur(Date.now() - l.since)}</span>
                ) : (
                  <span className="muted">{t("activity.neverSeen")}</span>
                )}
              </li>
            ))}
          </ol>
        )}
      </Panel>
    </aside>
  );
}
