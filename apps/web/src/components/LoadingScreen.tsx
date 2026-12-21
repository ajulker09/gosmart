import { BrandMark } from "./BrandMark";

export function LoadingScreen() {
  return (
    <main className="grid min-h-screen place-items-center bg-slate-50 px-6">
      <div className="flex flex-col items-center gap-6" role="status">
        <BrandMark />
        <span className="h-7 w-7 animate-spin rounded-full border-2 border-slate-200 border-t-blue-600" />
        <span className="sr-only">Checking your session</span>
      </div>
    </main>
  );
}
