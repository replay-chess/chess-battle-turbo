"use client";
// The signed-in tab's account islands, loaded after hydration (FIX-1): the milestone/bank-add listener
// (<AccountUserEvents/>) and the notification prompt's app-wide host (<NotifPromptHost/>). Both render nothing until
// something happens, so neither belongs in the (app) layout's first-load JS of every page (the blocking bundle
// budgets); `ssr: false` keeps them out of the server render too. Rendered by <PrefsBootstrap> (account-v3 only).
import dynamic from "next/dynamic";

const AccountUserEvents = dynamic(() => import("./AccountUserEvents").then((m) => m.AccountUserEvents), { ssr: false });
const NotifPromptHost = dynamic(() => import("@/features/notifications/NotifPromptHost").then((m) => m.NotifPromptHost), { ssr: false });

export function AccountIslands({ vapidPublicKey, timeZone }: { vapidPublicKey: string | null; timeZone: string }) {
  return (
    <>
      <AccountUserEvents />
      <NotifPromptHost vapidPublicKey={vapidPublicKey} timeZone={timeZone} />
    </>
  );
}
