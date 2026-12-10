#!/usr/bin/env bash
# The daily integration run's machine, made once into a snapshot (image.mjs):
#
#   image.sh <image.json>
#
# Run as root on a fresh Ubuntu 24.04 droplet. It installs what `npm run
# test.integration` needs and nothing else: the apt packages image.json
# lists (build-essential is cargo's linker), Postgres from the PGDG
# repository on 127.0.0.1:5433 with `trust` for every role from 127.0.0.1
# only (tests make roles of their own; the droplet exposes no database
# port), Valkey on
# 127.0.0.1:6379, Node, and rustup with the toolchain the chat crypto crate
# pins. FFmpeg is not here: teamstation's own `scripts/testTools.mjs ffmpeg`
# installs the pinned build at run time.
#
# For end-to-end runs it adds Go (maestro-d is built from
# source on the droplet), Google Chrome stable (maestro-d's `chrome`), a
# user `runner` to drive browsers as (Chrome refuses to sandbox as root),
# and lets unprivileged user namespaces through AppArmor so the Chrome for
# Testing puppeteer installs keeps its sandbox too.
set -euo pipefail
CONFIG=$1
PG=$(jq -r .postgres "$CONFIG")
NODE=$(jq -r .node "$CONFIG")
RUST=$(jq -r .rust "$CONFIG")
GO=$(jq -r .go "$CONFIG")
export DEBIAN_FRONTEND=noninteractive

# A fresh droplet's first boot runs apt on its own (cloud-init, unattended
# upgrades). DPkg::Lock::Timeout waits for dpkg's lock but not the package
# lists', so wait for first boot, stop the upgrader, and retry the updates.
cloud-init status --wait >/dev/null 2>&1 || true
systemctl stop unattended-upgrades.service apt-daily.service apt-daily-upgrade.service 2>/dev/null || true
# Nor later, on a droplet made from the image: an unattended upgrade within
# its first hour restarted Postgres and the API mid-soak (needrestart, after
# libc), dropping every connection, which a test run must not see. A droplet
# keeps the packages the image was built with; a newer image is how they change.
systemctl disable --now apt-daily.timer apt-daily-upgrade.timer unattended-upgrades.service 2>/dev/null || true
printf 'APT::Periodic::Update-Package-Lists "0";\nAPT::Periodic::Unattended-Upgrade "0";\n' > /etc/apt/apt.conf.d/20auto-upgrades
apt_update() {
  for _ in $(seq 1 30); do
    apt-get -o DPkg::Lock::Timeout=600 update -q && return 0
    sleep 10
  done
  return 1
}

apt_update
apt-get -o DPkg::Lock::Timeout=600 install -y -q jq curl ca-certificates gnupg

install -d /usr/share/postgresql-common/pgdg
curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc \
  -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc
echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt noble-pgdg main" \
  >/etc/apt/sources.list.d/pgdg.list
apt_update
# shellcheck disable=SC2046
apt-get -o DPkg::Lock::Timeout=600 install -y -q "postgresql-$PG" \
  $(jq -r '.apt[]' "$CONFIG")

# The cluster the tests use: loopback only, every role trusted there.
CONF=/etc/postgresql/$PG/main
# The end-to-end stack's API workers, feed, ingest and stats builder each keep a
# pool, beside the scripts' own; the default 100 connections run out.
sed -i "s/^#\?port = .*/port = 5433/; s/^#\?listen_addresses = .*/listen_addresses = '127.0.0.1'/; s/^#\?max_connections = .*/max_connections = 400/" "$CONF/postgresql.conf"
cat >"$CONF/pg_hba.conf" <<'HBA'
local all postgres                peer
host  all all      127.0.0.1/32   trust
HBA
systemctl enable postgresql
systemctl restart postgresql

sed -i 's/^bind .*/bind 127.0.0.1/; s/^port .*/port 6379/' /etc/valkey/valkey.conf
systemctl enable valkey-server
systemctl restart valkey-server
# Scripts call Valkey's client by its Redis name.
[ -e /usr/local/bin/redis-cli ] || ln -s "$(command -v valkey-cli)" /usr/local/bin/redis-cli

curl -fsSL "https://nodejs.org/dist/v$NODE/node-v$NODE-linux-x64.tar.xz" -o /tmp/node.tar.xz
install -d /opt/node
tar -xf /tmp/node.tar.xz -C /opt/node --strip-components=1
ln -sf /opt/node/bin/node /opt/node/bin/npm /opt/node/bin/npx /usr/local/bin/

export RUSTUP_HOME=/opt/rust/rustup CARGO_HOME=/opt/rust/cargo
curl --proto '=https' --tlsv1.2 -fsSL https://sh.rustup.rs |
  sh -s -- -y --no-modify-path --profile minimal --default-toolchain "$RUST"
ln -sf /opt/rust/cargo/bin/cargo /opt/rust/cargo/bin/rustup /opt/rust/cargo/bin/rustc /usr/local/bin/
# The toolchain file names the targets; installing from it now keeps rustup
# from fetching them during every run.
install -d /tmp/toolchain
curl -fsSL https://raw.githubusercontent.com/TeamStationApp/teamstation/develop/crates/chat-crypto/rust-toolchain.toml \
  -o /tmp/toolchain/rust-toolchain.toml
(cd /tmp/toolchain && rustup toolchain install --no-self-update)

curl -fsSL "https://go.dev/dl/go$GO.linux-amd64.tar.gz" -o /tmp/go.tar.gz
rm -rf /usr/local/go && tar -C /usr/local -xzf /tmp/go.tar.gz
ln -sf /usr/local/go/bin/go /usr/local/bin/go

curl -fsSL https://dl.google.com/linux/linux_signing_key.pub |
  gpg --dearmor -o /usr/share/keyrings/google-chrome.gpg
echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] https://dl.google.com/linux/chrome/deb/ stable main" \
  >/etc/apt/sources.list.d/google-chrome.list
apt_update
apt-get -o DPkg::Lock::Timeout=600 install -y -q google-chrome-stable

echo 'kernel.apparmor_restrict_unprivileged_userns=0' >/etc/sysctl.d/60-e2e-userns.conf
sysctl -q --system

# Ubuntu packages ImageMagick 6, whose convert takes what scripts write as
# ImageMagick 7's `magick`.
printf '#!/bin/sh\nexec convert "$@"\n' >/usr/local/bin/magick
chmod 0755 /usr/local/bin/magick

# Scripts written on a Mac keep files under /private/tmp, which is /tmp there,
# and run lsof from /usr/sbin.
mkdir -p /private
[ -e /private/tmp ] || ln -s /tmp /private/tmp
[ -e /usr/sbin/lsof ] || ln -s /usr/bin/lsof /usr/sbin/lsof

id runner >/dev/null 2>&1 || useradd -m -s /bin/bash runner
# Scripts stop and start the store to test the API without it; runner may do
# that and nothing else as root.
printf 'runner ALL=(root) NOPASSWD: /usr/bin/systemctl stop valkey-server, /usr/bin/systemctl start valkey-server\n' >/etc/sudoers.d/runner-valkey
chmod 0440 /etc/sudoers.d/runner-valkey
visudo -cq
# The runner builds the chat crypto crate, so cargo's home is its to write.
chown -R runner /opt/rust

psql -h 127.0.0.1 -p 5433 -U postgres -tAc 'select 1' >/dev/null
redis-cli -p 6379 ping >/dev/null
echo "image ready: postgres $PG, node $NODE, rust $RUST, go $GO, $(google-chrome --version)"
