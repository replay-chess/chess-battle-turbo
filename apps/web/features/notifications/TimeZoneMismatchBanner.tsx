"use client";
// The time-zone mismatch modifier on Settings › Notifications (phase-10 plan §4.10): the device's zone differs from the
// member's stored zone (`users."timeZone"`, P5) and the stored one is not the silent default `UTC` (P5 already moves
// that one on its own). [Use Europe/London] → P5's `PATCH /api/train/prefs {timeZone}` (the reminder minute is
// recomputed by that route); [Keep] hides the banner for 30 days for this pair (rc:dismissed:v1, dismissals.ts).
// The device zone is a browser fact, read after mount (canonical IANA name: features/settings/zones.ts).
import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type { TrainPrefs } from "@repo/contracts/http/train";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { endpoints } from "@/lib/api/endpoints";
import { deviceZone, sameZone } from "@/features/settings/zones";
import { keepTimeZone, readNotifDismissals, showTimeZoneMismatch } from "./dismissals";

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function TimeZoneMismatchBanner({
  stored,
  onZoneChanged,
  forcedDevice,
}: {
  stored: string;
  onZoneChanged: (zone: string) => void;
  /** Demo routes: the device zone to show (null hides the banner). */
  forcedDevice?: string | null;
}) {
  const [device, setDevice] = useState<string | null>(null);
  const [hidden, setHidden] = useState(true);
  useEffect(() => {
    if (forcedDevice !== undefined) {
      setDevice(forcedDevice);
      setHidden(forcedDevice === null);
      return;
    }
    const zone = deviceZone();
    setDevice(zone);
    setHidden(!showTimeZoneMismatch({ device: zone, stored, dismissals: readNotifDismissals(storage()), now: Date.now(), same: sameZone }));
  }, [forcedDevice, stored]);

  const use = useMutation({
    mutationFn: async (zone: string) => (await api(endpoints.trainPrefs, { method: "PATCH", body: { timeZone: zone } })).data as TrainPrefs,
    onSuccess: (data) => {
      onZoneChanged(data.timeZone);
      setHidden(true);
    },
    meta: { object: "your time zone", verb: "save" },
  });

  if (hidden || !device) return null;
  return (
    <Banner
      tone="info"
      className="mt-3"
      data-testid="tz-mismatch"
      action={
        <>
          <Button variant="text" size="sm" onClick={() => {
            keepTimeZone(storage(), device, stored, Date.now());
            setHidden(true);
          }} data-testid="tz-keep">
            Keep
          </Button>
          <Button variant="secondary" size="sm" loading={use.isPending} onClick={() => use.mutate(device)} data-testid="tz-use-device">
            Use {device}
          </Button>
        </>
      }
    >
      Your device is in {device}. Reminders use {stored}.
    </Banner>
  );
}
