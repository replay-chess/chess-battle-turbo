#!/usr/bin/env bash
# scripts/check-release.sh [release|staging] [-n]    builds the shrunk APK (not with -n) and looks at what is in it:
#   the permissions, nothing of the debug build, no secret, 16 KB pages, and the engine's name for C
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
kind=release
case "${1:-}" in release|staging) kind="$1"; shift ;; esac
if [ "${1:-}" != -n ]; then "$ROOT/scripts/build.sh" "$kind" -q; fi
apk="$ROOT/app/build/outputs/apk/$kind/app-$kind.apk"
tools="$(ls -d "$ANDROID_HOME"/build-tools/* | tail -1)"
readelf="$(ls "$ANDROID_HOME"/ndk/*/toolchains/llvm/prebuilt/*/bin/llvm-readelf | tail -1)"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
unzip -q "$apk" 'lib/*' -d "$work"
# Everything in one file: the Mac cannot hold res/9n.png and res/9N.png side by side.
unzip -p "$apk" > "$work/all"
failed=
problem() { echo "PROBLEM: $*" >&2; failed=1; }

# WAKE_LOCK and RECEIVE_BOOT_COMPLETED: WorkManager, which sends answers that were given offline. RECEIVE: Firebase.
# BILLING: the membership, bought in Google Play.
allowed="android.permission.ACCESS_NETWORK_STATE
android.permission.INTERNET
android.permission.POST_NOTIFICATIONS
android.permission.RECEIVE_BOOT_COMPLETED
android.permission.VIBRATE
android.permission.WAKE_LOCK
com.android.vending.BILLING
com.google.android.c2dm.permission.RECEIVE
$APP_ID.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"
found="$("$tools/aapt2" dump permissions "$apk" | sed -n "s/^uses-permission: name='\(.*\)'.*/\1/p" | sort -u)"
[ "$found" = "$allowed" ] || problem "other permissions than planned: $(diff <(echo "$allowed") <(echo "$found") | grep '^[<>]' | tr '\n' ' ')"

if unzip -Z1 "$apk" | grep -qi fixture; then problem "fixture files"; fi
words=(rc_ticket rc_fixtures rc_socket rc_server TicketSignIn FixtureServer GalleryActivity fixture:// 10.0.2.2 sk_test_ sk_live_ "PRIVATE KEY")
if [ "$kind" = release ]; then words+=(rc_engine replay-chess-dev sslip.io "$(printf 'loving-martin-7959' | base64)"); fi
for word in "${words[@]}"; do
  if LC_ALL=C grep -qaF -- "$word" "$work/all"; then problem "\"$word\" is in the APK"; fi
done

"$tools/zipalign" -c -P 16 4 "$apk" || problem "the libraries are not on 16 KB pages in the APK"
for library in "$work"/lib/arm64-v8a/*.so "$work"/lib/x86_64/*.so; do
  pages="$("$readelf" -lW "$library" | awk '$1 == "LOAD" { print $NF }' | sort -u)"
  [ "$pages" = 0x4000 ] || problem "${library#"$work"/} is built for pages of $pages"
done

# C finds the class by its name. While no screen of a build uses the engine, R8 leaves the class out: nothing to check then.
mapping="$ROOT/app/build/outputs/mapping/$kind/mapping.txt"
engine=tech.playchess.replaychess.core.engine.EngineLibrary
if grep -q "^$engine -> " "$mapping"; then
  grep -q "^$engine -> $engine:" "$mapping" || problem "R8 renamed $engine"
  echo "The engine kept its name. To hear it: --ez rc_engine true on a staging build, see EngineProbe."
else
  echo "Nothing in this build uses the engine yet, so R8 left it out."
fi
[ -z "$failed" ] || exit 1
echo "$kind: $(du -k "$apk" | cut -f1) KB, no problem"
