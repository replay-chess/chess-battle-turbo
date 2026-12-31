"use client";
// `/?account=deleted` (phase-10 plan §4.13 `deleted`: "also rendered by `/?account=deleted`"): after the deletion the
// browser signs out and lands on the home page, which repeats "Account deleted" once. A tiny island for P11's static
// home (no Clerk, no TanStack Query there): it reads the query string after mount and only then loads the dialog
// (next/dynamic), so the home page's first load carries a few hundred bytes, not the dialog. The masked address comes
// from sessionStorage (written by the Delete account modal just before the sign-out); without it the copy names none.
import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { DELETED_EMAIL_STORAGE_KEY } from "./model";

const AccountDeletedDialog = dynamic(() => import("./AccountDeletedDialog"), { ssr: false });

export const ACCOUNT_DELETED_PARAM = "account";
export const ACCOUNT_DELETED_VALUE = "deleted";

function readMasked(): string {
  try {
    const v = window.sessionStorage.getItem(DELETED_EMAIL_STORAGE_KEY) ?? "";
    window.sessionStorage.removeItem(DELETED_EMAIL_STORAGE_KEY);
    return v;
  } catch {
    return "";
  }
}

export function AccountDeletedNotice() {
  const [masked, setMasked] = useState<string | null>(null);
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get(ACCOUNT_DELETED_PARAM) !== ACCOUNT_DELETED_VALUE) return;
    // Reading the URL and storage is client-only; this runs once after mount.
    setMasked(readMasked());
  }, []);
  if (masked === null) return null;
  return (
    <AccountDeletedDialog
      masked={masked}
      onClose={() => {
        const url = new URL(window.location.href);
        url.searchParams.delete(ACCOUNT_DELETED_PARAM);
        window.history.replaceState(null, "", url);
        setMasked(null);
      }}
    />
  );
}
