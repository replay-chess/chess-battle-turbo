// "This profile is private" (phase-10 plan §4.2 private / blocked-by-target, §4.3 guest private): name and rating stay
// in the header; the card says what is hidden. Challenge only when the viewer may (hidden when a block exists either
// way, so a block is never revealed); a guest gets the trial CTA back to `/@u`.
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { COPY } from "./copy";
import { challengeHref } from "./model";
import { trackProfile } from "./telemetry";

export function PrivateCard({ name, username, canChallenge, guest }: { name: string; username: string; canChallenge: boolean; guest?: boolean }) {
  return (
    <Card className="pf-private flex flex-col gap-3" data-testid="profile-private">
      <h2 className="font-serif text-xl text-cb-text">{COPY.privateTitle}</h2>
      <p className="text-body text-cb-text-soft">{COPY.privateBody(name)}</p>
      {canChallenge ? (
        <div>
          <Button asChild>
            <a href={challengeHref(username)} onClick={() => trackProfile("profile_challenge_clicked", {})} data-testid="profile-private-challenge">
              {COPY.challengeNamed(name)}
            </a>
          </Button>
        </div>
      ) : null}
      {guest ? (
        <div>
          <Button asChild>
            <a
              href={`/sign-up?redirect_url=${encodeURIComponent(`/@${username}`)}`}
              onClick={() => trackProfile("guest_profile_cta_clicked", { cta: "trial" })}
              data-testid="profile-guest-trial"
            >
              {COPY.startTrial}
            </a>
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

