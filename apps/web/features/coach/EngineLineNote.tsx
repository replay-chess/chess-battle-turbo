// The engine's best line instead of an answer (phase-07 plan §4.2.3 `fallback`, `stream_error`, the paywall's "Show the
// engine's best line"; §4.2.8 copy): a warn note with the server's fallback text (SAN in Geist Mono through SanText),
// the reason line, and Try again where a retry is possible. With no server text (a dropped stream, the paywall row),
// the line comes from `plyView.engineLine` with no request.
import { RotateCcw } from "lucide-react";
import type { EngineLine } from "@repo/contracts/http/coach";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { SanText } from "@/components/coach/SanText";

const FIRST_LINE = "I’m not certain about this one.";

/**
 * "19.Rxf5 Bh2+ 20.Kh1 (+2.7)": `engineLineText` of @repo/chess-analysis/coach/engine-line, written here so the coach's
 * first load does not carry that module's engine helpers and vocabularies (§9.1 route budget; the two are pinned equal
 * by components.test.ts).
 */
export function lineText(line: Pick<EngineLine, "moveNo" | "sideToMove" | "san" | "evalText">): string {
  const parts: string[] = [];
  let no = line.moveNo;
  let white = line.sideToMove === "w";
  line.san.forEach((san, k) => {
    parts.push(white ? `${no}.${san}` : k === 0 ? `${no}…${san}` : san);
    if (!white) no++;
    white = !white;
  });
  return `${parts.join(" ")} (${line.evalText})`;
}

/** The first sentence in bold, the rest as text (the board's layout of the fallback copy). */
function splitFirst(text: string): [string | null, string] {
  return text.startsWith(FIRST_LINE) ? [FIRST_LINE, text.slice(FIRST_LINE.length).trimStart()] : [null, text];
}

export function EngineLineNote({
  text,
  reasonLine,
  engineLine,
  onRetry,
  retryDisabled,
  tone = "warn",
  testId = "coach-engine-note",
}: {
  /** The full note (a fallback's stored text), or null to write it from `engineLine`. */
  text: string | null;
  /** A second, smaller line ("Connection lost. The part above was checked."). */
  reasonLine?: string | null;
  engineLine: EngineLine | null;
  onRetry?: () => void;
  retryDisabled?: boolean;
  tone?: "warn" | "info";
  testId?: string;
}) {
  const moves = engineLine?.san ?? [];
  const body = text ?? (engineLine ? `Engine line: ${lineText(engineLine)}.` : null);
  const [lead, rest] = body ? splitFirst(body) : [null, ""];
  return (
    <Banner tone={tone} layout="note" live="off" data-testid={testId}>
      <div className="flex flex-col gap-1.5">
        {body ? (
          <span>
            {lead ? <strong className="font-medium">{lead} </strong> : null}
            <SanText text={rest} moves={moves} />
          </span>
        ) : null}
        {reasonLine ? <span className="text-ui co-soft">{reasonLine}</span> : null}
        {onRetry ? (
          <Button
            variant="secondary"
            size="sm"
            className="co-act self-start"
            iconStart={<RotateCcw aria-hidden="true" />}
            onClick={onRetry}
            disabled={retryDisabled}
            data-testid="coach-try-again"
          >
            Try again
          </Button>
        ) : null}
      </div>
    </Banner>
  );
}
