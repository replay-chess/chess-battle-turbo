"use client";
// `/admin/tournaments/new` and `/admin/tournaments/[slug]/edit` (phase-12 plan §4.14, §5.7, §5.8; board
// V4AdminTournamentCreate `default | validation | creating | error | created`). Lock mode on desktops: the grid
// `minmax(0,1fr) minmax(280px,340px)`, the form card (two-column field grid, scrolling inside itself, the footer with the
// status note and the buttons pinned) and the "Players will see" preview card.
//
// Fields: Name, Description (≤ 280), Clock 3+2 · 5+3 · 10+0, Duration 30 · 60 · 90 min, Start (`datetime-local` read in
// the admin's zone, shown as "Mon 2 Nov 2026 · 19:00"), Max players (2…TOURNAMENT_MAX_PLAYERS), Positions (the picker,
// played in order), Who can join (Everyone · Invite link only). The contract's zod rules run on blur and on submit
// (tournament-model.ts); the server re-validates and its `validation_failed` fields land on the same fields. On a submit
// with errors the focus moves to the first invalid field and the note counts them ("4 fields need attention.").
//
// Create: ADM-8b with an `Idempotency-Key` that stays the same for the same body (a double click replays the first
// answer; a changed body after a refusal gets a new key, because the server stores 4xx answers under the key). `created`
// shows "Created. It is in the Upcoming tab now." + [Open Lobby]; a 5xx/network failure shows "Failed to create
// tournament. Nothing was published." and the button reads "Try Again". `?from=<slug>` (the list's Duplicate) opens the
// form prefilled from that tournament with a new start.
//
// Edit (before the start only): the same form loaded with the row's `version`; Save sends only the changed fields
// (ADM-8d, `If-Match`); clock and duration stay as created. 412 → "This tournament changed elsewhere. Reload it to see the
// latest." [Reload]; 409 `already_started` → the read-only summary after a reload. After the start the page is the
// read-only summary with End Now (live) and Cancel.
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import type {
  AdminTournamentDetail,
  TournamentCreated,
} from "@repo/contracts/http/admin";
import {
  tournamentPath,
  tournamentResultsPath,
  type TournamentClockName,
  type TournamentDuration,
  type TournamentVisibilityName,
} from "@repo/contracts/http/tournaments.plain";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { notify } from "@/components/ui/toast";
import { ApiError, adminFetch, fieldErrorsOf } from "../admin-api";
import { trackAdmin } from "../telemetry";
import {
  CancelTournamentDialog,
  copyInviteLink,
  END_REFETCH_MS,
  EndTournamentDialog,
  markTournamentsStale,
  PhasePill,
  useTournamentActions,
} from "./AdminTournamentsTable";
import { useLeaveGuard } from "../useLeaveGuard";
import { ConfirmDialog } from "./ConfirmDialog";
import { PositionPicker } from "./PositionPicker";
import { TournamentPreviewCard } from "./TournamentPreviewCard";
import {
  CLOCK_OPTIONS,
  clockLabelOf,
  createBodyOf,
  DURATION_OPTIONS,
  FIELD_IDS,
  formatStartLong,
  formStateOfDetail,
  invalidFields,
  localToIso,
  patchBodyOf,
  serverFieldErrors,
  statusNote,
  validateForm,
  VISIBILITY_OPTIONS,
  type FormErrors,
  type FormField,
  type TournamentFormState,
} from "./tournament-model";

export const SAVED_TOAST = "Tournament saved";
export const RESET_LINK_TITLE = "Reset the invite link?";
export const RESET_LINK_BODY =
  "Every invite link shared so far stops working. Players already in keep their place. Share the new link with Copy Invite Link.";
export const RESET_LINK_DONE =
  "Invite link reset. Earlier links no longer work.";
export const RESET_LINK_FAILED = "Failed to reset the invite link. Try again.";
export const SAVE_FAILED = "Failed to save the tournament. Try again.";
export const CHANGED_ELSEWHERE =
  "This tournament changed elsewhere. Reload it to see the latest.";
export const STARTED_BANNER =
  "The arena has started, so it can't be edited now. Reload to see it.";
const DESCRIPTION_MAX = 280;
/** How often the start rule re-reads the clock while the form is open. */
const CLOCK_TICK_MS = 30_000;

export type TournamentFormProps = {
  timeZone: string;
  /** TOURNAMENT_MAX_PLAYERS (server env). */
  cap: number;
  /** The server's clock at render; the client clock takes over after hydration. */
  nowMs: number;
} & (
  | {
      mode: "create";
      initial: TournamentFormState;
      duplicateOf?: string | null;
    }
  | { mode: "edit"; detail: AdminTournamentDetail }
);

function withoutField(errors: FormErrors, field: FormField): FormErrors {
  const next = { ...errors };
  delete next[field];
  return next;
}

function useNow(initial: number): number {
  const [now, setNow] = useState(initial);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), CLOCK_TICK_MS);
    return () => clearInterval(t);
  }, []);
  return now;
}

/** True once the form has hydrated: typing into the server-rendered inputs before that is not kept. */
function useHydrated(): boolean {
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  return hydrated;
}

function FormHeader({
  title,
  actions,
}: {
  title: string;
  actions?: React.ReactNode;
}) {
  return (
    <header className="flex shrink-0 flex-wrap items-end gap-x-4 gap-y-2">
      {/* The title keeps 18rem before the actions wrap under it: with a 0 basis the three edit actions (Copy, Reset Invite
          Link, Cancel) squeezed the title column on iPad portrait and the h1 ran under them (REGRESSION-3). */}
      <div className="flex min-w-0 flex-[1_1_18rem] flex-col gap-1.5">
        <p className="text-overline">Admin · Tournaments</p>
        <h1 className="m-0 font-serif text-title font-normal text-cb-text">
          {title}
        </h1>
      </div>
      <div className="flex max-w-full flex-wrap items-center gap-2.5">
        {actions}
        <Button
          asChild
          variant="text"
          iconStart={<ArrowLeft aria-hidden className="size-4" />}
        >
          <Link href="/admin/tournaments">All Tournaments</Link>
        </Button>
      </div>
    </header>
  );
}

export function TournamentForm(props: TournamentFormProps) {
  if (
    props.mode === "edit" &&
    props.detail.phase !== "scheduled" &&
    props.detail.phase !== "lobby"
  ) {
    return (
      <TournamentSummary detail={props.detail} timeZone={props.timeZone} />
    );
  }
  return <TournamentEditor {...props} />;
}

function TournamentEditor(props: TournamentFormProps) {
  const { timeZone, cap } = props;
  const router = useRouter();
  const qc = useQueryClient();
  const now = useNow(props.nowMs);
  const hydrated = useHydrated();
  const edit = props.mode === "edit";
  const [base, setBase] = useState<AdminTournamentDetail | null>(
    edit ? props.detail : null,
  );
  const [initial, setInitial] = useState<TournamentFormState>(() =>
    props.mode === "edit"
      ? formStateOfDetail(props.detail, timeZone)
      : props.initial,
  );
  const [form, setForm] = useState<TournamentFormState>(initial);
  const [touched, setTouched] = useState<ReadonlySet<FormField>>(new Set());
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<FormErrors>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [created, setCreated] = useState<TournamentCreated | null>(null);
  const [banner, setBanner] = useState<"changed" | "started" | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const idem = useRef<{ key: string; body: string } | null>(null);
  const actions = useTournamentActions();

  const players = base?.players ?? 0;
  const clientErrors = validateForm(form, {
    nowMs: now,
    timeZone,
    cap,
    players,
  });
  const errors: FormErrors = { ...clientErrors, ...serverErrors };
  const bad = invalidFields(errors);
  const shown = (f: FormField): string | undefined =>
    serverErrors[f] ??
    (submitted || touched.has(f) ? clientErrors[f] : undefined);
  const patch = edit ? patchBodyOf(initial, form, timeZone) : null;
  const dirty = edit
    ? Object.keys(patch ?? {}).length > 0
    : JSON.stringify(form) !== JSON.stringify(initial);
  const locked = created !== null;

  // A dirty form guards a reload, a tab close and an in-app link (verify-1 UI finding 3).
  const leaveGuard = useLeaveGuard(
    dirty && !locked,
    edit
      ? "Your edits to this tournament have not been saved."
      : "This tournament has not been created yet.",
  );

  const set = <K extends keyof TournamentFormState>(
    key: K,
    value: TournamentFormState[K],
  ) => {
    setForm((f) => ({ ...f, [key]: value }));
    setFailed(false);
    const field: FormField | null =
      key === "start"
        ? "startsAt"
        : key === "maxPlayers"
          ? "maxParticipants"
          : key === "positions"
            ? "positionRefs"
            : key === "name" || key === "description"
              ? key
              : null;
    if (field)
      setServerErrors((e) =>
        e[field] === undefined ? e : withoutField(e, field),
      );
  };
  const blur = (f: FormField) =>
    setTouched((t) => (t.has(f) ? t : new Set([...t, f])));

  const focusFirst = (fields: FormField[]) => {
    const first = fields[0];
    if (first)
      requestAnimationFrame(() =>
        document.getElementById(FIELD_IDS[first])?.focus(),
      );
  };

  const submit = async () => {
    if (busy || locked) return;
    setSubmitted(true);
    const invalid = invalidFields(
      validateForm(form, { nowMs: Date.now(), timeZone, cap, players }),
    );
    if (invalid.length) {
      focusFirst(invalid);
      if (!edit)
        trackAdmin("admin_tournament_create_failed", {
          code: "validation_failed",
          fields: invalid,
        });
      return;
    }
    setBusy(true);
    setFailed(false);
    setBanner(null);
    try {
      if (props.mode === "create") {
        const body = createBodyOf(form, timeZone);
        const json = JSON.stringify(body);
        if (!idem.current || idem.current.body !== json)
          idem.current = { key: crypto.randomUUID(), body: json };
        const res = await adminFetch<TournamentCreated>(
          "/api/admin/tournaments",
          { method: "POST", body, idempotencyKey: idem.current.key },
        );
        setCreated(res.data);
        markTournamentsStale(qc);
      } else if (base) {
        const res = await adminFetch<AdminTournamentDetail>(
          `/api/admin/tournaments/${encodeURIComponent(base.slug)}`,
          {
            method: "PATCH",
            body: patch,
            ifMatch: base.version,
          },
        );
        const next = formStateOfDetail(res.data, timeZone);
        setBase(res.data);
        setInitial(next);
        setForm(next);
        setTouched(new Set());
        setSubmitted(false);
        markTournamentsStale(qc);
        notify.success(SAVED_TOAST);
      }
    } catch (err) {
      const fields = serverFieldErrors(fieldErrorsOf(err));
      const code = err instanceof ApiError ? err.code : "network";
      if (Object.keys(fields).length) {
        setServerErrors(fields);
        focusFirst(invalidFields(fields));
      } else if (
        err instanceof ApiError &&
        err.code === "precondition_failed"
      ) {
        setBanner("changed");
      } else if (
        err instanceof ApiError &&
        err.code === "conflict" &&
        (err.reason === "already_started" || err.reason === "already_ended")
      ) {
        setBanner("started");
      } else if (edit) {
        notify.error(SAVE_FAILED);
      } else {
        setFailed(true);
      }
      if (!edit)
        trackAdmin("admin_tournament_create_failed", {
          code: /^[a-z][a-z0-9_]{0,39}$/.test(code) ? code : "error",
          fields: invalidFields(fields),
        });
    } finally {
      setBusy(false);
    }
  };

  // "Reset Invite Link" (verify-1-cycle-2 security 3): ADM-8d `rotateInviteCode` alone, so the plan's only revocation
  // tool is in the console. The form's own edits stay as they are; the new version is what Save sends next.
  const resetLink = async () => {
    if (!base) return;
    setResetError(null);
    try {
      const res = await adminFetch<AdminTournamentDetail>(
        `/api/admin/tournaments/${encodeURIComponent(base.slug)}`,
        {
          method: "PATCH",
          body: { rotateInviteCode: true },
          ifMatch: base.version,
        },
      );
      setBase(res.data);
      markTournamentsStale(qc);
      notify.success(RESET_LINK_DONE);
    } catch (err) {
      if (err instanceof ApiError && err.code === "precondition_failed") {
        setResetOpen(false);
        setBanner("changed");
        return;
      }
      setResetError(RESET_LINK_FAILED);
      throw err;
    }
  };

  const note = statusNote(bad.length, locked);
  const cta = edit
    ? "Save Changes"
    : failed
      ? "Try Again"
      : "Create Tournament";
  const startIso = localToIso(form.start, timeZone);
  const startError = shown("startsAt");
  const createdPath = created ? tournamentPath(created.slug) : null;

  return (
    <>
      <FormHeader
        title={edit ? "Edit tournament" : "Create tournament"}
        actions={
          edit && base ? (
            <>
              <Button
                variant="secondary"
                onClick={() => void copyInviteLink(base.inviteUrl)}
              >
                Copy Invite Link
              </Button>
              <Button
                variant="secondary"
                data-testid="tournament-reset-link"
                onClick={() => {
                  setResetError(null);
                  setResetOpen(true);
                }}
              >
                Reset Invite Link
              </Button>
              <Button
                variant="danger-outline"
                onClick={() => setCancelOpen(true)}
              >
                Cancel Tournament
              </Button>
            </>
          ) : null
        }
      />
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(280px,340px)] grid-rows-[minmax(0,1fr)] gap-4 narrow:grid-cols-[minmax(0,1fr)_280px] admin-stack:grid-cols-1 admin-stack:grid-rows-none">
        <form
          noValidate
          aria-label={edit ? "Edit tournament" : "Create tournament"}
          data-testid="tournament-form"
          data-hydrated={hydrated ? "" : undefined}
          className="grid min-h-0 grid-rows-[minmax(0,1fr)_auto] self-start border border-cb-border bg-cb-surface max-h-full admin-stack:self-stretch"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <fieldset
            disabled={locked}
            className="m-0 min-h-0 min-w-0 overflow-y-auto border-0 p-0"
          >
            <div className="grid grid-cols-2 content-start gap-x-4 gap-y-3.5 px-5 py-4.5 vh700:gap-y-2.5 vh700:py-3.5 admin-stack:grid-cols-1">
              <Field
                label="Name"
                id={FIELD_IDS.name}
                error={shown("name")}
                className="col-span-2 admin-stack:col-span-1"
              >
                <Input
                  value={form.name}
                  maxLength={120}
                  autoComplete="off"
                  onChange={(e) => set("name", e.target.value)}
                  onBlur={() => blur("name")}
                />
              </Field>
              <Field
                label="Description"
                id={FIELD_IDS.description}
                error={shown("description")}
                hint={`${form.description.length} / ${DESCRIPTION_MAX}`}
                className="col-span-2 admin-stack:col-span-1"
              >
                <Textarea
                  rows={2}
                  value={form.description}
                  onChange={(e) => set("description", e.target.value)}
                  onBlur={() => blur("description")}
                />
              </Field>
              <div className="flex min-w-0 flex-col gap-1.5">
                <span
                  className="text-ui font-medium text-cb-text"
                  id="tc-clock-label"
                >
                  Clock
                </span>
                <Segmented<TournamentClockName>
                  aria-label="Clock"
                  fill
                  size="touch"
                  value={form.clock}
                  onValueChange={(v) => set("clock", v)}
                  items={CLOCK_OPTIONS.map((o) => ({
                    value: o.value,
                    label: o.label,
                  }))}
                  disabled={edit || locked}
                  data-testid="tc-clock"
                />
              </div>
              <div className="flex min-w-0 flex-col gap-1.5">
                <span className="text-ui font-medium text-cb-text">
                  Duration
                </span>
                <Segmented<`${TournamentDuration}`>
                  aria-label="Duration"
                  fill
                  size="touch"
                  value={`${form.durationMinutes}`}
                  onValueChange={(v) =>
                    set("durationMinutes", Number(v) as TournamentDuration)
                  }
                  items={DURATION_OPTIONS.map((o) => ({
                    value: o.value,
                    label: o.label,
                  }))}
                  disabled={edit || locked}
                  data-testid="tc-duration"
                />
              </div>
              <Field
                label="Start"
                id={FIELD_IDS.startsAt}
                error={startError}
                hint={
                  startIso
                    ? `${formatStartLong(startIso, timeZone)} · ${timeZone}`
                    : `Your time zone: ${timeZone}`
                }
              >
                <Input
                  type="datetime-local"
                  className="font-mono"
                  value={form.start}
                  onChange={(e) => set("start", e.target.value)}
                  onBlur={() => blur("startsAt")}
                />
              </Field>
              <Field
                label="Max players"
                id={FIELD_IDS.maxParticipants}
                error={shown("maxParticipants")}
                hint={players > 0 ? `${players} already in.` : undefined}
              >
                <Input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  className="font-mono"
                  value={form.maxPlayers}
                  onChange={(e) =>
                    set(
                      "maxPlayers",
                      e.target.value.replace(/[^\d]/g, "").slice(0, 4),
                    )
                  }
                  onBlur={() => blur("maxParticipants")}
                />
              </Field>
              <Field
                label={
                  <>
                    Positions{" "}
                    <span className="font-normal text-cb-text-secondary">
                      · played in order, one per round
                    </span>
                  </>
                }
                id={FIELD_IDS.positionRefs}
                error={shown("positionRefs")}
                className="col-span-2 admin-stack:col-span-1"
              >
                <PositionPicker
                  id={FIELD_IDS.positionRefs}
                  value={form.positions}
                  onChange={(next) => {
                    set("positions", next);
                    blur("positionRefs");
                  }}
                  disabled={locked}
                />
              </Field>
              <div className="col-span-2 flex min-w-0 flex-col gap-1.5 admin-stack:col-span-1">
                <span className="text-ui font-medium text-cb-text">
                  Who can join
                </span>
                <Segmented<TournamentVisibilityName>
                  aria-label="Who can join"
                  fill
                  size="touch"
                  className="max-w-[360px]"
                  value={form.visibility}
                  onValueChange={(v) => set("visibility", v)}
                  items={VISIBILITY_OPTIONS.map((o) => ({
                    value: o.value,
                    label: o.label,
                  }))}
                  disabled={locked}
                  data-testid="tc-visibility"
                />
              </div>
            </div>
          </fieldset>
          <div className="flex flex-wrap items-center justify-between gap-x-2.5 gap-y-2 border-t border-cb-border px-6 py-3.5 vh700:py-2.5">
            <span
              role="status"
              className="text-[0.875rem] text-cb-text-secondary"
              data-testid="tournament-form-note"
            >
              {edit && !dirty && bad.length === 0 ? "No changes yet." : note}
            </span>
            <div className="flex gap-2">
              <Button asChild variant="secondary">
                <Link href="/admin/tournaments">
                  {locked ? "All Tournaments" : "Cancel"}
                </Link>
              </Button>
              <Button
                type="submit"
                loading={busy}
                loadingLabel={edit ? "Saving…" : "Creating…"}
                disabled={locked || (edit && !dirty)}
              >
                {cta}
              </Button>
            </div>
          </div>
        </form>
        <TournamentPreviewCard
          form={form}
          createdPath={createdPath}
          failed={failed}
        >
          {banner ? (
            <Banner
              tone="warn"
              live="assertive"
              data-testid="tournament-edit-conflict"
              action={
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => router.refresh()}
                >
                  Reload
                </Button>
              }
            >
              {banner === "changed" ? CHANGED_ELSEWHERE : STARTED_BANNER}
            </Banner>
          ) : null}
        </TournamentPreviewCard>
      </div>
      {actions.stepUpDialog}
      {edit && base ? (
        <CancelTournamentDialog
          target={
            cancelOpen
              ? { slug: base.slug, name: base.name, players: base.players }
              : null
          }
          onOpenChange={setCancelOpen}
          onCancel={async (slug, reason) => {
            await actions.cancel(slug, reason);
            router.push("/admin/tournaments");
          }}
        />
      ) : null}
      {edit && base ? (
        <ConfirmDialog
          open={resetOpen}
          onOpenChange={setResetOpen}
          title={RESET_LINK_TITLE}
          description={RESET_LINK_BODY}
          confirmLabel="Reset Link"
          busyLabel="Resetting…"
          onConfirm={resetLink}
          error={resetError}
        />
      ) : null}
      {leaveGuard}
    </>
  );
}

/** The edit page after the start (plan §4.14): a read-only summary with End Now (live) and Cancel. */
export function TournamentSummary({
  detail,
  timeZone,
}: {
  detail: AdminTournamentDetail;
  timeZone: string;
}) {
  const router = useRouter();
  const [endOpen, setEndOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const actions = useTournamentActions(() => router.refresh());
  const live = detail.phase === "live";
  // After End Now the summary is read again while the finalize lands (the row reads LIVE until then).
  const endedHere = actions.ended.has(detail.slug);
  useEffect(() => {
    if (!endedHere || !live) return;
    const ids = END_REFETCH_MS.map((ms) =>
      setTimeout(() => router.refresh(), ms),
    );
    return () => ids.forEach(clearTimeout);
  }, [endedHere, live, router]);
  const openHref =
    detail.phase === "completed"
      ? tournamentResultsPath(detail.slug)
      : tournamentPath(detail.slug);
  const rows: [string, React.ReactNode][] = [
    ["Status", <PhasePill key="p" phase={detail.phase} />],
    ["Start", formatStartLong(detail.startsAt, timeZone)],
    [
      "Clock",
      `${clockLabelOf(detail.clock)} · ${detail.durationMinutes}-minute arena`,
    ],
    [
      "Players",
      detail.maxParticipants === null
        ? String(detail.players)
        : `${detail.players} / ${detail.maxParticipants}`,
    ],
    [
      "Who can join",
      detail.visibility === "invite" ? "Invite link only" : "Everyone",
    ],
  ];
  if (detail.endsAt)
    rows.push([
      live ? "Ends" : "Ended",
      formatStartLong(detail.endsAt, timeZone),
    ]);
  if (detail.cancelledReason) rows.push(["Reason", detail.cancelledReason]);
  return (
    <>
      <FormHeader title={detail.name} />
      <section
        aria-label="Tournament summary"
        data-testid="tournament-summary"
        className="flex min-h-0 max-w-[720px] flex-col gap-4 self-start overflow-y-auto border border-cb-border bg-cb-surface p-5"
      >
        <Banner tone="info" layout="bar">
          {live
            ? "The arena is live, so it can't be edited."
            : "This tournament is over, so it can't be edited."}
        </Banner>
        <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-2.5">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-ui text-cb-text-secondary">{k}</dt>
              <dd className="m-0 min-w-0 break-words">{v}</dd>
            </div>
          ))}
        </dl>
        <div className="flex flex-col gap-1.5">
          <p className="m-0 text-ui font-medium">Positions, in play order</p>
          <ol className="m-0 flex flex-col gap-1 pl-5">
            {[...detail.positions]
              .sort((a, b) => a.order - b.order)
              .map((p) => (
                <li key={`${p.order}`}>{p.label}</li>
              ))}
          </ol>
        </div>
        <div className="flex flex-wrap gap-2.5">
          <Button asChild variant="secondary">
            <Link href={openHref}>Open</Link>
          </Button>
          {live ? (
            <>
              {actions.ended.has(detail.slug) ? null : (
                <Button variant="secondary" onClick={() => setEndOpen(true)}>
                  End Now
                </Button>
              )}
              <Button
                variant="danger-outline"
                onClick={() => setCancelOpen(true)}
              >
                Cancel Tournament
              </Button>
            </>
          ) : null}
        </div>
      </section>
      <EndTournamentDialog
        slug={endOpen ? detail.slug : null}
        onOpenChange={setEndOpen}
        onEnd={actions.end}
      />
      {actions.stepUpDialog}
      <CancelTournamentDialog
        target={
          cancelOpen
            ? { slug: detail.slug, name: detail.name, players: detail.players }
            : null
        }
        onOpenChange={setCancelOpen}
        onCancel={actions.cancel}
      />
    </>
  );
}
