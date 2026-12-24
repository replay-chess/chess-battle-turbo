"use client";
// The Delete account modal (phase-10 plan §4.13, §5.2 "Delete account modal", D7; board V4DeleteAccount), opened at
// `?modal=delete-account` over Settings › Account. Loaded with next/dynamic (only when opened).
//
//   open      GET /api/me/deletion-preview (fresh on every open): the live counts, the membership banner
//             (`active_sub`), the blockers (in_game / last_admin / hosting_tournament: banner, Delete disabled)
//   typed     an exact, case-sensitive match of the username enables Delete ("Matches. The button is now active.",
//             announced politely)
//   deleting  DELETE /api/me {confirm} inside Clerk's `useReverification`: the server answers 403
//             `reverification_required` when the session's last verification is older than 10 minutes, the fetcher maps
//             it to Clerk's hint, Clerk shows its step-up dialog and the call runs once more. Esc and outside clicks do
//             nothing while it runs. Not optimistic.
//   error     5xx / network: "Something went wrong and nothing was deleted." [Try again]
//   deleted   200: "Account deleted" for 2 s → signOutEverywhere() (a failure is ignored: the Clerk user may be
//             gone already) → /?account=deleted (the home page's notice repeats the confirmation)
//
// A 409 refreshes the preview (its blockers then show); 400 `confirm_mismatch` shows the mismatch hint. A11y: role
// dialog + aria-modal, focus starts in the confirm field, the focus stays inside (Radix), the destructive button reads
// "Delete account". The view (`DeleteAccountView`) is pure for /dev/ui/account/delete.
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { X } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { useClerk } from "@clerk/nextjs";
import { useStepUp } from "@/components/auth/StepUp";
import { stepUpOutcomeCopy } from "@/components/auth/step-up-flow";
import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import type { DeletionPreview } from "@repo/contracts/http/account";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { useMediaQuery } from "@/components/ui/use-media-query";
import { isApiError } from "@/lib/api/errors";
import { qk } from "@/lib/api/keys";
import { signOutEverywhere } from "@/lib/auth/sign-out";
import { TABBAR_MQ } from "@/lib/layout/media-queries";
import { cn } from "@/lib/utils";
import { trackSettings } from "@/features/settings/telemetry";
import { DELETE_COPY as D } from "./copy";
import { deleteAccount, deletionPreviewQuery } from "./data";
import {
  DELETED_EMAIL_STORAGE_KEY,
  DELETED_HOLD_MS,
  DELETED_LANDING,
  REVERIFICATION_HINT,
  canDelete,
  confirmHint,
  confirmMatch,
  deleteState,
  isReverificationRequired,
  knownBlockers,
  type DeleteState,
} from "./model";

export interface DeleteAccountViewProps {
  open: boolean;
  state: DeleteState;
  preview: DeletionPreview | null;
  value: string;
  /** The address the confirmation went to, masked (the `deleted` view). */
  emailMasked: string;
  onValue?: (v: string) => void;
  onClose?: () => void;
  onSubmit?: () => void;
  onRetry?: () => void;
  onDownloadFirst?: () => void;
  onGoHome?: () => void;
  /** fix-r17 F1: why nothing happened after the step-up (closed, or refused again). */
  stepUpNote?: string | null;
}

const OVERLAY =
  "fixed inset-0 z-(--cb-z-dialog) bg-cb-scrim-modal data-[state=open]:animate-rc-fade motion-reduce:animate-none";
const BOX =
  "fixed left-1/2 top-1/2 z-(--cb-z-dialog) flex max-h-[calc(100dvh-48px)] w-[min(540px,calc(100vw-48px))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-none border border-cb-border-strong bg-cb-surface text-cb-text shadow-modal outline-none data-[state=open]:animate-rc-pop motion-reduce:data-[state=open]:animate-rc-fade";
const SHEET =
  "fixed inset-x-0 bottom-0 z-(--cb-z-dialog) flex max-h-[92dvh] flex-col rounded-none border-t border-cb-border bg-cb-surface pb-[var(--safe-bottom)] text-cb-text outline-none data-[state=open]:animate-rc-sheet motion-reduce:data-[state=open]:animate-rc-fade";

export function DeleteAccountView(p: DeleteAccountViewProps) {
  // A bottom sheet in tab-bar mode (phones, iPad portrait), a centred dialog otherwise. The modal mounts open (it is
  // rendered only while `?modal=delete-account` is set), so the surface follows the media query live; the query's
  // first answer arrives after mount.
  const asSheet = useMediaQuery(TABBAR_MQ);
  const input = useRef<HTMLInputElement>(null);
  const goRef = useRef<HTMLButtonElement>(null);

  const deleting = p.state === "deleting";
  const deleted = p.state === "deleted";
  const form = !deleted;
  const username = p.preview?.username ?? "";
  const match = confirmMatch(p.value, username || null);
  const blockers = knownBlockers(p.preview?.blockers);
  const enabled = canDelete(p.state, p.preview, match);
  const membership = p.preview?.membership;
  const managedBy = membership?.managedBy;
  const inStore = managedBy === "app_store" || managedBy === "google_play" ? D.inStore(managedBy) : null;

  return (
    <DialogPrimitive.Root
      open={p.open}
      onOpenChange={(o) => !o && !deleting && p.onClose?.()}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className={OVERLAY} />
        <DialogPrimitive.Content
          aria-modal="true"
          aria-describedby={undefined}
          className={asSheet ? SHEET : BOX}
          data-surface={asSheet ? "sheet" : "dialog"}
          data-state-name={p.state}
          data-testid="delete-account-dialog"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (deleted ? goRef.current : input.current)?.focus();
          }}
          onEscapeKeyDown={(e) => {
            if (deleting) e.preventDefault();
          }}
          onInteractOutside={(e) => {
            if (deleting) e.preventDefault();
          }}
        >
          {asSheet ? (
            <span
              aria-hidden="true"
              className="mx-auto mt-2 block h-1 w-9 shrink-0 rounded-full bg-cb-border-strong"
            />
          ) : null}
          {/* Short viewports (1280 × 800 at 125 %: 640 px) get tighter spacing so the dialog stays within 92 % of the
              height (verify-2 M7; the kit caps it at 100dvh − 48 px and it reached the cap). */}
          <div
            className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-6 tabbar:p-4 [@media(max-height:700px)]:gap-3 [@media(max-height:700px)]:py-4"
            data-testid="delete-account-body"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 flex-col gap-1">
                {deleted ? null : (
                  <span className="text-overline text-cb-bad">{D.eyebrow}</span>
                )}
                <DialogPrimitive.Title className="m-0 font-serif text-[2rem] leading-[1.1] font-normal tabbar:text-[1.625rem] [@media(max-height:700px)]:text-[1.75rem]">
                  {deleted ? D.titleDeleted : D.title}
                </DialogPrimitive.Title>
              </div>
              {deleted ? null : (
                <DialogPrimitive.Close asChild>
                  <IconButton
                    variant="ghost"
                    label={D.close}
                    icon={<X />}
                    disabled={deleting}
                    className="-mr-2 shrink-0"
                    data-testid="delete-account-close"
                  />
                </DialogPrimitive.Close>
              )}
            </div>
            {form ? (
              <>
                {p.preview ? (
                  <>
                    <p className="m-0">{D.intro(username)}</p>
                    <ul
                      className="m-0 list-disc space-y-1 pl-5"
                      data-testid="delete-account-counts"
                    >
                      <li>{D.games(p.preview.counts.games)}</li>
                      <li>{D.mistakes(p.preview.counts.mistakes)}</li>
                      {p.preview.counts.linkedAccounts > 0 ? (
                        <li>{D.links}</li>
                      ) : null}
                    </ul>
                  </>
                ) : p.state === "load_error" ? (
                  <Banner
                    tone="bad"
                    live="assertive"
                    action={
                      <Button size="sm" variant="secondary" onClick={p.onRetry}>
                        {D.tryAgain}
                      </Button>
                    }
                  >
                    {D.loadError}
                  </Banner>
                ) : (
                  <div
                    className="flex flex-col gap-2"
                    aria-busy="true"
                    data-testid="delete-account-loading"
                  >
                    <span className="block h-4 w-3/4 animate-pulse bg-cb-fill" />
                    <span className="block h-4 w-2/3 animate-pulse bg-cb-fill" />
                    <span className="block h-4 w-1/2 animate-pulse bg-cb-fill" />
                  </div>
                )}
                {membership?.active ? (
                  <Banner
                    tone="warn"
                    data-testid="delete-account-membership"
                    action={
                      <Button asChild size="sm" variant="text">
                        {inStore ? (
                          <a href={inStore.href} target="_blank" rel="noopener noreferrer">
                            {inStore.link}
                          </a>
                        ) : (
                          <Link href="/settings/membership">
                            {D.membershipLink}
                          </Link>
                        )}
                      </Button>
                    }
                  >
                    {inStore ? (
                      <>
                        <span className="font-medium">{inStore.strong}</span>{" "}
                        {inStore.note}
                      </>
                    ) : membership.inTrial ? (
                      <>
                        <span className="font-medium">{D.trialStrong}</span>{" "}
                        {D.trialNote}
                      </>
                    ) : (
                      <>
                        <span className="font-medium">{D.activeSubStrong}</span>{" "}
                        {D.activeSubNote}
                      </>
                    )}
                  </Banner>
                ) : null}
                {blockers.map((b) => (
                  <Banner
                    key={b}
                    tone="bad"
                    live="assertive"
                    data-testid={`delete-account-blocker-${b}`}
                  >
                    {D.blocker[b]}
                  </Banner>
                ))}
                <Button
                  variant="text"
                  className="self-start px-0"
                  onClick={p.onDownloadFirst}
                  disabled={deleting}
                  data-testid="delete-account-download-first"
                >
                  {D.downloadFirst}
                </Button>
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="delete-account-confirm"
                    className="text-ui font-medium"
                  >
                    {D.confirmLabelBefore}{" "}
                    <span className="font-mono font-semibold">
                      {username || "…"}
                    </span>{" "}
                    {D.confirmLabelAfter}
                  </label>
                  <input
                    id="delete-account-confirm"
                    ref={input}
                    className="h-11 w-full rounded-none border border-cb-border-strong bg-cb-surface px-3 font-mono text-body text-cb-text outline-none focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-cb-text disabled:bg-cb-fill"
                    value={p.value}
                    onChange={(e) => p.onValue?.(e.target.value)}
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    disabled={deleting || !p.preview}
                    aria-describedby="delete-account-hint"
                    aria-invalid={match === "mismatch" || undefined}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && enabled) p.onSubmit?.();
                    }}
                    data-testid="delete-account-input"
                  />
                  <span
                    id="delete-account-hint"
                    aria-live="polite"
                    className={cn(
                      "text-xs leading-snug",
                      match === "match" ? "text-cb-good" : "text-cb-text-soft",
                    )}
                    data-testid="delete-account-hint"
                  >
                    {confirmHint(match)}
                  </span>
                </div>
                {p.state === "error" ? (
                  <Banner
                    tone="bad"
                    live="assertive"
                    data-testid="delete-account-error"
                  >
                    {D.error}
                  </Banner>
                ) : p.stepUpNote ? (
                  <Banner
                    tone="warn"
                    live="assertive"
                    data-testid="delete-account-stepup"
                  >
                    {p.stepUpNote}
                  </Banner>
                ) : null}
              </>
            ) : (
              <p className="m-0" data-testid="delete-account-deleted">
                {D.deleted(p.emailMasked)}
              </p>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2.5 border-t border-cb-border px-6 py-3.5 tabbar:px-4">
            {form ? (
              <>
                <Button
                  variant="secondary"
                  onClick={p.onClose}
                  disabled={deleting}
                  data-testid="delete-account-keep"
                >
                  {D.keep}
                </Button>
                <Button
                  variant="danger"
                  loading={deleting}
                  disabled={!enabled && !deleting}
                  onClick={() =>
                    p.state === "error" ? p.onRetry?.() : p.onSubmit?.()
                  }
                  data-testid="delete-account-submit"
                >
                  {deleting
                    ? D.deleting
                    : p.state === "error"
                      ? D.tryAgain
                      : D.delete}
                </Button>
              </>
            ) : (
              <Button
                ref={goRef}
                onClick={p.onGoHome}
                data-testid="delete-account-go-home"
              >
                {D.goHome}
              </Button>
            )}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

type SignOutClerk = Parameters<typeof signOutEverywhere>[0];

/** After the `deleted` view: the one sign-out (a failure is ignored: the Clerk user may be gone), then the landing. */
async function finishDeletion(
  clerk: SignOutClerk,
  qc: QueryClient,
): Promise<void> {
  try {
    // Clerk's sign-out callback loads the landing itself (a full document load).
    await signOutEverywhere(clerk, {
      queryClient: qc,
      redirectUrl: DELETED_LANDING,
    });
  } catch {
    window.location.assign(DELETED_LANDING);
    return;
  }
  // Backstop: a sign-out that resolved without navigating (the Clerk user is already gone) still lands.
  setTimeout(() => {
    if (window.location.pathname !== "/")
      window.location.assign(DELETED_LANDING);
  }, 1_500);
}

/** The connected modal. `onDownloadFirst` closes it and focuses the export row. */
export default function DeleteAccountDialog({
  open,
  onClose,
  onDownloadFirst,
}: {
  open: boolean;
  onClose: () => void;
  onDownloadFirst: () => void;
}) {
  const qc = useQueryClient();
  const clerk = useClerk() as unknown as SignOutClerk;
  const preview = useQuery({ ...deletionPreviewQuery(), enabled: open });
  const [value, setValue] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [deleted, setDeleted] = useState<string | null>(null);
  const [openedTracked, setOpenedTracked] = useState(false);

  const [stepUpNote, setStepUpNote] = useState<string | null>(null);
  // fix-r17 F1: our "confirm it's you" dialog (email code first), not Clerk's modal; rendered with the view below.
  const [del, stepUpDialog] = useStepUp(
    async (confirm: string) => {
      try {
        return await deleteAccount(confirm);
      } catch (err) {
        if (isReverificationRequired(err)) return REVERIFICATION_HINT;
        throw err;
      }
    },
    { action: "delete your account" },
  );

  const blockers = knownBlockers(preview.data?.blockers);
  // `account_delete_opened` once per open, with the loaded preview's blockers (state adjusted during render).
  if (open && preview.data && !openedTracked) {
    setOpenedTracked(true);
    trackSettings("account_delete_opened", { blockers });
  }
  if (!open && openedTracked) setOpenedTracked(false);

  useEffect(() => {
    if (deleted === null) return;
    const t = setTimeout(() => void finishDeletion(clerk, qc), DELETED_HOLD_MS);
    return () => clearTimeout(t);
  }, [deleted, clerk, qc]);

  const match = confirmMatch(value, preview.data?.username ?? null);

  const submit = async () => {
    if (!preview.data) return;
    setSubmitting(true);
    setFailed(false);
    setStepUpNote(null);
    try {
      const out = (await del(value)) as
        | { deleted?: boolean; emailMasked?: string }
        | undefined;
      const masked = out?.emailMasked ?? preview.data.emailMasked;
      try {
        window.sessionStorage.setItem(DELETED_EMAIL_STORAGE_KEY, masked);
      } catch {
        // Storage blocked: the landing notice then names no address.
      }
      setDeleted(masked);
    } catch (err) {
      if (
        isApiError(err) &&
        (err.code === "conflict" || err.code === "validation_failed")
      ) {
        // A blocker appeared (409) or the username changed under the modal (400 confirm_mismatch): the fresh preview
        // shows the banner or the new name.
        await qc.invalidateQueries({ queryKey: qk.account.deletionPreview() });
      } else if (stepUpOutcomeCopy(err)) {
        setStepUpNote(stepUpOutcomeCopy(err));
      } else {
        setFailed(true);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const state = deleteState({
    preview: preview.data,
    previewError: preview.isError,
    match,
    submitting,
    failed,
    deleted: deleted !== null,
  });

  return (
    <>
      {stepUpDialog}
      <DeleteAccountView
        open={open}
        stepUpNote={stepUpNote}
        state={state}
        preview={preview.data ?? null}
        value={value}
        emailMasked={deleted ?? ""}
        onValue={(v) => {
          if (
            confirmMatch(v, preview.data?.username ?? null) === "match" &&
            match !== "match"
          ) {
            trackSettings("account_delete_confirm_matched", { blockers });
          }
          setValue(v);
          if (failed) setFailed(false);
        }}
        onClose={() => {
          if (submitting) return;
          if (deleted !== null) return void finishDeletion(clerk, qc);
          trackSettings("account_delete_kept", { blockers });
          setValue("");
          setFailed(false);
          onClose();
        }}
        onSubmit={() => void submit()}
        onRetry={() =>
          preview.isError ? void preview.refetch() : void submit()
        }
        onDownloadFirst={() => {
          setValue("");
          onDownloadFirst();
        }}
        onGoHome={() => void finishDeletion(clerk, qc)}
      />
    </>
  );
}
