#!/bin/bash
# Run the helper's Swift tests: the test file plus the sources it covers.
set -euo pipefail
cd "$(dirname "$0")"
ARCH="$(uname -m)"
[ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ] && ARCH=arm64
TARGET="${AGENTX_SWIFT_TARGET:-$ARCH-apple-macosx12.0}"
out="$(mktemp -d)/capture-tests"
swiftc -O -o "$out" Sources/AgentXHelper/Watch.swift Sources/AgentXHelper/Ring.swift Sources/AgentXHelper/ClickGuard.swift Sources/AgentXHelper/Target.swift Sources/AgentXHelper/StopRule.swift Sources/AgentXHelper/Burst.swift Sources/AgentXHelper/PrivateApps.swift Sources/AgentXHelper/HandPose.swift Tests/Capture/main.swift \
  -target "$TARGET"
"$out"
