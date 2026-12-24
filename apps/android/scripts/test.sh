#!/usr/bin/env bash
# scripts/test.sh [--lint] [gradle options]    the unit tests of every module, with --lint also Android lint
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
tasks=(testDebugUnitTest :core:chess:test)
if [ "${1:-}" = --lint ]; then tasks+=(:app:lintDebug); shift; fi
gradle_run "${tasks[@]}" --continue "$@"
