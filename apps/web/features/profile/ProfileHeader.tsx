"use client";

// The profile header (phase-10 plan §4.1-§4.3; DR/V4Profile, V4ProfileOther, V4ProfileOtherGuest): avatar 72 (56 on
// phones) with the presence dot, eyebrow, name, the meta line (hidden under 620 px of height), linked chips, then the
// mode's actions: own [Edit profile] ⋯; other [Challenge] ⋯ (Copy link, Report, Block/Unblock); guest [Sign In]
// [Start coaching]. ⋯ is a kit Menu (Enter/↑/↓/Esc, focus back to the button).
import Link from "next/link";
import { MoreHorizontal, Pencil } from "lucide-react";
import type { PlayerPublic, PlayerViewer } from "@repo/contracts/http/players";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Menu, MenuContent, MenuItem, MenuLinkItem, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { Tag } from "@/components/ui/tag";
import { cn } from "@/lib/utils";
import { COPY } from "./copy";
import { challengeHref, compactMetaLine, metaLine, PROVIDER_LABEL, type ProfileMode } from "./model";
import { trackProfile } from "./telemetry";
import type { PresenceView } from "./usePresence";

export type ProfileHeaderProps = {
  body: PlayerPublic;
  mode: ProfileMode;
  viewer: PlayerViewer | null;
  presence: PresenceView;
  onCopyLink: () => void;
  onToggleBlock?: () => void;
  onReport?: () => void;
  /** `/sign-up?redirect_url=/@u` for the guest CTA. */
  guestReturn?: string;
};

export function ProfileHeader({ body, mode, viewer, presence, onCopyLink, onToggleBlock, onReport, guestReturn }: ProfileHeaderProps) {
  const p = body.player;
  const limited = body.access === "limited";
  const canChallenge = mode === "other" && viewer?.canChallenge === true;
  const nonMember = mode === "other" && viewer?.relation === "non_member";
  const eyebrow = mode === "own" ? COPY.eyebrowOwn : COPY.eyebrowOther;
  const online = presence.online && mode === "other";
  return (
    <header className="pf-head" data-testid="profile-header" data-mode={mode}>
      <div className="relative shrink-0">
        <span className="pf-av-lg">
          <Avatar name={p.displayName} src={p.avatarUrl} size={72} seed={p.username} />
        </span>
        <span className="pf-av-sm">
          <Avatar name={p.displayName} src={p.avatarUrl} size={56} seed={p.username} />
        </span>
        {online ? (
          <span className="pf-dot" title={COPY.onlineNow} data-testid="profile-online-dot">
            <span className="sr-only">{COPY.onlineNow}</span>
          </span>
        ) : null}
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-label text-cb-text-soft uppercase" data-testid="profile-eyebrow">
          {eyebrow}
          {online ? (
            <span data-testid="profile-online-line">
              {"  ·  "}
              {COPY.onlineNow}
              {presence.activity ? ` · playing ${presence.activity.label}` : ""}
            </span>
          ) : null}
        </p>
        <h1 className="truncate font-serif text-heading text-cb-text" title={p.displayName} data-testid="profile-name">
          {p.displayName}
        </h1>
        <p className="pf-meta text-label text-cb-text-soft" data-testid="profile-meta">
          <span className="pf-meta-wide">{metaLine(body, mode)}</span>
          <span className="pf-meta-narrow">{compactMetaLine(body, mode)}</span>
        </p>
        <div className="pf-chips mt-2 flex flex-wrap gap-2" data-testid="profile-linked">
          {p.linked.map((l) => (
            <Tag key={l.provider} size="sm">
              {PROVIDER_LABEL[l.provider]} · {l.username}
            </Tag>
          ))}
          {mode === "own" && p.linked.length === 0 ? (
            <Link href="/settings/connected" className="tap-target text-ui text-cb-text underline underline-offset-4" data-testid="profile-link-chip">
              {COPY.linkChip}
            </Link>
          ) : null}
        </div>
      </div>
      <div className="pf-actions flex shrink-0 items-start gap-2">
        {mode === "own" ? (
          <Button asChild variant="secondary" data-testid="profile-edit" className="pf-edit">
            <Link href="/profile/edit">
              {/* Phones: the board's edit icon (the label stays the accessible name); verify-1 UI 13. */}
              <Pencil aria-hidden className="pf-edit-icon size-4" />
              <span className="pf-edit-label">{COPY.editProfile}</span>
            </Link>
          </Button>
        ) : null}
        {mode === "other" && canChallenge ? (
          <Button asChild data-testid="profile-challenge">
            <Link href={challengeHref(p.username)} onClick={() => trackProfile("profile_challenge_clicked", {})}>
              {limited ? COPY.challengeNamed(p.username) : COPY.challenge}
            </Link>
          </Button>
        ) : null}
        {mode === "other" && presence.activity?.spectatable && online ? (
          <Button asChild variant="secondary" data-testid="profile-watch-live">
            <Link href={`/game/${presence.activity.gameRef}?spectate=1`} onClick={() => trackProfile("profile_watch_live_clicked", {})}>
              {COPY.watchLive}
            </Link>
          </Button>
        ) : null}
        {nonMember ? (
          <Button asChild data-testid="profile-trial">
            <Link href={`/pricing?redirect_url=${encodeURIComponent(`/@${p.username}`)}`}>{COPY.startTrial}</Link>
          </Button>
        ) : null}
        {mode === "guest" ? (
          <>
            <Button asChild variant="secondary" data-testid="profile-guest-signin">
              <Link href={`/sign-in?redirect_url=${encodeURIComponent(guestReturn ?? `/@${p.username}`)}`} onClick={() => trackProfile("guest_profile_cta_clicked", { cta: "signin" })}>
                {COPY.signIn}
              </Link>
            </Button>
            <Button asChild data-testid="profile-guest-coaching">
              <Link href={`/sign-up?redirect_url=${encodeURIComponent(guestReturn ?? `/@${p.username}`)}`} onClick={() => trackProfile("guest_profile_cta_clicked", { cta: "trial" })}>
                {COPY.startCoaching}
              </Link>
            </Button>
          </>
        ) : null}
        {mode !== "guest" ? (
          <Menu>
            <MenuTrigger asChild>
              <IconButton label={COPY.more} icon={<MoreHorizontal aria-hidden className="size-4" />} data-testid="profile-menu" />
            </MenuTrigger>
            <MenuContent align="end">
              <MenuItem onSelect={onCopyLink} data-testid="profile-menu-copy">
                {COPY.copyLink}
              </MenuItem>
              {mode === "own" ? (
                <>
                  <MenuLinkItem href={`/@${p.username}?as=public`} data-testid="profile-menu-as-public" onSelect={() => trackProfile("profile_view_as_public_clicked", {})}>
                    {COPY.seeAsOthers}
                  </MenuLinkItem>
                  <MenuSeparator />
                  <MenuLinkItem href="/settings">{COPY.settings}</MenuLinkItem>
                  <MenuLinkItem href="/settings/membership">{COPY.membership}</MenuLinkItem>
                </>
              ) : (
                <>
                  <MenuItem onSelect={onReport} data-testid="profile-menu-report">
                    {COPY.report}
                  </MenuItem>
                  <MenuItem onSelect={onToggleBlock} tone={viewer?.blocked ? "default" : "danger"} data-testid="profile-menu-block">
                    {viewer?.blocked ? COPY.unblock : COPY.block}
                  </MenuItem>
                </>
              )}
            </MenuContent>
          </Menu>
        ) : null}
      </div>
      <p className={cn("sr-only")} aria-live="polite">
        {online ? COPY.onlineNow : ""}
      </p>
    </header>
  );
}
