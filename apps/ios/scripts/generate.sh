#!/bin/bash
# Makes ReplayChess.xcodeproj from project.yml. Run it after a pull and after adding a file to the app target.
# Files inside Packages/ReplayKit need no new project.
source "$(dirname "${BASH_SOURCE[0]}")/_lib.sh"
command -v xcodegen >/dev/null || die "xcodegen is missing: HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_UPGRADE=1 brew install xcodegen"
cd "$IOS_DIR"
xcodegen generate --quiet --use-cache --cache-path "$DERIVED/xcodegen-cache" "$@"
[ -d ReplayChess.xcodeproj ] || xcodegen generate --quiet
# The versions of all packages, also of those that our packages use. A new version: change project.yml or Package.swift,
# delete both Package.resolved files, open the project in Xcode once and copy its file back to Config/.
lock=ReplayChess.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved
cmp -s Config/Package.resolved "$lock" || { mkdir -p "$(dirname "$lock")" && cp Config/Package.resolved "$lock"; }
