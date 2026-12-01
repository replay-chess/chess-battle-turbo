# Game ratings: clean-room record (phase-09 plan 8.6, feasibility LIC-4)

The game-rating code in this folder (`presets.ts` `GAME`, `game.ts`, `inactivity.ts`, `handicap.ts`, `stakes.ts`,
`rules.ts`, `display.ts`) and its test vectors were written without opening lila (lichess) or any other AGPL or
otherwise copyleft rating code. P5's `glicko2.ts` is used unchanged.

## Sources used

| What | Source |
|---|---|
| The Glicko-2 update (steps 1–8, the Illinois iteration of step 5, scale 173.7178, ε = 1e-6, defaults r 1500 / RD 350 / σ 0.06) | Mark E. Glickman, "Example of the Glicko-2 system", Boston University, 2012 (via P5's `glicko2.ts`) |
| τ = 0.75 | Our choice inside the paper's recommended range 0.3–1.2 |
| RD floor 45, RD ceiling 350, σ ≤ 0.1 | Our choices (phase-09 plan 8.6) |
| Inactivity: one empty rating period per 7 idle days, φ = min(√(φ² + t·σ²), 350/q) | The paper's step 6 applied per idle period; the period length is our choice |
| Rating clamp 100–3200, provisional below 5 games | Our choices (allocation P9; inv-acct profile spec) |
| Position handicap: winningChances(cp) = 2/(1 + exp(−0.00368208·cp)) − 1, edge = 400·log₁₀(p/(1 − p)), ±300 | The win-percent curve the project already uses (`packages/chess-analysis/README.md`, `WIN_K`; a published formula, not code) and the logistic Elo relation; applied as an opponent-rating shift, which equals the h-term form of E |
| Rated-game rules, pair cap (3 per 24 h), stakes, headline pool | Phase-09 plan 8.5, 8.8 (product rules) |

## Test vectors

`packages/game-core/test/fixtures/glicko2-vectors.json` holds Glickman's worked example (τ 0.5) and 20 single-game
periods at τ 0.75. The plan (12.7) asked for vectors from an independent, permissively licensed third-party package;
this build may not download anything but the npm packages the plan names, so WP-A3 wrote a separate clean-room
reference in Python 3 (standard library only) from the paper alone, ran it once offline, and committed only its JSON
output. The script is not in the repository; its SHA-256, the Python version and the random seed are in the file's
`generator` header. The reference differs from `glicko2.ts` in one detail on purpose: it uses the paper's
`f(C)·f(B) ≤ 0` in step 5 (P5 uses `< 0`), so the two are not the same transcription.

The vectors are compared with clamps disabled. The paper prints 1464.06 / 151.52 / 0.05999 / v 1.7785 / Δ −0.4834
after rounding its intermediate values; the exact computation gives 1464.0507 / 151.5165 / 0.059996 / 1.77898 /
−0.48393, which agree with the paper to two decimals.
