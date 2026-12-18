"use client";
// Settings › Training (phase-10 plan §4.18, D15; kit-built, no board). Group "Daily Mistake Bank" writes P5's
// training profile through `PATCH /api/train/prefs` (W8): each control autosaves 400 ms after its last change,
// optimistic on `qk.train.prefs()`, rolled back with "Couldn't save · Retry" on error; a stale-tab `newPerDay` above
// the cap answers 400 and shows "Use no more than {cap}.". Group "Weakness profile" (only with P6's `weakness` flag)
// reads `GET /api/train/weakness` and changes the scope with an explicit [Update Profile] → TR-12; 429 shows the
// wait. No training storage of its own.
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TrainPrefs, TrainPrefsPatch } from "@repo/contracts/http/train";
import type { TimeClassW } from "@repo/contracts/http/weakness";
import { TRAIN_SETTINGS_OPTIONS } from "@repo/contracts/http/preferences.plain";
import { Target } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Chip, ChipGroup } from "@/components/ui/chip";
import { Select, Slider } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { SwitchRow } from "@/components/ui/switch";
import { api } from "@/lib/api/client";
import { endpoints } from "@/lib/api/endpoints";
import { isApiError } from "@/lib/api/errors";
import { qk } from "@/lib/api/keys";
import { postWeaknessRecompute, weaknessQuery } from "@/lib/api/queries/weakness";
import { SavePillView, type PillState } from "./SavePill";
import { SettingGroup, SettingRow, SettingsDetail } from "./SettingsDetail";
import { trackSettings } from "./telemetry";
import { deviceZone, sameZone, supportedZones, zoneList } from "./zones";

export const TRAIN_DEBOUNCE_MS = 400;
const NEW_PER_DAY = [0, 3, 5, 10] as const;
const RELEASE_HOURS = Array.from(
  {
    length: TRAIN_SETTINGS_OPTIONS.releaseHour.max - TRAIN_SETTINGS_OPTIONS.releaseHour.min + 1,
  },
  (_, i) => TRAIN_SETTINGS_OPTIONS.releaseHour.min + i,
);
const DAY_START_HOURS = Array.from(
  {
    length: TRAIN_SETTINGS_OPTIONS.dayStartHour.max - TRAIN_SETTINGS_OPTIONS.dayStartHour.min + 1,
  },
  (_, i) => i,
);
const TIME_CLASSES: { value: TimeClassW; label: string }[] = [
  { value: "BULLET", label: "Bullet" },
  { value: "BLITZ", label: "Blitz" },
  { value: "RAPID", label: "Rapid" },
  { value: "CLASSICAL", label: "Classical" },
];

export const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;

/** The IANA zones grouped by their current UTC offset ("UTC+05:30"), ordered by offset. */
export function zoneGroups(zones: readonly string[], at: Date = new Date()): { label: string; zones: string[] }[] {
  const by = new Map<number, string[]>();
  for (const z of zones) {
    let off = 0;
    try {
      const part =
        new Intl.DateTimeFormat("en-US", {
          timeZone: z,
          timeZoneName: "shortOffset",
        })
          .formatToParts(at)
          .find((p) => p.type === "timeZoneName")?.value ?? "GMT";
      const m = /GMT(?:([+-])(\d{1,2})(?::(\d{2}))?)?/.exec(part);
      off = m && m[1] ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) : 0;
    } catch {
      continue;
    }
    by.set(off, [...(by.get(off) ?? []), z]);
  }
  return [...by.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([off, list]) => {
      const sign = off < 0 ? "-" : "+";
      const abs = Math.abs(off);
      return {
        label: `UTC${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`,
        zones: list.sort(),
      };
    });
}

async function patchTrainPrefs(patch: TrainPrefsPatch): Promise<TrainPrefs> {
  const { data } = await api(endpoints.trainPrefs, {
    method: "PATCH",
    body: patch,
  });
  return data as TrainPrefs;
}

export interface TrainingSectionProps {
  /** P6's `weakness` flag: the scope group is rendered only with it. */
  weaknessOn: boolean;
  /** Demo routes force a state. */
  forced?: {
    pill?: PillState;
    scope?: "updating" | "limited";
    invalidCap?: number | null;
  };
}

export function TrainingSection({ weaknessOn, forced }: TrainingSectionProps) {
  const qc = useQueryClient();
  const prefsQ = useQuery<TrainPrefs>({
    queryKey: qk.train.prefs(),
    queryFn: () => Promise.reject(new Error("seeded by the page")),
    staleTime: Infinity,
    retry: false,
  });
  const prefs = prefsQ.data;
  const [pill, setPill] = useState<PillState>("idle");
  const [invalidCap, setInvalidCap] = useState<number | null>(null);
  const pending = useRef<TrainPrefsPatch>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rollback = useRef<TrainPrefs | null>(null);

  const save = useMutation({
    mutationFn: patchTrainPrefs,
    scope: { id: "train-prefs" },
    onSuccess: (data, sent) => {
      qc.setQueryData(qk.train.prefs(), data);
      setInvalidCap(null);
      setPill("saved");
      trackSettings("settings_changed", {
        section: "training",
        keys: Object.keys(sent),
      });
    },
    onError: (err) => {
      if (rollback.current) qc.setQueryData(qk.train.prefs(), rollback.current);
      if (isApiError(err) && err.code === "validation_failed") setInvalidCap(qc.getQueryData<TrainPrefs>(qk.train.prefs())?.bankDailyCap ?? null);
      setPill("failed");
    },
    meta: { object: "your training settings", verb: "save", errorUi: "inline" },
  });

  useEffect(() => {
    if (pill !== "saved") return;
    const t = setTimeout(() => setPill("idle"), 2_600);
    return () => clearTimeout(t);
  }, [pill]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const flush = () => {
    timer.current = null;
    const patch = pending.current;
    pending.current = {};
    if (Object.keys(patch).length) save.mutate(patch);
  };

  const change = (patch: TrainPrefsPatch) => {
    const current = qc.getQueryData<TrainPrefs>(qk.train.prefs());
    if (!current) return;
    if (!Object.keys(pending.current).length) rollback.current = current;
    const next = { ...current, ...patch };
    // New positions above the daily size are not offered; lowering the size brings them down with it.
    if (patch.bankDailyCap !== undefined && next.newPerDay > patch.bankDailyCap) {
      next.newPerDay = NEW_PER_DAY.filter((n) => n <= patch.bankDailyCap!).at(-1) ?? 0;
      patch = { ...patch, newPerDay: next.newPerDay };
    }
    qc.setQueryData(qk.train.prefs(), next);
    pending.current = { ...pending.current, ...patch };
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, TRAIN_DEBOUNCE_MS);
  };

  const shownPill = forced?.pill ?? pill;
  const shownInvalid = forced?.invalidCap !== undefined ? forced.invalidCap : invalidCap;
  // The device zone is a browser fact: read after mount so the server render and hydration agree.
  // The zone list too (the server's ICU and the browser's differ), so the first render offers the stored zone only.
  const [device, setDevice] = useState<string | null>(null);
  const [zones, setZones] = useState<string[] | null>(null);
  useEffect(() => {
    setDevice(deviceZone());
    setZones(supportedZones());
  }, []);

  return (
    <SettingsDetail
      title="Training"
      icon={Target}
      pill={<SavePillView state={shownPill} onRetry={() => (save.variables ? save.mutate(save.variables) : undefined)} />}
      testId="settings-section-training"
    >
      {prefs ? (
        <SettingGroup title="Daily Mistake Bank">
          <SettingRow id="st-cap" layout="stacked" label="Positions per day" description="How many saved mistakes your daily session asks for.">
            <Slider
              min={5}
              max={30}
              step={5}
              value={prefs.bankDailyCap}
              aria-label="Positions per day"
              aria-valuetext={`${prefs.bankDailyCap} a day`}
              onChange={(e) => change({ bankDailyCap: Number(e.currentTarget.value) })}
              ticks={["5", "10", "15", "20", "25", "30"]}
              data-testid="training-cap"
              // Set after mount (the zone effect above): a change before hydration reaches no handler (FIX-1).
              data-hydrated={device !== null ? "" : undefined}
            />
          </SettingRow>
          <SettingRow id="st-new" layout="stacked" label="New positions per day" description="New mistakes join slowly so reviews don't pile up.">
            <Segmented
              aria-label="New positions per day"
              value={String(prefs.newPerDay)}
              onValueChange={(v) => change({ newPerDay: Number(v) })}
              items={NEW_PER_DAY.map((n) => ({
                value: String(n),
                label: String(n),
                disabled: n > prefs.bankDailyCap,
              }))}
              data-testid="training-new"
            />
            {shownInvalid !== null ? (
              <span role="alert" className="text-ui text-cb-bad" data-testid="training-invalid">
                Use no more than {shownInvalid}.
              </span>
            ) : null}
          </SettingRow>
          <SettingRow id="st-release" layout="stacked" label="New batch arrives at" description="Cards that are due tomorrow become available at this time.">
            <Select
              value={String(prefs.releaseHour)}
              onChange={(e) => change({ releaseHour: Number(e.currentTarget.value) })}
              aria-label="New batch arrives at"
              data-testid="training-release"
            >
              {RELEASE_HOURS.map((h) => (
                <option key={h} value={h}>
                  {hh(h)}
                </option>
              ))}
            </Select>
          </SettingRow>
          <SettingRow id="st-daystart" layout="stacked" label="Your day starts at" description="Practice after midnight counts for the previous day until then.">
            <Select
              value={String(prefs.dayStartHour)}
              onChange={(e) => change({ dayStartHour: Number(e.currentTarget.value) })}
              aria-label="Your day starts at"
              data-testid="training-day-start"
            >
              {DAY_START_HOURS.map((h) => (
                <option key={h} value={h}>
                  {hh(h)}
                </option>
              ))}
            </Select>
          </SettingRow>
          <SwitchRow
            label="Grade for me"
            description="Applies the suggested grade after each puzzle. You can still change it."
            checked={prefs.autoGrade}
            onCheckedChange={(v) => change({ autoGrade: v })}
            data-testid="training-auto-grade"
          />
          <SettingRow id="st-zone" layout="stacked" label="Time zone" description="Used for your daily batch, streak and reminders.">
            <Select
              value={prefs.timeZone}
              onChange={(e) => change({ timeZone: e.currentTarget.value })}
              aria-label="Time zone"
              data-testid="training-zone"
            >
              {zoneGroups(zoneList(zones ?? [], prefs.timeZone)).map((g) => (
                <optgroup key={g.label} label={g.label}>
                  {g.zones.map((z) => (
                    <option key={z} value={z}>
                      {z}
                    </option>
                  ))}
                </optgroup>
              ))}
            </Select>
            {device && !sameZone(device, prefs.timeZone) ? (
              <Button
                variant="text"
                size="sm"
                className="self-start"
                onClick={() => change({ timeZone: device })}
                data-testid="training-use-device-zone"
              >
                Use this device&apos;s zone ({device})
              </Button>
            ) : null}
          </SettingRow>
        </SettingGroup>
      ) : null}
      {weaknessOn ? <WeaknessScope forced={forced?.scope} /> : null}
    </SettingsDetail>
  );
}

function WeaknessScope({ forced }: { forced?: "updating" | "limited" }) {
  const qc = useQueryClient();
  const q = useQuery(weaknessQuery());
  const scope = q.data?.scope;
  const [classes, setClasses] = useState<TimeClassW[] | null>(null);
  const [months, setMonths] = useState<3 | 6 | 12 | null>(null);
  const [note, setNote] = useState<"updating" | null>(null);
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (retryAt === null) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, [retryAt]);

  const selClasses = classes ?? scope?.timeClasses ?? ["BLITZ", "RAPID"];
  const selMonths = months ?? scope?.months ?? 6;
  const differs = !!scope && (selMonths !== scope.months || [...selClasses].sort().join() !== [...scope.timeClasses].sort().join());
  const recompute = useMutation({
    mutationFn: () => postWeaknessRecompute({ timeClasses: selClasses, months: selMonths }),
    onSuccess: () => {
      setNote("updating");
      void qc.invalidateQueries({ queryKey: qk.train.weakness() });
    },
    onError: (err) => {
      if (isApiError(err) && err.code === "rate_limited") setRetryAt(Date.now() + (err.retryAfterSec ?? 600) * 1000);
    },
    meta: {
      object: "your weakness profile",
      verb: "update",
      errorUi: "inline",
    },
  });
  const limited = forced === "limited" || (retryAt !== null && (now === 0 || retryAt > now));
  const minutes = retryAt ? Math.max(1, Math.ceil((retryAt - (now || Date.now())) / 60_000)) : 7;
  const shownNote = forced === "updating" ? "updating" : note;

  return (
    <SettingGroup title="Weakness profile">
      <SettingRow id="st-wk-tc" layout="stacked" label="Time controls">
        <ChipGroup
          type="multiple"
          aria-label="Time controls"
          value={selClasses}
          onValueChange={(v) => {
            if (v.length) setClasses(v as TimeClassW[]);
          }}
          data-testid="training-scope-classes"
        >
          {TIME_CLASSES.map((t) => (
            <Chip key={t.value} value={t.value}>
              {t.label}
            </Chip>
          ))}
        </ChipGroup>
      </SettingRow>
      <SettingRow id="st-wk-months" label="Look back">
        <Segmented
          aria-label="Look back"
          value={String(selMonths)}
          onValueChange={(v) => setMonths(Number(v) as 3 | 6 | 12)}
          items={[
            { value: "3", label: "3 months" },
            { value: "6", label: "6 months" },
            { value: "12", label: "12 months" },
          ]}
          data-testid="training-scope-months"
        />
      </SettingRow>
      <p className="m-0 text-ui text-cb-text-soft" data-testid="training-scope-label">
        {q.data?.scopeLabel ?? ""}
      </p>
      <div className="flex flex-wrap items-center gap-3 pt-2">
        <Button
          variant="secondary"
          disabled={(!differs && !forced) || limited}
          loading={recompute.isPending}
          onClick={() => recompute.mutate()}
          data-testid="training-scope-update"
        >
          Update Profile
        </Button>
        {limited ? (
          <span role="status" className="text-ui text-cb-text-soft" data-testid="training-scope-limited">
            You can change this again in {minutes} minute
            {minutes === 1 ? "" : "s"}.
          </span>
        ) : shownNote === "updating" ? (
          <span role="status" className="text-ui text-cb-good" data-testid="training-scope-updating">
            Saved. Your weakness profile is updating.
          </span>
        ) : null}
      </div>
    </SettingGroup>
  );
}
