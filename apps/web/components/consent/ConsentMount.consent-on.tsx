// The consent root's mount, NEXT_PUBLIC_CONSENT_BAR ON (phase-11 plan D6, §4 S21): WP-G's ConsentRoot.
// Variant point: compiled in place of ./ConsentMount.consent-off.tsx (config/build/p11.mjs, tag `consent`).
import { ConsentRoot } from "./ConsentRoot";

export function ConsentMount() {
  return <ConsentRoot />;
}
