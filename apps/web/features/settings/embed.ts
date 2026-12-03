"use client";
// Inside the Settings shell (phase-10 plan §4.14 "Connected accounts (adopted)"): sections that render their own page
// frame elsewhere (P4's ConnectedFrame; later Account and Membership) render only their panel when this is true.
import { createContext, useContext } from "react";

export const SettingsEmbedContext = createContext(false);

export function useInSettingsShell(): boolean {
  return useContext(SettingsEmbedContext);
}
