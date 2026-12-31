"use client";
// Settings › Account › Download your data (phase-10 plan §4.12 `exporting`, §5.2 "Export", §5.5): [Request export] →
// `POST /api/me/export` with an Idempotency-Key → 202 `queued` → "Preparing…" (disabled) with "We will email a link
// within an hour"; the worker's `export:ready` frame (lib/realtime/handlers/account.ts) turns it into "Your export is
// ready · Download (expires 9 Nov)". While the socket is down and the tab visible, `GET /api/me/export` polls (10 s ×6,
// then 30 s, stop after 30 min). One export per 24 h: 429 → "You can request another export on 3 Nov". Download is a
// plain link to `/api/me/export/download` (302 to a 10-minute presigned URL, `private, no-store`).
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ExportStatusDTO } from "@repo/contracts/http/account";
import { Button } from "@/components/ui/button";
import { notify } from "@/components/ui/toast";
import { isApiError } from "@/lib/api/errors";
import { qk } from "@/lib/api/keys";
import { fallbackInterval } from "@/lib/realtime/fallback-interval";
import { useConnection } from "@/lib/realtime/useConnection";
import { SettingRow } from "@/features/settings/SettingsDetail";
import { ACCOUNT_COPY as C, type DateFmt } from "./copy";
import { EXPORT_DOWNLOAD_HREF, exportStatusQuery, newIdempotencyKey, requestExport } from "./data";
import { EXPORT_FALLBACK, exportInFlight, exportRowView, nextAllowedFromError, queuedStatus, type ExportRowView as View } from "./model";

export function ExportRowView({
  view,
  onRequest,
  pending,
  ref,
}: {
  view: View;
  onRequest?: () => void;
  pending?: boolean;
  /** Focused by the delete modal's "Download your data first". */
  ref?: React.Ref<HTMLButtonElement | HTMLAnchorElement>;
}) {
  return (
    <SettingRow id="ac-export" label={C.download} description={view.note}>
      {view.download ? (
        <Button asChild variant="primary" size="sm" data-testid="account-export-download">
          <a ref={ref as React.Ref<HTMLAnchorElement>} href={EXPORT_DOWNLOAD_HREF} rel="nofollow" data-phase={view.phase}>
            {view.label}
          </a>
        </Button>
      ) : (
        <Button
          ref={ref as React.Ref<HTMLButtonElement>}
          variant="secondary"
          size="sm"
          disabled={view.disabled && view.phase !== "busy"}
          loading={view.phase === "busy" || pending}
          aria-disabled={view.disabled || undefined}
          onClick={view.disabled ? undefined : onRequest}
          data-testid="account-export-request"
          data-phase={view.phase}
        >
          {view.label}
        </Button>
      )}
    </SettingRow>
  );
}

export function ExportRow({ fmt, focusRef }: { fmt: DateFmt; focusRef?: React.Ref<HTMLButtonElement | HTMLAnchorElement> }) {
  const qc = useQueryClient();
  const conn = useConnection();
  const [limitedUntil, setLimitedUntil] = useState<string | null>(null);
  const status = useQuery({
    ...exportStatusQuery(),
    refetchInterval: (query) => fallbackInterval(query, EXPORT_FALLBACK, conn !== "live" && exportInFlight(query.state.data), Date.now()),
    refetchIntervalInBackground: false,
  });
  const request = useMutation({
    mutationFn: () => requestExport(newIdempotencyKey()),
    meta: { errorUi: "inline", object: "export" },
    onMutate: () => {
      setLimitedUntil(null);
    },
    onSuccess: (dto) => {
      qc.setQueryData<ExportStatusDTO>(qk.account.exportStatus(), dto && dto.status ? dto : queuedStatus(qc.getQueryData(qk.account.exportStatus()), new Date()));
    },
    onError: (err) => {
      if (isApiError(err) && err.code === "rate_limited") {
        setLimitedUntil(nextAllowedFromError(err.details, err.retryAfterSec, new Date()));
        return;
      }
      if (isApiError(err) && err.code === "in_flight") {
        void qc.invalidateQueries({ queryKey: qk.account.exportStatus() });
        return;
      }
      notify.error(C.exportGeneric, { id: "account:export" });
    },
  });
  const view = exportRowView(status.data, new Date(), fmt, limitedUntil);
  return <ExportRowView ref={focusRef} view={view} pending={request.isPending} onRequest={() => request.mutate()} />;
}
