#!/bin/bash
# #3626: build the helper and a small target window, then time 50 checked
# keys (F19) and 50 clicks through `serve`. It takes focus for a few
# seconds; keys and clicks land only in the target window.
#   apps/mac-helper/bench/bench.sh [n]
#
# The helper is built by build.sh into apps/mac-helper/build, a bundled,
# signed app: on macOS 15 bare ad-hoc binaries of the same build stall each
# other's screen captures for 30-60 s, which the bundle does not.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
"$here/../build.sh" >/dev/null
swiftc -O -o "$out/target" "$here/target.swift" -target arm64-apple-macosx14.0
cd "$here/../../.."
npx tsx apps/mac-helper/bench/bench.ts "$here/../build/AgentX Helper.app/Contents/MacOS/agentx-mac-helper" "$out/target" "${1:-50}"
