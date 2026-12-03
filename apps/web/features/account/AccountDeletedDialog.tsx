"use client";
// The "Account deleted" notice on `/?account=deleted` (phase-10 plan §4.13 `deleted`), loaded by AccountDeletedNotice
// only when the query asks for it.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ResponsiveDialog } from "@/components/ui/responsive-dialog";
import { DELETE_COPY as D } from "./copy";

export default function AccountDeletedDialog({ masked, onClose }: { masked: string; onClose: () => void }) {
  const [open, setOpen] = useState(true);
  const close = () => {
    setOpen(false);
    onClose();
  };
  return (
    <ResponsiveDialog open={open} onOpenChange={(o) => !o && close()} title={D.titleDeleted} size="sm" data-testid="account-deleted-notice">
      <p className="m-0" data-testid="account-deleted-text">
        {D.deleted(masked)}
      </p>
      <div className="flex justify-end pt-2">
        <Button onClick={close} autoFocus>
          {D.goHome}
        </Button>
      </div>
    </ResponsiveDialog>
  );
}
