#!/bin/bash
# Build the native computer-use helper.
#
# Bundled as a .app even though it is a CLI: macOS only offers an
# Accessibility permission prompt to a bundled, signed binary, and a bare
# executable silently reads an empty tree instead — which looks exactly
# like an app with no controls.
#
#   build.sh [--icon IMAGE]
#
# The bundle's icon is what macOS shows on the helper's notification
# banners. It defaults to the AgentX logo in Resources/; --icon takes any
# PNG, JPEG or .icns instead (agentx desktop install passes
# notifications.local.icon from agentx.json).
set -euo pipefail
ICON=""
if [ "${1:-}" = "--icon" ]; then ICON="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"; fi
cd "$(dirname "$0")"
ICON="${ICON:-Resources/AppIcon.png}"

APP="build/AgentX Helper.app"
BIN="$APP/Contents/MacOS"
rm -rf build && mkdir -p "$BIN" "$APP/Contents/Resources"

# For this Mac's chip, Apple Silicon or Intel, macOS 12.3 or newer
# (ScreenCaptureKit's first release), with Swift 5.7 as on macOS 12 (#3673).
# AGENTX_VOICE_ARCHS picks the chips, as in apps/mac-voice/build.sh (#3888).
mkdir -p build/slices
SLICES=()
for arch in ${AGENTX_VOICE_ARCHS:-$(uname -m)}; do
  swiftc -O -o "build/slices/agentx-mac-helper-$arch" \
    Sources/AgentXHelper/*.swift \
    -framework AppKit -framework ApplicationServices -framework Vision -framework UserNotifications \
    -framework ScreenCaptureKit -framework CoreMedia -framework CoreImage -framework AVFoundation \
    -target "$arch-apple-macosx12.3"
  SLICES+=("build/slices/agentx-mac-helper-$arch")
done
lipo -create "${SLICES[@]}" -output "$BIN/agentx-mac-helper"
rm -rf build/slices

# The network that names icons (#3806); see icon-model/README.md.
cp Resources/icons.bin "$APP/Contents/Resources/icons.bin"

case "$ICON" in
  *.icns) cp "$ICON" "$APP/Contents/Resources/AppIcon.icns" ;;
  *)
    SET="build/AppIcon.iconset" && mkdir -p "$SET"
    for n in 16 32 128 256 512; do
      sips -s format png -z $n $n "$ICON" --out "$SET/icon_${n}x${n}.png" >/dev/null
      sips -s format png -z $((n * 2)) $((n * 2)) "$ICON" --out "$SET/icon_${n}x${n}@2x.png" >/dev/null
    done
    iconutil -c icns "$SET" -o "$APP/Contents/Resources/AppIcon.icns"
    rm -rf "$SET" ;;
esac

cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>AgentX Helper</string>
  <key>CFBundleIdentifier</key><string>tn.acme.agentx.helper</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundleExecutable</key><string>agentx-mac-helper</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>LSUIElement</key><true/>
  <key>NSCameraUsageDescription</key><string>AgentX reads your hand shape on this Mac when you ask it to watch you, for example in a game. No picture leaves your Mac.</string>
</dict>
PLIST
echo "</plist>" >> "$APP/Contents/Info.plist"

# Ad hoc by default, which holds a grant for this one build only; see
# AGENTX_SIGN_IDENTITY in apps/mac-voice/build.sh.
IDENTITY="${AGENTX_SIGN_IDENTITY:--}"
if [ "$IDENTITY" = "-" ]; then
  codesign --force --sign - --identifier tn.acme.agentx.helper "$APP" 2>/dev/null \
    || echo "warning: codesign failed; Accessibility grants will not stick across rebuilds"
  echo "note: ad-hoc signature; macOS asks again for Accessibility and Screen Recording after this install (set AGENTX_SIGN_IDENTITY to keep them)"
else
  codesign --force --sign "$IDENTITY" --identifier tn.acme.agentx.helper "$APP"
fi

echo "built: $APP"
echo "binary: $BIN/agentx-mac-helper"
