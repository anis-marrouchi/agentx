#!/bin/bash
# Run the helper's Swift tests: the test file plus the sources it covers.
set -euo pipefail
cd "$(dirname "$0")"
out="$(mktemp -d)/capture-tests"
swiftc -O -o "$out" Sources/AgentXHelper/Watch.swift Sources/AgentXHelper/Ring.swift Sources/AgentXHelper/ClickGuard.swift Sources/AgentXHelper/Target.swift Sources/AgentXHelper/StopRule.swift Sources/AgentXHelper/Burst.swift Sources/AgentXHelper/PrivateApps.swift Sources/AgentXHelper/HandPose.swift Sources/AgentXHelper/Held.swift Sources/AgentXHelper/KeyLayout.swift Sources/AgentXHelper/AnnotateRules.swift Sources/AgentXHelper/WindowRules.swift Sources/AgentXHelper/TypeRule.swift Sources/AgentXHelper/TypingRule.swift Sources/AgentXHelper/IconNet.swift Sources/AgentXHelper/IconFinder.swift Tests/Capture/main.swift \
  -target arm64-apple-macosx14.0
"$out"
