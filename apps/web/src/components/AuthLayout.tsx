import type { ReactNode } from "react";
import { BrandMark } from "./BrandMark";

interface AuthLayoutProps {
  children: ReactNode;
  title: string;
  description: string;
  footer: ReactNode;
}

export function AuthLayout({
  children,
  title,
  description,
  footer,
}: AuthLayoutProps) {
  return (
    <main className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5 sm:px-8">
          <BrandMark />
          <p className="hidden text-sm text-slate-500 sm:block">
            Just say where. We'll handle the rest.
          </p>
        </div>
      </header>

      <section className="flex min-h-[calc(100vh-4rem)] items-center justify-center px-5 py-10 sm:px-8">
        <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900 sm:text-[1.75rem]">
              {title}
            </h1>
            <p className="mt-2 leading-6 text-slate-600">{description}</p>
            <div className="mt-7">{children}</div>
            <div className="mt-7 border-t border-slate-100 pt-6 text-center text-sm text-slate-600">
              {footer}
            </div>
        </div>
      </section>
    </main>
  );
}
