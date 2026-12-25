# android build:review: STOPPED before its end
Transcript: ~/.claude/projects/-Users-rohitpandit-open-source-chess-battle-turbo/85017ca3-166d-4f3a-99bf-6932bb56e3cd/subagents/workflows/wf_bb83f79e-257/agent-a3790a14594cb5b46.jsonl

Its last notes, oldest first:

[01:54 UTC] The farm now shows that device leased to another team, so I stop using it at once. I need to see why my lease ended.

[02:06 UTC] Dark is right. I'll let the archive note wrap to a second line instead of cutting the move number, and put the practice hint first on every size as iOS does. Then the tablet sheets.

[02:06 UTC] Tablet looks right both ways. Apply the note change, commit in two steps (shared bar first), rebuild, and queue for the device with the ready build.

[02:13 UTC] The build and all unit tests pass. The `empty` scenario leaves the AI permission open, so I can photograph the consent sheet with it. I'll queue the round.

[02:16 UTC] F has no legend game and no share yet; the rig's archive seed makes exactly those. I'll run it through the rig, as the task allows.

[02:20 UTC] Largest text reads well now. Lint failed in coach; let me see why.

[02:20 UTC] A real bug: the coach's voice would crash on Android 8 (API 26 and 27). Fixing with a main-looper handler, and looking at the second error.

[02:23 UTC] Crisp at full size. Now wait for the phone.

[02:41 UTC] The loop ended early because `adb shell` swallowed the plan's remaining lines (its standard input). I'll fix that, queue again at once, and look at the failing test.

[02:58 UTC] Both flow tests pass on the phone. The rest of the round is running; look at the first pictures now.

[03:06 UTC] The whole round went through in ten minutes. Look at the three modes.

[03:06 UTC] All modes look right. Next: rebuild with the scroll fix, redraw the coach pictures as a check, and queue the second round (consent, live analysis, new user, then the real server).

[03:10 UTC] The coach flows right now. One flaw: before a review is ready the coach shows a board with no pieces, which looks broken. Check what iOS does.

[03:10 UTC] iOS shows the same placeholder board with the same label, so I keep it. While I wait for the phone, run the release check.

[03:17 UTC] The release build passes its check (12.3 MB, nothing of the debug build inside). The farm now hands out a per-team `adb`; I'll switch the scripts to it for the next turn. First, the live pictures.

[03:32 UTC] Interceptors can be injected, so a test can wrap the body and record the closing thread. The JVM has no main-thread guard, so the test checks for a non-caller thread directly.

[03:36 UTC] The shell expanded my unquoted glob, so that search never ran. Again with quotes.

[03:36 UTC] No team has a helper for this. I'll add a small shared one, `OnReconnect`, and use it on every screen that can fail for lack of a network. First, the call sites.

[03:36 UTC] Each network-failure branch gets `OnReconnect(retry)`, and the two "couldn't refresh" banners get it too. It leaves the composition as soon as the retry starts, so nothing loads twice.

[03:36 UTC] The archive's banner sits in a lazy list and can scroll away, so its hook belongs outside the list.

[03:40 UTC] Both new tests failed while drawing, not on the behaviour: `LooksTest` probably runs under a native graphics annotation that mine lacks.

[03:53 UTC] The build is waiting on the shared machine. Meanwhile I'll check F's AI permission, which my live run changed to "allowed", and see whether `native-apps` has moved.

[03:53 UTC] `native-apps` has nine new iOS-only commits, which I'll merge. The preferences are at version 4 (3 before my run). I'll look at the exact field so I can restore it.

[03:54 UTC] The merge is clean and touches only iOS files. F's permission is now "allowed"; I'll set it back to "declined" after the last live run. Now I wait for the build.

[03:56 UTC] The build succeeded and round four is in the phone queue. Meanwhile I'll run the full unit tests and lint on the merged branch.