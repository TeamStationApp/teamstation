import { VOLUME_NAME } from './gpu'

/**
 * What a new GPU Droplet runs on first boot.
 *
 * DigitalOcean's NVIDIA image already has the driver and CUDA. This adds what
 * the auto-director needs on top: the corpus volume mounted where every
 * script expects it (formatted only if it is blank, because it is the one
 * thing that outlives the Droplet), FFmpeg, `uv`, and the branch's
 * `tools/autoDirector` checked out sparsely from the public repository. The
 * last line it writes is the marker `gpu up --wait` watches for.
 */

export const MOUNT = '/mnt/autodirector-corpus'
export const CHECKOUT = '/opt/autodirector/teamstation'
export const READY = '/var/lib/autodirector-ready'
const REPOSITORY = 'https://github.com/TeamStationApp/teamstation.git'

/** A branch name as it may appear in a shell line. */
export function safeBranch(branch: string): string {
  if (!/^[A-Za-z0-9._/-]+$/.test(branch)) {
    throw new Error(`refusing branch name ${JSON.stringify(branch)}`)
  }
  return branch
}

const DEVICE = `/dev/disk/by-id/scsi-0DO_Volume_${VOLUME_NAME}`

export function cloudInit(branch: string): string {
  const ref = safeBranch(branch)
  const device = DEVICE
  return [
    '#!/bin/bash',
    'set -euxo pipefail',
    'exec > /var/log/autodirector-init.log 2>&1',
    `for i in $(seq 1 60); do [ -e ${device} ] && break; sleep 2; done`,
    `blkid ${device} || mkfs.ext4 -q ${device}`,
    `mkdir -p ${MOUNT}`,
    `grep -q ${MOUNT} /etc/fstab || echo "${device} ${MOUNT} ext4 defaults,nofail,discard,noatime 0 2" >> /etc/fstab`,
    `mountpoint -q ${MOUNT} || mount ${MOUNT}`,
    'export DEBIAN_FRONTEND=noninteractive',
    'apt-get update -q',
    'apt-get install -yq ffmpeg git jq rsync',
    'curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin sh',
    `mkdir -p $(dirname ${CHECKOUT})`,
    `[ -d ${CHECKOUT} ] || git clone --depth 1 --filter=blob:none --sparse --branch ${ref} ${REPOSITORY} ${CHECKOUT}`,
    `git -C ${CHECKOUT} sparse-checkout set tools/autoDirector`,
    `if [ -f ${CHECKOUT}/tools/autoDirector/py/pyproject.toml ]; then (cd ${CHECKOUT}/tools/autoDirector/py && uv sync --extra gpu); fi`,
    `date -u +%FT%TZ > ${READY}`,
    ''
  ].join('\n')
}

/**
 * First boot for the CPU Droplet that serves a corpus copy: the volume is
 * mounted read-only, without replaying its journal, and never formatted, so
 * nothing on this Droplet can change the copy it serves.
 */
export function copySourceInit(): string {
  return [
    '#!/bin/bash',
    'set -euxo pipefail',
    'exec > /var/log/autodirector-init.log 2>&1',
    `for i in $(seq 1 60); do [ -e ${DEVICE} ] && break; sleep 2; done`,
    `mkdir -p ${MOUNT}`,
    `mountpoint -q ${MOUNT} || mount -o ro,noload ${DEVICE} ${MOUNT}`,
    'command -v rsync || (apt-get update -q && DEBIAN_FRONTEND=noninteractive apt-get install -yq rsync)',
    `date -u +%FT%TZ > ${READY}`,
    ''
  ].join('\n')
}
