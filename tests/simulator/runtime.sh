#!/usr/bin/env bash
# Lädt iPadOS 15.5 von Apple und legt es dorthin, wo Xcode Simulatoren sucht.
set -euo pipefail
URL=https://devimages-cdn.apple.com/downloads/xcode/simulators/com.apple.pkg.iPhoneSimulatorSDK15_5-15.5.1.1653527639.dmg
W=$(mktemp -d); cd "$W"
df -h / | tail -1
curl -fsS --retry 3 -o sim.dmg "$URL"
mkdir mnt; hdiutil attach -quiet -nobrowse -mountpoint mnt sim.dmg
pkgutil --check-signature mnt/*.pkg | head -4 || true
pkgutil --expand mnt/*.pkg teile
hdiutil detach -quiet mnt; rm sim.dmg
ORT="/Library/Developer/CoreSimulator/Profiles/Runtimes/iOS 15.5.simruntime"
python3 - "$ORT" <<'PY'
import re, sys
p = 'teile/PackageInfo'
s = open(p).read()
s = re.sub(r'\s*install-location="[^"]*"', '', s)
s = s.replace('<pkg-info', f'<pkg-info install-location="{sys.argv[1]}"', 1)
open(p, 'w').write(s)
PY
pkgutil --flatten teile sim.pkg; rm -rf teile
sudo installer -pkg sim.pkg -target /
rm sim.pkg
sudo killall -9 com.apple.CoreSimulator.CoreSimulatorService 2>/dev/null || true
sleep 3
xcrun simctl list runtimes
