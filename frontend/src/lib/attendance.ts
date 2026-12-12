import type { TFunction } from "i18next";

import { intlLocale } from "../i18n";

/** A day as the server takes it: YYYY-MM-DD. */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function localDay(at = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}`;
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
}

export function fmtClock(iso: string): string {
  return new Date(iso).toLocaleTimeString(intlLocale(), { timeStyle: "short" });
}

export function fmtDay(day: string, long = false): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString(intlLocale(), {
    timeZone: "UTC",
    ...(long ? { weekday: "long", day: "numeric", month: "long" } : { weekday: "short", day: "numeric", month: "short" }),
  });
}

/** "1 h 05 min": hours and minutes, the way a time sheet reads. */
export function fmtSpan(t: TFunction, ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 1) return t("activity.lessMinute");
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return [h && t("activity.durHours", { n: h }), mm && t("activity.durMinutes", { n: h ? String(mm).padStart(2, "0") : mm })]
    .filter(Boolean)
    .join(" ");
}
