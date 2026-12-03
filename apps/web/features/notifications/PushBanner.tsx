"use client";
// The push banner on Settings › Notifications (phase-10 plan §4.10 state table; board DR/V4SettingsNotifications
// `push_off | enabled | denied | ios_install`, plus `asking` and `unsupported`). It sits in a fixed 72 px slot, so the
// first frame (`pending`: the push_off copy with the button disabled) and the real state take the same room. The
// text has an id: the disabled push switches point at it with aria-describedby (the reason they are off).
import { Bell, Check, Smartphone, TriangleAlert } from "lucide-react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { PushUiState } from "./push-state";

export const PUSH_BANNER_TEXT_ID = "push-banner-text";

export interface PushBannerProps {
  state: PushUiState;
  onEnable: () => void;
  onTest: () => void;
  onTurnOff: () => void;
  onCheckAgain: () => void;
  onShowHow: () => void;
  /** A test is on its way (the button shows its spinner). */
  testBusy?: boolean;
  /** 429 from the test endpoint: seconds left before another test is allowed. */
  testWaitSec?: number | null;
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

export function PushBanner({ state, onEnable, onTest, onTurnOff, onCheckAgain, onShowHow, testBusy = false, testWaitSec = null }: PushBannerProps) {
  const text = (children: React.ReactNode) => <span id={PUSH_BANNER_TEXT_ID}>{children}</span>;
  let banner: React.ReactNode;
  switch (state) {
    case "enabled":
      banner = (
        <Banner
          tone="good"
          icon={<Check />}
          action={
            <>
              <Button variant="text" size="sm" onClick={onTurnOff} data-testid="push-turn-off">
                Turn off
              </Button>
              <Button
                variant="secondary"
                size="sm"
                loading={testBusy}
                disabled={testWaitSec !== null}
                onClick={onTest}
                data-testid="push-send-test"
              >
                {testWaitSec !== null ? `Try again in ${mmss(testWaitSec)}` : "Send a test"}
              </Button>
            </>
          }
        >
          {text(
            <>
              Push is on for this browser. <span className="text-cb-text-soft">Other devices keep their own setting.</span>
            </>,
          )}
        </Banner>
      );
      break;
    case "denied":
      banner = (
        <Banner
          tone="warn"
          icon={<TriangleAlert />}
          action={
            <Button variant="secondary" size="sm" onClick={onCheckAgain} data-testid="push-check-again">
              Check again
            </Button>
          }
        >
          {text(
            <>
              <span className="font-medium">Your browser blocked notifications for ReplayChess.</span> Open site settings (the icon
              left of the address), set Notifications to Allow, then reload.
            </>,
          )}
        </Banner>
      );
      break;
    case "ios_install":
      banner = (
        <Banner
          tone="info"
          icon={<Smartphone />}
          action={
            <Button variant="secondary" size="sm" onClick={onShowHow} data-testid="push-show-how">
              Show me how
            </Button>
          }
        >
          {text(
            <>
              <span className="font-medium">On iPhone, install ReplayChess first.</span> Tap Share, then Add to Home Screen, and open it
              from there to allow push.
            </>,
          )}
        </Banner>
      );
      break;
    case "unsupported":
      banner = (
        <Banner tone="info" icon={<Bell />}>
          {text("This browser can't receive push. Email still works.")}
        </Banner>
      );
      break;
    case "asking":
      banner = (
        <Banner tone="info" icon={<Bell />} action={<Spinner size="sm" />}>
          {text(
            <>
              Your browser is asking for permission. Choose <span className="font-medium">Allow</span> in its prompt.
            </>,
          )}
        </Banner>
      );
      break;
    default:
      banner = (
        <Banner
          tone="info"
          icon={<Bell />}
          action={
            <Button size="sm" onClick={onEnable} disabled={state === "pending"} data-testid="push-enable">
              Enable push
            </Button>
          }
        >
          {text(
            <>
              <span className="font-medium">Push is off on this device.</span> Turn it on to hear when a challenge or tournament starts.
            </>,
          )}
        </Banner>
      );
  }
  return (
    <div className="flex min-h-18 flex-col justify-center pt-3" data-testid="push-banner" data-state={state}>
      {banner}
    </div>
  );
}
