"use client";

// `/profile/edit` (phase-10 plan §4.4; DR/V4ProfileEdit `default | dirty | invalid | uploading | upload_error | saving |
// saved | error`): the form column (≤ 560 px, its own scroller) and the "How others see you" preview aside; a footer that
// never scrolls away with the status note (`role=status`) and [Cancel] [Save]. Rules from CT/http/profile.rules.ts (no
// zod). Avatar: resize in the browser → presigned PUT with progress → `{kind:"upload", key}` in the draft. Save is not
// optimistic ("Saving…"); on success the edit cache, `qk.me()` and the public body are refreshed and the server emits
// `profile:updated` to the member's other tabs. ⌘/Ctrl+S saves; Esc goes back to the profile (confirm when dirty);
// `beforeunload` asks when dirty.
import "@/features/profile/profile.css";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { MyProfile } from "@repo/contracts/http/profile";
import { BIO_MAX, DISPLAY_NAME_MAX, MSG } from "@repo/contracts/http/profile.rules";
import { Avatar } from "@/components/ui/avatar";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { ProgressBar } from "@/components/ui/progress";
import { ResponsiveDialog } from "@/components/ui/responsive-dialog";
import { Segmented } from "@/components/ui/segmented";
import { notify } from "@/components/ui/toast";
import { api } from "@/lib/api/client";
import { isApiError } from "@/lib/api/errors";
import { qk } from "@/lib/api/keys";
import { useProfileEvents } from "@/lib/realtime/handlers/profile";
import { trackProfile } from "@/features/profile/telemetry";
import { AvatarError, checkPicked, resizeAvatar, uploadAvatar } from "./avatar";
import { changedFieldNames, countryOptions, draftOf, errorsOf, FOOTER, patchOf, stateOf, type EditDraft } from "./form";
import { publicHost } from "@/lib/public-origin";

export type ProfileEditScreenProps = {
  initial: MyProfile;
  /** `?claim=1`: no username yet. */
  claim: boolean;
  /** Demo routes: a fixed state, no requests. */
  demoState?: string;
  /**
   * The country list (code, name) as the SERVER named it (regression: profile-edit-country-hydration): Node's ICU and the
   * browser's name some regions differently ("Falkland Islands" vs "Falkland Islands (Islas Malvinas)"), so a list built
   * on both sides failed hydration. Absent: built here (client-only callers).
   */
  countries?: [string, string][];
};

export function ProfileEditScreen({ initial, claim, demoState, countries }: ProfileEditScreenProps) {
  const router = useRouter();
  const qc = useQueryClient();
  const profile = useQuery({
    queryKey: qk.profile.mine(),
    queryFn: async () => (await api("/api/me/profile")).data as MyProfile,
    initialData: initial,
    staleTime: Number.POSITIVE_INFINITY,
    enabled: !demoState,
  });
  const base = profile.data ?? initial;
  const [draft, setDraft] = useState<EditDraft>(() => draftOf(base));
  const [uploading, setUploading] = useState<number | null>(demoState === "uploading" ? 42 : null);
  const [uploadError, setUploadError] = useState<string | null>(demoState === "upload_error" ? "That file is 4.2 MB. Use a PNG or JPG under 2 MB." : null);
  const [saving, setSaving] = useState(demoState === "saving");
  const [saved, setSaved] = useState(demoState === "saved");
  const [failed, setFailed] = useState(demoState === "error");
  useProfileEvents(base.username, !demoState);
  // §10.1 `profile_edit_opened` (no field changed yet); the demo route sends nothing (trackProfile skips /dev).
  useEffect(() => {
    trackProfile("profile_edit_opened", { fields: [] });
  }, []);

  const errors = errorsOf(draft, demoState === "invalid" ? undefined : base);
  const patch = patchOf(base, draft);
  const dirty = patch !== null || demoState === "dirty";
  const state = stateOf({ dirty, errors, uploading: uploading !== null, uploadError: uploadError !== null, saving, saved, failed });
  const canSave = dirty && state !== "invalid" && state !== "uploading" && state !== "saving";

  const edit = (next: Partial<EditDraft>) => {
    setDraft((d) => ({ ...d, ...next }));
    setSaved(false);
    setFailed(false);
  };

  const save = async () => {
    if (!canSave || !patch || demoState) return;
    setSaving(true);
    setFailed(false);
    try {
      const out = (await api("/api/me/profile", { method: "PATCH", body: patch })).data as MyProfile;
      qc.setQueryData(qk.profile.mine(), out);
      void qc.invalidateQueries({ queryKey: qk.me() });
      if (out.username) void qc.invalidateQueries({ queryKey: qk.players.public(out.username) });
      setDraft(draftOf(out));
      setSaved(true);
      notify.success("Profile saved", out.username ? { action: { label: "View profile", onClick: () => router.push(`/@${out.username}`) } } : undefined);
      trackProfile("profile_edit_saved", { fields: changedFieldNames(patch) });
      if (patch.visibility && patch.visibility !== base.visibility) trackProfile("profile_visibility_changed", { to: patch.visibility, from: "edit" });
    } catch (err) {
      trackProfile("profile_edit_failed", { code: isApiError(err) && /^[a-z][a-z0-9_]{0,39}$/.test(err.code) ? err.code : "network" });
      if (isApiError(err) && err.status === 400) {
        setFailed(false);
        notify.error(err.message || "Fix the highlighted fields to save.");
      } else {
        setFailed(true);
      }
    } finally {
      setSaving(false);
    }
  };

  // ⌘/Ctrl+S saves; Esc goes back (confirm when dirty); beforeunload asks when dirty.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void save();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  useEffect(() => {
    if (!dirty || demoState) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [dirty, demoState]);

  const fileRef = useRef<HTMLInputElement | null>(null);
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setUploadError(null);
    const problem = checkPicked(file);
    if (problem) {
      trackProfile("avatar_upload_failed", { reason: problem.reason });
      setUploadError(problem.message);
      return;
    }
    trackProfile("avatar_upload_started", {});
    setUploading(0);
    try {
      const blob = await resizeAvatar(file);
      const { key, publicUrl } = await uploadAvatar(blob, setUploading);
      edit({ avatar: { kind: "upload", key, previewUrl: publicUrl } });
    } catch (err) {
      trackProfile("avatar_upload_failed", { reason: err instanceof AvatarError ? err.reason : "network" });
      setUploadError(err instanceof AvatarError ? err.message : MSG.avatarNetwork);
    } finally {
      setUploading(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const shownName = draft.displayName.trim() || base.displayName;
  const avatarSrc = draft.avatar.kind === "upload" ? draft.avatar.previewUrl : draft.avatar.kind === "initials" ? null : base.avatarUrl;
  const options = countries ?? countryOptions();
  const profileHref = base.username ? `/@${base.username}` : "/settings/account";
  // Esc / the back link with unsaved changes asks in the kit's dialog (verify-2 UI N10: it was a native confirm). The
  // tab-close / reload case stays the browser's own `beforeunload` prompt (the only one a page may show there).
  const [leaveAsk, setLeaveAsk] = useState(false);
  const back = () => {
    if (dirty) {
      setLeaveAsk(true);
      return;
    }
    router.push(profileHref);
  };

  return (
    <div className="pe-root" data-rc-lock="" data-testid="profile-edit" data-state={demoState ?? state}>
      <div className="pe-body" onKeyDown={(e) => (e.key === "Escape" ? back() : undefined)}>
        <form
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          aria-labelledby="pe-title"
        >
          <div>
            <p className="text-label text-cb-text-soft uppercase">Profile</p>
            <h1 id="pe-title" className="font-serif text-heading text-cb-text">
              Edit profile
            </h1>
          </div>
          {claim ? (
            <Banner tone="info" data-testid="profile-edit-claim">
              Pick your profile link first.{" "}
              <Link href="/settings/account" className="underline">
                Account settings
              </Link>
            </Banner>
          ) : null}
          {state === "error" ? (
            <Banner tone="bad" data-testid="profile-edit-error">
              Couldn&apos;t save your changes. Nothing was lost.{" "}
              <button type="button" className="underline" onClick={() => void save()}>
                Try again
              </button>
            </Banner>
          ) : null}

          <section className="flex flex-col gap-3" aria-label="Photo">
            <p className="text-label text-cb-text-soft uppercase">Photo</p>
            <div className="flex items-center gap-4">
              <Avatar name={shownName} src={avatarSrc} size={72} seed={base.username ?? shownName} />
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="secondary" onClick={() => fileRef.current?.click()} disabled={uploading !== null} data-testid="profile-edit-upload">
                  Upload photo
                </Button>
                <Button type="button" variant="text" onClick={() => edit({ avatar: { kind: "initials" } })} data-testid="profile-edit-initials">
                  Use initials
                </Button>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/heic,image/heif"
                  className="hidden"
                  tabIndex={-1}
                  aria-label="Choose a photo"
                  data-testid="profile-edit-file"
                  onChange={(e) => void pick(e.target.files?.[0])}
                />
              </div>
            </div>
            {uploading !== null ? (
              <ProgressBar value={uploading} max={100} label="Uploading photo" valueText={`UPLOADING ${uploading}%`} data-testid="profile-edit-progress" />
            ) : null}
            <p className={uploadError ? "text-ui text-cb-bad" : "text-ui text-cb-text-soft"} role={uploadError ? "alert" : undefined} data-testid="profile-edit-upload-note">
              {uploadError ?? MSG.avatarHint}
            </p>
          </section>

          <Field label="Display name" hint={`Shown on your profile and next to your clock. ${draft.displayName.trim().length} / ${DISPLAY_NAME_MAX}`} error={errors.displayName}>
            <Input value={draft.displayName} onChange={(e) => edit({ displayName: e.target.value })} maxLength={40} data-testid="profile-edit-name" />
          </Field>

          <div className="flex flex-col gap-1">
            <p className="text-ui font-medium text-cb-text">Username</p>
            <p className="text-body [overflow-wrap:anywhere] text-cb-text-soft" data-testid="profile-edit-username">
              {base.username ? `Your profile link: ${publicHost()}/@${base.username}` : "No profile link yet."} ·{" "}
              <Link href="/settings/account" className="inline-flex min-h-11 items-center underline">
                Change in Account settings
              </Link>
            </p>
          </div>

          <Field label="Bio" hint={`A line about how you play. No links. ${draft.bio.trim().length} / ${BIO_MAX}`} error={errors.bio}>
            <Textarea value={draft.bio} onChange={(e) => edit({ bio: e.target.value })} rows={3} maxLength={400} data-testid="profile-edit-bio" />
          </Field>

          <Field label="Country">
            <Select value={draft.countryCode ?? ""} onChange={(e) => edit({ countryCode: e.target.value || null })} data-testid="profile-edit-country">
              <option value="">Not shown</option>
              {options.map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </Select>
          </Field>

          <div className="flex flex-col gap-2">
            <p className="text-ui font-medium text-cb-text" id="pe-visibility">
              Who can see your games
            </p>
            <Segmented
              className="self-start"
              aria-label="Who can see your games"
              value={draft.visibility}
              onValueChange={(v) => edit({ visibility: v as EditDraft["visibility"] })}
              items={[
                { value: "public", label: "Everyone" },
                { value: "private", label: "Only me" },
              ]}
              data-testid="profile-edit-visibility"
            />
          </div>
        </form>

        <aside className="flex flex-col gap-4" aria-label="Preview">
          <Card className="flex flex-col items-start gap-3" data-testid="profile-edit-preview">
            <p className="text-label text-cb-text-soft uppercase">How others see you</p>
            <Avatar name={shownName} src={avatarSrc} size={56} seed={base.username ?? shownName} />
            <p className="font-serif text-xl text-cb-text">{shownName}</p>
            {base.headlineRating ? <p className="text-label text-cb-text-soft uppercase">{base.headlineRating}</p> : null}
            {draft.bio.trim() ? <p className="text-ui text-cb-text-soft">{draft.bio.trim()}</p> : null}
          </Card>
          {/* §4.4: the second card is labelled; the old "EP · 256×256" caption was a developer note (verify-1 UI 7). */}
          <div className="flex flex-col gap-2">
            <p className="text-label text-cb-text-soft uppercase">Your clock chip in a game</p>
            <Card className="flex items-center gap-3" data-testid="profile-edit-clock-chip">
              <Avatar name={shownName} src={avatarSrc} size={32} seed={base.username ?? shownName} />
              <span className="min-w-0 flex-1 truncate text-body text-cb-text">{shownName}</span>
              <span className="font-mono text-body text-cb-text">5:00</span>
            </Card>
          </div>
        </aside>
      </div>
      <footer className="pe-foot">
        <p className="text-ui text-cb-text-soft" role="status" data-testid="profile-edit-status">
          {/* A rejected file changed nothing: the footer says so unless another field did (verify-2 UI N10). */}
          {state === "upload_error" && !dirty ? FOOTER.default : FOOTER[state]}
        </p>
        <div className="flex gap-2">
          <Button type="button" variant="secondary" onClick={back} data-testid="profile-edit-cancel">
            Cancel
          </Button>
          <Button type="button" onClick={() => void save()} disabled={!canSave} loading={saving} loadingLabel="Saving…" data-testid="profile-edit-save">
            Save
          </Button>
        </div>
      </footer>
      <ResponsiveDialog open={leaveAsk} onOpenChange={setLeaveAsk} title="Leave without saving?" size="sm" sheetHeight="auto" data-testid="profile-edit-leave">
        <div className="flex flex-col gap-4">
          <p className="m-0 text-body text-cb-text-soft">Your changes will be lost.</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setLeaveAsk(false)} data-testid="profile-edit-leave-stay">
              Keep editing
            </Button>
            <Button
              type="button"
              variant="danger"
              onClick={() => {
                setLeaveAsk(false);
                router.push(profileHref);
              }}
              data-testid="profile-edit-leave-go"
            >
              Leave
            </Button>
          </div>
        </div>
      </ResponsiveDialog>
    </div>
  );
}
