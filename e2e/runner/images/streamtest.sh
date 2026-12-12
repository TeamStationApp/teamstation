#!/usr/bin/env bash
# The streamtest image's own part, run as root after stack.sh (image.mjs's
# STREAMTEST_IMAGE):
#
#   streamtest.sh <streamtest.json>
#
# It adds what an end-to-end stack (e2eStack.mjs) serves with: Caddy from its
# stable apt repository, left stopped until a stack writes its own
# Caddyfile, and teamstation's pinned FFmpeg build in /opt/ffmpeg, checked by
# its sha256 and refused unless it encodes HEVC with libx265 and decodes it.
# A stack copies that build into its clone when the ref pins the same one, so
# `scripts/testTools.mjs ffmpeg` finds it there and fetches nothing.
set -euo pipefail
CONFIG=$1
FFMPEG_URL=$(jq -r .ffmpeg.url "$CONFIG")
FFMPEG_SHA256=$(jq -r .ffmpeg.sha256 "$CONFIG")
export DEBIAN_FRONTEND=noninteractive

curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key |
  gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt \
  >/etc/apt/sources.list.d/caddy-stable.list
apt-get -o DPkg::Lock::Timeout=600 update -q
apt-get -o DPkg::Lock::Timeout=600 install -y -q caddy openssl
systemctl disable --now caddy

curl -fsSL -o /tmp/ffmpeg.tar.xz "$FFMPEG_URL"
echo "$FFMPEG_SHA256  /tmp/ffmpeg.tar.xz" | sha256sum -c --quiet -
rm -rf /opt/ffmpeg
install -d /opt/ffmpeg
tar -xf /tmp/ffmpeg.tar.xz -C /opt/ffmpeg --strip-components=1
rm -f /tmp/ffmpeg.tar.xz
echo "$FFMPEG_SHA256" >/opt/ffmpeg/sha256
# Read whole before grep, which stops at its match: with pipefail, ffmpeg's
# broken pipe would fail the check.
encoders=$(/opt/ffmpeg/bin/ffmpeg -hide_banner -encoders)
decoders=$(/opt/ffmpeg/bin/ffmpeg -hide_banner -decoders)
grep -q libx265 <<<"$encoders"
grep -qw hevc <<<"$decoders"

echo "streamtest image ready: $(caddy version | head -1), $(/opt/ffmpeg/bin/ffmpeg -hide_banner -version | head -1)"
