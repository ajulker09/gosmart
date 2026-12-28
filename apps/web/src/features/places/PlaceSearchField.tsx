import type { LocationResult } from "@gosmart/shared";
import { useEffect, useId, useState } from "react";
import { autocompletePlaces } from "../../api/places";

interface PlaceSearchFieldProps {
  label: string;
  marker?: "origin" | "destination" | "stop";
  placeholder: string;
  initialQuery?: string;
  value: LocationResult | null;
  onSelect: (location: LocationResult | null) => void;
}

export function PlaceSearchField({
  label,
  marker = "origin",
  placeholder,
  value,
  initialQuery = "",
  onSelect,
}: PlaceSearchFieldProps) {
  const inputId = useId();
  const listId = useId();
  const [query, setQuery] = useState(value?.label ?? "");
  const [suggestions, setSuggestions] = useState<LocationResult[]>([]);
  const [status, setStatus] = useState<"idle" | "loading" | "empty" | "error">(
    "idle",
  );
  const [isFocused, setIsFocused] = useState(false);

  useEffect(() => setQuery(value?.label ?? initialQuery), [value, initialQuery]);

  useEffect(() => {
    const normalized = query.trim();
    if (normalized.length < 2 || normalized === value?.label) {
      setSuggestions([]);
      setStatus("idle");
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setStatus("loading");
      void autocompletePlaces(normalized, controller.signal)
        .then((locations) => {
          setSuggestions(locations);
          setStatus(locations.length ? "idle" : "empty");
        })
        .catch((error: unknown) => {
          if (error instanceof DOMException && error.name === "AbortError") return;
          setSuggestions([]);
          setStatus("error");
        });
    }, 300);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, value?.label]);

  const showMenu =
    isFocused &&
    query.trim().length >= 2 &&
    (suggestions.length > 0 || status !== "idle");

  return (
    <div className="relative min-w-0 flex-1">
      <label htmlFor={inputId} className="mb-1.5 block text-xs font-medium text-slate-600">
        {label}
      </label>
      <div className="relative">
        <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-3 flex items-center">
          <span className={`h-2.5 w-2.5 rounded-full border-2 bg-white ${
            marker === "destination" ? "border-red-500" : marker === "stop" ? "border-amber-500" : "border-blue-600"
          }`} />
        </span>
        <input
          id={inputId}
          value={query}
          placeholder={placeholder}
          autoComplete="off"
          role="combobox"
          aria-autocomplete="list"
          aria-controls={listId}
          aria-expanded={showMenu}
          onFocus={() => setIsFocused(true)}
          onBlur={() => window.setTimeout(() => setIsFocused(false), 100)}
          onChange={(event) => {
            setQuery(event.target.value);
            if (value) onSelect(null);
          }}
          className="field h-10 truncate pr-3 pl-8"
        />
      </div>

      {showMenu ? (
        <div
          id={listId}
          role="listbox"
          className="absolute top-full right-0 left-0 z-30 mt-1.5 max-h-72 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-popover"
        >
          {status === "loading" ? (
            <p role="status" className="flex items-center gap-2 px-3 py-2.5 text-sm text-slate-500">
              <span aria-hidden="true" className="spinner text-blue-600" />
              Searching…
            </p>
          ) : status === "empty" ? (
            <p className="px-3 py-2.5 text-sm text-slate-500">No places found.</p>
          ) : status === "error" ? (
            <p role="alert" className="px-3 py-2.5 text-sm text-red-700">
              Place search is unavailable. Please try again.
            </p>
          ) : (
            suggestions.map((suggestion) => (
              <button
                key={suggestion.id}
                type="button"
                role="option"
                aria-selected="false"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setQuery(suggestion.label);
                  setSuggestions([]);
                  setStatus("idle");
                  setIsFocused(false);
                  onSelect(suggestion);
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-slate-100 focus:bg-slate-100 focus:outline-none"
              >
                <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4 shrink-0 text-slate-400" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M19 10c0 5-7 11-7 11s-7-6-7-11a7 7 0 1 1 14 0Z" />
                  <circle cx="12" cy="10" r="2.5" />
                </svg>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-slate-900">
                    {suggestion.name ?? suggestion.addressLine1 ?? suggestion.label}
                  </span>
                  {(suggestion.name || suggestion.addressLine1) && (
                    <span className="mt-0.5 block truncate text-xs text-slate-500">
                      {suggestion.label}
                    </span>
                  )}
                </span>
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}
