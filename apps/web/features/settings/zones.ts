// The time-zone list of Settings › Training (phase-10 plan §4.18 "Time zone": the IANA list grouped by UTC offset).
// Browsers list zones by their ICU/CLDR names, some of which are IANA's old aliases (Chromium and Node answer
// `Asia/Calcutta`, not `Asia/Kolkata`, from both `Intl.supportedValuesOf("timeZone")` and `resolvedOptions()`).
// The list and the device zone are shown and stored under the current IANA name, so a member in India sees and keeps
// "Asia/Kolkata", and a device reporting the old alias does not offer "Use this device's zone" for the same zone.
// Both spellings are valid `Intl` zones, so a stored alias (written before this list, e.g. by P5's default-zone
// capture) still works everywhere; the list keeps a stored value it does not know.

/** ICU/CLDR alias → current IANA name (the aliases V8/ICU still return). */
export const ZONE_ALIASES: Readonly<Record<string, string>> = {
  "Asia/Calcutta": "Asia/Kolkata",
  "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Asia/Rangoon": "Asia/Yangon",
  "Europe/Kiev": "Europe/Kyiv",
  "Atlantic/Faeroe": "Atlantic/Faroe",
  "America/Godthab": "America/Nuuk",
  "Pacific/Truk": "Pacific/Chuuk",
  "Pacific/Ponape": "Pacific/Pohnpei",
  "Pacific/Enderbury": "Pacific/Kanton",
  "America/Buenos_Aires": "America/Argentina/Buenos_Aires",
  "America/Catamarca": "America/Argentina/Catamarca",
  "America/Cordoba": "America/Argentina/Cordoba",
  "America/Jujuy": "America/Argentina/Jujuy",
  "America/Mendoza": "America/Argentina/Mendoza",
  "America/Indianapolis": "America/Indiana/Indianapolis",
  "America/Louisville": "America/Kentucky/Louisville",
};

/** The current IANA name of a zone (unchanged when it is not a known alias). */
export function canonicalZone(zone: string): string {
  return ZONE_ALIASES[zone] ?? zone;
}

/** Every zone the list offers: canonical names, no duplicates, and the stored zone kept even when the list lacks it. */
export function zoneList(supported: readonly string[], current: string): string[] {
  const out = new Set(supported.map(canonicalZone));
  if (current) out.add(current);
  return [...out];
}

/** The browser's zone list (empty where `Intl.supportedValuesOf` is missing). */
export function supportedZones(): string[] {
  try {
    return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    return [];
  }
}

/** This device's zone under its current IANA name, or null. */
export function deviceZone(): string | null {
  try {
    const z = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return z ? canonicalZone(z) : null;
  } catch {
    return null;
  }
}

/** True when two zone names are the same zone (an alias and its current name). */
export function sameZone(a: string, b: string): boolean {
  return canonicalZone(a) === canonicalZone(b);
}
