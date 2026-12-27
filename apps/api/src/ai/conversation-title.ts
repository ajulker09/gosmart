import type { ConversationState, DraftPlace } from "./agent-contracts.js";
import { displayName } from "./location-resolution.js";

const MAX_AUTO_TITLE = 60;
const trivial = /^(?:hi|hello|hey|hiya|howdy|yo|greetings|good (?:morning|afternoon|evening|night)|thanks|thank you|thx|ok|okay|yes|no|sure|bye|goodbye|help|test)(?: there| again| gosmart| so much| you)?$/i;

function clean(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim();
}

function truncate(value: string): string {
  const characters = Array.from(value);
  if (characters.length <= MAX_AUTO_TITLE) return value;
  const cut = characters.slice(0, MAX_AUTO_TITLE - 1).join("");
  const space = cut.lastIndexOf(" ");
  return `${(space > MAX_AUTO_TITLE / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

function placeName(place: DraftPlace): string {
  const name = clean(place.selected ? displayName(place.selected) : place.query);
  const short = name.split(",")[0]!.trim();
  return /\p{L}/u.test(short) ? short : name;
}

export function autoTitle(state: ConversationState, message: string): string | null {
  const { origin, destination } = state.draft;
  const to = destination ? placeName(destination) : "";
  if (to) {
    const from = origin && origin.selection !== "gps" ? placeName(origin) : "";
    return truncate(from ? `${from} to ${to}` : `Trip to ${to}`);
  }
  const text = clean(message).replace(/[\s.!?,;:]+$/, "");
  if (!/[\p{L}\p{N}]/u.test(text) || trivial.test(text)) return null;
  return truncate(text.charAt(0).toLocaleUpperCase() + text.slice(1));
}
