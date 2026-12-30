export default function Loading() {
  return (
    <>
      {/* TopBar placeholder */}
      <div className="sticky top-0 z-20 flex items-center h-fn-bar px-4 sm:px-6 border-b border-fn-border bg-fn-bg-card">
        <div className="h-7 w-40 rounded bg-fn-bg-secondary animate-pulse" />
      </div>

      <div className="flex-1 p-4 sm:px-6 animate-pulse" role="status" aria-label="Loading settings">
        <span className="sr-only">Loading settings</span>
        <div className="max-w-4xl space-y-3">
          {/* Account Information card */}
          <div className="card p-3 md:grid md:grid-cols-[12rem_minmax(0,1fr)] md:gap-4">
            <div className="h-6 w-40 rounded bg-fn-bg-secondary" />
            <div className="mt-2 md:mt-0 space-y-2">
              <div className="h-4 w-56 rounded bg-fn-bg-secondary" />
              <div className="h-4 w-48 rounded bg-fn-bg-secondary" />
              <div className="h-4 w-44 rounded bg-fn-bg-secondary" />
            </div>
          </div>

          {/* Change Password card */}
          <div className="card p-3 md:grid md:grid-cols-[12rem_minmax(0,1fr)] md:gap-4">
            <div className="h-6 w-36 rounded bg-fn-bg-secondary" />
            <div className="mt-2 md:mt-0 space-y-2">
              <div className="h-4 w-72 rounded bg-fn-bg-secondary" />
              <div className="h-8 w-44 rounded bg-fn-bg-secondary" />
            </div>
          </div>

          {/* Danger Zone card */}
          <div className="card p-3 md:grid md:grid-cols-[12rem_minmax(0,1fr)] md:gap-4">
            <div className="h-6 w-28 rounded bg-fn-bg-secondary" />
            <div className="mt-2 md:mt-0 space-y-2">
              <div className="h-4 w-64 rounded bg-fn-bg-secondary" />
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
