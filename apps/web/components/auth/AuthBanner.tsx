// Auth banners (phase-11 plan S11–S14; the boards' `.banner`): the return note (`role="note"`), the rate-limit and
// service alerts (`role="alert"`), and neutral statuses (`role="status"`). One hairline box; the tone colours the icon
// only, so the meaning never depends on colour.
import { ArrowRight, CircleAlert, Clock, Info, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";

export type AuthBannerProps = {
  tone: "info" | "warn" | "bad" | "note";
  role: "note" | "alert" | "status";
  children: React.ReactNode;
  action?: React.ReactNode;
  icon?: "arrow" | "clock" | "alert" | "info";
  className?: string;
  "data-testid"?: string;
};

const ICONS = { arrow: ArrowRight, clock: Clock, alert: TriangleAlert, info: Info } as const;
const TONE = { info: "text-cb-text", note: "text-cb-text", warn: "text-cb-warn", bad: "text-cb-bad" } as const;

export function AuthBanner({ tone, role, children, action, icon, className, "data-testid": testId }: AuthBannerProps) {
  const Icon = icon ? ICONS[icon] : tone === "bad" ? CircleAlert : tone === "warn" ? Clock : tone === "note" ? ArrowRight : Info;
  return (
    <div
      role={role}
      data-tone={tone}
      data-testid={testId}
      className={cn("flex items-center gap-2.5 border border-cb-border-strong bg-cb-surface px-3.5 py-2.5 text-ui leading-[1.4] text-cb-text", className)}
    >
      <Icon aria-hidden="true" className={cn("size-4 shrink-0", TONE[tone])} />
      <div className="min-w-0 flex-auto">{children}</div>
      {action ? <div className="-my-1.5 ml-auto flex shrink-0 items-center">{action}</div> : null}
    </div>
  );
}

/** "Sign in to play **Kasparov vs Topalov**. You'll come back to it after." (plan §8.3) */
export function ReturnBanner({ lead, label, tail }: { lead: string; label: string; tail: string }) {
  return (
    <AuthBanner tone="note" role="note" icon="arrow" data-testid="auth-return-banner">
      {lead} <strong className="font-medium">{label}</strong>
      {tail}
    </AuthBanner>
  );
}
