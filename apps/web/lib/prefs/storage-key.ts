// The localStorage key of the synced preferences (P9's `rc:prefs:v1`), in a module without "use client" so the
// server-side bootstrap script (./bootstrap.ts) and the client store (./store.ts) share the value.
export const PREFS_STORAGE_KEY = "rc:prefs:v1";
