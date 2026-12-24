"use client";
// Settings › Account (phase-10 plan §4.12, §5.2 "Settings › Account"; board V4SettingsAccount). First paint comes from
// the page's RSC (the masked email, the own profile in `qk.profile.mine()` and the export status in
// `qk.account.exportStatus()`); the Clerk-only facts (password set, the Google account) arrive with `useUser()` after
// mount. The `export:ready` frame keeps the export row live (lib/realtime/handlers/account.ts). The Delete account
// modal opens at `?modal=delete-account` (a pushState entry: Back closes it) and loads with next/dynamic, as does the
// password dialog.
import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { useUser } from "@clerk/nextjs";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CONSENT_BAR } from "@/lib/p11/switches";
import { useAccountEvents } from "@/lib/realtime/handlers/account";
import { AccountLayout, DeleteRowView, DisplayRowView, GoogleRowView, PasswordRowView, PrivacyGroup, RaceBanner, type ClerkFacts } from "./AccountRows";
import type { DateFmt } from "./copy";
import { AiPermissionRow } from "./AiPermissionRow";
import { deletionPreviewQuery, myProfileQuery } from "./data";
import { EmailChange } from "./EmailChange";
import { ExportRow } from "./ExportRow";
import { DELETE_MODAL_PARAM, DELETE_MODAL_VALUE, maskAddress } from "./model";
import { UsernameField } from "./UsernameField";
import { VisibilityControl } from "./VisibilityControl";
import "./account.css";

const DeleteAccountDialog = dynamic(() => import("./DeleteAccountDialog"), { ssr: false });
const PasswordDialog = dynamic(() => import("./PasswordDialog"), { ssr: false });

type ExternalAccount = { provider?: string; emailAddress?: string };

function clerkFactsOf(user: { passwordEnabled?: boolean; externalAccounts?: readonly ExternalAccount[] } | null | undefined): ClerkFacts | null {
  if (!user) return null;
  const google = user.externalAccounts?.find((a) => a.provider === "google" || a.provider === "oauth_google");
  return { passwordEnabled: !!user.passwordEnabled, googleMasked: google?.emailAddress ? maskAddress(google.emailAddress) : null };
}

/** `?modal=delete-account` as state: opening pushes an entry (Back closes it), closing pops it or replaces the URL. */
function useDeleteModal(): [boolean, () => void, () => void] {
  const params = useSearchParams();
  const open = params.get(DELETE_MODAL_PARAM) === DELETE_MODAL_VALUE;
  const pushed = useRef(false);
  const show = () => {
    const url = new URL(window.location.href);
    url.searchParams.set(DELETE_MODAL_PARAM, DELETE_MODAL_VALUE);
    window.history.pushState(null, "", url);
    pushed.current = true;
  };
  const hide = () => {
    if (pushed.current) {
      pushed.current = false;
      window.history.back();
      return;
    }
    const url = new URL(window.location.href);
    url.searchParams.delete(DELETE_MODAL_PARAM);
    window.history.replaceState(null, "", url);
  };
  return [open, show, hide];
}

export type AccountSectionProps = {
  emailMasked: string;
  fmt: DateFmt;
  consentBar?: boolean;
  /** Whether the AI coach is allowed; null while the website does not ask (COACH_AI_PERMISSION, the default). */
  aiAllowed?: boolean | null;
};

export function AccountSection({ emailMasked, fmt, consentBar = CONSENT_BAR, aiAllowed = null }: AccountSectionProps) {
  useAccountEvents();
  const qc = useQueryClient();
  const { user } = useUser();
  const facts = clerkFactsOf(user as never);
  const profile = useQuery(myProfileQuery());
  const [race, setRace] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [deleteOpen, openDelete, closeDelete] = useDeleteModal();
  const exportRef = useRef<HTMLButtonElement | HTMLAnchorElement>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);
  // Where the focus goes once the modal has closed (it unmounts with the URL): back to Delete account, or to the
  // export row after "Download your data first".
  const [focusAfter, setFocusAfter] = useState<"export" | "delete" | null>(null);

  useEffect(() => {
    if (!focusAfter || deleteOpen) return;
    const t = setTimeout(() => {
      const el = focusAfter === "export" ? exportRef.current : deleteRef.current;
      el?.focus();
      el?.scrollIntoView({ block: "nearest" });
      setFocusAfter(null);
    }, 0);
    return () => clearTimeout(t);
  }, [focusAfter, deleteOpen]);

  const p = profile.data;
  const display = p ? [p.displayName, p.username].filter(Boolean).join(" · ") : "";
  return (
    <AccountLayout
      banner={race ? <RaceBanner /> : null}
      email={<EmailChange emailMasked={emailMasked} />}
      password={<PasswordRowView facts={facts} onOpen={() => setPasswordOpen(true)} />}
      google={facts?.googleMasked ? <GoogleRowView masked={facts.googleMasked} /> : null}
      username={<UsernameField fmt={fmt} onRace={setRace} />}
      display={<DisplayRowView summary={display} />}
      visibility={<VisibilityControl />}
      privacy={
        consentBar || aiAllowed !== null ? <PrivacyGroup cookies={consentBar}>{aiAllowed !== null ? <AiPermissionRow allowed={aiAllowed} /> : null}</PrivacyGroup> : null
      }
      exportRow={<ExportRow fmt={fmt} focusRef={exportRef} />}
      deleteRow={<DeleteRowView ref={deleteRef} onOpen={openDelete} onIntent={() => void qc.prefetchQuery(deletionPreviewQuery())} />}
      overlays={
        <>
          {deleteOpen ? (
            <DeleteAccountDialog
              open={deleteOpen}
              onClose={() => {
                closeDelete();
                setFocusAfter("delete");
              }}
              onDownloadFirst={() => {
                closeDelete();
                setFocusAfter("export");
              }}
            />
          ) : null}
          {passwordOpen ? <PasswordDialog open={passwordOpen} onOpenChange={setPasswordOpen} /> : null}
        </>
      }
    />
  );
}
