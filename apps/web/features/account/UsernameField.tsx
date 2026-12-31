"use client";
// Settings › Account › Username (phase-10 plan §4.12, §5.2, §8.6): [Change] opens an inline field; the availability
// check (SYS-7) runs 300 ms after the last keystroke and only when the format passes (zod-free rules from
// @repo/contracts/http/profile.rules): "Available" / "Taken" (with the server's suggestion) / "Reserved" /
// "3–20 letters, numbers or underscores" / "You can change it again on 2 Dec". [Save] → PATCH /api/me/username, not
// optimistic: 409 `username_taken` (someone took it a moment ago) → the page's `error` banner; 403 `cooldown` → the
// inline date; success → the own profile caches follow and a toast names the new handle. `/@old` keeps redirecting
// for 90 days (server side). The view is pure (`UsernameRowView`) for /dev/ui/account.
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MyProfile } from "@repo/contracts/http/profile";
import { normaliseUsernameInput } from "@repo/contracts/http/profile.rules";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { notify } from "@/components/ui/toast";
import { isApiError } from "@/lib/api/errors";
import { qk } from "@/lib/api/keys";
import { SettingRow } from "@/features/settings/SettingsDetail";
import { trackSettings } from "@/features/settings/telemetry";
import { ACCOUNT_COPY as C, shortDate, type DateFmt } from "./copy";
import { changeUsername, myProfileQuery, usernameAvailabilityQuery } from "./data";
import { USERNAME_DEBOUNCE_MS, usernameHint, type UsernameHint } from "./model";

export interface UsernameRowViewProps {
  username: string | null;
  editing: boolean;
  value: string;
  hint: UsernameHint;
  saving: boolean;
  onEdit?: () => void;
  onCancel?: () => void;
  onChange?: (v: string) => void;
  onSave?: () => void;
}

const TONE_CLASS = { neutral: "text-cb-text-soft", good: "text-cb-good", bad: "text-cb-bad" } as const;

export function UsernameRowView(p: UsernameRowViewProps) {
  return (
    <>
      <SettingRow id="ac-username" label={C.username} description={C.usernameRow(p.username)}>
        {p.editing ? (
          <Button variant="text" size="sm" onClick={p.onCancel} disabled={p.saving} data-testid="account-username-cancel">
            {C.cancel}
          </Button>
        ) : (
          <Button variant="secondary" size="sm" onClick={p.onEdit} data-testid="account-username-change">
            {C.change}
          </Button>
        )}
      </SettingRow>
      {p.editing ? (
        <form
          className="ac-inline"
          aria-label={C.usernameNewLabel}
          onSubmit={(e) => {
            e.preventDefault();
            if (p.hint.canSave) p.onSave?.();
          }}
          data-testid="account-username-form"
        >
          <div className="ac-actions">
            <Field
              label={C.usernameNewLabel}
              className="ac-grow"
              hint={
                <span className={TONE_CLASS[p.hint.tone]} data-testid="account-username-hint" data-tone={p.hint.tone}>
                  {p.hint.text}
                </span>
              }
            >
              <Input
                value={p.value}
                onChange={(e) => p.onChange?.(e.target.value)}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={21}
                leadingIcon={<span aria-hidden="true">@</span>}
                autoFocus
                data-testid="account-username-input"
              />
            </Field>
            <Button type="submit" loading={p.saving} disabled={!p.hint.canSave} className="ac-save" data-testid="account-username-save">
              {C.save}
            </Button>
          </div>
          <span className="sr-only" aria-live="polite">
            {p.hint.tone === "neutral" ? "" : p.hint.text}
          </span>
        </form>
      ) : null}
    </>
  );
}

/** The connected field. `onRace` raises the page's `error` banner (409 `username_taken`). */
export function UsernameField({ fmt, onRace }: { fmt: DateFmt; onRace: (on: boolean) => void }) {
  const qc = useQueryClient();
  const profile = useQuery(myProfileQuery());
  const username = profile.data?.username ?? null;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [debounced, setDebounced] = useState("");
  const [serverHint, setServerHint] = useState<UsernameHint | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(normaliseUsernameInput(value)), USERNAME_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [value]);

  const typed = normaliseUsernameInput(value);
  const settled = typed === debounced;
  const precheck = usernameHint(value, username, undefined, fmt);
  const availability = useQuery(usernameAvailabilityQuery(debounced, editing && settled && precheck.check));
  const hint = serverHint ?? usernameHint(value, username, settled && availability.isSuccess ? availability.data : undefined, fmt);

  const save = useMutation({
    mutationFn: (u: string) => changeUsername(u),
    meta: { errorUi: "inline" },
    onSuccess: (data) => {
      qc.setQueryData<MyProfile | undefined>(qk.profile.mine(), (prev) =>
        prev ? { ...prev, username: data.username, usernameChangeableAt: data.nextChangeAt } : prev,
      );
      void qc.invalidateQueries({ queryKey: qk.me() });
      void qc.invalidateQueries({ queryKey: qk.usernames.availability(data.username) });
      onRace(false);
      setEditing(false);
      setValue("");
      trackSettings("username_changed", {});
      notify.success(C.usernameSaved(data.username), { id: "account:username" });
    },
    onError: (err) => {
      if (!isApiError(err)) {
        setServerHint({ tone: "bad", text: C.usernameGeneric, canSave: false, check: false });
        trackSettings("username_change_failed", { reason: "network" });
        return;
      }
      const reason = err.reason;
      if (err.code === "conflict") {
        onRace(true);
        setServerHint({ tone: "bad", text: C.usernameTaken, canSave: false, check: false });
        trackSettings("username_change_failed", { reason: "taken" });
      } else if (err.code === "forbidden" && reason === "cooldown") {
        const until = typeof err.details?.until === "string" ? err.details.until : null;
        setServerHint({ tone: "bad", text: C.usernameCooldown(shortDate(until, fmt)), canSave: false, check: false });
        trackSettings("username_change_failed", { reason: "cooldown" });
      } else if (err.code === "validation_failed") {
        setServerHint({ tone: "bad", text: reason === "reserved" ? C.usernameReserved : C.usernameInvalid, canSave: false, check: false });
        trackSettings("username_change_failed", { reason: reason === "reserved" ? "reserved" : "invalid" });
      } else {
        setServerHint({ tone: "bad", text: C.usernameGeneric, canSave: false, check: false });
        trackSettings("username_change_failed", { reason: err.status === 0 ? "network" : "error" });
      }
    },
  });

  return (
    <UsernameRowView
      username={username}
      editing={editing}
      value={value}
      hint={hint}
      saving={save.isPending}
      onEdit={() => {
        setEditing(true);
        setValue(username ?? "");
        setServerHint(null);
        trackSettings("username_change_started", {});
      }}
      onCancel={() => {
        setEditing(false);
        setValue("");
        setServerHint(null);
      }}
      onChange={(v) => {
        setValue(v);
        setServerHint(null);
      }}
      onSave={() => save.mutate(typed)}
    />
  );
}
