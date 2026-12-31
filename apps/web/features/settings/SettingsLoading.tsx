// Route loading for a Settings section (each section's loading.tsx re-exports this) (phase-10 plan §4.0 "Loading"): a panel-sized placeholder inside the shell's
// detail column, so the section replaces it without a shift. Server-rendered first paints never show it.
export function SettingsLoading() {
  return (
    <div className="st-panel" aria-busy="true" data-testid="settings-loading">
      <div className="st-phead">
        <span className="block h-6 w-40 animate-pulse bg-cb-fill motion-reduce:animate-none" />
      </div>
      <div className="st-body flex flex-col gap-4 pt-4">
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className="block h-11 w-full animate-pulse bg-cb-fill motion-reduce:animate-none" />
        ))}
      </div>
    </div>
  );
}
