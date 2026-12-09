import type { BusinessHours } from "@wq/shared";

const TZ = "America/Sao_Paulo";

const fmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  weekday: "short",
  hourCycle: "h23",
});

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Data, dia da semana e hora no horário de Brasília. */
export function localParts(at: Date) {
  const p = Object.fromEntries(fmt.formatToParts(at).map((x) => [x.type, x.value]));
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    weekday: WEEKDAYS.indexOf(p.weekday!),
    time: `${p.hour}:${p.minute}`,
  };
}

/** true = dentro do expediente (e não é feriado). */
export function isWithinBusinessHours(at: Date, hours: BusinessHours, holidays: Set<string>): boolean {
  const { date, weekday, time } = localParts(at);
  if (holidays.has(date)) return false;
  const day = hours.days[weekday];
  if (!day?.open || !day.close) return false;
  return time >= day.open && time < day.close;
}
