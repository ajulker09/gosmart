import type { LocationResult } from "@gosmart/shared";
import { useEffect, useId, useState } from "react";
import { autocompletePlaces } from "../../api/places";

interface PlaceSearchFieldProps {
  label: string;
  placeholder: string;
  initialQuery?: string;
  value: LocationResult | null;
  onSelect: (location: LocationResult | null) => void;
}

export function PlaceSearchField({
  label,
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
      <label htmlFor={inputId} className="mb-1 block text-xs font-medium text-slate-600">
        {label}
      </label>
      <div className="relative">
        <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-blue-600">
          <span className="h-2.5 w-2.5 rounded-full border-2 border-current bg-white" />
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
          className="h-11 w-full rounded-md border border-slate-300 bg-white pr-3 pl-9 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-blue-600 focus:ring-2 focus:ring-blue-100"
        />
      </div>

      {showMenu ? (
        <div
          id={listId}
          role="listbox"
          className="absolute top-full right-0 left-0 z-30 mt-1 overflow-hidden rounded-md border border-slate-200 bg-white shadow-lg"
        >
          {status === "loading" ? (
            <p role="status" className="px-4 py-3 text-sm text-slate-500">Searching…</p>
          ) : status === "empty" ? (
            <p className="px-4 py-3 text-sm text-slate-500">No places found.</p>
          ) : status === "error" ? (
            <p role="alert" className="px-4 py-3 text-sm text-red-700">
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
                className="block w-full border-b border-slate-100 px-4 py-3 text-left last:border-0 hover:bg-blue-50 focus:bg-blue-50 focus:outline-none"
              >
                <span className="block truncate text-sm font-medium text-slate-900">
                  {suggestion.name ?? suggestion.addressLine1 ?? suggestion.label}
                </span>
                {(suggestion.name || suggestion.addressLine1) && (
                  <span className="mt-0.5 block truncate text-xs text-slate-500">
                    {suggestion.label}
                  </span>
                )}
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}
