// /settings (phase-10 plan §4.5; in the `(all)` group so its loading.tsx wraps only this page): desktop shows the "All settings" cards beside the list; iPad opens on the Board
// section (client-side default, the URL stays /settings); phones show only the list (the shell hides this detail).
// Non-members (D14) get the cards of the Account group on every device.
import { notFound } from "next/navigation";
import { BoardSection } from "@/features/settings/BoardSection";
import { SavePill } from "@/features/settings/SavePill";
import { Settings } from "lucide-react";
import { SettingsDetail } from "@/features/settings/SettingsDetail";
import { SettingsOverview } from "@/features/settings/SettingsShell";
import { getSettingsShellData, getTrainingSettings } from "@/lib/data/settings";
import { trainingSummary } from "@/features/settings/summaries";
import { settingsGate } from "../gate";

export default async function SettingsPage() {
  const { viewer, flags } = await settingsGate("/settings");
  if (!flags["account-v3"]) notFound();
  const member = viewer.entitlement.member;
  const trainingOn = member && !!flags.train;
  const [data, training] = await Promise.all([getSettingsShellData(viewer), trainingOn ? getTrainingSettings(viewer) : Promise.resolve(null)]);
  const overview = (
    <SettingsDetail title="All settings" icon={Settings} pill={<SavePill />} testId="settings-section-all">
      <SettingsOverview
        member={member}
        trainingOn={trainingOn}
        summaries={{
          account: data.emailMasked,
          connected: data.connected,
          membership: data.membership,
          training: training ? trainingSummary(training) : null,
        }}
      />
    </SettingsDetail>
  );
  if (!member) return overview;
  return (
    <>
      <div className="st-only-desktop">{overview}</div>
      <div className="st-only-tablet">
        <BoardSection />
      </div>
    </>
  );
}
