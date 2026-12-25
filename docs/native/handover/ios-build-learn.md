# ios build:learn: finished

Screens: LN1 done, LN2 done, LN3 done, LN4 done, LN5 done, LN6 done, LN7 done, LN8 done, LN9 done, LN10 done, LN11 done, SY13 done

## tests
iOS build through apps/ios/scripts on the last commit: exit 0, no errors or warnings. Unit tests, `scripts/test.sh --mac RCFeatureLearnTests`, on the last commit: 45 tests in 8 suites passed. UI tests, `scripts/test.sh --ui LearnUITests`, iPhone simulator with fixtures: 4 of 4 passed (testGuestReadsAndIsAskedToSignIn, testLessonFromTheLegendToItsEnd, testOpeningSearchPageAndDrill, testSearchFindsAPage). That UI run was on 4df1d9ad, after the last merge of native-apps. Two commits followed: 1fd97ea4 (space above the search field) and 1cc3e927 (a comment). LearnUITests was not repeated after them; a temporary search test did pass on 1fd97ea4. Temporary tour and live tests drove the pictures and the real-server runs; that file was never committed and is deleted. No physical device was used.

## realBackend
Against the local server (http://localhost:3100, dev data).
PROVEN as G (member): legends, legend page, return from background, openings list with paging, search 'e4 c5', a finished drill saved to the review queue, position page, legends guide, global search, and the not-found page of a lesson. G keeps that extra drill in its review queue.
PROVEN signed out, on a clean install: legends, legend page, opening, full drill (not saved), legend not found, positions, and the step to sign-in.
MISTAKE TO KNOW ABOUT: my first 'signed out' run was not signed out. The shared simulator rc-farm-3 still held another team's session, and the test finished an Italian Game drill, which was saved to that user's review queue on dev. ios-shell (letter A) had the simulator just before me, so it is most likely user A, but I did not confirm it. I did not open or clean up that account. I then added a sign-in check to the test and repeated the run on a clean install. Teams that use `--local` on a shared simulator can hit the same problem.
NOT PROVEN: playing or completing a lesson and saving its stars (dev has no published lessons), a real non-member account, a real server error other than 404, being offline against the real server, and starting a bot game (another team's screen).

## gaps
- Another E2E user's review queue on dev (probably A, ios-shell) holds one Italian Game drill from my first live run; see realBackend. The owner of that letter should decide whether to reset it.
- Legends on the Learn root: while search results show, the search field's top border touches the rule under the section tabs. Two attempts did not fix it; the cause is not known. The field stays fully visible and usable.
- No published lessons on dev, so LN6 and LN7 are proven with fixtures only. Repeat against the real server once a lesson is published.
- Sign-in, bot game start and paywall belong to other teams. Sign-in and the bot-game start still show 'This screen is not built yet' in this branch, so those flows must be checked after the merge.
- I did not merge native/ios-shared (toast queue, sign-out fix, button rows for large text). My small local LearnButtons and LearnEnds should be replaced once shared versions are in the base.
- Blog links in the openings guide are plain text, because web pages with prices may not be opened from the app.
- PlayHubLink.opening is documented as a slug while the web uses the opening's ref. I pass the slug; the Play team should confirm it.
- OpeningIndex.Row.line really holds the opening's ref; the name is misleading.
- Legends with '0 positions' are shown, as on the web.
- The offline copy of the legends list is covered by a unit test only; the offline fixture cannot show it.
- The guides keep the web's text word for word, which mixes 'center' and 'centre'.

## sharedChanges
- apps/ios/ReplayChess/Shell/TabShell.swift: the keyboard covers the tab bar instead of pushing it up (own commit d79232f1). When I looked, native/ios-shell still had the old code.
- RCBoard/Furniture/MoveStrip.swift: the strip starts at its first move when the board stands before it (two own 'shared:' commits).
- RCData/Debug/AppRoute+Debug.swift: debug route `app:search`. It went in with feature commit a3e14666, not in its own 'shared:' commit as the rules ask. native/ios-shell adds the same case: drop one at the merge.