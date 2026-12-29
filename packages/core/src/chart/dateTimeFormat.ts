import type { TimeFormatOptions } from "./chartUtils.js";

const styles = {
  hms: { hour: "2-digit", minute: "2-digit", second: "2-digit" },
  hm: { hour: "2-digit", minute: "2-digit" },
  weekday: { weekday: "short", day: "numeric" },
  monthDay: { month: "short", day: "numeric" },
  month: { month: "short" },
  monthYear: { month: "short", year: "2-digit" },
  year: { year: "numeric" },
  day: { day: "numeric" },
  clock: { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" },
  // Match Date.toLocaleString(), which defaults to both date and time.
  tooltip: {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  },
} as const;

const formatters = new Map<string, Intl.DateTimeFormat>();

export function formatDateTime(
  date: Date,
  options: TimeFormatOptions | undefined,
  style: keyof typeof styles,
): string {
  // Calendar boundary checks need a fixed numeric representation in the axis time zone.
  const boundary = style === "day" || style === "clock";
  const locale = boundary ? "en-GB" : options?.locale;
  const timeZone = options?.timeZone;
  const hour12 = boundary ? undefined : options?.hour12;
  const key = `${JSON.stringify(locale)}\u0000${timeZone ?? ""}\u0000${String(hour12 ?? "")}\u0000${style}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {
      ...styles[style],
      timeZone: timeZone || undefined,
      hour12: typeof hour12 === "boolean" ? hour12 : undefined,
    });
    if (formatters.size >= 64) formatters.delete(formatters.keys().next().value!);
    formatters.set(key, formatter);
  }
  return formatter.format(date);
}
