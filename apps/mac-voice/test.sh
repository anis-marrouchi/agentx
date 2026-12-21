#!/bin/bash
# Run the widget's Swift tests: each test file plus the sources it covers.
set -euo pipefail
cd "$(dirname "$0")"
ARCH="$(uname -m)"
[ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ] && ARCH=arm64
TARGET="${AGENTX_SWIFT_TARGET:-$ARCH-apple-macosx12.0}"
out="$(mktemp -d)"
swiftc -O -o "$out/speech-end-tests" Sources/AgentXVoice/SpeechEnd.swift Tests/SpeechEnd/main.swift \
  -target "$TARGET"
"$out/speech-end-tests"
swiftc -O -o "$out/orb-tests" Sources/AgentXVoice/OrbMath.swift Tests/Orb/main.swift \
  -target "$TARGET"
"$out/orb-tests"
swiftc -O -o "$out/settings-tests" Sources/AgentXVoice/HotkeySpec.swift Sources/AgentXVoice/VoiceSettings.swift \
  Tests/Settings/main.swift -target "$TARGET"
"$out/settings-tests"
swiftc -O -o "$out/hotkey-tests" Sources/AgentXVoice/Hotkey.swift Sources/AgentXVoice/HotkeySpec.swift \
  Tests/Hotkey/main.swift -target "$TARGET"
"$out/hotkey-tests"
swiftc -O -o "$out/pill-tests" Sources/AgentXVoice/PillPlacement.swift Sources/AgentXVoice/PillMenu.swift Sources/AgentXVoice/PillForm.swift \
  Sources/AgentXVoice/BubbleMotion.swift Tests/Pill/main.swift \
  -target "$TARGET"
"$out/pill-tests"
swiftc -O -o "$out/pill-busy-tests" Sources/AgentXVoice/PillBusy.swift Tests/PillBusy/main.swift \
  -target "$TARGET"
"$out/pill-busy-tests"
swiftc -O -o "$out/open-requests-tests" Sources/AgentXVoice/OpenRequests.swift Sources/AgentXVoice/StateWords.swift Tests/OpenRequests/main.swift \
  -target "$TARGET"
"$out/open-requests-tests"
swiftc -O -o "$out/history-tests" Sources/AgentXVoice/HistoryModel.swift Tests/History/main.swift \
  -target "$TARGET"
"$out/history-tests"
swiftc -O -o "$out/call-tests" Sources/AgentXVoice/CallModel.swift Tests/Calls/main.swift \
  -target "$TARGET"
"$out/call-tests"
swiftc -O -o "$out/turn-end-tests" Sources/AgentXVoice/TurnEnd.swift Tests/TurnEnd/main.swift \
  -target "$TARGET"
"$out/turn-end-tests"
swiftc -O -o "$out/local-model-tests" Sources/AgentXVoice/ModelStore.swift Sources/AgentXVoice/Parakeet.swift \
  Tests/LocalModels/main.swift -framework CoreML -target "$TARGET"
"$out/local-model-tests"
swiftc -O -o "$out/character-tests" Sources/AgentXVoice/CharacterMath.swift Sources/AgentXVoice/CharacterSim.swift Sources/AgentXVoice/CharacterSimFrame.swift \
  Sources/AgentXVoice/PointerPlay.swift Sources/AgentXVoice/IdlePlay.swift Sources/AgentXVoice/OrbMath.swift Sources/AgentXVoice/Meets.swift Tests/Character/main.swift \
  -target "$TARGET"
"$out/character-tests"
swiftc -O -o "$out/pointer-play-tests" Sources/AgentXVoice/CharacterMath.swift Sources/AgentXVoice/CharacterSim.swift Sources/AgentXVoice/CharacterSimFrame.swift \
  Sources/AgentXVoice/PointerPlay.swift Sources/AgentXVoice/IdlePlay.swift Sources/AgentXVoice/OrbMath.swift Tests/PointerPlay/main.swift \
  -target "$TARGET"
"$out/pointer-play-tests"
swiftc -O -o "$out/idle-play-tests" Sources/AgentXVoice/CharacterMath.swift Sources/AgentXVoice/CharacterSim.swift Sources/AgentXVoice/CharacterSimFrame.swift \
  Sources/AgentXVoice/PointerPlay.swift Sources/AgentXVoice/IdlePlay.swift Sources/AgentXVoice/OrbMath.swift Tests/IdlePlay/main.swift \
  -target "$TARGET"
"$out/idle-play-tests"
swiftc -O -o "$out/play-tests" Sources/AgentXVoice/CharacterMath.swift Sources/AgentXVoice/PlayMath.swift \
  Sources/AgentXVoice/PlayActs.swift Sources/AgentXVoice/PlayMotion.swift Tests/Play/main.swift \
  -target "$TARGET"
"$out/play-tests"
swiftc -O -o "$out/play-motion-tests" Sources/AgentXVoice/CharacterMath.swift Sources/AgentXVoice/PlayMotion.swift \
  Tests/PlayMotion/main.swift -target "$TARGET"
"$out/play-motion-tests"
swiftc -O -o "$out/guide-tests" Sources/AgentXVoice/GuideMath.swift Tests/Guide/main.swift \
  -target "$TARGET"
"$out/guide-tests"
swiftc -O -o "$out/listen-again-tests" Sources/AgentXVoice/ListenAgain.swift Tests/ListenAgain/main.swift \
  -target "$TARGET"
"$out/listen-again-tests"
swiftc -O -o "$out/artifacts-tests" Sources/AgentXVoice/Artifacts.swift Sources/AgentXVoice/Markdown.swift \
  Tests/Artifacts/main.swift -target "$TARGET"
"$out/artifacts-tests"
swiftc -O -o "$out/markdown-tests" Sources/AgentXVoice/Markdown.swift Tests/Markdown/main.swift \
  -target "$TARGET"
"$out/markdown-tests"
swiftc -O -o "$out/floor-tests" Sources/AgentXVoice/Floor.swift Tests/Floor/main.swift \
  -target "$TARGET"
"$out/floor-tests"
swiftc -O -o "$out/artifacts-web-tests" Sources/AgentXVoice/Artifacts.swift Sources/AgentXVoice/Markdown.swift \
  Tests/ArtifactsWeb/main.swift -framework AppKit -framework WebKit -target "$TARGET"
port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
python3 Tests/ArtifactsWeb/serve.py "$port" Resources &
server=$!
trap 'kill $server 2>/dev/null' EXIT
for _ in $(seq 50); do curl -sf -o /dev/null "http://127.0.0.1:$port/AppIcon.png" && break; sleep 0.1; done
"$out/artifacts-web-tests" "$port"
