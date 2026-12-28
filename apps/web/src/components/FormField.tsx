import type { ComponentPropsWithoutRef } from "react";

interface FormFieldProps extends ComponentPropsWithoutRef<"input"> {
  id: string;
  label: string;
  error?: string | undefined;
}

export function FormField({
  id,
  label,
  error,
  className = "",
  ...inputProps
}: FormFieldProps) {
  const errorId = `${id}-error`;

  return (
    <div>
      <label
        htmlFor={id}
        className="mb-1.5 block text-sm font-medium text-slate-700"
      >
        {label}
      </label>
      <input
        {...inputProps}
        id={id}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? errorId : undefined}
        className={`w-full rounded-lg border bg-white px-3.5 py-2.5 shadow-xs text-sm text-slate-900 outline-none transition-colors placeholder:text-slate-400 focus:ring-3 ${
          error
            ? "border-red-500 focus:border-red-600 focus:ring-red-100"
            : "border-slate-200 hover:border-slate-300 focus:border-blue-600 focus:ring-blue-100"
        } ${className}`}
      />
      {error ? (
        <p id={errorId} className="mt-1.5 text-xs text-red-600">
          {error}
        </p>
      ) : null}
    </div>
  );
}
