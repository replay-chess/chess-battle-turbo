// The consent slot's hydration marker (ConsentSlotReady.tsx sets it; ConsentBar.tsx waits for it). Plain constants so
// the server component that renders the slot and the lazy bar share them without pulling either one's code.
export const CONSENT_SLOT_READY_ATTR = "data-rc-slot-ready";
export const CONSENT_SLOT_READY_EVENT = "rc:consent-slot-ready";
