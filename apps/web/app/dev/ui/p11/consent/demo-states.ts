// The consent design states (boards V3CookieConsent, V3iPhoneCookie, V3iPadPCookie). A plain module: the server page
// reads the list, the client demo the type (a "use client" module's non-component exports are references on the server).
export const CONSENT_DEMO_STATES = ["bar", "preferences", "saved", "gone"] as const;
export type ConsentDemoState = (typeof CONSENT_DEMO_STATES)[number];
