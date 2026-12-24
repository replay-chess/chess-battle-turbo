"use client";
// `/admin/tournaments?status` (phase-12 plan §4.13, §5.7; board V4AdminTournaments `default | empty`). Lock mode: the
// header ([Create Tournament] and the status filter) over one table panel that scrolls inside itself.
//
// Columns: Name, Status (LIVE, LOBBY, SCHEDULED, COMPLETED, CANCELLED), Starts (the admin's zone), Players "24 / 64",
// Clock, [Open] → `/t/{slug}` (results once completed), and the row overflow ⋯ (DS overflow pattern): Edit (before the
// start) → `/admin/tournaments/{slug}/edit`; Copy Invite Link; Duplicate (the create form prefilled with a new start);
// Start Now (lobby, TOU-9a); End Now (live, TOU-9b, after a confirm); Cancel (ADM-8e with a reason; Clerk reverification
// when it has players: the server answers 403 `reverification_required`, `useReverification` opens Clerk's step-up and
// the call runs once more). `empty`: "No tournaments yet" + [Create Tournament].
//
// The list is `qk.admin.list("tournaments", { status })` (infinite; page 1 server-rendered). A mutation patches the row
// it answered for, then marks every admin tournaments list, the player lists (`tournaments.list(*)`) and the dashboard
// tiles stale. Nothing is optimistic.
//
// The action hooks and dialogs here are shared with the edit page's read-only summary (TournamentForm.tsx).
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  keepPreviousData,
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from "@tanstack/react-query";
import {
  Ban,
  Copy,
  CopyPlus,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  Square,
} from "lucide-react";
import type { EventProps } from "@repo/analytics";
import type { AdminTournamentRow } from "@repo/contracts/http/admin";
import {
  ADMIN_TOURNAMENT_PHASES,
  type AdminTournamentPhaseName,
} from "@repo/contracts/http/tournaments.plain";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Field, Select, Textarea } from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuLinkItem,
  MenuTrigger,
} from "@/components/ui/menu";
import { Tag } from "@/components/ui/tag";
import { notify } from "@/components/ui/toast";
import { capturePosthog } from "@/lib/analytics/posthog-client";
import { pushToTelemetrySink } from "@/lib/analytics/shell-events";
import { qk } from "@/lib/api/keys";
import {
  isReverificationRequired,
  REVERIFICATION_HINT,
} from "@/features/account/model";
import { useStepUp } from "@/components/auth/StepUp";
import { stepUpOutcomeCopy } from "@/components/auth/step-up-flow";
import { ApiError, adminFetch } from "../admin-api";
import { AdminPageHeader } from "./AdminNav";
import { AdminTable, type AdminColumn } from "./AdminTable";
import { ConfirmDialog } from "./ConfirmDialog";
import { formatStartShort, openPathOf, rowActionsOf } from "./tournament-model";

export const EMPTY_TITLE = "No tournaments yet";
export const EMPTY_BODY =
  "Create one from a legend position. Players see it in the Upcoming tab straight away.";
export const STARTING_TOAST = "Starting the arena…";
export const STARTED_TOAST = "The arena is live.";
export const ENDING_TOAST = "Ending the arena. Games in progress still count.";
export const CANCELLED_TOAST = "Tournament cancelled";
export const INVITE_COPIED_TOAST = "Invite link copied";
export const END_TITLE = "End the arena now?";
export const END_BODY =
  "Pairing stops now. Games in progress finish and still count.";
export const CANCEL_TITLE = "Cancel this tournament?";
export const CANCEL_REASON_REQUIRED =
  "Say why it was cancelled. Players see this.";
export const NOT_ENOUGH_PLAYERS =
  "At least 2 players must join before you start.";

const REASON_MAX = 200;

export type TournamentsPage = {
  items: AdminTournamentRow[];
  nextCursor: string | null;
  total?: number;
};
export type TournamentFilters = { status?: AdminTournamentPhaseName };

const PILL: Record<
  AdminTournamentPhaseName,
  { label: string; tone: "good" | "warn" | "neutral" | "bad" }
> = {
  live: { label: "Live", tone: "good" },
  lobby: { label: "Lobby", tone: "warn" },
  scheduled: { label: "Scheduled", tone: "neutral" },
  completed: { label: "Completed", tone: "neutral" },
  cancelled: { label: "Cancelled", tone: "bad" },
};

export function PhasePill({ phase }: { phase: AdminTournamentPhaseName }) {
  return (
    <Tag tone={PILL[phase].tone} size="md" data-testid="tournament-phase">
      {PILL[phase].label}
    </Tag>
  );
}

/** Patches one row into every cached page of every admin tournaments list. */
export function patchTournamentPages(
  data: InfiniteData<TournamentsPage> | undefined,
  slug: string,
  patch: Partial<AdminTournamentRow>,
) {
  if (!data) return data;
  return {
    ...data,
    pages: data.pages.map((p) => ({
      ...p,
      items: p.items.map((r) => (r.slug === slug ? { ...r, ...patch } : r)),
    })),
  };
}

/** After any tournament write: the admin lists, the player lists and the dashboard tiles are stale (§5.7). */
export function markTournamentsStale(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: ["admin", "tournaments"] });
  void qc.invalidateQueries({ queryKey: ["tournaments", "list"] });
  void qc.invalidateQueries({ queryKey: qk.admin.metrics() });
}

/** The error copy of a failed tournament action (plan §5.8 admin column). */
export function actionErrorCopy(
  err: unknown,
  verb: "start" | "end" | "cancel",
): string {
  // fix-r17 F1: the step-up closed or refused again: say so (the dialog stays usable).
  const stepUp = stepUpOutcomeCopy(err);
  if (stepUp) return stepUp;
  if (err instanceof ApiError) {
    if (err.code === "conflict" && err.reason === "not_enough_players")
      return NOT_ENOUGH_PLAYERS;
    if (
      err.code === "conflict" &&
      (err.reason === "already_ended" || err.reason === "not_finished")
    )
      return "This tournament has already ended.";
    if (err.code === "conflict" && err.reason === "already_started")
      return "The arena has already started.";
    if (err.code === "conflict" && err.reason === "not_active")
      return "The arena hasn't started yet.";
    if (err.code === "not_found") return "This tournament no longer exists.";
    if (err.code === "forbidden") return "You need admin access";
    if (err.code === "maintenance")
      return "Maintenance is on. Try again when it ends.";
  }
  return `Failed to ${verb} the tournament. Try again.`;
}

function trackInviteCopied(): void {
  try {
    const props: EventProps<"tournament_invite_copied"> = { from: "admin" };
    pushToTelemetrySink("tournament_invite_copied", props);
    capturePosthog("tournament_invite_copied", props);
  } catch {
    // Telemetry never breaks the console.
  }
}

/** Copies a tournament's share link (the admin's tagged invite URL) with the toast and the event. */
export async function copyInviteLink(url: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(url);
    notify.success(INVITE_COPIED_TOAST);
    trackInviteCopied();
  } catch {
    notify.error("Couldn't copy the link. Copy it from the lobby instead.");
  }
}

/** Start (TOU-9a), end (TOU-9b) and cancel (ADM-8e, with Clerk's step-up) for one tournament at a time. */
export function useTournamentActions(
  onChanged?: (slug: string, patch: Partial<AdminTournamentRow>) => void,
) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const changed = (slug: string, patch: Partial<AdminTournamentRow>) => {
    qc.setQueriesData<InfiniteData<TournamentsPage>>(
      { queryKey: ["admin", "tournaments"] },
      (d) => patchTournamentPages(d, slug, patch),
    );
    onChanged?.(slug, patch);
    markTournamentsStale(qc);
  };

  const start = async (slug: string) => {
    if (busy) return;
    setBusy(slug);
    const toastId = notify.info(STARTING_TOAST);
    try {
      await adminFetch(`/api/tournaments/${encodeURIComponent(slug)}/start`, {
        method: "POST",
        body: {},
      });
      notify.dismiss(toastId);
      notify.success(STARTED_TOAST);
      changed(slug, { phase: "live" });
    } catch (err) {
      notify.dismiss(toastId);
      notify.error(actionErrorCopy(err, "start"));
    } finally {
      setBusy(null);
    }
  };

  // Arenas this admin ended here: End Now is not offered again while the row still reads LIVE (games in progress
  // finish first; the finalize that makes it COMPLETED comes from the socket a moment later).
  const [ended, setEnded] = useState<ReadonlySet<string>>(() => new Set());
  /** Resolves on success; rejects (after the toast) so a confirm dialog stays open. */
  const end = async (slug: string) => {
    try {
      await adminFetch(`/api/tournaments/${encodeURIComponent(slug)}/end`, {
        method: "POST",
        body: {},
      });
      notify.success(ENDING_TOAST);
      setEnded((s) => new Set(s).add(slug));
      changed(slug, {});
      // The row is replaced by the finalized one (§5.7): TOU-9b answers before the finalize, so the list is read again
      // a few times while it lands (verify-2 UI finding 4: the row said LIVE until a reload).
      for (const ms of END_REFETCH_MS)
        setTimeout(() => markTournamentsStale(qc), ms);
    } catch (err) {
      notify.error(actionErrorCopy(err, "end"));
      throw err;
    }
  };

  // fix-r17 F1: our "confirm it's you" dialog (email code first), not Clerk's modal; the caller renders `stepUpDialog`.
  const [cancelCall, stepUpDialog] = useStepUp(
    async (slug: string, reason: string) => {
      try {
        return await adminFetch<{ phase: "cancelled" }>(
          `/api/admin/tournaments/${encodeURIComponent(slug)}/cancel`,
          { method: "POST", body: { reason } },
        );
      } catch (err) {
        if (isReverificationRequired(err)) return REVERIFICATION_HINT;
        throw err;
      }
    },
    { action: "cancel this tournament" },
  );

  const cancel = async (slug: string, reason: string) => {
    await cancelCall(slug, reason);
    notify.success(CANCELLED_TOAST);
    changed(slug, { phase: "cancelled" });
  };

  return { busy, start, end, cancel, ended, stepUpDialog };
}

/** When the list is read again after End Now (ms): the finalize usually lands within a second or two. */
export const END_REFETCH_MS = [1_500, 4_000, 10_000, 25_000] as const;

/** "Cancel this tournament?" with the reason players see (ADM-8e `{ reason ≤ 200 }`). */
/**
 * The ⋯ trigger of a row (`data-slug`): a dialog opened from its menu returns focus there on close, because the menu
 * item that opened it is gone by then and focus would fall to <body> (verify-1-cycle-2 UI 4, WCAG 2.4.3).
 */
export function rowActionsTrigger(slug: string | null): HTMLElement | null {
  if (!slug || typeof document === "undefined") return null;
  return document.querySelector<HTMLElement>(
    `[data-testid="tournament-actions"][data-slug="${CSS.escape(slug)}"]`,
  );
}

export function CancelTournamentDialog({
  target,
  onOpenChange,
  onCancel,
  returnFocusTo,
}: {
  target: { slug: string; name: string; players: number } | null;
  onOpenChange: (open: boolean) => void;
  onCancel: (slug: string, reason: string) => Promise<void>;
  /** Where focus goes on close (a row menu's trigger); by default Radix's own return. */
  returnFocusTo?: () => HTMLElement | null;
}) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const reasonRef = useRef<HTMLTextAreaElement | null>(null);

  // A new target starts clean.
  const slug = target?.slug ?? null;
  useEffect(() => {
    setReason("");
    setError(null);
    setFailed(null);
  }, [slug]);

  const submit = async () => {
    if (!target) return;
    const r = reason.trim();
    if (!r) {
      // fix-r16 item 2: the message, and focus on the field it belongs to (announced through aria-describedby).
      setError(CANCEL_REASON_REQUIRED);
      reasonRef.current?.focus();
      return;
    }
    setBusy(true);
    setFailed(null);
    try {
      await onCancel(target.slug, r);
      onOpenChange(false);
    } catch (err) {
      // fix-r17 F1: a closed or refused step-up says why nothing changed; the dialog stays usable.
      setFailed(actionErrorCopy(err, "cancel"));
    } finally {
      setBusy(false);
    }
  };

  const players = target?.players ?? 0;
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => (busy ? undefined : onOpenChange(open))}
    >
      <DialogContent
        size="sm"
        title={CANCEL_TITLE}
        description={
          players > 0
            ? `${players} ${players === 1 ? "player is" : "players are"} in ${target?.name ?? "it"}. They see it was cancelled, and games in progress finish unscored.`
            : `Nobody has joined ${target?.name ?? "it"} yet. It leaves the tournament list.`
        }
        data-testid="cancel-tournament-dialog"
        onCloseAutoFocus={(e) => {
          const back = returnFocusTo?.();
          if (!back || !back.isConnected) return;
          e.preventDefault();
          back.focus();
        }}
      >
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <DialogBody>
            <Field
              label="Reason (players see it)"
              error={error}
              hint={`${reason.length} / ${REASON_MAX}`}
              required
            >
              <Textarea
                ref={reasonRef}
                rows={2}
                maxLength={REASON_MAX}
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                  setError(null);
                }}
              />
            </Field>
            {failed ? (
              <p role="alert" className="m-0 text-ui text-cb-bad">
                {failed}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="secondary" type="button" disabled={busy}>
                Keep It
              </Button>
            </DialogClose>
            {/* fix-r16 item 2 (P12 dev: "Cancel Tournament with the reason empty did nothing"; not reproduced in Chromium
                here): the button runs the check itself rather than through the form's native submit, so no browser or
                assistive-technology activation path can skip it. */}
            <Button
              variant="danger"
              type="button"
              loading={busy}
              loadingLabel="Cancelling…"
              onClick={() => void submit()}
              data-testid="cancel-tournament-confirm"
            >
              Cancel Tournament
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** "End the arena now?" (TOU-9b). */
export function EndTournamentDialog({
  slug,
  onOpenChange,
  onEnd,
  returnFocusTo,
}: {
  slug: string | null;
  onOpenChange: (open: boolean) => void;
  onEnd: (slug: string) => Promise<void>;
  returnFocusTo?: () => HTMLElement | null;
}) {
  return (
    <ConfirmDialog
      open={slug !== null}
      onOpenChange={onOpenChange}
      returnFocusTo={returnFocusTo}
      title={END_TITLE}
      description={END_BODY}
      confirmLabel="End Now"
      busyLabel="Ending…"
      onConfirm={async () => {
        if (slug) await onEnd(slug);
      }}
    />
  );
}

function writeStatus(status: AdminTournamentPhaseName | undefined) {
  try {
    const url = new URL(window.location.href);
    if (status) url.searchParams.set("status", status);
    else url.searchParams.delete("status");
    window.history.replaceState(window.history.state, "", url.toString());
  } catch {
    // replaceState can throw in a sandboxed frame; the filter still works in memory.
  }
}

export type AdminTournamentsTableProps = {
  initialPage: TournamentsPage;
  initialFilters: TournamentFilters;
  timeZone: string;
  /** The server's clock at render (the Starts column's "Today"). */
  nowMs: number;
  /** `/dev/ui/admin`: fixture rows, no requests (the `empty` board state, which shared data never reaches). */
  demo?: boolean;
};

export function AdminTournamentsTable({
  initialPage,
  initialFilters,
  timeZone,
  nowMs,
  demo = false,
}: AdminTournamentsTableProps) {
  const router = useRouter();
  const [filters, setFilters] = useState<TournamentFilters>(initialFilters);
  const [selected, setSelected] = useState<string | null>(
    initialPage.items[0]?.slug ?? null,
  );
  const [endSlug, setEndSlug] = useState<string | null>(null);
  const [cancelTarget, setCancelTarget] = useState<{
    slug: string;
    name: string;
    players: number;
  } | null>(null);
  // The row whose menu opened the last dialog (its ⋯ trigger takes the focus back).
  const focusSlug = useRef<string | null>(null);
  const actions = useTournamentActions();

  const isInitial = filters.status === initialFilters.status;
  const list = useInfiniteQuery({
    queryKey: qk.admin.list("tournaments", filters),
    queryFn: async ({ pageParam, signal }): Promise<TournamentsPage> => {
      const res = await adminFetch<AdminTournamentRow[]>(
        "/api/admin/tournaments",
        {
          query: { ...filters, cursor: pageParam ?? undefined, limit: 50 },
          signal,
        },
      );
      return {
        items: res.data,
        nextCursor: res.meta?.nextCursor ?? null,
        total: res.meta?.total,
      };
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    initialData: isInitial
      ? { pages: [initialPage], pageParams: [null] }
      : undefined,
    placeholderData: keepPreviousData,
    staleTime: 0,
    enabled: !demo,
  });
  const rows = list.data?.pages.flatMap((p) => p.items) ?? [];
  const total = list.data?.pages[0]?.total;

  const columns: AdminColumn<AdminTournamentRow>[] = [
    {
      key: "name",
      header: "Name",
      // Under 1100 px (iPad portrait, 150 %) the name truncates sooner and Starts / Clock may wrap, so the actions stay
      // inside the panel (verify-1-cycle-2 UI 7: 750 px of columns in a 720 px panel on iPad portrait).
      className: "max-w-[320px] narrow:max-w-[180px]",
      cell: (r) => (
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate" data-testid="tournament-name">
            {r.name}
          </span>
          {r.visibility === "invite" ? (
            <Tag size="sm" tone="neutral" className="shrink-0">
              Invite
            </Tag>
          ) : null}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      cell: (r) => <PhasePill phase={r.phase} />,
    },
    {
      key: "starts",
      header: "Starts",
      className:
        "font-mono whitespace-nowrap text-cb-text-secondary tabular-nums narrow:whitespace-normal",
      cell: (r) => formatStartShort(r.startsAt, nowMs, timeZone),
    },
    {
      key: "players",
      header: "Players",
      className: "font-mono whitespace-nowrap tabular-nums",
      cell: (r) =>
        r.cap === null ? String(r.players) : `${r.players} / ${r.cap}`,
    },
    {
      key: "clock",
      header: "Clock",
      className:
        "whitespace-nowrap text-cb-text-secondary narrow:whitespace-normal",
      cell: (r) => r.clockLabel,
    },
    {
      key: "actions",
      header: <span className="sr-only">Actions</span>,
      headClassName: "w-[148px]",
      className: "text-right whitespace-nowrap",
      cell: (r) => {
        const a = rowActionsOf(r);
        return (
          <span
            className="inline-flex items-center gap-1"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <Button asChild variant="text" className="min-w-11 justify-center">
              <Link href={openPathOf(r)} aria-label={`Open ${r.name}`}>
                Open
              </Link>
            </Button>
            <Menu>
              <MenuTrigger asChild>
                <IconButton
                  variant="ghost"
                  label={`Actions for ${r.name}`}
                  icon={<MoreHorizontal />}
                  data-testid="tournament-actions"
                  data-slug={r.slug}
                />
              </MenuTrigger>
              <MenuContent minWidth={220}>
                {a.edit ? (
                  <MenuLinkItem
                    href={`/admin/tournaments/${encodeURIComponent(r.slug)}/edit`}
                    icon={<Pencil />}
                  >
                    Edit
                  </MenuLinkItem>
                ) : null}
                <MenuItem
                  icon={<Copy />}
                  onSelect={() => void copyInviteLink(r.inviteUrl)}
                >
                  Copy Invite Link
                </MenuItem>
                <MenuLinkItem
                  href={`/admin/tournaments/new?from=${encodeURIComponent(r.slug)}`}
                  icon={<CopyPlus />}
                >
                  Duplicate
                </MenuLinkItem>
                {a.start ? (
                  <MenuItem
                    icon={<Play />}
                    disabled={actions.busy !== null}
                    onSelect={() => void actions.start(r.slug)}
                  >
                    Start Now
                  </MenuItem>
                ) : null}
                {a.end && !actions.ended.has(r.slug) ? (
                  <MenuItem
                    icon={<Square />}
                    onSelect={() => {
                      focusSlug.current = r.slug;
                      setEndSlug(r.slug);
                    }}
                  >
                    End Now
                  </MenuItem>
                ) : null}
                {a.cancel ? (
                  <MenuItem
                    icon={<Ban />}
                    tone="danger"
                    onSelect={() => {
                      focusSlug.current = r.slug;
                      setCancelTarget({
                        slug: r.slug,
                        name: r.name,
                        players: r.players,
                      });
                    }}
                  >
                    Cancel
                  </MenuItem>
                ) : null}
              </MenuContent>
            </Menu>
          </span>
        );
      },
    },
  ];

  const create = (
    <Button asChild iconStart={<Plus aria-hidden className="size-4" />}>
      <Link href="/admin/tournaments/new">Create Tournament</Link>
    </Button>
  );

  return (
    <>
      <AdminPageHeader
        title="Tournaments"
        actions={
          <>
            <Select
              aria-label="Status"
              value={filters.status ?? ""}
              onChange={(e) => {
                const v = e.target.value as AdminTournamentPhaseName | "";
                const status = (
                  ADMIN_TOURNAMENT_PHASES as readonly string[]
                ).includes(v)
                  ? (v as AdminTournamentPhaseName)
                  : undefined;
                setFilters({ status });
                writeStatus(status);
              }}
              className="w-auto"
              data-testid="tournament-status-filter"
            >
              <option value="">All statuses</option>
              <option value="live">Live</option>
              <option value="lobby">Lobby</option>
              <option value="scheduled">Scheduled</option>
              <option value="completed">Completed</option>
              <option value="cancelled">Cancelled</option>
            </Select>
            {create}
          </>
        }
      />
      <section
        aria-label={
          total === undefined ? "Tournaments" : `Tournaments, ${total} in all`
        }
        className="grid min-h-0 grid-rows-[minmax(0,1fr)] border border-cb-border bg-cb-surface"
        data-testid="admin-tournaments"
      >
        <div className="min-h-0 overflow-auto">
          <AdminTable
            label="Tournaments"
            testId="tournaments-table"
            columns={columns}
            rows={rows}
            rowKey={(r) => r.slug}
            selectedKey={selected}
            onSelect={setSelected}
            loading={list.isPending}
            onEndReached={
              list.hasNextPage && !list.isFetchingNextPage
                ? () => void list.fetchNextPage()
                : undefined
            }
            empty={
              filters.status ? (
                <EmptyState
                  size="card"
                  title="No tournaments here"
                  body="Nothing has this status. Pick All statuses to see every tournament."
                  className="m-4"
                />
              ) : (
                <EmptyState
                  size="page"
                  ghostRows={0}
                  title={EMPTY_TITLE}
                  body={EMPTY_BODY}
                  primary={create}
                  data-testid="tournaments-empty"
                />
              )
            }
          />
        </div>
      </section>
      <EndTournamentDialog
        slug={endSlug}
        onOpenChange={(open) => (open ? undefined : setEndSlug(null))}
        onEnd={actions.end}
        returnFocusTo={() => rowActionsTrigger(focusSlug.current)}
      />
      {actions.stepUpDialog}
      <CancelTournamentDialog
        target={cancelTarget}
        returnFocusTo={() => rowActionsTrigger(focusSlug.current)}
        onOpenChange={(open) => (open ? undefined : setCancelTarget(null))}
        onCancel={async (slug, reason) => {
          await actions.cancel(slug, reason);
          router.refresh();
        }}
      />
    </>
  );
}
