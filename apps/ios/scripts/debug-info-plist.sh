#!/bin/bash
# Config/Info-Debug.plist = Info.plist plus local networking, so that a debug build can talk to a backend on this Mac.
# XcodeGen runs it before it writes the project (project.yml, preGenCommand).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
out=Config/Info-Debug.plist
new="$(mktemp)"
trap 'rm -f "$new"' EXIT
cp ReplayChess/Resources/Info.plist "$new"
/usr/libexec/PlistBuddy -c "Add :NSAppTransportSecurity dict" -c "Add :NSAppTransportSecurity:NSAllowsLocalNetworking bool true" "$new"
# Written only when it changed, so that a new project does not mean a new build.
cmp -s "$new" "$out" || cp "$new" "$out"
