"use client";
// The plain rows of Settings › Account (phase-10 plan §4.12; board V4SettingsAccount) and the page layout that orders
// the groups: Sign-in (email, password, Google), Identity (username, display name and photo, visibility), Privacy
// (cookie settings, only with P11's consent bar; the AI coach, only when the website asks for it), Your data (export, delete). Pure views: the connected rows
// (./EmailChange, ./UsernameField, ./VisibilityControl, ./ExportRow) and the demo (./AccountDemo) fill the slots.
import Link from "next/link";
import { Trash2, UserRound } from "lucide-react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/ui/tag";
import { openCookieSettings } from "@/components/consent/open-cookie-settings";
import { SettingGroup, SettingRow, SettingsDetail } from "@/features/settings/SettingsDetail";
import { ACCOUNT_COPY as C } from "./copy";
import { passwordDescription } from "./model";

export type ClerkFacts = {
  /** The member has a password (else "Set a password"). */
  passwordEnabled: boolean;
  /** The Google account the member signs in with, masked; null without one. */
  googleMasked: string | null;
};

export function PasswordRowView({ facts, onOpen }: { facts: ClerkFacts | null; onOpen?: () => void }) {
  return (
    <SettingRow id="ac-password" label={C.password} description={passwordDescription(facts)}>
      <Button variant="secondary" size="sm" onClick={onOpen} disabled={!facts} data-testid="account-password">
        {facts && !facts.passwordEnabled ? C.setPassword : C.changePassword}
      </Button>
    </SettingRow>
  );
}

export function GoogleRowView({ masked }: { masked: string }) {
  return (
    <SettingRow id="ac-google" label={C.google} description={C.googleSignedIn(masked)}>
      <Tag tone="good">{C.connected}</Tag>
    </SettingRow>
  );
}

export function DisplayRowView({ summary }: { summary: string }) {
  return (
    <SettingRow id="ac-display" label={C.displayAndPhoto} description={summary}>
      <Button asChild variant="secondary" size="sm">
        <Link href="/profile/edit" data-testid="account-edit-profile">
          {C.editProfile}
        </Link>
      </Button>
    </SettingRow>
  );
}

/**
 * `cookies` only when NEXT_PUBLIC_CONSENT_BAR is on (P11's ConsentRoot renders what `openCookieSettings` asks for);
 * `children`: ./AiPermissionRow, when the website asks for the AI permission.
 */
export function PrivacyGroup({ cookies = true, children }: { cookies?: boolean; children?: React.ReactNode }) {
  return (
    <SettingGroup title={C.groups.privacy}>
      {cookies ? (
        <SettingRow id="ac-cookies" label={C.cookies} description={C.cookiesNote}>
          <Button variant="secondary" size="sm" onClick={() => openCookieSettings("settings")} data-testid="account-cookie-settings">
            {C.open}
          </Button>
        </SettingRow>
      ) : null}
      {children}
    </SettingGroup>
  );
}

export function DeleteRowView({ onOpen, onIntent, ref }: { onOpen?: () => void; onIntent?: () => void; ref?: React.Ref<HTMLButtonElement> }) {
  return (
    <div className="st-row ac-danger" data-layout="inline" role="group" aria-labelledby="ac-delete-l" aria-describedby="ac-delete-d">
      <span id="ac-delete-l" className="st-row-label text-cb-bad">
        {C.deleteAccount}
      </span>
      <span id="ac-delete-d" className="st-row-desc">
        {C.deleteNote}
      </span>
      <Button
        ref={ref}
        variant="danger-outline"
        size="sm"
        iconStart={<Trash2 aria-hidden="true" />}
        onClick={onOpen}
        onPointerEnter={onIntent}
        onFocus={onIntent}
        data-testid="account-delete-open"
      >
        {C.deleteAccount}
      </Button>
    </div>
  );
}

export interface AccountLayoutSlots {
  /** The `error` state's banner (username race). */
  banner?: React.ReactNode;
  email: React.ReactNode;
  password: React.ReactNode;
  google?: React.ReactNode;
  username: React.ReactNode;
  display: React.ReactNode;
  visibility: React.ReactNode;
  privacy?: React.ReactNode;
  exportRow: React.ReactNode;
  deleteRow: React.ReactNode;
  /** Dialogs (rendered after the body). */
  overlays?: React.ReactNode;
}

export function AccountLayout(s: AccountLayoutSlots) {
  return (
    <SettingsDetail title={C.title} icon={UserRound} testId="settings-section-account">
      <div className="ac-body" data-testid="account-section">
        {s.banner}
        <SettingGroup title={C.groups.signIn}>
          {s.email}
          {s.password}
          {s.google}
        </SettingGroup>
        <SettingGroup title={C.groups.identity}>
          {s.username}
          {s.display}
          {s.visibility}
        </SettingGroup>
        {s.privacy}
        <SettingGroup title={C.groups.data}>
          {s.exportRow}
          {s.deleteRow}
        </SettingGroup>
      </div>
      {s.overlays}
    </SettingsDetail>
  );
}

export function RaceBanner() {
  return (
    <Banner tone="bad" live="assertive" data-testid="account-username-race">
      {C.usernameRace}
    </Banner>
  );
}
