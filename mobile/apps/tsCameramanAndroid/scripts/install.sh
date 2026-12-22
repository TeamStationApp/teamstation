#!/usr/bin/env bash
# Builds, installs and grants the runtime permissions. With CAMERAMAN_APK set, installs that APK
# (a release build, say) instead of building the debug one.
#
# The permissions are granted rather than tapped because the system dialogs sit outside the app's
# accessibility hierarchy and a flow cannot see them — the same trap the iOS build documents.
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
require adb

DEVICE="$(resolveDevice)"
APK="${CAMERAMAN_APK:-}"
if [[ -z "$APK" ]]; then
  bash "$CAMERAMAN_ROOT/scripts/build.sh"
  APK="$CAMERAMAN_ROOT/app/build/outputs/apk/debug/app-debug.apk"
fi

log "Installing $(basename "$APK") on $DEVICE"
adb -s "$DEVICE" install -r "$APK" >/dev/null

for permission in CAMERA RECORD_AUDIO POST_NOTIFICATIONS BLUETOOTH_SCAN BLUETOOTH_CONNECT ACCESS_FINE_LOCATION; do
  adb -s "$DEVICE" shell pm grant "$CAMERAMAN_PACKAGE" "android.permission.$permission" || true
done
log "Installed and permitted"
