# How to continue the native app build

Paused by the owner on 25 Dec 2026, 09:28 IST. All work is committed locally; on the owner's request it was also pushed to GitHub the same day (nothing is deployed or published). All agents, test phones, monitors and the local server are off.

## Take it from GitHub
`git fetch origin`, then `git worktree add ../cbt-wt/native native-apps` and one worktree per feature: `git worktree add ../cbt-wt/native-w/<p>-<feature> native/<p>-<feature>` (p is ios or android). `native/ios-shared` is not on GitHub: it is fully inside `native-apps`. Vercel builds none of these branches (apps/web/vercel.json).

## State
Base branch `native-apps` (worktree cbt-wt/native): foundations, 3D art, tokens, engine, fixtures, backend changes, store texts, and since 09:02 `native/ios-shared`. It builds (iOS Debug, 09:05). The gallery UI tests have NOT run on it since that merge. No feature branch is merged yet.

Branches (worktrees in cbt-wt/native-w):
- `native/android-account` 3c6095c2, 25 own commits, 8 base commits missing
- `native/android-game` 9f3e27df, 27 own commits, 9 base commits missing
- `native/android-home-train` cde50967, 17 own commits, 0 base commits missing
- `native/android-learn` 42e97916, 16 own commits, 9 base commits missing
- `native/android-play` 0aa9634a, 36 own commits, 0 base commits missing
- `native/android-profile` f2111358, 17 own commits, 0 base commits missing
- `native/android-review` 33648023, 28 own commits, 0 base commits missing
- `native/android-shell` 010090eb, 22 own commits, 0 base commits missing
- `native/ios-account` 21afd62c, 25 own commits, 0 base commits missing
- `native/ios-game` 8f8eba16, 21 own commits, 4 base commits missing
- `native/ios-home-train` e2df6ad5, 16 own commits, 0 base commits missing
- `native/ios-learn` 2b43a21b, 26 own commits, 1 base commits missing
- `native/ios-play` 167d9ca7, 26 own commits, 0 base commits missing
- `native/ios-profile` 5d360cea, 17 own commits, 0 base commits missing
- `native/ios-review` 22713cb5, 20 own commits, 0 base commits missing
- `native/ios-shared` d7201b0c, 0 own commits, 10 base commits missing
- `native/ios-shell` fa924b93, 15 own commits, 4 base commits missing

| Stage | iOS | Android |
|---|---|---|
| Built, review not finished | learn, play, profile, account, review | game, home-train, learn, account, play, profile |
| Build stopped shortly before its end | shell, home-train, game | shell, review |

Nine branches end in a "WIP ... not built or tested" commit: android-account, android-game, android-learn, android-profile (28 files, the largest), ios-game, ios-learn, ios-play, ios-profile, ios-shell. Build and test these first; if one is broken, read its diff before anything else.

Reports of the finished builds and the last notes of every stopped agent: the other files in this folder.

## Known unfinished things
- ios-shell: closing the app by hand still restored the last place, and one sign-in answered "complete" without a session.
- ios-game: live timed games froze as Black; fixed in bd445cc9 (in the base). A whole live game against a person had not been seen with the fix; the test robot must also play when the seat says "Check".
- ios-home-train: in the session summary "9 / 10" and "6" stand so close that they read as one number.
- android-review: the live run changed test user F's coach AI permission to "allowed"; it was "declined".
- Take the base into the branches that miss commits (the frozen board fix above all).

## Next steps
1. Start one fresh agent per unfinished branch (finish the build, then review), not a resume of the old runs.
2. Merge one by one per app: shell first, then account, home-train, play, game, review, learn, profile.
3. Regression (flows, looks, store rules) with open-points.md, fixes, final check, docs/native/STATUS-<platform>.md, real store pictures.

## Tools (in ~/.config/replay-chess/build/native)
- Local server: `scripts/native/dev-server.sh start` (port 3100).
- In the background: bin/watchdog.py (restart it each time it exits), bin/nicer.sh, bin/governor.py, `bin/netcheck.py good`, `caffeinate -i -s`.
- `bin/farm status`; limits in farm/caps.json; notices to agents in farm/notice.txt (remove the 09:28 stop notice first).
- Memory is the limit of this Mac: 5 simulators, 3 emulators, 2 iOS builds and 1-2 Android builds at once were already too much together. Fewer teams at once is faster.
- Old workflow scripts: workflows/native-features-ios-run-wf_c6b134a8-5a4.js and native-features-android.js.
