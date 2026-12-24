/** The components at their phone size, drawn with the custom properties of the tokens. Every one is drawn in both themes. */
import type { IconFn } from "./html";

export type Specimen = {
  id: string;
  title: string;
  rule: string;
  /** Code names to look for in both apps. */
  code: string[];
  /** SwiftUI view modifiers that do the same work. */
  modifiers?: string[];
  html: (theme: "light" | "dark") => string;
};

const button = (label: string, look = "primary", extra = "") => `<button type="button" class="c-btn c-${look} rc-type-button${look === "primary" || look === "danger" ? "" : "-secondary"} ${extra.replace(/ disabled/, "")}"${/ disabled/.test(extra) ? " disabled" : ""}>${label}</button>`;

export const avatar = (initials: string, gradient: number, size: "xs" | "s" | "m" | "l" | "xl" = "s") => `<span class="c-avatar c-avatar-${size}" style="background:var(--rc-avatar-${gradient})" aria-hidden="true">${initials}</span>`;

const clock = (time: string, state: string) => `<span class="c-clock rc-type-clock" data-state="${state}">${time}</span>`;

export function specimens(icon: IconFn, mark: (size: number) => string): Specimen[] {
  const chip = (label: string, on = false) => `<button type="button" class="c-chip rc-type-button-secondary" aria-pressed="${on}">${label}</button>`;
  const iconButton = (name: string, label: string, look = "ghost", extra = "") => `<button type="button" class="c-icon c-icon-${look}" aria-label="${label}" title="${label}"${extra}>${icon(name, 18, "regular")}</button>`;
  const segmented = (label: string, items: string[], on: number) => `<div class="c-seg" role="radiogroup" aria-label="${label}">${items.map((x, i) => `<button type="button" role="radio" aria-checked="${i === on}" class="rc-type-ui">${x}</button>`).join("")}</div>`;
  const hubRow = (name: string, title: string, sub: string, trail = "") => `<button type="button" class="c-row">${icon(name, 20, "row")}<span><b class="rc-type-button">${title}</b><small class="rc-type-ui">${sub}</small></span>${trail}${icon("forward", 16)}</button>`;
  const setRow = (name: string, title: string, value: string) => `<button type="button" class="c-row c-row-set">${icon(name, 20, "row")}<span class="rc-type-body">${title}</span><small class="rc-type-ui">${value}</small>${icon("rowChevron", 14)}</button>`;
  const toggle = (label: string, note: string, on: boolean) => `<button type="button" role="switch" aria-checked="${on}" class="c-switchrow"><span><b class="rc-type-body">${label}</b><small class="rc-type-ui">${note}</small></span><i class="c-switch"></i></button>`;
  const tab = (name: string, label: string, on = false, dot = false) => `<button type="button" role="tab" aria-selected="${on}" class="rc-type-tab-label"><span>${icon(name, 20, "row")}${dot ? '<i class="c-dot"></i>' : ""}</span>${label}</button>`;
  const player = (a: string, name: string, rating: string, sub: string, right: string, extra = "") => `<div class="c-player ${extra}">${a}<span><b class="rc-type-button">${name}</b> <i class="rc-type-rating">${rating}</i><small class="rc-type-rating">${sub}</small></span>${right}</div>`;

  return [
    {
      id: "buttons",
      title: "Buttons",
      rule: "One primary in a view. Drawn 36, 44 or 48 high, square corners, no shadow. Press one: neutral turns to fill, accent to its pressed colour.",
      code: ["Button", "ButtonPair", "BottomActions", "AccountButton"],
      html: () => `<div class="c-flow">${button("Start Review")}${button("Keep Playing", "secondary")}${button("Not Now", "text")}</div>
<div class="c-flow">${button("Resign", "danger")}${button("Delete Account", "danger-outline")}</div>
<div class="c-flow">${button("Start Review", "primary", " disabled")}${button("Keep Playing", "secondary", " disabled")}${button("Resign", "danger", " disabled")}</div>
<div class="c-flow">${button('<i class="c-spinner"></i>Finding', "primary", "c-loading")}${button(`${icon("share", 16)}Share`, "secondary", "c-small")}${button(`${icon("flipBoard", 16)}Flip`, "secondary", "c-small is-on")}</div>
${button(`${icon("playMoves", 16)}Find Opponent`, "primary", "c-large c-wide")}`,
    },
    {
      id: "icon-buttons",
      title: "Icon buttons",
      rule: "44 on iOS, 48 on Android. Outline, ghost and solid. What is open or on is filled with the accent. A label is mandatory.",
      code: ["IconButton", "InfoButton"],
      html: () => `<div class="c-flow">${iconButton("filter", "Filter the list", "outline")}${iconButton("share", "Share this game")}${iconButton("soundOn", "Turn sound off", "outline", ' aria-pressed="true"')}${iconButton("askCoach", "Ask the coach", "solid")}${iconButton("offerDraw", "Offer a draw", "outline", " disabled")}</div>`,
    },
    {
      id: "chips",
      title: "Chips and segments",
      rule: "Same height as a button. A single choice is always one of them: a tap on the chosen one does nothing.",
      code: ["Chip", "ChipGroup", "Segmented"],
      html: () => `<div class="c-flow" role="group" data-single>${chip("Attack", true)}${chip("Defend")}${chip("Trade")}${chip("Not Sure")}</div>
<div class="c-grid3" role="group" data-single>${["1+0", "3+2", "5+0", "5+3", "10+0", "15+10"].map((x, i) => `<button type="button" class="c-chip c-chip-mono rc-type-move-review" aria-pressed="${i === 3}">${x}</button>`).join("")}</div>
${segmented("Colour", ["White", "Random", "Black"], 1)}
<div class="c-flow"><button type="button" class="c-chip rc-type-button-secondary" aria-pressed="true" data-remove>Endgames${icon("close", 14)}</button></div>`,
    },
    {
      id: "tags",
      title: "Tags, counts and avatars",
      rule: "A tag names a state in words; its colour only supports them. Avatars take one of six gradients from the player's id, the same as on the web.",
      code: ["Tag", "CountBadge", "OfflineChip", "AvatarView", "GradeBadge"],
      html: () => `<div class="c-flow c-tight"><span class="c-tag rc-type-tag">Rated</span><span class="c-tag rc-type-tag" data-tone="good">Won</span><span class="c-tag rc-type-tag" data-tone="warn">Trial</span><span class="c-tag rc-type-tag" data-tone="bad">Lost</span><span class="c-tag rc-type-tag" data-tone="ink">Live</span><span class="c-count rc-type-tag">3</span><span class="c-count rc-type-tag">99+</span></div>
<div class="c-flow c-tight"><span class="c-tag c-tag-tint rc-type-tag" data-tone="warn">${icon("offline", 12, "bold")}Offline</span><span class="c-tag c-tag-tint rc-type-tag" data-tone="good">${icon("online", 12, "bold")}Back online</span></div>
<div class="c-flow c-tight c-avatars">${avatar("KO", 0, "xs")}${avatar("TF", 1, "s")}${avatar("MK", 2, "m")}${avatar("RB", 3, "l")}${avatar("PM", 4, "xl")}</div>`,
    },
    {
      id: "tabs",
      title: "Tabs",
      rule: "A 2 wide accent line marks the active one. More tabs than fit scroll sideways.",
      code: ["Tabs", "SubNav"],
      html: () => `<div class="c-tabs c-bleed" role="tablist">${["Today", "Mistake Bank", "Puzzles", "Weakness Profile"].map((x, i) => `<button type="button" role="tab" aria-selected="${i === 0}" class="rc-type-ui">${x}</button>`).join("")}</div>`,
    },
    {
      id: "card",
      title: "Card and rows",
      rule: "Surface with a hairline, never a shadow. A hub row is at least 64 high with a 20 icon; the last one has no line below.",
      code: ["Card", "CardHeader", "Row", "HubRow", "SettingsRow", "SwitchRow", "ValueRow"],
      html: () => `<div class="c-card"><div class="c-cardhead"><span class="rc-type-overline">Train</span><small class="rc-type-rating">10 due</small></div>${hubRow("mistakeBank", "Mistake Bank", "10 positions are due today")}${hubRow("puzzles", "Puzzles", "Built from your own mistakes")}${hubRow("weaknessDrill", "Weakness Profile", "Missed forks, back rank")}</div>
<div class="c-card">${setRow("settingsBoard", "Board", "Graphite")}${setRow("settingsAppearance", "Appearance", "System")}${toggle("Dim the board", "Darker squares in dark mode", true)}</div>`,
    },
    {
      id: "fields",
      title: "Fields and choices",
      rule: "Text at 16, so the phone does not zoom in. The border reaches 3:1. An error has a symbol and a sentence.",
      code: ["Field", "TextField", "CodeField", "Slider", "RadioRow", "RadioCard", "Checkbox"],
      html: (theme) => `<label class="c-field"><span class="rc-type-ui-strong">Username</span><input class="rc-type-input" value="knightowl_88" autocomplete="off" spellcheck="false"><small class="rc-type-caption">Other players see this name.</small></label>
<label class="c-field" data-invalid><span class="rc-type-ui-strong">Email</span><input class="rc-type-input" value="knightowl_88@" autocomplete="off" spellcheck="false" aria-invalid="true"><small class="rc-type-ui">${icon("fieldError", 14)}Enter the whole address.</small></label>
<div class="c-code" aria-hidden="true">${["4", "1", "7", "", "", ""].map((x, i) => `<span class="rc-type-code-input"${i === 3 ? " data-focus" : ""}>${x}</span>`).join("")}</div>
<label class="c-slider"><span class="rc-type-ui-strong">Master volume</span><output class="rc-type-rating">60</output><input type="range" min="0" max="100" step="5" value="60" style="--v:60%"></label>
<div class="c-radios" role="radiogroup" aria-label="Animation">${["Normal", "Fast"].map((x, i) => `<button type="button" role="radio" aria-checked="${i === 0}" class="c-radio" data-theme-of="${theme}"><i></i><span class="rc-type-button-secondary">${x}</span></button>`).join("")}</div>`,
    },
    {
      id: "bars",
      title: "Top bar and tab bar",
      rule: "44 on top (48 on Android) without a line, 56 at the bottom with a hairline. Opaque, no pill. The current tab is told by colour and weight.",
      code: ["TopBar", "TabBar", "NavRail"],
      html: () => `<div class="c-screen"><div class="c-topbar"><span class="c-brand">${mark(28)}<b class="rc-type-wordmark">ReplayChess</b></span><span class="c-avatar c-avatar-s c-avatar-plain rc-type-rating">KO</span></div>
<div class="c-topbar"><button type="button" class="c-back rc-type-button">${icon("back", 20)}Train</button><b class="rc-type-nav-title">Mistake Bank</b>${iconButton("filter", "Filter the list")}</div>
<div class="c-tabbar" role="tablist">${tab("tabHome", "Home", true)}${tab("tabPlay", "Play")}${tab("tabTrain", "Train", false, true)}${tab("tabLearn", "Learn")}${tab("tabReview", "Review")}</div></div>`,
    },
    {
      id: "players",
      title: "Player bars and clocks",
      rule: "The side to move has a 2 wide accent line towards the board. The running clock is filled; from 60 s it warns, from 20 s it is red. White text on the dark amber would fail, so it turns black.",
      code: ["PlayerBar", "Clock"],
      html: () => `<div class="c-screen">${player(avatar("TF", 1), "tal_fan_77", "1203", "+3 material", clock("5:08", "waiting"))}${player(avatar("KO", 0), "knightowl_88", "1184", "Your move", clock("4:21", "running"), "c-player-own")}</div>
<div class="c-clocks">${[["10:00", "idle", "Not started"], ["5:08", "waiting", "Waiting"], ["4:21", "running", "Running"], ["0:48", "warn", "60 s or less"], ["0:09.6", "bad", "20 s or less"], ["0:00", "out", "Out of time"]].map(([a, b, c]) => `<figure>${clock(a!, b!)}<figcaption class="rc-type-caption">${c}</figcaption></figure>`).join("")}</div>`,
    },
    {
      id: "gamebars",
      title: "Controls and offers",
      rule: "Equal columns, icon 18 over a 12 label. A draw offer takes a bar of its own, never a toast.",
      code: ["ControlBar", "OfferBar", "MoveStrip", "ReviewBar"],
      html: () => `<div class="c-screen"><div class="c-strip rc-type-move">${["11.", "Bxb5+", "Nbd7", "12.", "O-O-O"].map((x, i) => (x.endsWith(".") ? `<i class="rc-type-rating">${x}</i>` : `<span${i === 4 ? " data-now" : ""}>${x}</span>`)).join("")}</div>
<div class="c-offer"><span class="rc-type-ui">tal_fan_77 offers a draw</span>${button("Decline", "secondary")}${button("Accept")}</div>
<div class="c-controls">${[["movePrevious", "Back"], ["moveNext", "Next"], ["offerDraw", "Offer Draw"], ["more", "More"]].map(([i, l]) => `<button type="button" class="rc-type-control-label"${l === "Next" ? " disabled" : ""}>${icon(i!, 18)}${l}</button>`).join("")}</div></div>`,
    },
    {
      id: "sheet",
      title: "Sheet",
      rule: "Square corners, a grabber of 36 by 4, the scrim behind it. It follows the finger and stops at its content, 60 % and 90 %.",
      code: ["Sheet", "SheetFrame"],
      modifiers: ["rcSheet"],
      html: () => `<div class="c-stage" data-sheet="open">${hubRow("resign", "Resign", "The game ends at once")}${button("Open the Sheet", "secondary", "c-stage-open")}<i class="c-scrim"></i><div class="c-sheet"><i class="c-grabber"></i><div class="c-sheethead"><span class="rc-type-overline">Resign</span>${iconButton("close", "Close the sheet", "ghost", " data-close")}</div><h4 class="rc-type-heading">Resign this game?</h4><p class="rc-type-body">The game counts as a loss. Your rating goes from 1184 to about 1176.</p><div class="c-two">${button("Keep Playing", "secondary", "c-large")}${button("Resign", "danger", "c-large")}</div></div></div>`,
    },
    {
      id: "messages",
      title: "Toast, banner and menu",
      rule: "One toast at a time, 48 high, with a timer line. A banner stays until its cause is gone. Only what floats has a shadow.",
      code: ["ToastCard", "ToastView", "Banner", "Note", "Menu", "MenuCard", "MenuRow", "DialogCard"],
      modifiers: ["rcToastHost", "rcDialog"],
      html: () => `<div class="c-toast">${icon("undo", 16)}<span class="rc-type-button-secondary">Mistake removed from the bank.</span><button type="button" class="rc-type-button">Undo</button><i style="width:62%"></i></div>
<div class="c-banner" data-tone="warn">${icon("statusWarn", 16)}<span class="rc-type-ui">You are offline. Cached pages still work.</span></div>
<div class="c-banner" data-tone="good">${icon("statusGood", 16)}<span class="rc-type-ui">Your review is ready.</span></div>
<div class="c-menu" role="menu">${[["flipBoard", "Flip Board"], ["soundOn", "Sound · On"], ["resign", "Resign…"]].map(([i, l]) => `<button type="button" role="menuitem" class="rc-type-button-secondary"${l === "Resign…" ? ' data-tone="bad"' : ""}>${icon(i!, 16)}${l}</button>`).join("")}</div>`,
    },
    {
      id: "result",
      title: "Result card",
      rule: "It takes the place of the move strip and never covers the board. A word, a serif title, the method, then what happens next.",
      code: ["ResultCard", "ResultBar"],
      html: () => `<div class="c-card c-result"><span class="rc-type-overline" data-tone="good">Victory</span><h4 class="rc-type-result">You won by checkmate</h4><p class="rc-type-body">Checkmate · move 17</p><p class="rc-type-rating">Blitz 1184 → 1192 (+8)</p>${button("Start Review", "primary", "c-large c-wide")}<div class="c-three">${button("Rematch", "secondary")}${button("New Game", "secondary")}${button("Share", "secondary")}</div></div>`,
    },
    {
      id: "loading",
      title: "Loading and progress",
      rule: "A skeleton for a screen, a spinner only inside a button or beside text.",
      code: ["Skeleton", "SkeletonRow", "ProgressBar", "StackedBar", "Spinner", "Stars", "Ring"],
      html: () => `<div class="c-skel"><i></i><span><i></i><i></i></span></div>
<div class="c-progress"><i style="width:64%"></i></div>
<div class="c-stacked" role="img" aria-label="12 won, 3 drawn, 7 lost"><i style="flex:12;background:var(--rc-good)"></i><i style="flex:3;background:var(--rc-text-muted)"></i><i style="flex:7;background:var(--rc-bad)"></i></div>
<div class="c-flow"><span class="c-inlinespin rc-type-ui"><i class="c-spinner"></i>Analysing move 14 of 33</span><span class="c-stars" role="img" aria-label="2 of 3 stars">${icon("star", 16)}${icon("star", 16)}${icon("star", 16)}</span></div>`,
    },
    {
      id: "empty",
      title: "Empty state",
      rule: "Three dashed ghost rows or one 3D picture, a serif title, one sentence and one action.",
      code: ["EmptyState", "EmptyCard"],
      html: (theme) => `<div class="c-empty"><!--art:entry-bank:${theme}--><h4 class="rc-type-card-serif">All Caught Up</h4><p class="rc-type-body">Nothing is due right now. Your next positions come back on their schedule.</p>${button("Train Forks While You Wait")}</div>`,
    },
  ];
}
