const CATEGORY_PATTERNS: Array<{ pattern: RegExp; category: string }> = [
  { pattern: /\b(coffee|cafe|café|coffee shop)\b/i, category: "catering.cafe" },
  { pattern: /\b(restaurant|diner|bistro)\b/i, category: "catering.restaurant" },
  { pattern: /\b(hospital|emergency room|er)\b/i, category: "healthcare.hospital" },
  { pattern: /\b(hotel|motel|inn)\b/i, category: "accommodation.hotel" },
  { pattern: /\b(gas|fuel|petrol|gas station)\b/i, category: "service.vehicle.fuel" },
  { pattern: /\b(grocery|supermarket|grocery store)\b/i, category: "commercial.supermarket" },
  { pattern: /\b(airport)\b/i, category: "airport" },
  { pattern: /\b(pharmacy|drugstore|chemist)\b/i, category: "healthcare.pharmacy" },
  { pattern: /\b(parking|car park)\b/i, category: "parking" },
  { pattern: /\b(shopping mall|shopping centre|shopping center|mall)\b/i, category: "commercial.shopping_mall" },
  { pattern: /\b(bakery|bakeries)\b/i, category: "commercial.food_and_drink.bakery" },
];

export function categoryForQuery(query: string): string | null {
  for (const entry of CATEGORY_PATTERNS) {
    if (entry.pattern.test(query)) return entry.category;
  }
  return null;
}

const GENERIC_FILLER = new Set([
  "a", "an", "the", "nearest", "nearby", "closest", "some", "any", "me", "my",
  "near", "along", "way", "route", "stop", "find", "to", "for", "shop", "station",
  "store", "on", "en", "next", "closest", "around",
]);

export function isGenericCategoryQuery(query: string): boolean {
  const category = categoryForQuery(query);
  if (!category) return false;
  const remainder = query
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((token) => token && !GENERIC_FILLER.has(token) && !CATEGORY_PATTERNS.some((entry) => entry.pattern.test(token)));
  return remainder.length === 0;
}
