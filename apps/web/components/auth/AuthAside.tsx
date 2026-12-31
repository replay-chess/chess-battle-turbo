// The auth aside (phase-11 plan S11–S14 "Layout"): on desktop and iPad landscape the left column (logo, board,
// caption); on iPad portrait the card above the form (`AuthCard`). Server component: the board is StaticBoard (no JS).
import Image from "next/image";
import Link from "next/link";
import { Check } from "lucide-react";
import { StaticBoard } from "@/components/board/StaticBoard";
import { MKT_LABEL } from "@/components/marketing/styles";
import type { AuthAsideModel } from "./aside-model";

export function AuthLogo({ size }: { size: "lg" | "md" | "sm" }) {
  const box = size === "lg" ? "size-9" : size === "md" ? "size-8" : "size-7";
  return (
    <Link href="/" aria-label="ReplayChess home" className="flex min-h-11 items-center gap-2.5 text-cb-text no-underline" data-testid="auth-logo">
      <Image src="/chess-logo-bnw.png" alt="" width={36} height={36} priority className={box} />
      <span className={size === "sm" ? "font-serif text-xl leading-none" : "font-serif text-[1.375rem] leading-none"}>ReplayChess</span>
    </Link>
  );
}

export function AuthAside({ model }: { model: AuthAsideModel }) {
  return (
    <aside className="auth-aside" aria-label="About ReplayChess" data-testid="auth-aside">
      <AuthLogo size="lg" />
      <div className="auth-aside-body">
        <div className="auth-board">
          <StaticBoard fen={model.board.fen} label={model.board.label} orientation={model.board.orientation} variant="live" data-testid="auth-board" />
        </div>
        <div className="auth-caption" data-testid="auth-caption">
          {model.eyebrow ? <span className={MKT_LABEL}>{model.eyebrow}</span> : null}
          <span className="font-serif text-[1.75rem] leading-[1.08] tracking-[-0.01em]">{model.title}</span>
          {model.detail ? <span className="text-cb-text-soft">{model.detail}</span> : null}
          {model.checks ? (
            <ul className="auth-tall m-0 flex list-none flex-col gap-1.5 p-0">
              {model.checks.map((c) => (
                <li key={c} className="flex items-start gap-2">
                  <Check aria-hidden="true" className="mt-1 size-3 shrink-0" />
                  <span>{c}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>
    </aside>
  );
}

/** iPad portrait: the 320 px board and its caption above the form (V3iPadSignIn, V3iPadSignUp). */
export function AuthCard({ model }: { model: AuthAsideModel }) {
  if (!model.card) return null;
  return (
    <div className="auth-card" data-testid="auth-card">
      <div className="w-80">
        <StaticBoard fen={model.board.fen} label={model.board.label} orientation={model.board.orientation} variant="live" />
      </div>
      <div className="flex flex-col gap-2">
        {model.card.eyebrow ? <span className={MKT_LABEL}>{model.card.eyebrow}</span> : null}
        <span className="font-serif text-4xl leading-[1.05] tracking-[-0.01em]">{model.card.title}</span>
        {model.card.caption ? <span className="text-base text-cb-text-soft">{model.card.caption}</span> : null}
      </div>
    </div>
  );
}
