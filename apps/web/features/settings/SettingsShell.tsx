"use client";
// The Settings shell (phase-10 plan §4.5; boards DR/V4Settings, V4iPhoneSettings, V4AndroidSettings, V4iPadL/PSettings):
// the section list (`nav aria-label="Settings sections"`, groups Play / App / Account, a live summary under each row)
// and the detail (`children`, the section page). Phones show the list on /settings (headed by an avatar card that
// links to the profile) and only the detail on a section (‹ Back). Non-members see the Account group only (D14).
// Row summaries: the server's first paint, then live from the synced store for the prefs-backed rows.
import "./settings.css";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { Bell, ChevronRight, CreditCard, Crown, Grid3x3, Link2, Sun, Target, UserRound, Volume2, type LucideIcon } from "lucide-react";
import { useChrome } from "@/components/shell/chrome-context";
import { Avatar } from "@/components/ui/avatar";
import { TopBarTitle } from "@/components/shell/TopBarTitle";
import { usePrefs } from "@/lib/prefs/store";
import { trackSettings } from "./telemetry";
import {
  appearanceSummary,
  boardSummary,
  notificationsSummary,
  piecesSummary,
  sectionOfPath,
  soundsSummary,
  visibleSections,
  type SettingsSectionKey,
} from "./summaries";

// Marketing chrome only (signed-in non-members have no app shell): kept out of the shell route's first-load JS.
const Navbar = dynamic(() => import("@/app/components/Navbar").then((m) => m.Navbar));

const ICONS: Record<SettingsSectionKey, LucideIcon> = {
  board: Grid3x3,
  pieces: Crown,
  sounds: Volume2,
  training: Target,
  appearance: Sun,
  notifications: Bell,
  account: UserRound,
  connected: Link2,
  membership: CreditCard,
};

export interface SettingsShellProps {
  member: boolean;
  trainingOn: boolean;
  /** Server summaries for the rows that do not come from prefs. */
  summaries: {
    account: string;
    connected: string;
    membership: string;
    training: string | null;
  };
  profileHref: string;
  displayName: string;
  /** The member's photo (null: initials on the gradient). */
  avatarUrl?: string | null;
  /** Demo routes force a section (no router). */
  forcedSection?: SettingsSectionKey | null;
  children: React.ReactNode;
}

function useLiveSummaries(): Partial<Record<SettingsSectionKey, string>> {
  const board = usePrefs((p) => p.board);
  const pieces = usePrefs((p) => p.pieces);
  const sound = usePrefs((p) => p.sound);
  const appearance = usePrefs((p) => p.appearance);
  const notifications = usePrefs((p) => p.notifications);
  return {
    board: boardSummary(board),
    pieces: piecesSummary(pieces),
    sounds: soundsSummary(sound),
    appearance: appearanceSummary(appearance),
    notifications: notificationsSummary(notifications),
  };
}

export function SettingsShell({ member, trainingOn, summaries, profileHref, displayName, avatarUrl, forcedSection, children }: SettingsShellProps) {
  const pathname = usePathname();
  const section = forcedSection !== undefined ? forcedSection : sectionOfPath(pathname ?? "/settings");
  const live = useLiveSummaries();
  const rows = visibleSections({ member, training: trainingOn });
  const summaryOf = (key: SettingsSectionKey): string =>
    live[key] ?? (key === "training" ? (summaries.training ?? "") : (summaries[key as "account" | "connected" | "membership"] ?? ""));
  const current = rows.find((r) => r.key === section);

  useEffect(() => {
    trackSettings("settings_viewed", { section: section ?? "board" });
  }, [section]);

  const chrome = useChrome();
  const page = (
    <div className="st-page" data-rc-lock="" data-view={section ? "detail" : "list"} data-testid="settings-shell" data-section={section ?? "all"}>
      <TopBarTitle>
        <span className="truncate">{current?.label ?? "Settings"}</span>
      </TopBarTitle>
      <header className="st-head">
        <div className="st-tt">
          <p className="m-0 text-overline">Settings</p>
          <h1 className="m-0 font-serif text-title font-normal text-cb-text">Settings</h1>
        </div>
        <Link
          href={profileHref}
          className="inline-flex min-h-11 items-center gap-1.5 px-1 text-sm text-cb-text underline decoration-current/25 underline-offset-3"
          data-testid="settings-profile-link"
        >
          <UserRound aria-hidden="true" className="size-4" />
          Your profile
        </Link>
      </header>
      <div className="st-grid">
        <nav className="st-list" aria-label="Settings sections" data-testid="settings-list">
          <Link href={profileHref} className="st-me" data-testid="settings-me-card">
            {/* The app's avatar (initials on the gradient, or the photo), as everywhere else (verify-1 UI 20). */}
            <span aria-hidden="true" className="shrink-0">
              <Avatar name={displayName} src={avatarUrl ?? null} size={36} seed={displayName} />
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-medium">{displayName}</span>
              <span className="st-sv">{summaries.membership}</span>
            </span>
          </Link>
          {rows.map((row, i) => {
            const Icon = ICONS[row.key];
            const heading = i === 0 || rows[i - 1]!.group !== row.group ? row.group : null;
            return (
              <div key={row.key} className="contents">
                {heading ? <span className="st-gl text-overline">{heading}</span> : null}
                <Link
                  href={row.href}
                  className="st-link"
                  aria-current={section === row.key ? "page" : undefined}
                  data-testid={`settings-link-${row.key}`}
                  onClick={() =>
                    trackSettings("settings_section_opened", {
                      section: row.key,
                      from: "list",
                    })
                  }
                >
                  <Icon aria-hidden="true" className="size-5" />
                  <span className="flex min-w-0 flex-col leading-[1.3]">
                    <span>{row.label}</span>
                    <span className="st-sv" data-testid={`settings-summary-${row.key}`}>
                      {summaryOf(row.key)}
                    </span>
                  </span>
                  <ChevronRight aria-hidden="true" className="size-3.5 opacity-50" />
                </Link>
              </div>
            );
          })}
        </nav>
        <div className="st-detail">{children}</div>
      </div>
    </div>
  );
  if (chrome !== "marketing") return page;
  // Non-members (marketing chrome): the legacy Navbar above a viewport-high shell.
  return (
    // `data-rc-mkt` (P11's marketing-shell marker): with the cookie bar up the frame shrinks by it, not the locked page
    // (verify-2 UI N1).
    <div className="flex h-dvh flex-col bg-cb-bg text-cb-text" data-testid="settings-marketing" data-rc-mkt="">
      <Navbar />
      {/* A one-row grid: the page fills the height under the Navbar (a plain block left .st-page at its content height:
          the document scrolled by 23 px, verify-1 UI 4). */}
      <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] pt-24 tabbar:pt-20">{page}</div>
    </div>
  );
}

/** The "All settings" cards (desktop /settings): numbered 01-09 with live summaries. */
export function SettingsOverview({ member, trainingOn, summaries }: Pick<SettingsShellProps, "member" | "trainingOn" | "summaries">) {
  const live = useLiveSummaries();
  const rows = visibleSections({ member, training: trainingOn });
  return (
    <div className="flex flex-col gap-4 pt-2.5" data-testid="settings-overview">
      <div className="st-ovg">
        {rows.map((row, i) => (
          <Link
            key={row.key}
            href={row.href}
            className="st-ovc"
            data-testid={`settings-card-${row.key}`}
            onClick={() =>
              trackSettings("settings_section_opened", {
                section: row.key,
                from: "card",
              })
            }
          >
            <span className="flex items-center gap-2.5 font-medium">
              <span className="font-mono text-cb-text-soft">{String(i + 1).padStart(2, "0")}</span>
              {row.label}
            </span>
            <span className="text-sm text-cb-text-soft">
              {live[row.key] ?? (row.key === "training" ? (summaries.training ?? "") : summaries[row.key as "account" | "connected" | "membership"])}
            </span>
          </Link>
        ))}
      </div>
      {/* Members only: a non-member has none of those sections (verify-1 UI 20). */}
      {member ? <p className="m-0 text-sm text-cb-text-soft">Board, pieces and sound sync to your account, so a new device starts the way you like it.</p> : null}
    </div>
  );
}
