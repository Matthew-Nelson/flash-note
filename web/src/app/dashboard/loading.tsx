export default function Loading() {
  return (
    <div className="p-4 sm:p-8 max-w-6xl mx-auto w-full space-y-6 animate-pulse" role="status" aria-label="Loading dashboard">
      <span className="sr-only">Loading dashboard</span>
      {/* Banner skeleton */}
      <div className="h-14 rounded-fn-lg bg-fn-bg-secondary" />
      <div className="h-64 rounded-fn-lg bg-fn-bg-secondary" />
      <div className="space-y-3">
        <div className="h-16 rounded-fn-sm bg-fn-bg-secondary" />
        <div className="h-16 rounded-fn-sm bg-fn-bg-secondary" />
        <div className="h-16 rounded-fn-sm bg-fn-bg-secondary" />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="h-28 rounded-fn-lg bg-fn-bg-secondary" />
        <div className="h-28 rounded-fn-lg bg-fn-bg-secondary" />
      </div>
    </div>
  );
}
