// The Phase 10 sections of a preferences document as the client store holds them (zod-free shape: the five sections,
// defaults filled by the server read). Shared by <PrefsBootstrap> and the Settings layout seed.
import type { PrefsData } from "@repo/contracts/http/preferences";
import { prefsSectionDefaults } from "@repo/contracts/http/preferences.plain";
import type { SectionPrefs } from "./store";

export function sectionsSeedOf(data: Pick<PrefsData, "prefs"> | null | undefined): SectionPrefs {
  if (!data) return JSON.parse(JSON.stringify(prefsSectionDefaults())) as SectionPrefs;
  const { board, pieces, sound, appearance, notifications } = data.prefs;
  return JSON.parse(JSON.stringify({ board, pieces, sound, appearance, notifications })) as SectionPrefs;
}
