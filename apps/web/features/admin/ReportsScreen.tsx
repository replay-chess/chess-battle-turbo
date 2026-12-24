"use client";
// `/admin/reports?status=open` (phase-12 plan §4.15, §5.7; no board): Tabs Open · Actioned · Dismissed over ADM-12, the
// table on the left and the report on the right with its full note and the actions [Dismiss] and [Mark Actioned]
// (ADM-13: the row moves tab), and for a player target [Suspend User] / [Unsuspend] (ADM-14, Clerk reverification;
// the server refuses the viewer with "You can't suspend yourself." and the last admin). Empty: "No open reports" +
// "Reports from players appear here."
import Link from "next/link";
import { useRef, useState } from "react";
import {
  checkUsernameFormat,
  normaliseUsernameInput,
} from "@repo/contracts/http/profile.rules";
import {
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import type {
  ClearProfileData,
  RenameUserData,
  ReportRow,
  SuspendUserData,
  TakeDownShareData,
} from "@repo/contracts/http/admin";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Field, Input } from "@/components/ui/field";
import { ResponsiveDialog } from "@/components/ui/responsive-dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { notify } from "@/components/ui/toast";
import { qk } from "@/lib/api/keys";
import {
  isReverificationRequired,
  REVERIFICATION_HINT,
} from "@/features/account/model";
import { useStepUp } from "@/components/auth/StepUp";
import { stepUpOutcomeCopy } from "@/components/auth/step-up-flow";
import { ApiError, adminFetch } from "./admin-api";
import { AdminPageHeader } from "./components/AdminNav";
import { ConfirmDialog } from "./components/ConfirmDialog";
import {
  REASON_LABEL,
  ReportsTable,
  TARGET_LABEL,
  sharedPositionCode,
  targetHref,
} from "./components/ReportsTable";

type Status = ReportRow["status"];
type Page = { items: ReportRow[]; nextCursor: string | null };

const EMPTY: Record<Status, { title: string; body: string }> = {
  open: { title: "No open reports", body: "Reports from players appear here." },
  actioned: {
    title: "No actioned reports",
    body: "Reports you mark as actioned appear here.",
  },
  dismissed: {
    title: "No dismissed reports",
    body: "Reports you dismiss appear here.",
  },
};

export function ReportsScreen({
  initialStatus,
  initialPage,
  viewerRef,
}: {
  initialStatus: Status;
  initialPage: Page;
  viewerRef: string;
}) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<Status>(initialStatus);
  const [selectedRef, setSelectedRef] = useState<string | null>(
    initialPage.items[0]?.ref ?? null,
  );
  const [busy, setBusy] = useState<"dismiss" | "actioned" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [suspendOpen, setSuspendOpen] = useState(false);
  const [suspendError, setSuspendError] = useState<string | null>(null);
  const [suspended, setSuspended] = useState<Record<string, boolean>>({});
  const [nowMs] = useState(() => Date.now());

  const list = useInfiniteQuery({
    queryKey: qk.admin.list("reports", { status }),
    queryFn: async ({ pageParam, signal }): Promise<Page> => {
      const res = await adminFetch<ReportRow[]>("/api/admin/reports", {
        query: { status, cursor: pageParam ?? undefined },
        signal,
      });
      return { items: res.data, nextCursor: res.meta?.nextCursor ?? null };
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    initialData:
      status === initialStatus
        ? { pages: [initialPage], pageParams: [null] }
        : undefined,
    staleTime: 0,
  });
  const rows = list.data?.pages.flatMap((p) => p.items) ?? [];
  const selected = rows.find((r) => r.ref === selectedRef) ?? null;

  const switchTab = (next: string) => {
    const s = next as Status;
    setStatus(s);
    setSelectedRef(null);
    setError(null);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("status", s);
      window.history.replaceState(window.history.state, "", url.toString());
    } catch {
      // In memory only.
    }
  };

  const resolve = async (action: "dismiss" | "actioned") => {
    if (!selected) return;
    setBusy(action);
    setError(null);
    try {
      await adminFetch<ReportRow>(
        `/api/admin/reports/${encodeURIComponent(selected.ref)}/resolve`,
        { method: "POST", body: { action } },
      );
      // The row leaves this tab; the other tab refetches when opened.
      qc.setQueryData<InfiniteData<Page>>(
        qk.admin.list("reports", { status }),
        (data) =>
          data
            ? {
                ...data,
                pages: data.pages.map((p) => ({
                  ...p,
                  items: p.items.filter((r) => r.ref !== selected.ref),
                })),
              }
            : data,
      );
      void qc.invalidateQueries({
        queryKey: ["admin", "reports"],
        refetchType: "none",
      });
      void qc.invalidateQueries({ queryKey: qk.admin.metrics() });
      setSelectedRef(null);
      notify.success(
        action === "dismiss" ? "Report dismissed" : "Report marked as actioned",
      );
    } catch (err) {
      if (err instanceof ApiError && err.reason === "already_resolved") {
        setError("This report was already resolved.");
        void list.refetch();
      } else setError("Failed to update the report. Try again.");
    } finally {
      setBusy(null);
    }
  };

  // fix-r17 F1: our "confirm it's you" dialog (rendered below), not Clerk's modal.
  const [suspend, stepUpDialog] = useStepUp(
    async (input: { ref: string; suspended: boolean }) => {
      try {
        return await adminFetch<SuspendUserData>(
          `/api/admin/users/${encodeURIComponent(input.ref)}/suspend`,
          {
            method: "POST",
            body: {
              suspended: input.suspended,
              reason: selected ? `report:${REASON_LABEL[selected.reason]}` : "",
            },
          },
        );
      } catch (err) {
        if (isReverificationRequired(err)) return REVERIFICATION_HINT;
        throw err;
      }
    },
    { action: "change this member's access" },
  );

  const isSuspended = selected
    ? (suspended[selected.targetRef] ?? false)
    : false;
  const confirmSuspend = async () => {
    if (!selected) return;
    setSuspendError(null);
    try {
      const res = (await suspend({
        ref: selected.targetRef,
        suspended: !isSuspended,
      })) as { data: SuspendUserData } | undefined;
      const now = res?.data.suspended ?? !isSuspended;
      setSuspended((m) => ({ ...m, [selected.targetRef]: now }));
      notify.success(now ? "Member suspended" : "Member restored");
    } catch (err) {
      setSuspendError(
        stepUpOutcomeCopy(err) ??
          (err instanceof ApiError && err.reason === "self"
            ? "You can't suspend yourself."
            : err instanceof ApiError && err.reason === "last_admin"
              ? "You can't suspend the last admin."
              : "Failed to update the member. Try again."),
      );
      throw err;
    }
  };

  // ADM-15 Rename (plan §4.15, O12-9; verify-1 UI finding 13): offered on a player report for an inappropriate name.
  const [renameOpen, setRenameOpen] = useState(false);
  const renameInput = useRef<HTMLInputElement>(null);
  const renameButton = useRef<HTMLButtonElement>(null);
  const [renameValue, setRenameValue] = useState("");
  // Rename stays disabled until the name has the handle's shape; a typed name that cannot be one says why (verify-2 UI 5).
  const renameShapeError =
    renameValue.trim().length > 0
      ? checkUsernameFormat(normaliseUsernameInput(renameValue))
      : null;
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const canRename =
    selected?.targetType === "user" &&
    selected.reason === "inappropriate_name" &&
    selected.targetRef !== viewerRef;
  // Clear the name, bio and photo of a reported profile (docs/native 11 B13): offered on any player report.
  const [clearOpen, setClearOpen] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);
  const confirmClear = async () => {
    if (!selected) return;
    setClearError(null);
    try {
      const res = await adminFetch<ClearProfileData>(
        `/api/admin/users/${encodeURIComponent(selected.targetRef)}/clear-profile`,
        { method: "POST", body: { fields: ["displayName", "bio", "avatar"] } },
      );
      const cleared =
        (res as { data?: ClearProfileData } | undefined)?.data?.cleared ?? [];
      notify.success(
        cleared.length > 0 ? "Name, bio and photo cleared" : "Nothing to clear",
      );
    } catch (err) {
      setClearError("Failed to clear the profile. Try again.");
      throw err;
    }
  };
  // Take a reported shared position down (docs/native/BACKEND-COMPLIANCE.md C14).
  const shareCode = selected ? sharedPositionCode(selected) : null;
  const [takeDownOpen, setTakeDownOpen] = useState(false);
  const [takeDownError, setTakeDownError] = useState<string | null>(null);
  const confirmTakeDown = async () => {
    if (!shareCode) return;
    setTakeDownError(null);
    try {
      const res = await adminFetch<TakeDownShareData>(
        `/api/admin/shares/${encodeURIComponent(shareCode)}/take-down`,
        { method: "POST" },
      );
      notify.success(
        res.data.takenDown
          ? "Shared position taken down"
          : "This position was already off",
      );
    } catch (err) {
      setTakeDownError("Failed to take the position down. Try again.");
      throw err;
    }
  };
  const submitRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    setRenameError(null);
    setRenaming(true);
    try {
      const res = await adminFetch<RenameUserData>(
        `/api/admin/users/${encodeURIComponent(selected.targetRef)}/rename`,
        {
          method: "POST",
          body: { username: renameValue },
        },
      );
      const username =
        (res as { data?: RenameUserData } | undefined)?.data?.username ??
        renameValue;
      qc.setQueryData<InfiniteData<Page>>(
        qk.admin.list("reports", { status }),
        (data) =>
          data
            ? {
                ...data,
                pages: data.pages.map((p) => ({
                  ...p,
                  items: p.items.map((r) =>
                    r.targetType === "user" &&
                    r.targetRef === selected.targetRef
                      ? { ...r, targetLabel: username }
                      : r,
                  ),
                })),
              }
            : data,
      );
      void qc.invalidateQueries({
        queryKey: ["admin", "reports"],
        refetchType: "none",
      });
      setRenameOpen(false);
      setRenameValue("");
      notify.success(`Username changed to ${username}`);
    } catch (err) {
      setRenameError(
        err instanceof ApiError && err.reason === "username_taken"
          ? "Another member has that username."
          : err instanceof ApiError && err.code === "validation_failed"
            ? "Use 3 to 20 letters, digits or underscores, not a reserved name."
            : "Failed to rename the member. Try again.",
      );
    } finally {
      setRenaming(false);
    }
  };

  const href = selected ? targetHref(selected) : null;
  const self =
    selected?.targetType === "user" && selected.targetRef === viewerRef;
  return (
    <>
      <AdminPageHeader title="Reports" />
      {/* The table and the report panel are the selected tab's panel (each trigger's aria-controls names a real tabpanel). */}
      <Tabs
        value={status}
        onValueChange={switchTab}
        className="min-h-0 flex-1 gap-5 vh700:gap-3"
      >
        <TabsList fit="auto" aria-label="Report status" className="shrink-0">
          <TabsTrigger value="open">Open</TabsTrigger>
          <TabsTrigger value="actioned">Actioned</TabsTrigger>
          <TabsTrigger value="dismissed">Dismissed</TabsTrigger>
        </TabsList>
        <TabsContent
          value={status}
          className="grid flex-1 grid-cols-[minmax(0,1fr)_minmax(320px,380px)] grid-rows-[minmax(0,1fr)] gap-4 narrow:grid-cols-[minmax(0,1fr)_300px] admin-stack:grid-cols-1 admin-stack:grid-rows-none"
        >
          <section
            aria-label="Reports"
            className="min-h-0 overflow-y-auto border border-cb-border bg-cb-surface"
          >
            {list.isError ? (
              <div className="p-4">
                <Banner
                  tone="bad"
                  layout="note"
                  action={
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void list.refetch()}
                    >
                      Try Again
                    </Button>
                  }
                >
                  The reports did not load.
                </Banner>
              </div>
            ) : (
              <ReportsTable
                rows={rows}
                selectedRef={selectedRef}
                onSelect={setSelectedRef}
                loading={list.isPending}
                nowMs={nowMs}
                empty={
                  <EmptyState
                    size="card"
                    title={EMPTY[status].title}
                    body={EMPTY[status].body}
                  />
                }
                onEndReached={
                  list.hasNextPage && !list.isFetchingNextPage
                    ? () => void list.fetchNextPage()
                    : undefined
                }
              />
            )}
          </section>
          <section
            aria-label="Report"
            data-testid="report-panel"
            className="flex min-h-0 flex-col gap-3.5 overflow-y-auto border border-cb-border bg-cb-surface p-[18px]"
          >
            {selected ? (
              <>
                <h2 className="m-0 text-overline">
                  {TARGET_LABEL[selected.targetType]} report
                </h2>
                <p className="m-0 font-medium">
                  {href ? (
                    <Link
                      href={href}
                      className="inline-flex min-h-11 items-center"
                    >
                      {selected.targetLabel}
                    </Link>
                  ) : (
                    selected.targetLabel
                  )}
                </p>
                <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-ui">
                  <dt className="text-cb-text-secondary">Reason</dt>
                  <dd className="m-0">{REASON_LABEL[selected.reason]}</dd>
                  <dt className="text-cb-text-secondary">Reporter</dt>
                  <dd className="m-0">
                    {selected.reporter?.username ??
                      selected.reporter?.displayName ??
                      "Deleted player"}
                  </dd>
                  <dt className="text-cb-text-secondary">Status</dt>
                  <dd className="m-0 capitalize">{selected.status}</dd>
                </dl>
                <p
                  className="m-0 whitespace-pre-wrap"
                  data-testid="report-note"
                >
                  {selected.note ?? "No note."}
                </p>
                {error ? (
                  <p role="alert" className="m-0 text-ui text-cb-bad">
                    {error}
                  </p>
                ) : null}
                <div className="mt-auto flex flex-wrap justify-end gap-2">
                  {canRename ? (
                    <Button
                      ref={renameButton}
                      variant="secondary"
                      onClick={() => setRenameOpen(true)}
                      data-testid="report-rename"
                    >
                      Rename
                    </Button>
                  ) : null}
                  {selected.targetType === "user" &&
                  selected.targetRef !== viewerRef ? (
                    <Button
                      variant="secondary"
                      onClick={() => setClearOpen(true)}
                      data-testid="report-clear-profile"
                    >
                      Clear Profile
                    </Button>
                  ) : null}
                  {shareCode ? (
                    <Button
                      variant="danger-outline"
                      onClick={() => setTakeDownOpen(true)}
                      data-testid="report-take-down"
                    >
                      Take Down
                    </Button>
                  ) : null}
                  {selected.targetType === "user" ? (
                    <Button
                      variant={isSuspended ? "secondary" : "danger-outline"}
                      disabled={self}
                      onClick={() => setSuspendOpen(true)}
                    >
                      {isSuspended ? "Unsuspend" : "Suspend User"}
                    </Button>
                  ) : null}
                  {selected.status === "open" ? (
                    <>
                      <Button
                        variant="secondary"
                        loading={busy === "dismiss"}
                        loadingLabel="Dismissing…"
                        disabled={busy !== null}
                        onClick={() => void resolve("dismiss")}
                      >
                        Dismiss
                      </Button>
                      <Button
                        loading={busy === "actioned"}
                        loadingLabel="Saving…"
                        disabled={busy !== null}
                        onClick={() => void resolve("actioned")}
                      >
                        Mark Actioned
                      </Button>
                    </>
                  ) : null}
                </div>
                {self ? (
                  <p className="m-0 text-ui text-cb-text-secondary">
                    You can&apos;t suspend yourself.
                  </p>
                ) : null}
              </>
            ) : (
              <p className="m-auto text-cb-text-secondary">
                Select a report to see it.
              </p>
            )}
          </section>
        </TabsContent>
      </Tabs>
      <ResponsiveDialog
        open={renameOpen}
        onOpenChange={(open) => {
          setRenameOpen(open);
          if (!open) setRenameError(null);
        }}
        title="Rename this member"
        size="sm"
        data-testid="report-rename-dialog"
        // Focus starts in the field and returns to Rename on close (verify-2 UI finding 5).
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          renameInput.current?.focus();
        }}
        onCloseAutoFocus={(e) => {
          const back = renameButton.current;
          if (!back || !back.isConnected) return;
          e.preventDefault();
          back.focus();
        }}
      >
        <form
          onSubmit={(e) => void submitRename(e)}
          className="flex flex-col gap-3.5"
          noValidate
        >
          <Field
            label="New username"
            hint="3 to 20 letters, digits or underscores. Their old name is kept in their history."
            error={renameError ?? renameShapeError ?? undefined}
          >
            <Input
              ref={renameInput}
              value={renameValue}
              onChange={(e) => {
                setRenameValue(e.target.value);
                if (renameError) setRenameError(null);
              }}
              autoComplete="off"
              spellCheck={false}
              invalid={!!renameError || !!renameShapeError}
              data-testid="report-rename-input"
            />
          </Field>
          <Button
            type="submit"
            block
            loading={renaming}
            loadingLabel="Renaming…"
            disabled={
              renameValue.trim().length === 0 || renameShapeError !== null
            }
          >
            Rename
          </Button>
        </form>
      </ResponsiveDialog>
      <ConfirmDialog
        open={clearOpen}
        onOpenChange={(open) => {
          setClearOpen(open);
          if (!open) setClearError(null);
        }}
        title="Clear this member's profile?"
        description="Their display name becomes their username, and their bio and photo are removed. They can set them again."
        confirmLabel="Clear Profile"
        busyLabel="Clearing…"
        tone="danger"
        onConfirm={confirmClear}
        error={clearError}
      />
      <ConfirmDialog
        open={takeDownOpen}
        onOpenChange={(open) => {
          setTakeDownOpen(open);
          if (!open) setTakeDownError(null);
        }}
        title="Take this shared position down?"
        description="The link stops working for everybody. The member can't switch it on again, but can share the position under a new link."
        confirmLabel="Take Down"
        busyLabel="Taking down…"
        tone="danger"
        onConfirm={confirmTakeDown}
        error={takeDownError}
      />
      {stepUpDialog}
      <ConfirmDialog
        open={suspendOpen}
        onOpenChange={setSuspendOpen}
        title={isSuspended ? "Restore this member?" : "Suspend this member?"}
        description={
          isSuspended
            ? "They can sign in and play again."
            : "They are signed out everywhere and can't sign in until you restore them. Their games and data stay."
        }
        confirmLabel={isSuspended ? "Unsuspend" : "Suspend User"}
        busyLabel={isSuspended ? "Restoring…" : "Suspending…"}
        tone={isSuspended ? "primary" : "danger"}
        onConfirm={confirmSuspend}
        error={suspendError}
      />
    </>
  );
}
