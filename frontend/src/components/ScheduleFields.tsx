import { useTranslation } from "react-i18next";

import type { ScheduleInput } from "../api/types";

export const WEEKDAYS = [1, 2, 3, 4, 5];
/** Coming this many minutes after the start is not late yet (the server's default). */
export const GRACE_MINUTES = 5;

export function scheduleError(s: ScheduleInput): string {
  if (s.work_start === null) return "";
  if (!s.work_start || !s.work_end) return "schedule.incomplete";
  if (s.work_end <= s.work_start) return "schedule.endBeforeStart";
  if (s.work_days.length === 0) return "schedule.noDays";
  return "";
}

/** "09:00–18:00", with the days when they are not Monday to Friday. */
export function scheduleText(t: (k: string) => string, s: ScheduleInput): string {
  if (!s.work_start || !s.work_end) return "";
  const days = [...s.work_days].sort();
  const usual = days.join() === WEEKDAYS.join();
  return `${s.work_start}–${s.work_end}${usual ? "" : ` · ${days.map((d) => t(`schedule.d${d}`)).join(" ")}`}`;
}

interface Props {
  value: ScheduleInput;
  onChange: (value: ScheduleInput) => void;
}

/** Working hours: whether there are any, from when to when, on which days. */
export function ScheduleFields({ value, onChange }: Props) {
  const { t } = useTranslation();
  const on = value.work_start !== null;
  const toggleDay = (d: number) =>
    onChange({
      ...value,
      work_days: value.work_days.includes(d) ? value.work_days.filter((x) => x !== d) : [...value.work_days, d].sort(),
    });
  const error = scheduleError(value);

  return (
    <div className="schedule-fields">
      <label className="check">
        <input
          type="checkbox"
          checked={on}
          onChange={(e) =>
            onChange(
              e.target.checked
                ? { work_start: "09:00", work_end: "18:00", work_days: value.work_days.length ? value.work_days : WEEKDAYS }
                : { ...value, work_start: null, work_end: null },
            )
          }
        />
        <span>{t("schedule.enable")}</span>
      </label>
      {on && (
        <>
          <div className="schedule-times">
            <label className="field">
              <span>{t("schedule.start")}</span>
              <input
                className="input"
                type="time"
                value={value.work_start ?? ""}
                onChange={(e) => onChange({ ...value, work_start: e.target.value })}
                required
              />
            </label>
            <label className="field">
              <span>{t("schedule.end")}</span>
              <input
                className="input"
                type="time"
                value={value.work_end ?? ""}
                onChange={(e) => onChange({ ...value, work_end: e.target.value })}
                required
              />
            </label>
          </div>
          <div className="field">
            <span>{t("schedule.days")}</span>
            <div className="weekday-picks" role="group" aria-label={t("schedule.days")}>
              {[1, 2, 3, 4, 5, 6, 7].map((d) => (
                <button
                  key={d}
                  type="button"
                  className="weekday"
                  aria-pressed={value.work_days.includes(d)}
                  onClick={() => toggleDay(d)}
                >
                  {t(`schedule.d${d}`)}
                </button>
              ))}
            </div>
          </div>
          {error ? (
            <p className="form-error" role="alert">
              {t(error)}
            </p>
          ) : (
            <p className="muted text-sm schedule-hint">{t("schedule.hint", { n: GRACE_MINUTES })}</p>
          )}
        </>
      )}
    </div>
  );
}
