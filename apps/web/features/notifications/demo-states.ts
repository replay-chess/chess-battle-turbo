// The `?state=` values of the Notifications demo routes (/dev/ui/account/{notify,notif-prompt}). A plain module: the
// demo registry reads them on the server, and a constant exported from a "use client" file reaches a Server Component
// as a client reference, not as the array (INTEGRATE-3: `d.states.includes is not a function` on both routes).
export const NOTIFY_DEMO_STATES = ["push_off", "enabled", "denied", "ios_install", "asking", "unsupported", "tz_mismatch"] as const;
export const PROMPT_DEMO_STATES = ["ask", "waiting", "granted", "denied", "ios_install_first"] as const;
