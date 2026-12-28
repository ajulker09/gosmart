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
    <main className="min-h-screen bg-slate-100 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-5 sm:px-8">
          <BrandMark />
          <p className="hidden text-sm text-slate-500 sm:block">
            Just say where. We'll handle the rest.
          </p>
        </div>
      </header>

      <section className="flex min-h-[calc(100vh-3.5rem)] items-center justify-center px-5 py-10 sm:px-8">
        <div className="card w-full max-w-md p-6 sm:p-8">
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
              {title}
            </h1>
            <p className="mt-2 text-sm leading-6 text-slate-600">{description}</p>
            <div className="mt-7">{children}</div>
            <div className="mt-7 border-t border-slate-100 pt-6 text-center text-sm text-slate-600">
              {footer}
            </div>
        </div>
      </section>
    </main>
  );
}
