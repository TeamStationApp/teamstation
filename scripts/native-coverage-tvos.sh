#!/usr/bin/env bash
# Runs the Apple TV app's native suite on a simulator made for this run, and
# holds the changed native lines to 95%.
set -euo pipefail
base="$TS_COVERAGE_BASE"
git rev-parse -q --verify "$base^{commit}" >/dev/null || git fetch -q origin "$base"
xcodebuild -version
kinds="$(xcrun simctl list -j runtimes | node -e '
const { runtimes } = JSON.parse(require("fs").readFileSync(0, "utf8"))
const runtime = runtimes.filter(r => r.platform === "tvOS" && r.isAvailable && r.version.startsWith("27.")).pop()
if (runtime == null) throw new Error("No available tvOS 27 runtime")
const types = runtime.supportedDeviceTypes
console.log(types[types.length - 1].identifier + " " + runtime.identifier)')"
read -r kind runtime <<< "$kinds"
simulator="$(xcrun simctl create reduceMotionOff-native-tv "$kind" "$runtime")"
metro=''
finish() {
  if [[ -n "$metro" ]]; then kill "$metro" || true; fi
  xcrun simctl shutdown "$simulator" || true
  xcrun simctl delete "$simulator"
}
trap finish EXIT
echo "simulator $simulator $kind $runtime"
mkdir -p appletv/coverage
(cd appletv && exec node node_modules/react-native/cli.js start --port 8081) > appletv/coverage/metro.log 2>&1 &
metro=$!
for _ in $(seq 60); do
  if curl -fsS http://127.0.0.1:8081/status 2>/dev/null | grep -q running; then break; fi
  sleep 1
done
xcrun simctl boot "$simulator"
xcrun simctl bootstatus "$simulator" -b
export TV_SIMULATOR_UDID="$simulator"
bash appletv/scripts/test-native.sh
xcrun xcresulttool get test-results summary --path appletv/coverage/native-tests.xcresult | tee appletv/coverage/summary.json
node -e 'const fs=require("fs");const s=JSON.parse(fs.readFileSync("appletv/coverage/summary.json","utf8"));if(!(s.passedTests>0)||s.failedTests||s.skippedTests)throw new Error("Not every test ran and passed")'
node scripts/changed-line-check.cjs --base "$base" --counts appletv/coverage/native-counts.json --min 95 --report appletv/coverage/native-changed-lines.json --ext .m appletv/ios/TeamStationTV
cat appletv/coverage/native-changed-lines.json
