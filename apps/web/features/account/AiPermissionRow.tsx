"use client";

// Settings › Account › Privacy: the AI coach's permission on the website (docs/native/BACKEND-COMPLIANCE.md C5). The
// page renders it only with COACH_AI_PERMISSION=everyone: without it the website does not ask, so there is nothing to
// take back here. The apps have the same switch.
import { useState } from "react";
import { SwitchRow } from "@/components/ui/switch";
import { notify } from "@/components/ui/toast";
import { saveAiPermission } from "@/features/coach/ai-permission";
import { AI_PROVIDER } from "@/lib/coach/ai-provider";
import { ACCOUNT_COPY as C } from "./copy";

export function AiPermissionRow({ allowed }: { allowed: boolean }) {
  const [on, setOn] = useState(allowed);
  const [saving, setSaving] = useState(false);
  const change = (next: boolean) => {
    if (saving) return;
    setOn(next);
    setSaving(true);
    saveAiPermission(next ? "allowed" : "declined")
      .catch(() => {
        setOn(!next);
        notify.error(C.aiFailed, { id: "account:ai" });
      })
      .finally(() => setSaving(false));
  };
  return <SwitchRow id="ac-ai" label={C.ai} description={C.aiNote(AI_PROVIDER.name)} checked={on} onCheckedChange={change} data-testid="account-ai-permission" />;
}
