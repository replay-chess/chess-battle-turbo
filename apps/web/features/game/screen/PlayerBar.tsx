"use client";

// A player bar directly above or below the board (plan 4.2, 4.4): avatar, name, rating, the sub line (state,
// material), the result tag, the opponent's grace ring and the clock. The bar whose clock runs carries the ink rule.
// P9: a provisional pool rating (fewer than 5 rated games) reads "1184?" (phase-09 plan 8.8).

import { UNCALIBRATED_NOTE } from "@repo/game-core/bot/strength";
import { Avatar } from "@/components/ui/avatar";
import type { BarView } from "@repo/game-core/client/viewState";
import type { Side } from "@repo/game-core/machine/types";
import { ClockChip } from "../clock/ClockChip";
import { colorName, copyCtx, ratingValue, subText } from "../copy";
import { DisconnectRing } from "./DisconnectRing";
import { useGame, useView } from "./GameContext";
import { usePrefs } from "@/lib/prefs/store";

const TAG_TONE = { WON: "win", LOST: "loss", DRAW: "draw" } as const;

export function PlayerBar({ who, pos, playsAs }: { who: "me" | "opp"; pos: "top" | "bottom"; playsAs?: string }) {
  const view = useView();
  const bar: BarView = view.bars[who];
  const side: Side = bar.side;
  const seat = useGame((g) => g.state.players[side]);
  // fix-r7 (staging run 9, 360 px: the legend game's opponent bar read "Engine 220…"): in a legend game the engine
  // plays a side of the real game, so its bar carries that player's name ("Duke Karl of Brunswick", "Kasparov"), not
  // "Engine 2200 · as …"; the engine's strength (≈2200) stays in the line's title (a long real name would push it
  // under the result tag).
  const engineAs = who === "opp" && seat.isBot && playsAs ? playsAs : null;
  const player = engineAs ? { ...seat, displayName: engineAs } : seat;
  const asName = engineAs ? undefined : playsAs;
  const ctx = copyCtx(useGame((g) => g.state));
  // Phase 10 (Settings › Pieces "Show material difference"; on without account-v3).
  const materialOn = usePrefs((p) => p.pieces.materialDiff);

  if (bar.state === "skel") {
    return (
      <div className="g-pchip" data-pos={pos} aria-busy="true" data-testid={`player-bar-${pos}`}>
        <span className="g-sk" style={{ width: 32, height: 32, flex: "none" }} />
        <span style={{ flex: "1 1 auto", display: "flex", flexDirection: "column", gap: 6 }}>
          <span className="g-sk" style={{ height: 10, width: "40%" }} />
          <span className="g-sk" style={{ height: 8, width: "25%" }} />
        </span>
        <span className="g-sk" style={{ width: 80, height: 30, flex: "none" }} />
      </div>
    );
  }

  const sub = subText(materialOn ? bar : { ...bar, material: 0 }, ctx);
  const pulse = bar.state === "thinking" || bar.state === "waiting" || bar.state === "reconnecting";
  const warn = bar.state === "disconnected" || bar.state === "reconnecting";
  const ring = who === "opp" && view.zone === "disc" && player.graceEndsAt !== null && !player.online;
  return (
    <div
      className="g-pchip"
      data-pos={pos}
      data-active={view.tick === side ? "" : undefined}
      data-dim={bar.state === "disconnected" ? "" : undefined}
      aria-label={`${player.displayName}, ${colorName(side)}${ring ? ", disconnected" : ""}`}
      data-testid={`player-bar-${pos}`}
      data-side={side}
      data-state={bar.state || undefined}
    >
      <Avatar name={player.displayName} src={player.avatarUrl} size={32} decorative />
      <span className="g-nm">
        {/* A bot's strength is approximate until the ladder is calibrated (P2 / D8-9): "≈1400 · strength not yet calibrated". */}
        {/* fix-r5 F12 (staging 2026-12-16: "as Mor…", "as Duke Karl of …" at 360): the name keeps at least ~8 characters,
            the "as …" part gives way first, and the whole line is the title (hover; screen readers read the bar's label). */}
        <span
          className="g-nm__line"
          style={{ fontSize: "0.875rem" }}
          title={[
            player.displayName,
            player.rating ? (player.isBot ? `≈${player.rating}` : ratingValue(player.rating, player.provisional)) : null,
            asName ? `as ${asName}` : null,
            player.isBot && player.rating ? UNCALIBRATED_NOTE : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        >
          <span className="g-nm__name">{player.displayName}</span>
          {player.rating && !engineAs && !(player.isBot && player.displayName.includes(String(player.rating))) ? (
            <span className="g-mono g-soft g-nm__rating" style={{ fontSize: "0.75rem" }} data-testid={`player-rating-${pos}`}>
              {"\u00a0"}
              {player.isBot ? `≈${player.rating}` : ratingValue(player.rating, player.provisional)}
            </span>
          ) : null}
          {asName ? (
            // fix-r6 (staging 6065f6db A12: "· as Morphy" was cut to "as Mor…" at 360): whole or not at all. The empty
            // first item lets the words wrap onto a second line of this one-line box, which hides them (game.css).
            <span className="g-soft g-nm__as" style={{ fontSize: "0.75rem" }} data-testid={`player-as-${pos}`}>
              <span className="g-nm__as-gap" aria-hidden="true" />
              <span className="g-nm__as-t">
                {"\u00a0"}· as {asName}
              </span>
            </span>
          ) : null}
        </span>
        <span className="g-sub g-mono" data-tone={warn ? "warn" : undefined} data-testid={`player-sub-${pos}`}>
          {pulse ? <span className="g-dotp" aria-hidden="true" /> : null}
          {sub}
        </span>
      </span>
      {bar.tag ? (
        <span className="g-tag" data-tone={TAG_TONE[bar.tag]}>
          {bar.tag}
        </span>
      ) : null}
      {ring ? <DisconnectRing name={player.displayName} graceEndsAt={player.graceEndsAt!} /> : null}
      <ClockChip side={side} name={player.displayName} />
    </div>
  );
}
