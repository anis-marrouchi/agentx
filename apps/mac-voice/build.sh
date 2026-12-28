#!/bin/bash
# Build AgentX Voice into a .app bundle.
#
# swiftc directly, not SwiftPM: a CommandLineTools-only install ships a
# broken PackageDescription ManifestAPI, and this target has no
# dependencies, so the package manager buys nothing here.
#
# The .app wrapper is not cosmetic — macOS grants microphone access to
# bundles with an Info.plist, so a bare executable can never get a TCC
# prompt and will fail with an inscrutable silence instead.
set -euo pipefail
cd "$(dirname "$0")"

APP="build/AgentX Voice.app"
BIN="$APP/Contents/MacOS"
rm -rf build && mkdir -p "$BIN" "$APP/Contents/Resources"

# For this Mac's chip, Apple Silicon or Intel, macOS 12 or newer (#3673).
# macOS 12 is the oldest that compiles: it is also the newest an older
# Intel Mac runs, with Swift 5.7, so the sources keep to that compiler
# (Sources/AgentXVoice/Compat.swift). AGENTX_VOICE_ARCHS="arm64 x86_64"
# makes one app for both; it needs a toolchain that still has the Intel
# Swift libraries, which Command Line Tools 27 does not (#3888).
MIN_MACOS=12.0
ARCHS="${AGENTX_VOICE_ARCHS:-$(uname -m)}"
FRAMEWORKS=(-framework AppKit -framework AVFoundation -framework Carbon -framework CoreML -framework SwiftUI -framework Vision)
mkdir -p build/slices
# Builds one executable for every arch in ARCHS and joins them with lipo.
universal() {
  local out="$1"; shift
  local slices=()
  for arch in $ARCHS; do
    swiftc -O -o "build/slices/$(basename "$out")-$arch" "$@" -target "$arch-apple-macosx$MIN_MACOS"
    slices+=("build/slices/$(basename "$out")-$arch")
  done
  lipo -create "${slices[@]}" -output "$out"
}

universal "$BIN/AgentXVoice" Sources/AgentXVoice/*.swift "${FRAMEWORKS[@]}"

# The on-device models from a terminal: fetch them, transcribe a file, see
# where a turn would end. Same sources as the app; the models themselves
# are downloaded on first use into ~/.agentx/models, never bundled.
universal "$BIN/agentx-voice-local" \
  Sources/AgentXVoice/ModelStore.swift Sources/AgentXVoice/SileroVAD.swift \
  Sources/AgentXVoice/Parakeet.swift Sources/AgentXVoice/TurnEnd.swift Tools/LocalSTT/main.swift \
  -framework CoreML
rm -rf build/slices

cp Resources/Info.plist "$APP/Contents/Info.plist"

# Geist and Geist Mono (#2107), copies of the dashboard's src/web/public/fonts
# kept here because `agentx desktop install` builds from apps/mac-voice
# alone, with their OFL licence. Brand.registerFonts loads them at launch;
# without them the app keeps the system font.
cp Resources/Fonts/* "$APP/Contents/Resources/"

# The AgentX version and commit, so the menu and `agentx desktop status`
# can tell which build this is. `agentx desktop install` passes them; a
# build from a checkout reads package.json and git.
VERSION="${AGENTX_VERSION:-$(sed -n 's/^  "version": "\(.*\)",$/\1/p' ../../package.json 2>/dev/null | head -n 1)}"
COMMIT="${AGENTX_COMMIT:-$(git rev-parse --short HEAD 2>/dev/null || true)}"
if [ -n "$VERSION" ]; then
  /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $VERSION" -c "Set :CFBundleVersion $VERSION" "$APP/Contents/Info.plist"
fi
if [ -n "$COMMIT" ]; then
  /usr/libexec/PlistBuddy -c "Add :AgentXCommit string $COMMIT" "$APP/Contents/Info.plist"
fi

# The AX symbol (written by scripts/gen-icons.ts), as Finder and the
# permission prompts show it.
SET="build/AppIcon.iconset" && mkdir -p "$SET"
for n in 16 32 128 256 512; do
  sips -s format png -z $n $n Resources/AppIcon.png --out "$SET/icon_${n}x${n}.png" >/dev/null
  sips -s format png -z $((n * 2)) $((n * 2)) Resources/AppIcon.png --out "$SET/icon_${n}x${n}@2x.png" >/dev/null
done
iconutil -c icns "$SET" -o "$APP/Contents/Resources/AppIcon.icns"
rm -rf "$SET"

# Signing. Unsigned bundles get a fresh TCC identity on every launch. An
# ad-hoc signature (the default) holds only for this one build: macOS keys
# a permission to the build's hash, so every new build is asked again for
# the microphone and Screen Recording. AGENTX_SIGN_IDENTITY names a
# code-signing certificate in the keychain (a self-signed one is enough)
# whose permissions carry over to the next build.
IDENTITY="${AGENTX_SIGN_IDENTITY:--}"
# The helper tool first: an Intel slice comes out of the linker unsigned,
# and a bundle will not sign over an unsigned executable inside it.
codesign --force --sign "$IDENTITY" "$BIN/agentx-voice-local" 2>/dev/null || true
if [ "$IDENTITY" = "-" ]; then
  codesign --force --sign - --identifier tn.acme.agentx.voice "$APP" 2>/dev/null \
    || echo "warning: codesign failed; expect repeated microphone prompts"
  echo "note: ad-hoc signature; macOS asks again for the microphone and Screen Recording after this install (set AGENTX_SIGN_IDENTITY to keep them)"
else
  codesign --force --sign "$IDENTITY" --identifier tn.acme.agentx.voice "$APP"
fi

echo "built: $APP"
echo "run:   open \"$APP\"     (or ./build/AgentX\\ Voice.app/Contents/MacOS/AgentXVoice for logs)"
