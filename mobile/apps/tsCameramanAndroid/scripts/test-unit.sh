#!/usr/bin/env bash
# The JVM suites of the app and the shared :streamcore library. No device, no network, no camera.
#
# COVERAGE=1 also writes each module's debug JaCoCo XML report with Kover and holds the lines this
# branch changed in each module to 90%, through the repository's changed-line gate.
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
cd "$CAMERAMAN_ROOT"

# The unit build carries two distinct DSNs, a log one and a crash one, so the cases that start
# AppLog and SentrySetup with their BuildConfig defaults can tell which DSN each one used. Both are
# fake: nothing resolves them, and app/src/test/resources/robolectric.properties keeps
# CameramanApplication from starting either before a test.
export TS_SENTRY_DSN=https://log@logs.example.test/101
export TS_SENTRY_CRASH_DSN=https://crash@sentry.example.test/2

if [ -z "${COVERAGE:-}" ]; then
  log "Running unit tests"
  ./gradlew :app:testDebugUnitTest :streamcore:testDebugUnitTest --console=plain
  exit 0
fi

log "Running unit tests with coverage"
./gradlew :app:testDebugUnitTest :streamcore:testDebugUnitTest \
  :app:koverXmlReportDebug :streamcore:koverXmlReportDebug --console=plain

TOP="$(git rev-parse --show-toplevel)"
STREAMCORE_ROOT="$CAMERAMAN_ROOT/../common/android/streamcore"
APP_SOURCES="$CAMERAMAN_ROOT/app/src/main/kotlin/app/teamstation/cameraman"
STREAMCORE_SOURCES="$STREAMCORE_ROOT/src/main/kotlin/app/teamstation/streamcore"
OBSERVABILITY_ROOT="$CAMERAMAN_ROOT/../common/android/observability"

# The GL renderer and the Camera2 session need a device's EGL and camera, and SentryTest's native
# crash needs the device's library; the gate holds the logic they call into. Device event control
# (eventcontrol/, and the scoreboard and settings code it drives) is under app/src/main and held
# like the rest. A branch that changed nothing in a module passes for that module.
log "Changed-line coverage: app"
node "$TOP/scripts/changed-line-check.cjs" \
  --jacoco "$CAMERAMAN_ROOT/app/build/reports/kover/reportDebug.xml" \
  --source-root "$CAMERAMAN_ROOT/app/src/main/kotlin" \
  --ext .kt \
  --allow-empty \
  --exclude "$APP_SOURCES/sentry/SentryTest.kt" \
  "$CAMERAMAN_ROOT/app/src/main" \
  || fail "changed lines in the app are under 90% covered"

log "Changed-line coverage: streamcore"
node "$TOP/scripts/changed-line-check.cjs" \
  --jacoco "$STREAMCORE_ROOT/build/reports/kover/reportDebug.xml" \
  --source-root "$STREAMCORE_ROOT/src/main/kotlin" \
  --ext .kt \
  --allow-empty \
  --exclude "$STREAMCORE_SOURCES/gl" \
  --exclude "$STREAMCORE_SOURCES/capture/CameraSession.kt" \
  "$STREAMCORE_ROOT/src/main" \
  || fail "changed lines in streamcore are under 90% covered"

# The observability sources shared with TeamStation's native host (NativeSentryPrivacy) are
# compiled into the app, so the app's report holds them.
log "Changed-line coverage: shared observability"
node "$TOP/scripts/changed-line-check.cjs" \
  --jacoco "$CAMERAMAN_ROOT/app/build/reports/kover/reportDebug.xml" \
  --source-root "$OBSERVABILITY_ROOT/src/main/kotlin" \
  --ext .kt \
  --allow-empty \
  "$OBSERVABILITY_ROOT/src/main/kotlin" \
  || fail "changed lines in the shared observability sources are under 90% covered"
log "Tests passed"
