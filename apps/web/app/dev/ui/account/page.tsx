import type { Metadata } from "next";
import Link from "next/link";
import { GalleryFrame } from "../_components/Specimen";
import { ACCOUNT_SCREEN_KEYS, ACCOUNT_SCREENS } from "./screens";

export const metadata: Metadata = { title: "Account Demos", robots: { index: false, follow: false } };

/**
 * `/dev/ui/account` (phase-10 plan §4.0 "Demo routes", §13 WP0 task 0.7): the index of the account-area demo screens,
 * each linking to its state list at `/dev/ui/account/{screen}`. Fails closed outside dev/test (app/dev/layout.tsx).
 */
export default function AccountDemoIndexPage() {
  return (
    <GalleryFrame title="Account Demos">
      <ul className="flex flex-col gap-1" data-testid="account-demo-screens">
        {ACCOUNT_SCREEN_KEYS.map((key) => {
          const demo = ACCOUNT_SCREENS[key];
          return (
            <li key={key} className="flex flex-wrap items-baseline gap-x-3">
              <Link className="inline-flex min-h-11 items-center font-mono text-label underline" href={`/dev/ui/account/${key}`} prefetch={false}>
                {key}
              </Link>
              <span className="text-body text-cb-text-soft">
                {demo.title} · {demo.states.length} states · {demo.built ? "built" : `not built yet (${demo.owner})`}
              </span>
            </li>
          );
        })}
      </ul>
    </GalleryFrame>
  );
}
