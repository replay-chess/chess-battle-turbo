"use client";

// next-themes for the whole app. `enableSystem` lets Phase 10's Appearance setting choose "Match system" (plan §4.9);
// the default stays Light and the storage key stays `chess-battle-theme`, so with `account-v3` off nothing changes
// (no legacy control ever stores "system"). With the flag on, the synced `prefs.appearance.theme` is the authority:
// the pre-paint bootstrap writes the class and this key (lib/prefs/bootstrap.ts) and <PrefsRoot> keeps next-themes
// and the preference in step both ways (lib/prefs/PrefsRoot.tsx), so the palette's theme toggle syncs too.
import { ThemeProvider as NextThemesProvider } from "next-themes";

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme="light"
      storageKey="chess-battle-theme"
      enableSystem
    >
      {children}
    </NextThemesProvider>
  );
}
