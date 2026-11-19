// The Friend tab's hint for a profile link (phase-09 plan §4.1 R31, coverage C-11; not designed: the kit Field hint
// style): "Send this link to @martin_k. Anyone with the link can accept." The name is the sanitised `opponent` param
// (`/^[a-z0-9_]{3,20}$/` after lower-casing); text only until P10 resolves the avatar and rating.
import { opponentHintText } from "./hub-copy";

export function OpponentHint({ opponent }: { opponent: string }) {
  return (
    <p className="hub-hint" data-testid="hub-opponent-hint">
      {opponentHintText(opponent)}
    </p>
  );
}
