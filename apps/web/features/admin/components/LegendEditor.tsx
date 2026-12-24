"use client";
// The legend edit panel (phase-12 plan §4.12; board V4AdminLegends `default | saving | error`): the portrait (72 px) with
// [Replace Portrait], Portrait source (URL, required unless the licence is "Own photo"), Licence (Public domain · CC BY ·
// CC BY-SA · Own photo · Used with permission; CF LIC-6), the living-player note (O12-16), Name, Era, Style, Bio
// (≤ 500 with a counter), [Save]. Create mode (New Legend) shows Name, Era, Style and Bio only (the portrait needs the
// legend's ref first).
//
// Save sends the changed fields (ADM-7 with `If-Match`, or ADM-6b). A portrait that finished uploading is saved at once
// when its licence (and source) are filled in, with the toast "Portrait replaced"; otherwise it waits for Save. 409
// `name_taken` → "Another legend already has this name." under Name; 412 → the reload banner; 5xx/network → "Failed to
// save legend. Your edits are still here."
import { useEffect, useState } from "react";
import { PORTRAIT_LICENCES, type AdminLegendRow, type LegendPatch, type PortraitLicence } from "@repo/contracts/http/admin";
import { Avatar } from "@/components/ui/avatar";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { notify } from "@/components/ui/toast";
import { ApiError, adminFetch } from "../admin-api";
import { PortraitUploader } from "./PortraitUploader";

export const LEGEND_SAVED_TOAST = "Legend saved";
export const PORTRAIT_TOAST = "Portrait replaced";
export const LEGEND_SAVE_FAILED = "Failed to save legend. Your edits are still here.";
export const LIVING_NOTE = "Living player: use a portrait you have permission to publish.";
export const BIO_MAX = 500;

export const LICENCE_OPTIONS: Record<PortraitLicence, string> = {
  public_domain: "Public domain",
  cc_by: "CC BY",
  cc_by_sa: "CC BY-SA",
  own: "Own photo",
  permission: "Used with permission",
};

type Form = { name: string; era: string; style: string; bio: string; source: string; licence: PortraitLicence | "" };

const formOf = (row: AdminLegendRow | null): Form => ({
  name: row?.name ?? "",
  era: row?.era ?? "",
  style: row?.style ?? "",
  bio: row?.bio ?? "",
  source: row?.portraitSource ?? "",
  licence: row?.portraitLicence ?? "",
});

const isUrl = (s: string) => {
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
};

/** Client checks with the server's copy (LegendCreate / LegendPatch). */
export function legendIssues(f: Form, portraitUrl: string | null, creating: boolean): Record<string, string> {
  const e: Record<string, string> = {};
  if (f.name.trim().length < 2) e.name = "Give the legend a name.";
  if (f.era.trim().length < 2) e.era = "Add the legend's era.";
  if (!f.bio.trim()) e.bio = "Write a short bio.";
  if (f.bio.length > BIO_MAX) e.bio = `Keep the bio under ${BIO_MAX} characters.`;
  if (!creating && portraitUrl) {
    if (!f.licence) e.portraitLicence = "Pick the portrait's licence.";
    else if (f.licence !== "own" && !f.source.trim()) e.portraitSource = "Add where the portrait came from.";
  }
  if (f.source.trim() && !isUrl(f.source.trim())) e.portraitSource = "Paste the full address, starting with https://.";
  return e;
}

export type LegendEditorProps = {
  /** null = create mode. */
  row: AdminLegendRow | null;
  onSaved: (row: AdminLegendRow, created: boolean) => void;
  onReload: () => void;
  onDirtyChange: (dirty: boolean) => void;
  demoState?: "saving" | "error";
  /** fix-r16 item 4: false → Replace Portrait is disabled with the reason. Default true. */
  uploadsAvailable?: boolean;
};

export function LegendEditor({ row, onSaved, onReload, onDirtyChange, demoState, uploadsAvailable = true }: LegendEditorProps) {
  const creating = row === null;
  const initial = formOf(row);
  const [form, setForm] = useState<Form>(initial);
  const [portrait, setPortrait] = useState<{ url: string; preview: string } | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [saving, setSaving] = useState(demoState === "saving");
  const [failed, setFailed] = useState(demoState === "error");
  const [conflict, setConflict] = useState(false);
  const [server, setServer] = useState<Record<string, string>>({});
  const [touched, setTouched] = useState(false);

  const portraitUrl = portrait?.url ?? row?.profilePhotoUrl ?? null;
  const issues = legendIssues(form, portraitUrl, creating);
  const changed = (Object.keys(form) as (keyof Form)[]).filter((k) => form[k] !== initial[k]);
  const dirty = changed.length > 0 || portrait !== null;
  const errors = { ...(touched ? issues : {}), ...server };

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    const field = k === "source" ? "portraitSource" : k === "licence" ? "portraitLicence" : k;
    setServer((s) => Object.fromEntries(Object.entries(s).filter(([name]) => name !== field)));
    setFailed(false);
  };

  const bodyOf = (only?: "portrait"): LegendPatch => {
    const b: LegendPatch = {};
    if (only !== "portrait") {
      if (form.name !== initial.name) b.name = form.name.trim();
      if (form.era !== initial.era) b.era = form.era.trim();
      if (form.style !== initial.style) b.style = form.style.trim();
      if (form.bio !== initial.bio) b.bio = form.bio.trim();
    }
    if (portrait) b.profilePhotoUrl = portrait.url;
    if (portrait || form.source !== initial.source || form.licence !== initial.licence) {
      b.portraitSource = form.source.trim() ? form.source.trim() : null;
      b.portraitLicence = form.licence || null;
    }
    return b;
  };

  const submit = async (only?: "portrait") => {
    if (demoState) return;
    setTouched(true);
    if (Object.keys(issues).length) return;
    setSaving(true);
    setFailed(false);
    try {
      const res = creating
        ? await adminFetch<AdminLegendRow>("/api/admin/legends", {
            method: "POST",
            body: { name: form.name.trim(), era: form.era.trim(), bio: form.bio.trim(), ...(form.style.trim() ? { style: form.style.trim() } : {}) },
          })
        : await adminFetch<AdminLegendRow>(`/api/admin/legends/${encodeURIComponent(row.ref)}`, { method: "PATCH", body: bodyOf(only), ifMatch: row.version });
      if (only === "portrait") notify.success(PORTRAIT_TOAST);
      else notify.success(portrait && !changed.some((k) => k !== "source" && k !== "licence") ? PORTRAIT_TOAST : LEGEND_SAVED_TOAST);
      onSaved(res.data, creating);
    } catch (err) {
      if (err instanceof ApiError && err.code === "precondition_failed") setConflict(true);
      else if (err instanceof ApiError && (err.code === "conflict" || err.code === "validation_failed") && err.fields) setServer(err.fields);
      else setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  const onUploaded = (url: string) => {
    const next = { url, preview: preview ?? url };
    setPortrait(next);
    // Saved at once when its licence (and source) are already filled in.
    const ok = form.licence && (form.licence === "own" || (form.source.trim() && isUrl(form.source.trim())));
    if (ok && !creating) {
      setPortrait(next);
      queueMicrotask(() => void submitPortrait(next.url));
    } else {
      setTouched(true);
    }
  };

  const submitPortrait = async (url: string) => {
    if (!row) return;
    setSaving(true);
    try {
      const res = await adminFetch<AdminLegendRow>(`/api/admin/legends/${encodeURIComponent(row.ref)}`, {
        method: "PATCH",
        body: { profilePhotoUrl: url, portraitSource: form.source.trim() || null, portraitLicence: form.licence || null },
        ifMatch: row.version,
      });
      notify.success(PORTRAIT_TOAST);
      onSaved(res.data, false);
    } catch (err) {
      if (err instanceof ApiError && err.code === "precondition_failed") setConflict(true);
      else if (err instanceof ApiError && err.fields) setServer(err.fields);
      else setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  const shown = preview ?? row?.profilePhotoUrl ?? null;
  const readOnly = saving;
  return (
    <section aria-label={creating ? "New legend" : "Edit legend"} data-testid="legend-editor" className="flex min-h-0 flex-col gap-3.5 overflow-y-auto border border-cb-border bg-cb-surface p-[18px]">
      <h2 className="m-0 text-overline">{creating ? "New legend" : "Edit legend"}</h2>
      {conflict ? (
        <Banner tone="warn" layout="note" action={<Button size="sm" variant="secondary" onClick={onReload}>Reload</Button>}>
          This legend changed elsewhere. Reload it to see the latest.
        </Banner>
      ) : null}
      {!creating ? (
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-3.5">
          <span className="flex items-center gap-3.5">
            {shown ? (
              // eslint-disable-next-line @next/next/no-img-element -- a 512 px JPEG portrait or a local object URL; no optimisation (CF F-VER-4)
              <img src={shown} alt={`${row.name} portrait`} width={72} height={72} data-testid="legend-portrait" className="size-[72px] rounded-full object-cover" />
            ) : (
              <Avatar name={row.name} size={72} />
            )}
          </span>
          <PortraitUploader
            legendRef={row.ref}
            disabled={readOnly}
            available={uploadsAvailable}
            onPreview={setPreview}
            onUploaded={onUploaded}
            onError={(message) => setServer((s) => ({ ...s, profilePhotoUrl: message }))}
          />
        </div>
      ) : null}
      {errors.profilePhotoUrl ? (
        <p role="alert" className="m-0 text-ui text-cb-bad" data-testid="portrait-error">
          {errors.profilePhotoUrl}
        </p>
      ) : null}
      {!creating ? (
        <>
          <Field label="Portrait source" error={errors.portraitSource} hint={form.licence === "own" ? "Optional for your own photo." : undefined}>
            <Input value={form.source} onChange={(e) => set("source", e.target.value)} type="url" inputMode="url" placeholder="https://" readOnly={readOnly} />
          </Field>
          <Field label="Licence" error={errors.portraitLicence} hint={row.living ? LIVING_NOTE : undefined}>
            <Select value={form.licence} onChange={(e) => set("licence", e.target.value as Form["licence"])} disabled={readOnly}>
              <option value="">Pick a licence</option>
              {PORTRAIT_LICENCES.map((l) => (
                <option key={l} value={l}>
                  {LICENCE_OPTIONS[l]}
                </option>
              ))}
            </Select>
          </Field>
        </>
      ) : null}
      <Field label="Name" error={errors.name}>
        <Input value={form.name} onChange={(e) => set("name", e.target.value)} maxLength={80} readOnly={readOnly} />
      </Field>
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2.5">
        <Field label="Era" error={errors.era}>
          <Input value={form.era} onChange={(e) => set("era", e.target.value)} maxLength={40} readOnly={readOnly} />
        </Field>
        <Field label="Style" error={errors.style}>
          <Input value={form.style} onChange={(e) => set("style", e.target.value)} maxLength={60} readOnly={readOnly} />
        </Field>
      </div>
      <Field label="Bio" hint={`${form.bio.length} / ${BIO_MAX}`} error={errors.bio}>
        <Textarea value={form.bio} onChange={(e) => set("bio", e.target.value)} rows={4} readOnly={readOnly} />
      </Field>
      {failed ? (
        <Banner tone="bad" layout="note" live="assertive">
          {LEGEND_SAVE_FAILED}
        </Banner>
      ) : null}
      <div className="flex justify-end">
        <Button onClick={() => void submit()} disabled={saving || (!creating && !dirty)} loading={saving} loadingLabel="Saving…" data-testid="legend-save">
          {creating ? "Create Legend" : "Save"}
        </Button>
      </div>
    </section>
  );
}
