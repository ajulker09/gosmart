export function BrandMark() {
  return (
    <div className="flex items-center gap-2.5" aria-label="GoSmart">
      <span className="grid h-8 w-8 place-items-center rounded-lg bg-blue-600 text-white shadow-xs">
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          className="h-[18px] w-[18px]"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z" />
          <circle cx="12" cy="10" r="2.5" />
        </svg>
      </span>
      <span className="text-lg font-semibold tracking-tight text-slate-900">
        GoSmart
      </span>
    </div>
  );
}
