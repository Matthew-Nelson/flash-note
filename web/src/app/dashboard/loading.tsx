export default function Loading() {
  return (
    <>
      <div aria-hidden="true" className="h-fn-bar border-b border-fn-border bg-fn-bg-card" />
      <div className="p-4 sm:px-6 max-w-6xl w-full space-y-4 animate-pulse" role="status" aria-label="Loading dashboard">
        <span className="sr-only">Loading dashboard</span>
        <div className="h-8 rounded-fn-sm bg-fn-bg-secondary" />
        <div className="h-10 rounded-fn-sm bg-fn-bg-secondary" />
        <div className="h-8 rounded-fn-sm bg-fn-bg-secondary" />
      </div>
    </>
  );
}
