"use client";
// The FEN field (phase-12 plan §4.11 `fen_invalid`, §8.10; board V4AdminPositions): validated 150 ms after typing with
// the same `validateFenStrict()` the server runs (chess.js is imported on demand, on this page only). Invalid → the
// exact §8.10 message under the field (`aria-invalid`) and `admin_position_fen_invalid { rule }` once per rule; valid →
// the hint "{White|Black} to move · checked with chess.js". A server answer (409 `fen_taken`, 422) shows the same way and
// may carry a link (the duplicate's row).
import { useEffect, useRef, useState } from "react";
import { Field, Input } from "@/components/ui/field";
import { loadFenEngine, validateFenStrict, type FenResult } from "@/lib/admin/fen";
import { trackAdmin } from "../telemetry";

export const FEN_DEBOUNCE_MS = 150;

export type FenFieldProps = {
  value: string;
  onChange: (value: string) => void;
  /** The latest local verdict (null while it is being checked). */
  onVerdict: (verdict: FenResult | null) => void;
  /** A server error for the FEN (wins over the local verdict until the value changes). */
  serverError?: React.ReactNode;
  readOnly?: boolean;
  demo?: boolean;
};

export function FenField({ value, onChange, onVerdict, serverError, readOnly, demo }: FenFieldProps) {
  const [verdict, setVerdict] = useState<FenResult | null>(null);
  const lastRule = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(() => {
      void loadFenEngine().then((engine) => {
        if (cancelled) return;
        const v = validateFenStrict(value, engine);
        setVerdict(v);
        onVerdict(v);
        if (!v.ok && v.rule !== lastRule.current && !demo) trackAdmin("admin_position_fen_invalid", { rule: v.rule });
        lastRule.current = v.ok ? null : v.rule;
      });
    }, FEN_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [value, demo, onVerdict]);

  const error = serverError ?? (verdict && !verdict.ok ? verdict.message : null);
  const hint = !error && verdict?.ok ? verdict.hint : null;
  return (
    <Field label="FEN" error={error} hint={hint} data-testid="fen-field">
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        readOnly={readOnly}
        spellCheck={false}
        autoComplete="off"
        className="font-mono text-ui"
        maxLength={100}
        invalid={Boolean(error)}
      />
    </Field>
  );
}
