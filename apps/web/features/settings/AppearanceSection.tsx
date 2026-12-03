"use client";
// Settings › Appearance (phase-10 plan §4.9; board DR/V4SettingsAppearance). Theme Light / Dark / Match system (the
// synced `appearance.theme`; <PrefsRoot> hands it to next-themes in the same frame), the dark-mode board dim, Motion
// (`<html data-motion>`), the fixed Text size row and Language (English; the others later).
import { useSyncExternalStore } from "react";
import { RadioCard, RadioCardGroup } from "@/components/ui/radio-card";
import { Select } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { SwitchRow } from "@/components/ui/switch";
import { usePrefs, useSetPref } from "@/lib/prefs/store";
import { SavePill } from "./SavePill";
import { Sun } from "lucide-react";
import { SettingGroup, SettingRow, SettingsDetail } from "./SettingsDetail";
import { trackSettings } from "./telemetry";

const DARK_MQ = "(prefers-color-scheme: dark)";

/** The live OS theme ("Right now that is Light."). Light on the server. */
export function useSystemTheme(): "Light" | "Dark" {
  return useSyncExternalStore(
    (l) => {
      const mq = window.matchMedia(DARK_MQ);
      mq.addEventListener("change", l);
      return () => mq.removeEventListener("change", l);
    },
    () => (window.matchMedia(DARK_MQ).matches ? "Dark" : "Light"),
    () => "Light" as const,
  );
}

function ThemeSwatch({ bg, fg }: { bg: string; fg: string }) {
  return (
    <span aria-hidden="true" className="flex size-10 items-end justify-end border border-cb-border p-1" style={{ background: bg }}>
      <span className="size-3" style={{ background: fg }} />
    </span>
  );
}

export function AppearanceSection() {
  const appearance = usePrefs((p) => p.appearance);
  const set = useSetPref();
  const system = useSystemTheme();
  return (
    <SettingsDetail title="Appearance" icon={Sun} pill={<SavePill />} testId="settings-section-appearance">
      <SettingGroup title="Theme">
        <RadioCardGroup
          value={appearance.theme}
          onValueChange={(v) => {
            set("appearance.theme", v);
            if (v === "light" || v === "dark" || v === "system") trackSettings("appearance_theme_changed", { to: v });
          }}
          aria-label="Theme"
          data-testid="appearance-theme"
        >
          <RadioCard
            value="light"
            label="Light"
            description="Warm paper background, dark-brown accent."
            swatch={<ThemeSwatch bg="#faf9f6" fg="#3d3229" />}
            data-testid="appearance-theme-light"
          />
          <RadioCard
            value="dark"
            label="Dark"
            description="Pure black background, white accent. The board dims to about 85%."
            swatch={<ThemeSwatch bg="#0a0a0a" fg="#ffffff" />}
            data-testid="appearance-theme-dark"
          />
          <RadioCard
            value="system"
            label="Match system"
            description={`Follows your device. Right now that is ${system}.`}
            swatch={<ThemeSwatch bg="linear-gradient(135deg, #faf9f6 50%, #0a0a0a 50%)" fg="#8a8a8a" />}
            data-testid="appearance-theme-system"
          />
        </RadioCardGroup>
      </SettingGroup>
      <SettingGroup title="Comfort">
        <SwitchRow
          label="Dim the board in dark mode"
          description="Squares at about 85% so the board does not glare"
          checked={appearance.dimBoardInDark}
          onCheckedChange={(v) => set("appearance.dimBoardInDark", v)}
          data-testid="appearance-dim"
        />
        <SettingRow id="st-motion" label="Motion" description="Reduce turns off slides, pulses and shakes">
          <Segmented
            aria-label="Motion"
            value={appearance.motion}
            onValueChange={(v) => set("appearance.motion", v)}
            items={[
              { value: "system", label: "Match system" },
              { value: "reduce", label: "Reduce" },
              { value: "full", label: "Full" },
            ]}
            data-testid="appearance-motion"
          />
        </SettingRow>
        <div className="flex min-h-14 items-center justify-between gap-4 py-2">
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-body text-cb-text">Text size</span>
            <span className="text-ui text-cb-text-soft">Follows your browser zoom</span>
          </span>
          <span className="font-mono text-label tracking-label text-cb-text-soft">BROWSER</span>
        </div>
      </SettingGroup>
      <SettingGroup title="Language">
        <SettingRow id="st-lang" label="Language" description="More languages later">
          <Select
            className="w-[180px]"
            value={appearance.language}
            onChange={(e) => set("appearance.language", e.currentTarget.value)}
            aria-label="Language"
            data-testid="appearance-language"
          >
            <option value="en">English</option>
            <option value="es" disabled>
              Español (later)
            </option>
            <option value="hi" disabled>
              हिन्दी (later)
            </option>
          </Select>
        </SettingRow>
      </SettingGroup>
    </SettingsDetail>
  );
}
