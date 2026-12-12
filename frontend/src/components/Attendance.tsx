import { useQuery } from "@tanstack/react-query";
import { ArrowDownToLine, ArrowUpFromLine, ChevronLeft, ChevronRight, MapPin, TriangleAlert, UserRound } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { api } from "../api/client";
import { useCameras } from "../api/queries";
import type { AttDay, AttEmployee, AttPass, AttSummary, AttVisit } from "../api/types";
import { addDays, daysBetween, fmtClock, fmtDay, fmtSpan, localDay } from "../lib/attendance";
import { Modal } from "./Modal";
import { Thumb } from "./NoImage";
import { EmptyState, ErrorState, Skeleton } from "./States";

/** "+12 min" late or "−30 min" early, beyond the grace minutes. */
function Deviation({ ms, kind }: { ms: number; kind: "late" | "early" }) {
  const { t } = useTranslation();
  if (!ms) return null;
  const dur = fmtSpan(t, ms);
  return (
    <span className="att-dev" title={t(kind === "late" ? "attendance.lateTitle" : "attendance.earlyTitle", { dur })}>
      {t(kind === "late" ? "attendance.lateShort" : "attendance.earlyShort", { dur })}
    </span>
  );
}

/** When they came: the first entry, or failing that the first time any camera saw them. */
export function ArrivedValue({ day }: { day: AttSummary }) {
  const { t } = useTranslation();
  if (day.arrived)
    return (
      <span className="att-time">
        <strong className="num">
          {fmtClock(day.arrived.at)}
          <Deviation ms={day.late_ms} kind="late" />
        </strong>
        <small title={day.arrived.camera_name}>{day.arrived.camera_name}</small>
      </span>
    );
  if (day.first_seen)
    return (
      <span className="att-time approx" title={t("attendance.firstSeenHint")}>
        <strong className="num">{fmtClock(day.first_seen)}</strong>
        <small>{t("attendance.firstSeen")}</small>
      </span>
    );
  return <span className="muted">—</span>;
}

/** When they left; today, whether they are still here or out for now. */
export function LeftValue({ day, today }: { day: AttSummary; today: string }) {
  const { t } = useTranslation();
  if (day.on_site) return <span className="att-onsite">{t("attendance.onSite")}</span>;
  if (day.out_since)
    return (
      <span className="att-time att-out-now">
        <strong className="num">{t("attendance.outNowAt", { at: fmtClock(day.out_since) })}</strong>
        <small>{t("attendance.outNowFor", { dur: fmtSpan(t, Date.now() - Date.parse(day.out_since)) })}</small>
      </span>
    );
  if (day.left)
    return (
      <span className="att-time">
        <strong className="num">
          {fmtClock(day.left.at)}
          <Deviation ms={day.early_ms} kind="early" />
        </strong>
        <small title={day.left.camera_name}>{day.left.camera_name}</small>
      </span>
    );
  if (day.last_seen && !(day.date === today && day.arrived))
    return (
      <span className="att-time approx" title={t("attendance.lastSeenHint")}>
        <strong className="num">{fmtClock(day.last_seen)}</strong>
        <small>{t("attendance.lastSeen")}</small>
      </span>
    );
  return <span className="muted">—</span>;
}

type Item = { at: number; pass: AttPass } | { at: number; visit: AttVisit };

/** The bar of one day: on the premises, away, and the places they were seen. */
function DayBar({ day, today }: { day: AttDay; today: string }) {
  const { t } = useTranslation();
  if (!day.first_seen || !day.last_seen) return null;
  const now = Date.now();
  const first = Date.parse(day.first_seen);
  const live = day.on_site && day.date === today;
  const last = live ? now : Date.parse(day.last_seen);
  // Whole hours around what happened, at least four of them.
  const hour = 3_600_000;
  let from = Math.floor(first / hour) * hour;
  let to = Math.ceil(last / hour) * hour;
  if (to - from < 4 * hour) {
    const pad = (4 * hour - (to - from)) / 2;
    from -= Math.ceil(pad / hour) * hour;
    to += Math.floor(pad / hour) * hour;
  }
  const span = to - from;
  const pct = (at: number) => `${((at - from) / span) * 100}%`;
  const width = (a: number, b: number) => `${(Math.max(0, b - a) / span) * 100}%`;
  const step = span > 12 * hour ? 3 : span > 6 * hour ? 2 : 1;
  const ticks: number[] = [];
  for (let at = from; at <= to; at += step * hour) ticks.push(at);

  const start = day.arrived ? Date.parse(day.arrived.at) : first;
  const end = day.left && !live ? Date.parse(day.left.at) : last;
  return (
    <div className="att-bar-wrap">
      <div className="att-ticks" aria-hidden>
        {ticks.map((at) => (
          <span key={at} style={{ left: pct(at) }}>
            {fmtClock(new Date(at).toISOString())}
          </span>
        ))}
      </div>
      <div className="att-bar" role="img" aria-label={t("attendance.legendPresent")}>
        <span className={`att-present${day.arrived ? "" : " approx"}`} style={{ left: pct(start), width: width(start, end) }} />
        {day.aways.map((a) => {
          const b = a.end ? Date.parse(a.end) : now;
          return (
            <span
              key={a.start}
              className={`att-away${a.end ? "" : " open"}`}
              style={{ left: pct(Date.parse(a.start)), width: width(Date.parse(a.start), b) }}
              title={`${fmtClock(a.start)}–${a.end ? fmtClock(a.end) : "…"} · ${fmtSpan(t, b - Date.parse(a.start))}`}
            />
          );
        })}
        {day.visits.map((v) => (
          <span
            key={`${v.camera_id}-${v.start}`}
            className="att-visit"
            style={{ left: pct(Date.parse(v.start)), width: width(Date.parse(v.start), Date.parse(v.end)) }}
            title={`${v.camera_name} · ${fmtClock(v.start)}${v.end !== v.start ? `–${fmtClock(v.end)}` : ""}`}
          />
        ))}
      </div>
      <div className="att-legend" aria-hidden>
        <span>
          <i className="att-present" /> {t("attendance.legendPresent")}
        </span>
        <span>
          <i className="att-away" /> {t("attendance.legendAway")}
        </span>
        <span>
          <i className="att-visit" /> {t("attendance.legendVisit")}
        </span>
      </div>
    </div>
  );
}

function DayFacts({ day, today }: { day: AttSummary; today: string }) {
  const { t } = useTranslation();
  return (
    <dl className="att-facts">
      {day.plan_start && day.plan_end && (
        <div className="att-plan">
          <dt>{t("attendance.colSchedule")}</dt>
          <dd className="num">
            {fmtClock(day.plan_start)}–{fmtClock(day.plan_end)}
          </dd>
        </div>
      )}
      <div>
        <dt>{t("attendance.summaryArrived")}</dt>
        <dd>
          <ArrivedValue day={day} />
        </dd>
      </div>
      <div>
        <dt>{t("attendance.summaryLeft")}</dt>
        <dd>
          <LeftValue day={day} today={today} />
        </dd>
      </div>
      <div>
        <dt>{t("attendance.summaryPresent")}</dt>
        <dd className="num" title={day.present_ms ? t("attendance.netTitle", { dur: fmtSpan(t, day.present_ms - day.away_ms) }) : undefined}>
          {day.present_ms !== null ? fmtSpan(t, day.present_ms) : "—"}
        </dd>
      </div>
      <div>
        <dt>{t("attendance.summaryAway")}</dt>
        <dd className="num">
          {day.away_count ? (
            <>
              {fmtSpan(t, day.away_ms)} <small className="muted">· {day.away_count}</small>
            </>
          ) : (
            "—"
          )}
          {day.missed > 0 && (
            <span className="att-warn" role="img" title={t("attendance.missedHint", { n: day.missed })} aria-label={t("attendance.missedHint", { n: day.missed })}>
              <TriangleAlert size={14} aria-hidden />
            </span>
          )}
        </dd>
      </div>
    </dl>
  );
}

function DayList({ day }: { day: AttDay }) {
  const { t } = useTranslation();
  const items = useMemo<Item[]>(
    () =>
      [
        ...day.passes.map((pass) => ({ at: Date.parse(pass.at), pass })),
        ...day.visits.map((visit) => ({ at: Date.parse(visit.start), visit })),
      ].sort((a, b) => a.at - b.at),
    [day],
  );
  return (
    <ol className="att-list">
      {items.map((it) => {
        if ("pass" in it) {
          const p = it.pass;
          // Out today with no return yet: it says so instead of "went out".
          const open = p.kind === "out" && day.out_since === p.at;
          const Icon = p.kind === "arrive" || p.kind === "back" ? ArrowDownToLine : ArrowUpFromLine;
          return (
            <li key={`p-${p.at}`} className={`att-item pass-${p.kind}`}>
              <time className="num">{fmtClock(p.at)}</time>
              <span className="att-icon" aria-hidden>
                <Icon size={14} />
              </span>
              <span className="att-what">
                <strong>
                  {open ? t("attendance.passOutOpen") : t(`attendance.pass.${p.kind}`)}
                  {p.kind === "arrive" && <Deviation ms={day.late_ms} kind="late" />}
                  {p.kind === "leave" && <Deviation ms={day.early_ms} kind="early" />}
                  {p.away_ms !== null && <em> · {t("attendance.awayFor", { dur: fmtSpan(t, p.away_ms) })}</em>}
                </strong>
                <small title={p.camera_name}>{p.camera_name}</small>
                {p.missed && (
                  <small className="att-missed">
                    <TriangleAlert size={12} aria-hidden /> {t("attendance.missedPass")}
                  </small>
                )}
              </span>
              <Thumb className="att-face" src={p.face_url} compact />
            </li>
          );
        }
        const v = it.visit;
        return (
          <li key={`v-${v.camera_id}-${v.start}`} className="att-item visit">
            <time className="num">
              {fmtClock(v.start)}
              {v.end !== v.start && `–${fmtClock(v.end)}`}
            </time>
            <span className="att-icon" aria-hidden>
              <MapPin size={14} />
            </span>
            <span className="att-what">
              <strong>{t("attendance.visit", { camera: v.camera_name })}</strong>
              {v.count > 1 && <small className="num">{t("attendance.visitTimes", { n: v.count })}</small>}
            </span>
            <Thumb className="att-face" src={v.face_url} compact />
          </li>
        );
      })}
    </ol>
  );
}

interface ModalProps {
  employee: Pick<AttEmployee, "id" | "full_name"> & Partial<AttEmployee>;
  day?: string;
  onClose: () => void;
}

/**
 * One employee's day: when they came, went out, came back and left, and
 * where they were seen. Over a period and with one camera picked, it answers
 * "where was this person seen".
 */
export function EmployeeDayModal({ employee, day, onClose }: ModalProps) {
  const { t } = useTranslation();
  const [from, setFrom] = useState(day ?? localDay());
  const [to, setTo] = useState(day ?? localDay());
  const [cameraId, setCameraId] = useState("");
  const { data: cameras = [] } = useCameras(null);
  // Every camera, not only those recognizing now: history outlives the setting.
  const faceCameras = useMemo(
    () => [...cameras].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })),
    [cameras],
  );
  const data = useQuery({
    queryKey: ["attendance", "employee", employee.id, from, to, cameraId],
    queryFn: () => api.employeeDays(employee.id, { date_from: from, date_to: to, camera_id: cameraId || null }),
  });
  const today = data.data?.today ?? localDay();
  const who = data.data?.employee ?? employee;
  const length = daysBetween(from, to);
  const shift = (dir: number) => {
    const n = (length + 1) * dir;
    setFrom(addDays(from, n));
    setTo(addDays(to, n));
  };
  const single = from === to;
  const days = [...(data.data?.days ?? [])].reverse();
  const camera = faceCameras.find((c) => c.id === cameraId);

  return (
    <Modal title={employee.full_name} onClose={onClose} wide>
      <div className="att-modal">
        <div className="att-who">
          {who.photo_url ? (
            <Thumb className="avatar" src={who.photo_url} compact />
          ) : (
            <span className="avatar" aria-hidden>
              <UserRound size={16} />
            </span>
          )}
          <span>
            {who.position && <strong>{who.position}</strong>}
            {who.org_unit && <small className="muted">{who.org_unit}</small>}
          </span>
        </div>

        <div className="att-controls">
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
              onChange={(e) => e.target.value && setFrom(e.target.value)}
            />
            <span aria-hidden>–</span>
            <input
              className="input"
              type="date"
              value={to}
              min={from}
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
            <button
              aria-pressed={single && to === today}
              onClick={() => {
                setFrom(today);
                setTo(today);
              }}
            >
              {t("attendance.presets.today")}
            </button>
            <button
              aria-pressed={length === 6 && to === today}
              onClick={() => {
                setFrom(addDays(today, -6));
                setTo(today);
              }}
            >
              {t("attendance.presets.week")}
            </button>
          </div>
          <select
            className="select fit"
            value={cameraId}
            onChange={(e) => setCameraId(e.target.value)}
            aria-label={t("attendance.camera")}
            title={t("attendance.whereHint")}
          >
            <option value="">{t("attendance.allCameras")}</option>
            {faceCameras.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.direction !== "none" ? ` · ${t(`direction.${c.direction}`)}` : ""}
              </option>
            ))}
          </select>
        </div>

        {data.isPending ? (
          <Skeleton rows={5} columns={[60, 240, 40]} />
        ) : data.isError ? (
          <ErrorState title={t("attendance.loadFailed")} onRetry={() => data.refetch()} retrying={data.isFetching} />
        ) : days.length === 0 || (single && !days[0].first_seen) ? (
          <EmptyState
            icon={MapPin}
            title={
              camera
                ? t("attendance.noVisits", { camera: camera.name })
                : single
                  ? t("attendance.noDay")
                  : t("attendance.noVisitsAll")
            }
          />
        ) : (
          days.map((d) => (
            <section key={d.date} className="att-day" aria-label={fmtDay(d.date, true)}>
              {!single && <h3 className="att-day-title">{fmtDay(d.date, true)}</h3>}
              {!cameraId && <DayFacts day={d} today={today} />}
              {!cameraId && single && <DayBar day={d} today={today} />}
              <DayList day={d} />
            </section>
          ))
        )}
      </div>
    </Modal>
  );
}
