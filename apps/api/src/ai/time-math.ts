import moment from "moment-timezone";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: (typeof WEEKDAYS)[number];
}

export function isValidTimeZone(timeZone: string): boolean {
  return Boolean(moment.tz.zone(timeZone));
}

function zonedMoment(date: Date, timeZone: string): moment.Moment {
  const zone = isValidTimeZone(timeZone) ? timeZone : "UTC";
  return moment.tz(date, zone);
}

export function getZonedParts(date: Date, timeZone: string): ZonedParts {
  const zoned = zonedMoment(date, timeZone);
  return {
    year: zoned.year(),
    month: zoned.month() + 1,
    day: zoned.date(),
    hour: zoned.hour(),
    minute: zoned.minute(),
    second: zoned.second(),
    weekday: WEEKDAYS[zoned.day()] ?? "Sun",
  };
}

export function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const zone = isValidTimeZone(timeZone) ? timeZone : "UTC";
  return moment.tz({
    year,
    month: month - 1,
    date: day,
    hour,
    minute,
    second: 0,
    millisecond: 0,
  }, zone).toDate();
}

export function addSeconds(date: Date, seconds: number): Date {
  return new Date(date.getTime() + seconds * 1_000);
}

export function secondsBetween(start: Date, end: Date): number {
  return Math.round((end.getTime() - start.getTime()) / 1_000);
}

export function formatZonedTimestamp(date: Date, timeZone: string): string {
  const parts = getZonedParts(date, timeZone);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}T${pad(parts.hour)}:${pad(parts.minute)}:${pad(parts.second)}`;
}

export function formatZonedClock(date: Date, timeZone: string): string {
  return zonedMoment(date, timeZone).locale("en").format("h:mm A");
}

export function formatZonedDate(date: Date, timeZone: string): string {
  return zonedMoment(date, timeZone).locale("en").format("MMM D");
}

export function totalTripDurationSeconds(
  drivingSeconds: number,
  stopSeconds: number,
  waitingSeconds: number,
): number {
  return drivingSeconds + stopSeconds + waitingSeconds;
}

export function estimatedArrival(departure: Date, totalDurationSeconds: number): Date {
  return addSeconds(departure, totalDurationSeconds);
}
