"use client";
// The position edit panel (phase-12 plan §4.11; board V4AdminPositions `default | fen_invalid | saving | error`):
// status pill, a preview board that follows the FEN field, Title, FEN, Legend `select` with a White/Black toggle (sets
// `heroSide` and the matching legend link), Year, Status, Blurb (≤ 280 with a counter), [Delete] and [Save].
//
// Save sends only the changed fields (ADM-4a, `If-Match: "<version>"`), never optimistic. 412 → the banner "This position
// changed elsewhere. Reload it to see the latest." [Reload]; 409 `fen_taken` → the FEN error "This position already
// exists: {title}." with a link that selects that row; 422 → the FEN error; 5xx/network → `role=alert` "Failed to save
// chess position. Try again." (edits kept). ⌘/Ctrl+S saves; ⌘/Ctrl+Backspace asks to archive. An archived row is
// read-only. The parent keys this component by `ref:version`, so a saved or reloaded row resets the form.
import { useEffect, useState } from "react";
import type { AdminPositionRow, PositionPatch } from "@repo/contracts/http/admin";
import { MiniBoard } from "@/components/board/MiniBoard";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { Tag } from "@/components/ui/tag";
import { fenStructureIssue, type FenResult } from "@/lib/admin/fen";
import { ApiError, adminFetch } from "../admin-api";
import { FenField } from "./FenField";

export const SAVED_TOAST = "Chess position saved successfully";
export const SAVE_FAILED = "Failed to save chess position. Try again.";
export const CONFLICT_BANNER = "This position changed elsewhere. Reload it to see the latest.";
export const BLURB_MAX = 280;

export type LegendOption = { ref: string; name: string };

export type EditorState = {
  title: string;
  fen: string;
  legendRef: string;
  heroSide: "w" | "b";
  year: string;
  blurb: string;
  status: "draft" | "published";
};

export function editorStateOf(row: AdminPositionRow): EditorState {
  return {
    title: row.title ?? "",
    fen: row.fen,
    legendRef: row.legend?.ref ?? "",
    heroSide: row.legend?.side ?? row.sideToMove,
    year: row.year === null ? "" : String(row.year),
    blurb: row.blurb ?? "",
    status: row.status === "published" ? "published" : "draft",
  };
}

/** The PATCH body: only what changed (empty object = nothing to save). */
export function patchOf(before: EditorState, after: EditorState): PositionPatch {
  const p: PositionPatch = {};
  if (after.title.trim() !== before.title.trim()) p.title = after.title.trim();
  if (after.fen.trim() !== before.fen.trim()) p.fen = after.fen.trim();
  if (after.blurb !== before.blurb) p.blurb = after.blurb.trim() ? after.blurb.trim() : null;
  if (after.year !== before.year) p.year = after.year.trim() ? Number(after.year) : null;
  if (after.legendRef !== before.legendRef || (after.legendRef && after.heroSide !== before.heroSide)) {
    p.legendRef = after.legendRef || null;
    p.heroSide = after.heroSide;
  }
  if (after.status !== before.status) p.status = after.status;
  return p;
}

const STATUS_PILL: Record<AdminPositionRow["status"], { label: string; tone: "good" | "warn" | "neutral" }> = {
  published: { label: "Published", tone: "good" },
  draft: { label: "Draft", tone: "warn" },
  archived: { label: "Archived", tone: "neutral" },
};

export type PositionEditorProps = {
  row: AdminPositionRow;
  legends: readonly LegendOption[];
  onSaved: (row: AdminPositionRow) => void;
  onSelectRef: (ref: string) => void;
  onReload: () => void;
  onArchive: () => void;
  onDirtyChange: (dirty: boolean) => void;
  /** Demo route: a fixed state, no requests. */
  demoState?: "saving" | "error" | "conflict";
};

export function PositionEditor({ row, legends, onSaved, onSelectRef, onReload, onArchive, onDirtyChange, demoState }: PositionEditorProps) {
  const initial = editorStateOf(row);
  const [form, setForm] = useState<EditorState>(initial);
  const [verdict, setVerdict] = useState<FenResult | null>(null);
  const [saving, setSaving] = useState(demoState === "saving");
  const [failed, setFailed] = useState(demoState === "error");
  const [conflict, setConflict] = useState(demoState === "conflict");
  const [serverFen, setServerFen] = useState<React.ReactNode>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const patch = patchOf(initial, form);
  const dirty = Object.keys(patch).length > 0;
  const archived = row.status === "archived";
  const fenOk = verdict?.ok === true && verdict.fen === form.fen.trim().split(/\s+/).join(" ");
  const yearOk = form.year.trim() === "" || (/^\d{4}$/.test(form.year.trim()) && Number(form.year) >= 1500 && Number(form.year) <= 2100);
  const canSave = !archived && dirty && fenOk && yearOk && form.blurb.length <= BLURB_MAX && !saving;

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  const set = <K extends keyof EditorState>(key: K, value: EditorState[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    if (key === "fen") {
      setVerdict(null);
      setServerFen(null);
    }
    setFailed(false);
  };

  const save = async () => {
    if (!canSave || demoState) return;
    setSaving(true);
    setFailed(false);
    setFieldErrors({});
    try {
      const res = await adminFetch<AdminPositionRow>(`/api/admin/positions/${encodeURIComponent(row.ref)}`, {
        method: "PATCH",
        body: patch,
        ifMatch: row.version,
      });
      onSaved(res.data);
    } catch (err) {
      if (err instanceof ApiError && err.code === "precondition_failed") setConflict(true);
      else if (err instanceof ApiError && err.code === "conflict" && err.reason === "fen_taken") {
        const ref = typeof err.details?.ref === "string" ? err.details.ref : null;
        const title = typeof err.details?.title === "string" ? err.details.title : "another position";
        setServerFen(
          <>
            This position already exists:{" "}
            {ref ? (
              <button type="button" className="underline underline-offset-2" onClick={() => onSelectRef(ref)}>
                {title}
              </button>
            ) : (
              title
            )}
            .
          </>,
        );
      } else if (err instanceof ApiError && err.code === "illegal_position") setServerFen(err.message);
      else if (err instanceof ApiError && err.code === "validation_failed" && err.fields) setFieldErrors(err.fields);
      else setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  // ⌘/Ctrl+S saves, ⌘/Ctrl+Backspace asks to archive (anywhere on the page).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key === "s" || e.key === "S") {
        e.preventDefault();
        void save();
      } else if (e.key === "Backspace" && !archived) {
        e.preventDefault();
        onArchive();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const pill = STATUS_PILL[row.status];
  const previewFen = fenStructureIssue(form.fen) ? row.fen : form.fen;
  const readOnly = archived || saving;
  return (
    <section aria-label="Edit position" data-testid="position-editor" className="flex min-h-0 flex-col gap-3.5 overflow-y-auto border border-cb-border bg-cb-surface p-[18px]">
      <div className="flex items-center justify-between">
        <h2 className="m-0 text-overline">Edit position</h2>
        <Tag tone={pill.tone} size="md" data-testid="position-status">
          {pill.label}
        </Tag>
      </div>
      {conflict ? (
        <Banner
          tone="warn"
          layout="note"
          action={
            <Button size="sm" variant="secondary" onClick={() => (demoState ? undefined : onReload())}>
              Reload
            </Button>
          }
        >
          {CONFLICT_BANNER}
        </Banner>
      ) : null}
      <div className="flex items-start gap-3.5">
        <MiniBoard fen={previewFen} size={132} orientation={form.heroSide} label="Preview" testId="position-preview" />
        <Field label="Title" className="flex-1" error={fieldErrors.title}>
          <Input value={form.title} onChange={(e) => set("title", e.target.value)} maxLength={80} readOnly={readOnly} />
        </Field>
      </div>
      <FenField value={form.fen} onChange={(v) => set("fen", v)} onVerdict={setVerdict} serverError={serverFen} readOnly={readOnly} demo={Boolean(demoState)} />
      <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-2.5">
        <Field label="Legend" error={fieldErrors.legendRef}>
          <Select value={form.legendRef} onChange={(e) => set("legendRef", e.target.value)} disabled={readOnly}>
            <option value="">No legend</option>
            {legends.map((l) => (
              <option key={l.ref} value={l.ref}>
                {l.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Year" error={yearOk ? fieldErrors.year : "Use a year like 1956."}>
          <Input value={form.year} onChange={(e) => set("year", e.target.value.replace(/[^\d]/g, "").slice(0, 4))} inputMode="numeric" className="font-mono" readOnly={readOnly} />
        </Field>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2.5">
        <div className="flex min-w-0 flex-col gap-1.5" role="group" aria-labelledby="hero-side-label">
          <span id="hero-side-label" className="text-ui font-medium">
            Legend plays
          </span>
          <div className="flex">
            {(["w", "b"] as const).map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={form.heroSide === s}
                disabled={readOnly || !form.legendRef}
                onClick={() => set("heroSide", s)}
                className="min-h-11 flex-1 border border-cb-border-input px-3 text-ui first:border-r-0 disabled:opacity-50 aria-pressed:bg-cb-accent aria-pressed:text-cb-accent-fg"
              >
                {s === "w" ? "White" : "Black"}
              </button>
            ))}
          </div>
        </div>
        <Field label="Status">
          <Select value={form.status} onChange={(e) => set("status", e.target.value as EditorState["status"])} disabled={readOnly}>
            <option value="draft">Draft</option>
            <option value="published">Published</option>
          </Select>
        </Field>
      </div>
      <Field label="Blurb" hint={`${form.blurb.length} / ${BLURB_MAX}`} error={form.blurb.length > BLURB_MAX ? `Keep the blurb under ${BLURB_MAX} characters.` : fieldErrors.blurb}>
        <Textarea value={form.blurb} onChange={(e) => set("blurb", e.target.value)} rows={3} readOnly={readOnly} />
      </Field>
      {archived ? <p className="m-0 text-ui text-cb-text-secondary">Archived. It is not in the public library.</p> : null}
      {failed ? (
        <Banner tone="bad" layout="note" live="assertive">
          {SAVE_FAILED}
        </Banner>
      ) : null}
      {/* Save and Delete stay in view while the panel scrolls (150 % zoom; verify-1 UI finding 12). */}
      <div className="sticky bottom-[-18px] -mx-[18px] mt-auto -mb-[18px] flex justify-end gap-2 border-t border-cb-border-subtle bg-cb-surface px-[18px] py-3">
        {!archived ? (
          <Button variant="text" className="text-cb-bad" onClick={onArchive} disabled={saving}>
            Delete
          </Button>
        ) : null}
        <Button onClick={() => void save()} disabled={!canSave} loading={saving} loadingLabel="Saving…" data-testid="position-save">
          Save
        </Button>
      </div>
    </section>
  );
}
