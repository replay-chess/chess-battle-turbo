#!/bin/bash
# Records what the web's game client does, for RCRealtimeTests/WebParityTests.swift: every reducer step and every view
# state of game-core's own unit tests, plus random games between two clients and the real server machine.
#   Tests/Vectors/realtime/record.sh      writes game-client.json.deflate beside this file
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../../../../../../.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/packages/game-core" "$work/out"
cp -R "$root/packages/game-core/src" "$root/packages/game-core/test" "$root/packages/game-core/package.json" "$work/packages/game-core/"
cp "$root/packages/game-core/tsconfig.json" "$work/packages/game-core/" 2>/dev/null || true
ln -s "$root/packages/chess-fixtures" "$work/packages/chess-fixtures"
ln -s "$root/packages/typescript-config" "$work/packages/typescript-config"
ln -s "$root/packages/game-core/node_modules" "$work/packages/game-core/node_modules"
ln -s "$root/node_modules" "$work/node_modules"
client="$work/packages/game-core/src/client"
mv "$client/reducer.ts" "$client/reducer.real.ts"
mv "$client/viewState.ts" "$client/viewState.real.ts"
sed -i '' 's#"./reducer"#"./reducer.real"#' "$client/viewState.real.ts"
cp "$here/recorder/reducer.ts" "$here/recorder/viewState.ts" "$here/recorder/recorder.ts" "$client/"
cp "$here/recorder/random.ts" "$work/packages/game-core/src/random.ts"
cd "$work/packages/game-core"
export RECORD_TO="$work/out"
for t in client-reducer viewState; do
  RECORD_NAME="$t" "$root/packages/game-core/node_modules/.bin/tsx" "test/$t.test.ts" >"$work/$t.log" 2>&1 || { tail -30 "$work/$t.log"; exit 1; }
done
RECORD_NAME=random "$root/packages/game-core/node_modules/.bin/tsx" src/random.ts
node -e '
const fs = require("fs"), dir = process.argv[1];
const seen = new Set();
const chains = fs.readdirSync(dir).sort().flatMap((f) => JSON.parse(fs.readFileSync(dir + "/" + f, "utf8"))).filter((c) => {
  const key = JSON.stringify([c.create, c.steps, c.views]);
  return !seen.has(key) && seen.add(key);
});
const file = require("zlib").deflateRawSync(JSON.stringify(chains), { level: 9 });
fs.writeFileSync(process.argv[2], file);
console.log(chains.length, "games,", chains.reduce((n, c) => n + c.steps.length, 0), "steps,", chains.reduce((n, c) => n + c.steps.reduce((m, s) => m + (s.views?.length ?? 0), c.views?.length ?? 0), 0), "views");
' "$work/out" "$here/game-client.json.deflate"
