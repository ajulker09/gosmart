import { BrandMark } from "./BrandMark";

export function LoadingScreen() {
  return (
    <main className="grid min-h-screen place-items-center bg-slate-100 px-6">
      <div className="flex flex-col items-center gap-5" role="status">
        <BrandMark />
        <span className="h-5 w-5 animate-spin rounded-full border-2 border-slate-200 border-t-blue-600" />
        <span className="sr-only">Checking your session</span>
      </div>
    </main>
  );
}
