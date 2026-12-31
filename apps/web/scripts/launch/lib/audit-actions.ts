// The audit action that marks a database as live production (phase-13 plan §8.3 window step 17). open.ts writes it when
// the site opens; the capacity tools (lib/rehearsal-target.ts assertNotLive) refuse any database that holds it. One
// constant for both, so the writer and the guard can never drift apart (verify-1 re-run tests N2).
export const LAUNCH_OPENED_ACTION = "launch.opened";
