"use client";
// Settings › Account and the Delete account modal on fixtures for /dev/ui/account/delete?state= (phase-10 plan §4.0
// "Demo routes", §4.12, §4.13): the real views inside the real Settings shell, no requests, no Clerk. For the design
// states real data cannot reach on demand (a deletion in flight, a failed delete, the `deleted` view before the
// sign-out, the username race banner, the email code step). Real data covers the rest in the e2e specs.
//
//   default | active_sub | typed | deleting | error | deleted     the modal over the Account page
//   account | account_verifying_email | account_exporting | account_error   the page alone
// `stress=1` uses the longest copy (20-character username, five-digit counts) for the 150 % zoom checks.
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DeletionPreview, ExportStatusDTO } from "@repo/contracts/http/account";
import { ChromeProvider } from "@/components/shell/chrome-context";
import { PrefsContext, createPrefsStore, defaultSections } from "@/lib/prefs/store";
import { SettingsProviders } from "@/features/settings/SettingsProviders";
import { SettingsShell } from "@/features/settings/SettingsShell";
import { AccountLayout, DeleteRowView, DisplayRowView, GoogleRowView, PasswordRowView, PrivacyGroup, RaceBanner } from "./AccountRows";
import { DeleteAccountView } from "./DeleteAccountDialog";
import { EmailRowView } from "./EmailChange";
import { ExportRowView } from "./ExportRow";
import { exportRowView, usernameHint, type DeleteState } from "./model";
import { UsernameRowView } from "./UsernameField";
import { VisibilityRowView } from "./VisibilityControl";
import "./account.css";

/** The fixed instant every demo state is drawn at (so dates in the copy never drift). */
export const DEMO_NOW = new Date("2026-11-02T10:00:00.000Z");
const FMT = { timeZone: "Europe/London" };

export function demoPreview(state: string, stress: boolean): DeletionPreview {
  return {
    username: stress ? "knightowl_88_longest" : "knightowl_88",
    emailMasked: "r••••@gmail.com",
    counts: stress ? { games: 41_234, mistakes: 12_345, linkedAccounts: 2 } : { games: 412, mistakes: 41, linkedAccounts: 2 },
    membership: { active: state === "active_sub", inTrial: false, periodEnd: state === "active_sub" ? "2026-11-30T10:00:00.000Z" : null, managedBy: state === "active_sub" ? "web" : null },
    blockers: [],
  };
}

export function demoExport(state: string): ExportStatusDTO {
  if (state === "account_exporting") {
    return { ref: "cdemoexport0000000000000", status: "running", requestedAt: DEMO_NOW.toISOString(), readyAt: null, expiresAt: null, nextAllowedAt: null };
  }
  return { ref: null, status: "none", requestedAt: null, readyAt: null, expiresAt: null, nextAllowedAt: null };
}

const DELETE_STATES = new Set<DeleteState>(["default", "active_sub", "typed", "deleting", "error", "deleted"]);

function Frame({ children }: { children: React.ReactNode }) {
  const [qc] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, enabled: false } } }));
  const [store] = useState(() => createPrefsStore("demo", { play: {}, version: 1, updatedAt: null, sections: defaultSections() }));
  return (
    <QueryClientProvider client={qc}>
      <ChromeProvider mode="shell">
        <PrefsContext value={store}>
          <SettingsProviders sections={defaultSections()}>
            <div className="h-dvh">
              <SettingsShell
                member
                trainingOn
                summaries={{ account: "r••••@gmail.com", connected: "Chess.com linked", membership: "Coaching · monthly", training: "10 a day · 5 new · 08:00" }}
                profileHref="/profile"
                displayName="knightowl_88"
                forcedSection="account"
              >
                {children}
              </SettingsShell>
            </div>
          </SettingsProviders>
        </PrefsContext>
      </ChromeProvider>
    </QueryClientProvider>
  );
}

/** `/dev/ui/account/delete?state=`. */
export function AccountDemo({ state, stress }: { state: string; stress: boolean }) {
  const deleteState = DELETE_STATES.has(state as DeleteState) ? (state as DeleteState) : null;
  const preview = demoPreview(state, stress);
  const username = preview.username;
  const [typed, setTyped] = useState(state === "typed" || state === "deleting" || state === "error" ? username : "");
  const [vis, setVis] = useState<"public" | "private">("public");
  return (
    <Frame>
      <AccountLayout
        banner={state === "account_error" ? <RaceBanner /> : null}
        email={
          <EmailRowView
            emailMasked="r••••@gmail.com"
            phase={state === "account_verifying_email" ? "verifying" : "idle"}
            newEmail="rohit.p@fastmail.com"
            code=""
            error={null}
            busy={false}
            resendIn={state === "account_verifying_email" ? 45 : 0}
          />
        }
        password={<PasswordRowView facts={{ passwordEnabled: true, googleMasked: "r••••@gmail.com" }} />}
        google={<GoogleRowView masked="r••••@gmail.com" />}
        username={
          <UsernameRowView
            username={username}
            editing={state === "account_error"}
            value={state === "account_error" ? "knightowl" : ""}
            hint={state === "account_error" ? { tone: "bad", text: "Taken", canSave: false, check: false } : usernameHint("", username, undefined, FMT)}
            saving={false}
          />
        }
        display={<DisplayRowView summary={`Rohit · ${username}`} />}
        visibility={<VisibilityRowView value={vis} onChange={setVis} />}
        privacy={<PrivacyGroup />}
        exportRow={<ExportRowView view={exportRowView(demoExport(state), DEMO_NOW, FMT)} />}
        deleteRow={<DeleteRowView />}
        overlays={
          deleteState ? (
            <DeleteAccountView
              open
              state={deleteState === "default" && typed === username ? "typed" : deleteState === "typed" && typed !== username ? "default" : deleteState}
              preview={preview}
              value={typed}
              emailMasked="r••••@gmail.com"
              onValue={setTyped}
            />
          ) : null
        }
      />
    </Frame>
  );
}
