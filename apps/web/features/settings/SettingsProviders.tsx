"use client";
// The Settings layout's client wrapper: the server's sections as `usePrefs`' server snapshot (no hydration mismatch
// before the app store takes over) and the "inside the shell" flag for embedded sections.
import { PrefsSeedContext, type SectionPrefs } from "@/lib/prefs/store";
import { SettingsEmbedContext } from "./embed";

export function SettingsProviders({ sections, children }: { sections: SectionPrefs; children: React.ReactNode }) {
  return (
    <PrefsSeedContext value={sections}>
      <SettingsEmbedContext value>{children}</SettingsEmbedContext>
    </PrefsSeedContext>
  );
}
