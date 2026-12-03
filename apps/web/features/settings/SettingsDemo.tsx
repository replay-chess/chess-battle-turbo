"use client";
// The Settings screens on fixtures for /dev/ui/account/{settings,training,board-sheet}?state= (phase-10 plan §4.0
// "Demo routes"): the real components over a local store (no sync, no requests), for the design states real data
// cannot reach on demand (autoplay blocked, sync failure, the pill's moments, a stale-tab 400, the TR-12 wait). Real
// data covers the rest in the e2e specs.
import { useEffect, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { TrainPrefs } from "@repo/contracts/http/train";
import { ChromeProvider } from "@/components/shell/chrome-context";
import { qk } from "@/lib/api/keys";
import { applyPrefsToDocument } from "@/lib/prefs/apply-css";
import { PrefsContext, createPrefsStore, defaultSections, type SectionPrefs } from "@/lib/prefs/store";
import { AppearanceSection } from "./AppearanceSection";
import { BoardSection, PiecesSection } from "./BoardSection";
import { BoardSettingsBody } from "./BoardSettingsSheet";
import { ForcedPillContext, SavePill, type PillState } from "./SavePill";
import { Settings } from "lucide-react";
import { SettingsDetail } from "./SettingsDetail";
import { SettingsOverview, SettingsShell } from "./SettingsShell";
import { SettingsProviders } from "./SettingsProviders";
import { SoundsSection } from "./SoundsSection";
import { TrainingSection } from "./TrainingSection";
import type { SettingsSectionKey } from "./summaries";

const FIXTURE_TRAIN: TrainPrefs = {
  timeZone: "Europe/London",
  dayStartHour: 4,
  releaseHour: 8,
  bankDailyCap: 10,
  newPerDay: 5,
  autoGrade: false,
};

function fixtureSections(state: string): SectionPrefs {
  const s = defaultSections();
  s.board.theme = "walnut";
  if (state === "sounds_muted") s.sound.volume = 0;
  return s;
}

function useDemoClient(seedTrain: boolean): QueryClient {
  const [qc] = useState(() => {
    const c = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    if (seedTrain) c.setQueryData(qk.train.prefs(), FIXTURE_TRAIN);
    return c;
  });
  return qc;
}

function DemoFrame({
  state,
  section,
  member,
  children,
}: {
  state: string;
  section: SettingsSectionKey | null;
  member: boolean;
  children: React.ReactNode;
}) {
  const sections = fixtureSections(state);
  const [store] = useState(() =>
    createPrefsStore("demo", {
      play: {},
      version: 3,
      updatedAt: null,
      sections,
    }),
  );
  const qc = useDemoClient(true);
  // As <PrefsRoot> does on a real page: the board/motion attributes on <html> follow the store (the preview's colours).
  useEffect(() => {
    applyPrefsToDocument(store.getState().prefs);
    return store.subscribe((next) => applyPrefsToDocument(next.prefs));
  }, [store]);
  const pill: PillState | null = state === "saved" ? "saved" : state === "sync_failed" ? "failed" : state === "saving" ? "idle" : null;
  return (
    <QueryClientProvider client={qc}>
      <ChromeProvider mode="shell">
        <PrefsContext value={store}>
          <SettingsProviders sections={sections}>
            <ForcedPillContext value={pill}>
              <div className="h-dvh">
                <SettingsShell
                  member={member}
                  trainingOn={member}
                  summaries={{
                    account: "r••••@gmail.com",
                    connected: "Chess.com linked",
                    membership: member ? "Coaching · monthly" : "No membership",
                    training: "10 a day · 5 new · 08:00",
                  }}
                  profileHref="/profile"
                  displayName="knightowl_88"
                  forcedSection={section}
                >
                  {children}
                </SettingsShell>
              </div>
            </ForcedPillContext>
          </SettingsProviders>
        </PrefsContext>
      </ChromeProvider>
    </QueryClientProvider>
  );
}

export function SettingsDemo({ state }: { state: string }) {
  const member = state !== "non_member";
  const section: SettingsSectionKey | null =
    state === "board" || state === "saving" || state === "saved" || state === "sync_failed"
      ? "board"
      : state === "pieces"
        ? "pieces"
        : state.startsWith("sounds")
          ? "sounds"
          : state === "appearance"
            ? "appearance"
            : null;
  const body =
    section === "board" ? (
      <BoardSection />
    ) : section === "pieces" ? (
      <PiecesSection />
    ) : section === "sounds" ? (
      <SoundsSection forcedState={state === "sounds_autoplay_blocked" ? "suspended" : "running"} />
    ) : section === "appearance" ? (
      <AppearanceSection />
    ) : (
      <SettingsDetail title="All settings" icon={Settings} pill={<SavePill />} testId="settings-section-all">
        <SettingsOverview
          member={member}
          trainingOn={member}
          summaries={{
            account: "r••••@gmail.com",
            connected: "Chess.com linked",
            membership: member ? "Coaching · monthly" : "No membership",
            training: "10 a day · 5 new · 08:00",
          }}
        />
      </SettingsDetail>
    );
  return (
    <DemoFrame state={state} section={section} member={member}>
      {body}
    </DemoFrame>
  );
}

export function TrainingDemo({ state }: { state: string }) {
  const member = state !== "non_member";
  const forced = {
    pill: (state === "saved" ? "saved" : state === "error" ? "failed" : "idle") as PillState,
    scope: state === "scope_updating" ? ("updating" as const) : state === "scope_limited" ? ("limited" as const) : undefined,
    invalidCap: state === "invalid" ? 10 : null,
  };
  return (
    <DemoFrame state={state} section={member ? "training" : null} member={member}>
      {member ? (
        <TrainingSection weaknessOn forced={forced} />
      ) : (
        <SettingsDetail title="All settings" icon={Settings} testId="settings-section-all">
          <SettingsOverview
            member={false}
            trainingOn={false}
            summaries={{
              account: "r••••@gmail.com",
              connected: "Nothing linked",
              membership: "No membership",
              training: null,
            }}
          />
        </SettingsDetail>
      )}
    </DemoFrame>
  );
}

export function BoardSheetDemo({ state }: { state: string }) {
  const [store] = useState(() =>
    createPrefsStore("demo", {
      play: {},
      version: 1,
      updatedAt: null,
      sections: fixtureSections(state),
    }),
  );
  return (
    <PrefsContext value={store}>
      <div
        className="ml-auto flex h-dvh w-[360px] max-w-full flex-col border-l border-cb-border bg-cb-surface"
        role="dialog"
        aria-modal="false"
        aria-label="Board settings"
        data-testid="board-settings-sheet"
      >
        <p className="m-0 border-b border-cb-border px-4 py-3 font-serif text-[1.375rem]">Board settings</p>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4" role="region" aria-label="Board settings" tabIndex={0}>
          <BoardSettingsBody live={state === "live_game"} clockRunning={state === "live_game"} />
        </div>
      </div>
    </PrefsContext>
  );
}
