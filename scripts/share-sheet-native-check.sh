#!/bin/sh
# The iPhone's share sheet, ShareSheet.mm: builds its checks
# (ios/TeamStationTests/ShareSheetTests.mm) for Mac Catalyst and runs them.
# Needs macOS with Xcode. The lines that find the app's own window and open a
# real sheet are not reached here: the end-to-end tests on a phone run them.
set -eu
cd "$(dirname "$0")/.."
out=$(mktemp -d "${TMPDIR:-/tmp}/share-sheet.XXXXXX")
sdk=$(xcrun --sdk macosx --show-sdk-path)
xcrun clang -target "$(uname -m)-apple-ios18.0-macabi" -isysroot "$sdk" \
  -iframework "$sdk/System/iOSSupport/System/Library/Frameworks" \
  -x objective-c++ -std=c++20 -fobjc-arc -g -O0 -Wall \
  -framework Foundation -framework UIKit -lc++ \
  ios/TeamStation/ShareSheet.mm ios/TeamStationTests/ShareSheetTests.mm \
  -o "$out/checks"
"$out/checks"
rm -r "$out"
