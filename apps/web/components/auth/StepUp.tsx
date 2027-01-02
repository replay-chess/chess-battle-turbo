"use client";

// `useStepUp(fetcher, { action })` (fix-r16 tester re-check F1): Clerk's `useReverification` with our own "Confirm it's
// you" dialog (./step-up-flow.ts) instead of Clerk's modal. The caller renders the returned `dialog` element.
// - A 403 `reverification_required` from our API (mapped by the fetcher to Clerk's hint) or Clerk's own
//   `session_reverification_required` opens the dialog with the factors the account has, email code first.
// - Confirmed → the fetcher runs once more. Closed → the call rejects with `reverification_cancelled`; refused again
//   after a confirmation → it rejects with `reverification_required` (Clerk's hook would have returned the hint as a
//   result, which callers took for success). Callers show `stepUpOutcomeCopy(err)` and stay usable.
import { useCallback, useEffect, useRef, useState } from "react";
import { useReverification, useSession } from "@clerk/nextjs";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
} from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import {
  STEP_UP_COPY as C,
  attemptStepUp,
  beginStepUp,
  sendStepUpCode,
  sendsCode,
  stepUpErrorCopy,
  type StepUpFactor,
  type StepUpLevel,
  type StepUpSession,
  type StepUpStage,
} from "./step-up-flow";

type Request = {
  cancel: () => void;
  complete: () => void;
  level: StepUpLevel | undefined;
};

function isHint(r: unknown): boolean {
  return !!r && typeof r === "object" && "clerk_error" in r;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the fetcher's own signature is kept
export function useStepUp<F extends (...args: any[]) => Promise<any>>(
  fetcher: F,
  opts: { action: string },
): readonly [
  (...args: Parameters<F>) => Promise<Awaited<ReturnType<F>>>,
  React.ReactElement,
] {
  const [request, setRequest] = useState<Request | null>(null);
  const run = useReverification(fetcher, {
    onNeedsReverification: ({ cancel, complete, level }) =>
      setRequest({ cancel, complete, level: level as StepUpLevel | undefined }),
  });
  const guarded = useCallback(
    async (...args: Parameters<F>) => {
      const out: unknown = await run(...args);
      if (isHint(out))
        throw Object.assign(new Error("reverification_required"), {
          code: "reverification_required",
        });
      return out as Awaited<ReturnType<F>>;
    },
    [run],
  ) as (...args: Parameters<F>) => Promise<Awaited<ReturnType<F>>>;
  const dialog = (
    <StepUpDialog
      request={request}
      action={opts.action}
      onClose={() => setRequest(null)}
    />
  );
  return [guarded, dialog] as const;
}

function StepUpDialog({
  request,
  action,
  onClose,
}: {
  request: Request | null;
  action: string;
  onClose: () => void;
}) {
  const { isLoaded, session } = useSession();
  const [stage, setStage] = useState<StepUpStage>("first");
  const [factors, setFactors] = useState<StepUpFactor[] | null>(null);
  const [factor, setFactor] = useState<StepUpFactor | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const settled = useRef(false);
  const input = useRef<HTMLInputElement | null>(null);
  const s = session as unknown as StepUpSession | null | undefined;

  const pick = useCallback(
    async (st: StepUpStage, f: StepUpFactor) => {
      if (!s) return;
      setFactor(f);
      setChoosing(false);
      setValue("");
      setError(null);
      if (sendsCode(f)) {
        try {
          await sendStepUpCode(s, st, f);
        } catch (err) {
          setError(stepUpErrorCopy(err));
        }
      }
      queueMicrotask(() => input.current?.focus());
    },
    [s],
  );

  const finish = useCallback(
    (how: "complete" | "cancel") => {
      if (!request || settled.current) return;
      settled.current = true;
      onClose();
      if (how === "complete") request.complete();
      else request.cancel();
    },
    [request, onClose],
  );

  const show = useCallback(
    async (st: StepUpStage, list: StepUpFactor[]) => {
      setStage(st);
      setFactors(list);
      if (list[0]) await pick(st, list[0]);
      else setError(C.noFactor);
    },
    [pick],
  );

  // A new request starts the flow, once Clerk has loaded: an action taken right after the page opened is refused before
  // the session arrives, and the dialog then shows "starting" until it does (regression: step-up-before-clerk).
  useEffect(() => {
    if (!request) return;
    settled.current = false;
    setFactors(null);
    setFactor(null);
    setChoosing(false);
    setError(null);
    setValue("");
    if (!isLoaded) return;
    if (!s) {
      setFactors([]);
      setError(C.noFactor);
      return;
    }
    let alive = true;
    void (async () => {
      try {
        const st = await beginStepUp(s, request.level);
        if (!alive) return;
        if (st.kind === "done") finish("complete");
        else await show(st.stage, st.factors);
      } catch (err) {
        if (!alive) return;
        setFactors([]);
        setError(stepUpErrorCopy(err));
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per request, when Clerk is ready
  }, [request, isLoaded]);

  const submit = async () => {
    if (!s || !factor || busy) return;
    if (!value.trim()) {
      setError(factor.strategy === "password" ? C.password : "Enter the code.");
      input.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const st = await attemptStepUp(s, stage, factor, value);
      if (st.kind === "done") finish("complete");
      else await show(st.stage, st.factors);
    } catch (err) {
      setError(stepUpErrorCopy(err));
      input.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  const prompt = !factor
    ? null
    : factor.strategy === "email_code"
      ? C.sentEmail(factor.safeIdentifier)
      : factor.strategy === "phone_code"
        ? C.sentPhone(factor.safeIdentifier)
        : factor.strategy === "totp"
          ? C.totp
          : factor.strategy === "backup_code"
            ? C.backup
            : C.password;
  const others = (factors ?? []).filter((f) => f !== factor);

  return (
    <Dialog
      open={request !== null}
      onOpenChange={(open) => (open || busy ? undefined : finish("cancel"))}
    >
      <DialogContent
        size="sm"
        title={C.title}
        description={C.intro(action)}
        data-testid="step-up-dialog"
      >
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <DialogBody>
            {factors === null ? (
              <p role="status" className="m-0 text-ui text-cb-text-soft">
                {C.starting}
              </p>
            ) : null}
            {factor && !choosing ? (
              <>
                <p
                  className="m-0 text-ui text-cb-text-secondary"
                  data-testid="step-up-prompt"
                >
                  {prompt}
                </p>
                <Field
                  label={
                    factor.strategy === "password"
                      ? C.passwordLabel
                      : C.codeLabel
                  }
                  error={error}
                >
                  <Input
                    ref={input}
                    type={factor.strategy === "password" ? "password" : "text"}
                    inputMode={
                      factor.strategy === "password" ||
                      factor.strategy === "backup_code"
                        ? undefined
                        : "numeric"
                    }
                    autoComplete={
                      factor.strategy === "password"
                        ? "current-password"
                        : "one-time-code"
                    }
                    value={value}
                    onChange={(e) => {
                      setValue(e.target.value);
                      setError(null);
                    }}
                    data-testid="step-up-input"
                  />
                </Field>
                <div className="flex flex-wrap gap-x-4">
                  {sendsCode(factor) ? (
                    <Button
                      variant="text"
                      size="sm"
                      onClick={() => void pick(stage, factor)}
                      disabled={busy}
                    >
                      {C.resend}
                    </Button>
                  ) : null}
                  {others.length ? (
                    <Button
                      variant="text"
                      size="sm"
                      onClick={() => setChoosing(true)}
                      disabled={busy}
                      data-testid="step-up-other"
                    >
                      {C.other}
                    </Button>
                  ) : null}
                </div>
              </>
            ) : null}
            {choosing ? (
              <ul
                className="m-0 flex list-none flex-col gap-2 p-0"
                aria-label={C.other}
              >
                {others.map((f) => (
                  <li
                    key={
                      f.strategy +
                      ("emailAddressId" in f
                        ? f.emailAddressId
                        : "phoneNumberId" in f
                          ? f.phoneNumberId
                          : "")
                    }
                  >
                    <Button
                      variant="secondary"
                      block
                      onClick={() => void pick(stage, f)}
                    >
                      {C.option(f)}
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
            {!factor && error ? (
              <p
                role="alert"
                className="m-0 text-ui text-cb-bad"
                data-testid="step-up-error"
              >
                {error}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button
              variant="secondary"
              type="button"
              disabled={busy}
              onClick={() => finish("cancel")}
              data-testid="step-up-cancel"
            >
              {C.cancel}
            </Button>
            {factor && !choosing ? (
              <Button
                type="submit"
                loading={busy}
                loadingLabel={C.confirming}
                data-testid="step-up-confirm"
              >
                {C.confirm}
              </Button>
            ) : null}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
