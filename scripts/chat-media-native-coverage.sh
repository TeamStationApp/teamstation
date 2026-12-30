#!/bin/sh
# The iPhone's half of a chat video's poster, ChatVideoPosterFrame.m, and of
# saving a chat's photos, ChatPhotoSave.m: builds the checks of each
# (ios/TeamStationTests/ChatVideoPosterTests.m and ChatPhotoSaveTests.m) for
# Mac Catalyst with source coverage, runs them, the first against videos made
# here and the second with a photo library of its own, and holds the files'
# changed lines to 90%. Needs macOS with Xcode, ffmpeg, and the base commit in
# TS_COVERAGE_BASE. The Android half is Gradle's :app:chatVideoPosterCoverage
# and :app:chatPhotosCoverage.
set -eu
cd "$(dirname "$0")/.."
: "${TS_COVERAGE_BASE:?the branch base (git merge-base origin/develop HEAD)}"
out=$(mktemp -d "${TMPDIR:-/tmp}/chat-media.XXXXXX")
echo "Writing to $out"
video() { ffmpeg -loglevel error -y "$@"; }
h264="-c:v libx264 -pix_fmt yuv420p -g 300 -sc_threshold 0"

video -f lavfi -i color=red:s=960x540:r=30:d=0.5 \
  -f lavfi -i color=green:s=960x540:r=30:d=5.5 \
  -filter_complex concat=n=2 $h264 "$out/one-key-frame.mp4"
video -f lavfi -i color=red:s=640x360:r=30:d=0.3 \
  -f lavfi -i color=green:s=640x360:r=30:d=0.4 \
  -f lavfi -i color=red:s=640x360:r=30:d=0.3 \
  -filter_complex concat=n=3 $h264 "$out/short.mp4"
# Upright, blue is over red. It is stored lying on its side, to be turned back.
video -f lavfi -i color=blue:s=540x480:r=30:d=3 \
  -f lavfi -i color=red:s=540x480:r=30:d=3 \
  -filter_complex "vstack,transpose=cclock" $h264 "$out/lying.mp4"
video -display_rotation -90 -i "$out/lying.mp4" -c copy "$out/turned.mp4"
video -f lavfi -i "color=gray:s=960x960:r=30:d=2,noise=alls=100:allf=t" \
  $h264 -crf 10 "$out/noise.mp4"
echo 'not a video' > "$out/broken.mp4"

sdk=$(xcrun --sdk macosx --show-sdk-path)
# checks <file in ChatMedia> <its checks> <framework…>: builds and runs them,
# with the folder of the videos, and adds the file's lines to lcov.info
checks() {
  file=ios/TeamStation/ChatMedia/$1.m tests=ios/TeamStationTests/$2.m
  shift 2
  frameworks=""
  for framework in "$@"; do frameworks="$frameworks -framework $framework"; done
  xcrun clang -target "$(uname -m)-apple-ios18.0-macabi" -isysroot "$sdk" \
    -iframework "$sdk/System/iOSSupport/System/Library/Frameworks" \
    -fobjc-arc -g -O0 -Wall -fprofile-instr-generate -fcoverage-mapping \
    -framework Foundation $frameworks "$file" "$tests" -o "$out/checks"
  LLVM_PROFILE_FILE="$out/checks.profraw" "$out/checks" "$out"
  xcrun llvm-profdata merge -sparse "$out/checks.profraw" -o "$out/checks.profdata"
  xcrun llvm-cov export -format=lcov -instr-profile "$out/checks.profdata" \
    "$out/checks" "$file" >> "$out/lcov.info"
}
checks ChatVideoPosterFrame ChatVideoPosterTests \
  AVFoundation CoreMedia CoreGraphics ImageIO
checks ChatPhotoSave ChatPhotoSaveTests Photos UniformTypeIdentifiers
node -e "
const { readFileSync, writeFileSync } = require('node:fs')
const { relative, resolve } = require('node:path')
const { lcovCounts } = require('./scripts/changed-line-coverage.cjs')
const [from, to] = process.argv.slice(1)
const counts = lcovCounts(readFileSync(from, 'utf8'))
writeFileSync(to, JSON.stringify(Object.fromEntries(
  Object.entries(counts).map(([file, lines]) => [relative('', resolve(file)), lines])
)))
" "$out/lcov.info" "$out/counts.json"
node scripts/changed-line-check.cjs --base "$TS_COVERAGE_BASE" \
  --counts "$out/counts.json" --ext .m \
  ios/TeamStation/ChatMedia
