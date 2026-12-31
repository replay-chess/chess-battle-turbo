// The `(app)` layout's PWA islands, NEXT_PUBLIC_PWA_V3 OFF (the default; interface check R0.1): nothing, and none of
// the install/update prompt or service-worker island code is compiled (today's registration stays in the root).
// Variant point (config/build/p11.mjs, tag `pwa`): a build with the switch on compiles ./app-pwa.pwa-on.tsx instead.

export function AppPwaRoots({ userRef }: { userRef: string | null }) {
  void userRef;
  return null;
}
