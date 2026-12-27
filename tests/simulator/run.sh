#!/usr/bin/env bash
set -euo pipefail
OUT=/tmp/trak-sim; mkdir -p "$OUT"
npx vite preview --port 4391 --host 127.0.0.1 --strictPort > "$OUT/server.txt" 2>&1 &
SERVER=$!; trap 'kill $SERVER' EXIT # beide Server
npx vite build -c tests/simulator/seite/vite.config.ts
node tests/simulator/seite/server.ts tests/simulator/seite/dist "$OUT/bildnummern.json" 4392 &
SERVER="$SERVER $!"
ID=$(xcrun simctl create Trak com.apple.CoreSimulator.SimDeviceType.iPad-Air-2 com.apple.CoreSimulator.SimRuntime.iOS-15-5)
xcrun simctl boot "$ID"; xcrun simctl bootstatus "$ID"
xcrun simctl addmedia "$ID" public/beispiele/fall.mp4
command -v xcodegen >/dev/null || brew install -q xcodegen
cd tests/simulator; xcodegen -q
xcodebuild test -project TrakSim.xcodeproj -scheme TrakSim -destination "id=$ID" -resultBundlePath "$OUT/ergebnis.xcresult" \
  CODE_SIGNING_ALLOWED=NO > "$OUT/xcodebuild.txt" 2>&1 && R=0 || R=$?
grep -E "Test Case|error:|Failing|SUCCEEDED|FAILED" "$OUT/xcodebuild.txt" | head -60
echo "──────── Protokoll"; cat "$OUT/log.txt" || true
exit $R
