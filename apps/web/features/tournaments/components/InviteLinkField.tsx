"use client";
// The lobby's invite link (phase-12 plan §4.3 "Interactions"): the link read-only, [Copy] → clipboard, the label reads
// "Copied" for 2 s and the toast "Invite link copied". The link is the server's `me.inviteUrl` (built from
// NEXT_PUBLIC_SITE_URL, playchess.tech in production); it is shown without its protocol, as the board does.
import { useEffect, useState } from "react";
import { Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { notify } from "@/components/ui/toast";
import { TOURNAMENT_BUTTONS as B, TOURNAMENT_COPY as C, TOURNAMENT_HEADINGS as H } from "../copy";

export const COPIED_MS = 2_000;

export async function copyInviteLink(url: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(url);
    notify.success(C.copiedToast, { id: "tn-toast-invite-copied" });
    return true;
  } catch {
    return false;
  }
}

export function InviteLinkField({ url, copiedAt, onCopy }: { url: string; copiedAt?: number | null; onCopy?: () => void }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(t);
  }, [copied]);
  // The lobby's `C` shortcut copies too: it bumps `copiedAt`.
  useEffect(() => {
    if (copiedAt) setCopied(true);
  }, [copiedAt]);
  return (
    <div className="tn-invite" data-testid="invite-link">
      <span className="tn-lbl" id="tn-invite-l">
        {H.inviteLink}
      </span>
      <code aria-labelledby="tn-invite-l" title={url}>
        {url.replace(/^https?:\/\//, "")}
      </code>
      <Button
        variant="secondary"
        iconStart={<Copy aria-hidden="true" />}
        onClick={async () => {
          if (!(await copyInviteLink(url))) return;
          setCopied(true);
          onCopy?.();
        }}
        data-testid="invite-copy"
      >
        {copied ? B.copied : B.copy}
      </Button>
    </div>
  );
}
