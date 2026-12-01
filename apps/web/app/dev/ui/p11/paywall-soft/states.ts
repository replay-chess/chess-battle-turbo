// The V3PaywallSoft demo states (a plain module, read by the server page; see ../pricing/states.ts).
export const PAYWALL_SOFT_STATES = ["under_limit", "limit_reached", "sheet_open"] as const;
export type PaywallSoftState = (typeof PAYWALL_SOFT_STATES)[number];
