"use client";
// Settings › Board and › Pieces (phase-10 plan §4.6, §4.7; boards DR/V4SettingsBoard, V4SettingsPieces and the phone
// and iPad shells opened on Board). Every control writes one synced leaf through `useSetPref` (the board preview and
// every board on the page change in the same frame: the attributes on <html>, lib/prefs/apply-css.ts), then the
// debounced PATCH saves it. The controls are shared with the in-game Board settings sheet (BoardSettingsSheet.tsx).
import { Board } from "@/components/board/Board";
import type { Sq } from "@/components/board/types";
import { RadioCard, RadioCardGroup } from "@/components/ui/radio-card";
import { Segmented } from "@/components/ui/segmented";
import { SwitchRow } from "@/components/ui/switch";
import { usePrefs, useSetPref } from "@/lib/prefs/store";
import { SavePill } from "./SavePill";
import { SettingGroup, SettingRow, SettingsDetail } from "./SettingsDetail";
import { Crown, Grid3x3 } from "lucide-react";
import { BOARD_THEME_NAMES } from "./summaries";

/** The preview position (plan §12.7: the Opera Game after 9…b5, copied from the board). */
export const OPERA_PREVIEW_FEN = "rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10";
export const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

export const THEME_OPTIONS = [
  {
    value: "graphite",
    note: "ReplayChess default",
    // The board's own graphite squares (app/globals.css :root --board-light-center / --board-dark-center), not the
    // board file's lighter sample (verify-1 UI 15: a grey swatch for a near-black board).
    light: "oklch(0.97 0 0)",
    dark: "oklch(0.205 0 0)",
  },
  {
    value: "walnut",
    note: "Warm, soft contrast",
    light: "#e9e2d4",
    dark: "#8f7865",
  },
  { value: "sage", note: "Muted green", light: "#e3e6d8", dark: "#77876a" },
  {
    value: "contrast",
    note: "For low vision and glare",
    light: "#f6f1e6",
    dark: "#2c4a66",
  },
] as const;

const NO_DESTS = () => [] as Sq[];
const noop = () => undefined;

function Swatch({ light, dark }: { light: string; dark: string }) {
  return (
    <span aria-hidden="true" className="grid size-10 grid-cols-2 grid-rows-2 border border-cb-border">
      <span style={{ background: light }} />
      <span style={{ background: dark }} />
      <span style={{ background: dark }} />
      <span style={{ background: light }} />
    </span>
  );
}

/** The Board controls. `inGame` drops Board orientation (the game menu has Flip board) for the sheet. */
export function BoardControls({ inGame = false }: { inGame?: boolean }) {
  const board = usePrefs((p) => p.board);
  const set = useSetPref();
  const theme = THEME_OPTIONS.find((t) => t.value === board.theme) ?? THEME_OPTIONS[0];
  return (
    <>
      <SettingGroup title="Theme">
        <RadioCardGroup
          variant="swatch"
          value={board.theme}
          onValueChange={(v) => set("board.theme", v)}
          aria-label="Board theme"
          data-testid="board-theme"
        >
          {THEME_OPTIONS.map((t) => (
            <RadioCard
              key={t.value}
              value={t.value}
              label={BOARD_THEME_NAMES[t.value]}
              swatch={<Swatch light={t.light} dark={t.dark} />}
              data-testid={`board-theme-${t.value}`}
            />
          ))}
        </RadioCardGroup>
        <p className="mt-2 mb-0 text-ui text-cb-text-soft">
          {BOARD_THEME_NAMES[theme.value]}: {theme.note}.
        </p>
      </SettingGroup>
      <SettingGroup title="Display">
        <SettingRow id="st-coords" label="Coordinates" description="Files and ranks on the board">
          <Segmented
            aria-label="Coordinates"
            value={board.coords}
            onValueChange={(v) => set("board.coords", v)}
            items={[
              { value: "off", label: "Off" },
              { value: "outside", label: "Outside" },
              { value: "inside", label: "Inside" },
            ]}
            data-testid="board-coords"
          />
        </SettingRow>
        <SwitchRow
          label="Highlight last move"
          checked={board.lastMove}
          onCheckedChange={(v) => set("board.lastMove", v)}
          data-testid="board-last-move"
        />
        <SwitchRow
          label="Show legal moves"
          description="Dots for moves, rings for captures"
          checked={board.legalMoves}
          onCheckedChange={(v) => set("board.legalMoves", v)}
          data-testid="board-legal-moves"
        />
        {inGame ? null : (
          <SettingRow id="st-orient" label="Board orientation" description="For games you play as Black">
            <Segmented
              aria-label="Board orientation"
              value={board.orientation}
              onValueChange={(v) => set("board.orientation", v)}
              items={[
                { value: "auto", label: "Flip for Black" },
                { value: "white", label: "Always White" },
              ]}
              data-testid="board-orientation"
            />
          </SettingRow>
        )}
      </SettingGroup>
      <SettingGroup title="Moving pieces">
        <SettingRow id="st-input" label="Move input">
          <Segmented
            aria-label="Move input"
            value={board.input}
            onValueChange={(v) => set("board.input", v)}
            items={[
              { value: "click", label: "Click" },
              { value: "drag", label: "Drag" },
              { value: "both", label: "Both" },
            ]}
            data-testid="board-input"
          />
        </SettingRow>
        <SettingRow id="st-premove" label="Premoves" description="Timed games against people only">
          <Segmented
            aria-label="Premoves"
            value={board.premove}
            onValueChange={(v) => set("board.premove", v)}
            items={[
              { value: "off", label: "Off" },
              { value: "one", label: "One" },
              { value: "three", label: "Up to 3" },
            ]}
            data-testid="board-premove"
          />
        </SettingRow>
        <SwitchRow
          label="Always promote to a queen"
          description="Off: choose the piece each time"
          checked={board.autoQueen}
          onCheckedChange={(v) => set("board.autoQueen", v)}
          data-testid="board-auto-queen"
        />
        {/* Coarse pointers only (§4.19). A Tailwind variant, not only settings.css: the in-game Board sheet does not load
            that stylesheet and showed the row on a desktop (verify-2 UI N9). */}
        <div className="st-fine-hidden [@media(hover:hover)_and_(pointer:fine)]:hidden">
          <SwitchRow
            label="Tap twice to confirm a move"
            description="Phones and tablets only"
            checked={board.tapConfirm}
            onCheckedChange={(v) => set("board.tapConfirm", v)}
            data-testid="board-tap-confirm"
          />
        </div>
      </SettingGroup>
    </>
  );
}

/** The Pieces controls. `inGame` keeps the two the sheet offers (Move animation, Show material difference). */
export function PiecesControls({ inGame = false }: { inGame?: boolean }) {
  const pieces = usePrefs((p) => p.pieces);
  const set = useSetPref();
  return (
    <>
      {inGame ? null : (
        <SettingGroup title="Piece set">
          <RadioCardGroup value={pieces.set} onValueChange={(v) => set("pieces.set", v)} aria-label="Piece set" data-testid="pieces-set">
            <RadioCard value="replaychess" label="ReplayChess" meta="In use" />
          </RadioCardGroup>
        </SettingGroup>
      )}
      <SettingGroup title={inGame ? "Pieces" : "Look and feel"}>
        {inGame ? null : (
          <>
            <SettingRow id="st-shadow" label="Piece shadow" description="Flat drops the lift shadow">
              <Segmented
                aria-label="Piece shadow"
                value={pieces.shadow}
                onValueChange={(v) => set("pieces.shadow", v)}
                items={[
                  { value: "classic", label: "Classic" },
                  { value: "flat", label: "Flat" },
                ]}
                data-testid="pieces-shadow"
              />
            </SettingRow>
            <SettingRow id="st-size" label="Piece size">
              <Segmented
                aria-label="Piece size"
                value={pieces.size}
                onValueChange={(v) => set("pieces.size", v)}
                items={[
                  { value: "standard", label: "Standard" },
                  { value: "large", label: "Large" },
                ]}
                data-testid="pieces-size"
              />
            </SettingRow>
          </>
        )}
        <SettingRow id="st-anim" label="Move animation">
          <Segmented
            aria-label="Move animation"
            value={pieces.animation}
            onValueChange={(v) => set("pieces.animation", v)}
            items={[
              { value: "off", label: "Off" },
              { value: "fast", label: "Fast" },
              { value: "normal", label: "Normal" },
            ]}
            data-testid="pieces-animation"
          />
        </SettingRow>
        <SwitchRow
          label="Show material difference"
          description="Captured pieces and +N beside each player"
          checked={pieces.materialDiff}
          onCheckedChange={(v) => set("pieces.materialDiff", v)}
          data-testid="pieces-material"
        />
      </SettingGroup>
    </>
  );
}

/** A non-interactive preview board (role img); it updates in the same frame as the controls (CSS variables). */
export function PreviewBoard({ kind }: { kind: "board" | "pieces" }) {
  const board = usePrefs((p) => p.board);
  const pieces = usePrefs((p) => p.pieces);
  const theme = BOARD_THEME_NAMES[board.theme] ?? "Graphite";
  const caption =
    kind === "board"
      ? `PREVIEW · ${theme.toUpperCase()} · COORDINATES ${board.coords.toUpperCase()}`
      : `PREVIEW · ${pieces.shadow.toUpperCase()} · ${pieces.size.toUpperCase()}`;
  const label = kind === "board" ? `Preview on ${theme}: the Opera Game position after 9…b5, bishop c4 selected` : "Preview: the starting position";
  return (
    <>
      <div className="st-preview-board" role="img" aria-label={label} data-testid={`settings-preview-${kind}`}>
        <div inert className="h-full w-full">
          <Board
            fen={kind === "board" ? OPERA_PREVIEW_FEN : START_FEN}
            orientation="w"
            mover={null}
            dests={NO_DESTS}
            onMove={noop}
            lastMove={kind === "board" ? ["b7", "b5"] : null}
            highlights={kind === "board" ? { c4: "rgba(201, 162, 39, 0.42)" } : undefined}
            label={label}
            testId={`settings-preview-board-${kind}`}
          />
        </div>
      </div>
      <p className="m-0 font-mono text-label tracking-label text-cb-text-soft" data-testid={`settings-preview-caption-${kind}`}>
        {caption}
      </p>
    </>
  );
}

export function BoardSection() {
  return (
    <SettingsDetail title="Board" icon={Grid3x3} pill={<SavePill />} preview={<PreviewBoard kind="board" />} testId="settings-section-board">
      <BoardControls />
    </SettingsDetail>
  );
}

export function PiecesSection() {
  return (
    <SettingsDetail title="Pieces" icon={Crown} pill={<SavePill />} preview={<PreviewBoard kind="pieces" />} testId="settings-section-pieces">
      <PiecesControls />
    </SettingsDetail>
  );
}
