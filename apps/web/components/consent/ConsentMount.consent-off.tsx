// The consent root's mount, NEXT_PUBLIC_CONSENT_BAR OFF (the default; interface check R0.1): nothing, and nothing of
// the consent UI is compiled. Variant point (config/build/p11.mjs, tag `consent`): a build with the switch on compiles
// ./ConsentMount.consent-on.tsx instead. Both root layouts (app/_p11/root.p11-{off,on}.tsx) render <ConsentMount />.

export function ConsentMount() {
  return null;
}
