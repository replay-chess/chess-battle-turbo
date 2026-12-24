#!/bin/bash
# The local backend for the native apps: this worktree's web app, built, on http://localhost:3100.
# docs/native/BACKEND.md says how to use it. `dev-server.sh help` lists the commands.
set -euo pipefail
here="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec node "$here/dev-server/main.mjs" "$@"
