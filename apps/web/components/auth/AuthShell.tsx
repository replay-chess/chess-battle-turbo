// The auth shell (phase-11 plan S11–S15, D4; boards V3SignIn, V3iPhoneSignIn, V3iPadSignIn and the sign-up, verify and
// reset boards). One viewport (`data-rc-lock`): desktop and iPad landscape are the two-column split (aside + form);
// iPad portrait a bar, the board card and the form; phones a bar and the form (auth.css). Server component: the form
// inside is the page's client island.
import "./auth.css";
import Link from "next/link";
import { X } from "lucide-react";
import { AuthAside, AuthCard, AuthLogo } from "./AuthAside";
import type { AuthAsideModel } from "./aside-model";
import { SkipLink } from "@/components/marketing/SkipLink";

export type AuthShellProps = {
  aside: AuthAsideModel;
  /** The close X on phones and iPad portrait: the public page the visitor came from, else `/`. */
  closeHref: string;
  children: React.ReactNode;
  "data-testid"?: string;
};

export function AuthShell({ aside, closeHref, children, "data-testid": testId = "auth-shell" }: AuthShellProps) {
  return (
    <div className="auth" data-rc-lock="" data-testid={testId}>
      <SkipLink target="auth-main" />
      <AuthAside model={aside} />
      <div className="auth-bar" data-testid="auth-bar">
        <AuthLogo size="md" />
        <span className="flex-auto" />
        <Link href={closeHref} aria-label="Close" className="flex size-11 items-center justify-center text-cb-text" prefetch={false}>
          <X aria-hidden="true" className="size-5" />
        </Link>
      </div>
      <main id="auth-main" tabIndex={-1} className="auth-main">
        <AuthCard model={aside} />
        {children}
      </main>
    </div>
  );
}
