#!/bin/bash
# Renders the store's 3D objects and the scene of the feature graphic again. Needs Blender and the kit of the app art.
#   art/render.sh [object ...]     without names: all objects and the scene
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
build="$HOME/.config/replay-chess/build/native"
export STORE_ART_OUT="${STORE_ART_OUT:-$build/store-shots/art}"
"$build/art/blend" "$here/objects.py" "$@" final
[ $# -gt 0 ] || "$build/art/blend" "$here/feature.py" final
