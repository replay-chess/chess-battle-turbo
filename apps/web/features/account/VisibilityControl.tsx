"use client";
// Settings › Account › Who can see your games (phase-10 plan §4.12, §5.2): Everyone / Only me, optimistic — the
// segmented control flips at once, `PATCH /api/me/profile {visibility}` follows; an error rolls it back with a toast.
// Private keeps the name and rating visible (§8.7). The view is pure (`VisibilityRowView`) for /dev/ui/account.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MyProfile } from "@repo/contracts/http/profile";
import { Segmented } from "@/components/ui/segmented";
import { notify } from "@/components/ui/toast";
import { qk } from "@/lib/api/keys";
import { SettingRow } from "@/features/settings/SettingsDetail";
import { trackSettings } from "@/features/settings/telemetry";
import { ACCOUNT_COPY as C } from "./copy";
import { myProfileQuery, setVisibility } from "./data";

type Vis = "public" | "private";

export function VisibilityRowView({ value, onChange, disabled }: { value: Vis; onChange?: (v: Vis) => void; disabled?: boolean }) {
  return (
    <SettingRow id="ac-visibility" label={C.visibility} description={C.visibilityNote}>
      <Segmented<Vis>
        aria-label="Profile visibility"
        value={value}
        onValueChange={(v) => onChange?.(v)}
        size="touch"
        disabled={disabled}
        items={[
          { value: "public", label: C.visibilityEveryone },
          { value: "private", label: C.visibilityOnlyMe },
        ]}
        data-testid="account-visibility"
      />
    </SettingRow>
  );
}

export function VisibilityControl() {
  const qc = useQueryClient();
  const profile = useQuery(myProfileQuery());
  const value: Vis = profile.data?.visibility ?? "public";
  const save = useMutation({
    mutationFn: (v: Vis) => setVisibility(v),
    meta: { errorUi: "inline" },
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: qk.profile.mine() });
      const prev = qc.getQueryData<MyProfile>(qk.profile.mine());
      if (prev) qc.setQueryData<MyProfile>(qk.profile.mine(), { ...prev, visibility: v });
      return { prev };
    },
    onError: (_err, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(qk.profile.mine(), ctx.prev);
      notify.error(C.visibilityFailed, { id: "account:visibility" });
    },
    onSuccess: (data, v) => {
      qc.setQueryData(qk.profile.mine(), data);
      void qc.invalidateQueries({ queryKey: qk.me() });
      trackSettings("profile_visibility_changed", { to: v, from: "account" });
    },
  });
  return <VisibilityRowView value={value} disabled={!profile.data} onChange={(v) => v !== value && save.mutate(v)} />;
}
