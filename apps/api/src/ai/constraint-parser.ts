import type { StructuredConstraint, TripPreference } from "./ai.schemas.js";
import { getZonedParts, isValidTimeZone, zonedTimeToUtc } from "./time-math.js";

const CURRENCY_WORDS: Record<string, string> = {
  cad: "CAD",
  usd: "USD",
  eur: "EUR",
  gbp: "GBP",
  dollar: "CAD",
  dollars: "CAD",
};

function firstNumber(text: string): number | null {
  const match = text.replace(/,/g, "").match(/(\d+(?:\.\d+)?)/);
  return match ? Number(match[1]) : null;
}

export function parseDurationSeconds(text: string): number | null {
  const normalized = text.toLocaleLowerCase();
  const hours = normalized.match(/(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours)\b/);
  const minutes = normalized.match(/(\d+(?:\.\d+)?)\s*(m|min|mins|minute|minutes)\b/);
  const seconds = normalized.match(/(\d+(?:\.\d+)?)\s*(s|sec|secs|second|seconds)\b/);
  if (!hours && !minutes && !seconds) {
    const bare = firstNumber(normalized);
    if (bare !== null && /\bmin/.test(normalized)) return Math.round(bare * 60);
    return null;
  }
  return Math.round(
    (hours ? Number(hours[1]) * 3_600 : 0) +
    (minutes ? Number(minutes[1]) * 60 : 0) +
    (seconds ? Number(seconds[1]) : 0),
  );
}

export function parseDistanceMeters(text: string): number | null {
  const normalized = text.toLocaleLowerCase();
  const kilometres = normalized.match(/(\d+(?:\.\d+)?)\s*(km|kilometre|kilometres|kilometer|kilometers)\b/);
  if (kilometres) return Math.round(Number(kilometres[1]) * 1_000);
  const metres = normalized.match(/(\d+(?:\.\d+)?)\s*(m|metre|metres|meter|meters)\b/);
  if (metres) return Math.round(Number(metres[1]));
  const miles = normalized.match(/(\d+(?:\.\d+)?)\s*(mi|mile|miles)\b/);
  if (miles) return Math.round(Number(miles[1]) * 1_609.344);
  return null;
}

export function parseMoney(text: string): { amount: number; currency: string } | null {
  const normalized = text.toLocaleLowerCase();
  const amount = firstNumber(normalized);
  if (amount === null) return null;
  const code = normalized.match(/\b(cad|usd|eur|gbp)\b/);
  const word = normalized.match(/\b(dollars?|cad|usd|eur|gbp)\b/);
  const symbol = /\$/.test(text);
  const currency = code
    ? code[1]!.toUpperCase()
    : word
      ? CURRENCY_WORDS[word[1]!] ?? "CAD"
      : symbol
        ? "CAD"
        : null;
  if (!currency) return { amount, currency: "CAD" };
  return { amount, currency };
}

function parseClock(text: string): { hour: number; minute: number } | null {
  const match = text.toLocaleLowerCase().match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = match[2] ? Number(match[2]) : 0;
  const meridiem = match[3];
  if (hour > 23 || minute > 59) return null;
  if (meridiem === "pm" && hour < 12) hour += 12;
  if (meridiem === "am" && hour === 12) hour = 0;
  if (!meridiem && hour <= 23 && match[2]) return { hour, minute };
  if (meridiem || hour <= 23) return { hour, minute };
  return null;
}

export function parseTimestamp(
  text: string,
  now: Date,
  timeZone: string,
): { iso: string; assumedDate: boolean; nextDay: boolean } | null {
  const zone = isValidTimeZone(timeZone) ? timeZone : "UTC";
  const trimmed = text.trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed) && Number.isFinite(Date.parse(trimmed))) {
    return { iso: new Date(trimmed).toISOString(), assumedDate: false, nextDay: false };
  }
  const relative = trimmed.toLocaleLowerCase().match(/\b(?:in|within)\s+(\d+)\s*(minutes?|mins?|hours?|hrs?)\b/);
  if (relative) {
    const amount = Number(relative[1]);
    const seconds = relative[2]!.startsWith("h") ? amount * 3_600 : amount * 60;
    return { iso: new Date(now.getTime() + seconds * 1_000).toISOString(), assumedDate: false, nextDay: false };
  }
  if (/\b(now|leaving now|leave now)\b/i.test(trimmed)) {
    return { iso: now.toISOString(), assumedDate: false, nextDay: false };
  }
  const clock = parseClock(trimmed);
  if (!clock) return null;
  const parts = getZonedParts(now, zone);
  const tomorrow = /\btomorrow\b/i.test(trimmed);
  let candidate = zonedTimeToUtc(parts.year, parts.month, parts.day, clock.hour, clock.minute, zone);
  if (tomorrow) {
    candidate = new Date(candidate.getTime() + 24 * 3_600 * 1_000);
    return { iso: candidate.toISOString(), assumedDate: false, nextDay: true };
  }
  const nextDay = candidate.getTime() <= now.getTime();
  if (nextDay) candidate = new Date(candidate.getTime() + 24 * 3_600 * 1_000);
  return { iso: candidate.toISOString(), assumedDate: true, nextDay };
}

export function parseRangeMeters(text: string): number | null {
  return parseDistanceMeters(text);
}

function emptyConstraint(
  id: string,
  type: StructuredConstraint["type"],
  preference: TripPreference,
): StructuredConstraint {
  return {
    id,
    type,
    strength: preference.strength,
    wording: preference.value,
    target: preference.target,
    timestamp: null,
    durationSeconds: null,
    distanceMeters: null,
    amount: null,
    currency: null,
    rangeMeters: null,
  };
}

export function constraintFromPreference(
  id: string,
  type: StructuredConstraint["type"],
  preference: TripPreference,
  now: Date,
  timeZone: string,
): StructuredConstraint {
  const constraint = emptyConstraint(id, type, preference);
  if (type === "arrival_deadline" || type === "departure_time") {
    const parsed = parseTimestamp(preference.value, now, timeZone);
    if (parsed) constraint.timestamp = parsed.iso;
  }
  if (
    type === "maximum_duration" ||
    type === "maximum_detour_duration" ||
    type === "maximum_total_detour_duration" ||
    type === "required_stop_duration" ||
    type === "prefer_stop_duration"
  ) {
    constraint.durationSeconds = parseDurationSeconds(preference.value);
  }
  if (type === "maximum_detour_distance" || type === "fuel_range") {
    constraint.distanceMeters = parseDistanceMeters(preference.value);
    constraint.rangeMeters = constraint.distanceMeters;
  }
  if (type === "maximum_budget" || type === "prefer_lower_cost") {
    const money = parseMoney(preference.value);
    if (money) {
      constraint.amount = money.amount;
      constraint.currency = money.currency;
    }
  }
  return constraint;
}

export function detourTypeFromWording(value: string): StructuredConstraint["type"] {
  const normalized = value.toLocaleLowerCase();
  if (/(total|including stop|with stops|trip time)/.test(normalized)) {
    return "maximum_total_detour_duration";
  }
  if (/(km|kilometre|kilometer|mile|metre|meter|\bm\b)/.test(normalized) && !/(min|hour)/.test(normalized)) {
    return "maximum_detour_distance";
  }
  return "maximum_detour_duration";
}

export function routePreferenceType(value: string): StructuredConstraint["type"] | null {
  const normalized = value.toLocaleLowerCase();
  if (/(minimi[sz]e|shortest|fastest).*(time|drive|driving)|driving time/.test(normalized)) {
    return "minimize_driving_time";
  }
  if (/(minimi[sz]e|shortest).*(distance|km)|shortest route/.test(normalized)) {
    return "minimize_distance";
  }
  if (/detour/.test(normalized)) return "minimize_detours";
  if (/(cheap|lower cost|less expensive|budget)/.test(normalized)) return "prefer_lower_cost";
  if (/(convenient|on the way|along)/.test(normalized)) return "prefer_convenient_stop";
  return null;
}
