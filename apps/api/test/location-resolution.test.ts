import { describe, expect, it } from "vitest";
import type { LocationResult } from "@gosmart/shared";
import {
  isCurrentLocationQuery,
  matchStoredCandidate,
  pickDelegatedCandidate,
  preferContextCountry,
  rankCandidates,
  shouldAutoSelect,
  filterRelevantCandidates,
} from "../src/ai/location-resolution.js";

function place(id: string, name: string, latitude: number, longitude: number, label = name): LocationResult {
  return { id, name, label, latitude, longitude, resultType: "amenity" };
}

describe("location resolution", () => {
  it("excludes an unrelated landmark sharing only one word and a city", () => {
    const requested = { ...place("a", "Westminster Abbey", 51, 0), city: "London" };
    const unrelated = { ...place("b", "Abbey Road Studios", 51, 0), city: "London" };
    expect(filterRelevantCandidates("Westminster Abbey London", [unrelated, requested])).toEqual([requested]);
  });
  it("recognizes current-location references without treating named places as GPS", () => {
    expect(isCurrentLocationQuery("my current location")).toBe(true);
    expect(isCurrentLocationQuery("from here")).toBe(true);
    expect(isCurrentLocationQuery("Halifax Waterfront")).toBe(false);
  });

  it("ranks arbitrary candidates and auto-selects near-duplicate matches", () => {
    const ranked = rankCandidates("Central Station", [
      place("b", "Central Station Cafe", 45.5, -73.57),
      place("a", "Central Station", 45.501, -73.567),
    ], { latitude: 45.5, longitude: -73.57 });
    expect(ranked[0]?.candidateId).toBe("a");
    expect(shouldAutoSelect([
      { candidateId: "1", rank: 1, location: place("1", "City Hall", 43.65, -79.38, "City Hall, Toronto"), score: 30, distanceMeters: 100 },
      { candidateId: "2", rank: 2, location: place("2", "City Hall", 43.6504, -79.3803, "City Hall Toronto"), score: 28, distanceMeters: 140 },
    ])).toBe(true);
  });

  it("prefers candidates that match a city named in the query", async () => {
    const { preferGeographicMatches } = await import("../src/ai/location-resolution.js");
    const montreal = place("m", "Hôtel de Ville", 45.51, -73.55, "Hôtel de Ville, Montreal");
    montreal.city = "Montreal";
    const iowa = place("i", "Iowa City City Hall", 41.66, -91.53, "Iowa City City Hall");
    iowa.city = "Iowa City";
    expect(preferGeographicMatches("Montreal City Hall", [iowa, montreal], "Montreal").map((item) => item.id)).toEqual(["m"]);
  });

  it("does not treat a namesake city in another country as the local match", async () => {
    const { preferGeographicMatches } = await import("../src/ai/location-resolution.js");
    const wisconsin = place("wi", "City of Montreal", 46.43, -90.24, "City of Montreal, WI, United States of America");
    wisconsin.city = "City of Montreal";
    wisconsin.state = "Wisconsin";
    wisconsin.country = "United States";
    wisconsin.resultType = "city";
    const westmount = place("w", "Westmount City Hall", 45.49, -73.60, "Westmount City Hall, Westmount, QC, Canada");
    westmount.city = "Westmount";
    westmount.country = "Canada";
    const montrealHall = place("m", "City Hall Park", 45.43, -73.66, "City Hall Park, Montreal, QC, Canada");
    montrealHall.city = "Montreal";
    montrealHall.country = "Canada";
    expect(preferGeographicMatches("Montreal City Hall", [wisconsin, westmount], "Montreal").map((item) => item.id)).toEqual(["wi", "w"]);
    expect(preferContextCountry([wisconsin, westmount], {
      coordinate: { latitude: 45.5, longitude: -73.58 },
      city: "Montreal",
      state: "Quebec",
      country: "Canada",
    }, "Montreal City Hall").map((item) => item.id)).toEqual(["w"]);
    const ranked = rankCandidates("Montreal City Hall", [wisconsin, montrealHall], { latitude: 45.5, longitude: -73.58 }, {
      coordinate: { latitude: 45.5, longitude: -73.58 },
      city: "Montreal",
      state: "Quebec",
      country: "Canada",
    });
    expect(ranked[0]?.candidateId).toBe("m");
    expect(shouldAutoSelect(rankCandidates("Montreal City Hall", [wisconsin], null), "Montreal City Hall")).toBe(false);
    const nearby = place("ns", "Harbour Cove", 44.49, -63.92, "Harbour Cove, Nova Scotia");
    const distant = place("mb", "Harbour Cove", 50.74, -96.99, "Harbour Cove, Manitoba");
    expect(rankCandidates("Harbour Cove", [distant, nearby], { latitude: 44.65, longitude: -63.58 })[0]?.candidateId).toBe("ns");
  });

  it("selects stored candidates by number, name, address, and delegated choice", () => {
    const candidates = rankCandidates("university", [
      place("arctic", "North Campus", 47.57, -52.73, "1 Arctic Avenue"),
      place("mount", "West Campus", 47.58, -52.74, "Mount Scio Road"),
    ], null);

    expect(matchStoredCandidate(candidates, { field: "origin", strategy: "choose", candidateNumber: 1, selectionText: null }, "1")).toEqual(candidates[0]);
    expect(matchStoredCandidate(candidates, { field: "origin", strategy: "choose", candidateNumber: null, selectionText: "North Campus" }, "North Campus")).toEqual(
      candidates.find((candidate) => candidate.candidateId === "arctic"),
    );
    expect(matchStoredCandidate(candidates, null, "1 Arctic Avenue")).toEqual(
      candidates.find((candidate) => candidate.location.label === "1 Arctic Avenue"),
    );
    expect(matchStoredCandidate(candidates, { field: "origin", strategy: "delegate", candidateNumber: null, selectionText: null }, "either one")).toBe("delegate");
    expect(pickDelegatedCandidate(candidates, "delegate")?.candidateId).toBe(candidates[0]?.candidateId);
    expect(matchStoredCandidate(candidates, {
      field: "origin",
      strategy: "choose",
      candidateNumber: 1,
      selectionText: "1 Arctic Avenue",
    }, "Use 1 Arctic Avenue")).toEqual(
      candidates.find((candidate) => candidate.location.label === "1 Arctic Avenue"),
    );
  });

  it("drops unrelated geocoding leftovers for specific multi-word queries", () => {
    const calgary = place("calgary", "Calgary", 51.04, -114.07, "Calgary, AB, Canada");
    calgary.city = "Calgary";
    const gallery = place("gallery", "Vancouver Art Gallery", 49.28, -123.12, "Vancouver Art Gallery, Vancouver");
    expect(filterRelevantCandidates("Zqxw Plmno 99999 Unmappedville", [calgary])).toEqual([]);
    expect(filterRelevantCandidates("Vancouver Art Gallery", [gallery, calgary]).map((item) => item.id)).toEqual(["gallery"]);
    expect(filterRelevantCandidates("MUN", [gallery]).map((item) => item.id)).toEqual(["gallery"]);
    expect(shouldAutoSelect(rankCandidates("Zqxw Place", [calgary], null), "Zqxw Place")).toBe(false);
    const park = place("park", "City Hall Park", 45.43, -73.66, "City Hall Park, Montreal");
    park.city = "Montreal";
    expect(shouldAutoSelect(rankCandidates("Montreal City Hall", [park], null), "Montreal City Hall")).toBe(false);
    const airport = place("yyz", "Toronto Pearson Airport", 43.68, -79.63, "Toronto Pearson Airport");
    airport.city = "Toronto";
    expect(shouldAutoSelect(rankCandidates("Pearson Airport", [airport], null), "Pearson Airport")).toBe(true);
  });
});
