import { addSeconds, getZonedParts } from "./time-math.js";

const DAY_INDEX: Record<string, number> = {
  Su: 0, Mo: 1, Tu: 2, We: 3, Th: 4, Fr: 5, Sa: 6,
};
const INDEX_DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export interface OpeningWindow {
  startMinutes: number;
  endMinutes: number;
}

export type OpeningHoursResult =
  | { status: "open"; waitSeconds: number }
  | { status: "closed" }
  | { status: "unknown"; reason: string };

function parseClockMinutes(value: string): number | null {
  const match = value.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 24 || minute > 59) return null;
  return hour * 60 + minute;
}

function expandDays(token: string): number[] | null {
  if (token === "PH") return [];
  if (DAY_INDEX[token] !== undefined) return [DAY_INDEX[token]!];
  const range = token.match(/^(Mo|Tu|We|Th|Fr|Sa|Su)-(Mo|Tu|We|Th|Fr|Sa|Su)$/);
  if (!range) return null;
  const start = DAY_INDEX[range[1]!]!;
  const end = DAY_INDEX[range[2]!]!;
  const days: number[] = [];
  let current = start;
  for (let step = 0; step < 7; step += 1) {
    days.push(current);
    if (current === end) return days;
    current = (current + 1) % 7;
  }
  return null;
}

function parseWindows(timePart: string): OpeningWindow[] | null {
  if (/^off$/i.test(timePart) || /^closed$/i.test(timePart)) return [];
  const windows: OpeningWindow[] = [];
  for (const span of timePart.split(",")) {
    const times = span.trim().match(/^(\d{1,2}:\d{2})-(\d{1,2}:\d{2})$/);
    if (!times) return null;
    const startMinutes = parseClockMinutes(times[1]!);
    const endMinutes = parseClockMinutes(times[2]!);
    if (startMinutes === null || endMinutes === null) return null;
    windows.push({ startMinutes, endMinutes });
  }
  return windows;
}

function splitRules(hours: string): string[] {
  return hours
    .split(";")
    .flatMap((part) => part.split(/,\s*(?=(?:Mo|Tu|We|Th|Fr|Sa|Su|PH))/))
    .map((part) => part.trim())
    .filter(Boolean);
}

function windowsForDay(hours: string, dayIndex: number): OpeningWindow[] | null {
  const trimmed = hours.trim();
  if (/^24\/7$/i.test(trimmed)) {
    return [{ startMinutes: 0, endMinutes: 24 * 60 }];
  }
  const windows: OpeningWindow[] = [];
  let sawParsableRule = false;
  for (const rule of splitRules(trimmed)) {
    if (/^24\/7$/i.test(rule)) {
      sawParsableRule = true;
      windows.push({ startMinutes: 0, endMinutes: 24 * 60 });
      continue;
    }
    const match = rule.match(/^((?:(?:Mo|Tu|We|Th|Fr|Sa|Su|PH)(?:-(?:Mo|Tu|We|Th|Fr|Sa|Su))?(?:,\s*)?)+)\s+(.+)$/);
    if (!match) {
      const onlyTimes = parseWindows(rule);
      if (!onlyTimes) return null;
      sawParsableRule = true;
      windows.push(...onlyTimes);
      continue;
    }
    const days = match[1]!.split(",").flatMap((token) => expandDays(token.trim()) ?? [Number.NaN]);
    if (days.some((day) => !Number.isInteger(day))) return null;
    const parsedWindows = parseWindows(match[2]!.trim());
    if (!parsedWindows) return null;
    sawParsableRule = true;
    if (days.includes(dayIndex)) windows.push(...parsedWindows);
  }
  return sawParsableRule ? windows : null;
}

function contains(windows: OpeningWindow[], minutes: number): boolean {
  return windows.some((window) => {
    if (window.endMinutes === window.startMinutes) return true;
    if (window.endMinutes > window.startMinutes) {
      return minutes >= window.startMinutes && minutes < window.endMinutes;
    }
    return minutes >= window.startMinutes || minutes < window.endMinutes;
  });
}

export function evaluateOpeningHours(
  hours: string | undefined,
  arrival: Date,
  stopDurationSeconds: number,
  timeZone: string,
): OpeningHoursResult {
  if (!hours?.trim()) return { status: "unknown", reason: "Opening hours are unavailable." };
  const parts = getZonedParts(arrival, timeZone);
  const dayIndex = INDEX_DAY.indexOf(parts.weekday);
  const today = windowsForDay(hours, dayIndex);
  if (today === null) {
    return { status: "unknown", reason: "Opening hours could not be interpreted reliably." };
  }
  const arrivalMinutes = parts.hour * 60 + parts.minute;
  if (today.length === 0) return { status: "closed" };
  if (contains(today, arrivalMinutes)) {
    if (stopDurationSeconds <= 0) return { status: "open", waitSeconds: 0 };
    const leave = addSeconds(arrival, stopDurationSeconds);
    const leaveParts = getZonedParts(leave, timeZone);
    const leaveDay = INDEX_DAY.indexOf(leaveParts.weekday);
    const leaveWindows = leaveDay === dayIndex ? today : windowsForDay(hours, leaveDay);
    if (leaveWindows === null) {
      return { status: "unknown", reason: "Opening hours could not be interpreted reliably." };
    }
    const leaveMinutes = leaveParts.hour * 60 + leaveParts.minute;
    if (contains(leaveWindows, Math.max(0, leaveMinutes - (leaveParts.second > 0 ? 0 : 1))) || leaveMinutes === 0) {
      return { status: "open", waitSeconds: 0 };
    }
    return { status: "closed" };
  }
  const nextOpen = today
    .map((window) => window.startMinutes)
    .filter((start) => start > arrivalMinutes)
    .sort((left, right) => left - right)[0];
  if (nextOpen !== undefined) {
    return { status: "open", waitSeconds: (nextOpen - arrivalMinutes) * 60 };
  }
  return { status: "closed" };
}
