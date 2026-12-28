// The stack image: a Mason snapshot of a machine that stack.sh set up from
// stack.json. Its name carries a hash of stack.json and stack.sh, so
// changing either builds a new image on the next run, and an unchanged pair
// reuses it. stack.json's `build` is raised when the way an image is made
// changes.
//
// Every image is built on a `builderSize` machine, not a `size` one. A
// snapshot's minimum disk is its builder's, and Mason makes a machine from it
// only on a size with at least that disk. So the builder is the smallest size
// any machine made from the image has (4 cores, 8 GB), and every larger one
// can use it too. `builderSize` is in stack.json, so changing it names a new
// image.
//
// A variant is another image made the same way with more on top: the
// streamtest image is the stack one plus streamtest.sh's tools, set from
// streamtest.json. Its name carries the hash of all four files.
//
// Mason keeps a snapshot for its TTL after its last use (each machine made
// from it renews it), so an image made of older files, which nothing uses
// again, expires on its own.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { MasonError, requestOf } from '../mason/machines.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
export const IMAGE_JSON = join(HERE, 'stack.json')
export const IMAGE_SH = join(HERE, 'stack.sh')
export const STREAMTEST_JSON = join(HERE, 'streamtest.json')
export const STREAMTEST_SH = join(HERE, 'streamtest.sh')

/** The builder's disk floor: a VM host gives a VM 10 GB by default, which the image's packages nearly fill. DigitalOcean's 4-core sizes carry 160 GB. */
export const BUILDER_DISK_GB = 50

/** The image's settings. */
export const imageConfig = (file = IMAGE_JSON) =>
  JSON.parse(readFileSync(file, 'utf8'))

/** `<prefix><12 hex>`, from the contents of what the image is made of. */
const hashedName = (prefix, contents) => {
  const hash = createHash('sha256')
  contents.forEach((content, i) => {
    if (i > 0) hash.update('\0')
    hash.update(content)
  })
  return `${prefix}${hash.digest('hex').slice(0, 12)}`
}

/** `teamstation-e2e-stack-<12 hex>`, from what the image is made of. */
export function imageName(
  json = readFileSync(IMAGE_JSON),
  script = readFileSync(IMAGE_SH)
) {
  return hashedName('teamstation-e2e-stack-', [json, script])
}

/**
 * The stack image: stack.sh run with stack.json. `files` are copied to the
 * builder in order, and `command` makes the image from them.
 */
export const DAILY_IMAGE = {
  prefix: 'teamstation-e2e-stack-',
  files: [IMAGE_JSON, IMAGE_SH],
  command: 'bash /root/stack.sh /root/stack.json',
  label: 'stack.sh'
}

/** The streamtest image: the stack one, then streamtest.sh with streamtest.json. */
export const STREAMTEST_IMAGE = {
  prefix: 'teamstation-streamtest-',
  files: [IMAGE_JSON, IMAGE_SH, STREAMTEST_JSON, STREAMTEST_SH],
  command:
    'bash /root/stack.sh /root/stack.json && bash /root/streamtest.sh /root/streamtest.json',
  label: 'stack.sh or streamtest.sh'
}

/** A variant's image name, from its files' contents. */
export const variantName = variant =>
  hashedName(
    variant.prefix,
    variant.files.map(file => readFileSync(file))
  )

/** The name of a variant's image made to live in `place` (a region, and a cloud account), or of one made anywhere. */
export const placedName = (variant, place) =>
  `${variant === DAILY_IMAGE ? imageName() : variantName(variant)}${place == null ? '' : `-${place}`}`

/** How long an image builder may live: stack.sh takes some twenty minutes. */
export const BUILDER_TTL_MINUTES = 120

/** Every image builder's label, beside the caller's. */
export const BUILDER_LABEL = 'teamstation-image'

/** A snapshot is kept this long after its last use, the most Mason allows. */
export const IMAGE_TTL_HOURS = 720

/**
 * The image's name: the snapshot of that name, or a new one built on a
 * machine from the base image and destroyed after, whatever happened.
 * `variant` is DAILY_IMAGE unless named; `labels` are added to the builder's.
 * `remoteFor(id)` is the machine's ssh (remote.mjs). When another run is
 * building the same image, this one waits for it. `refuse(builder)`, once
 * the builder is ready, may answer an error that stops the build before
 * anything is snapshotted: a snapshot is reused by its name for as long as
 * it lives, so one Mason placed where it cannot be used is never taken.
 */
export async function imageSnapshot(
  machines,
  {
    name,
    remoteFor,
    say = () => {},
    variant = DAILY_IMAGE,
    labels = [],
    refuse = () => undefined,
    place,
    region
  }
) {
  // `place`: where the image must live (a region, and a cloud account), in its name, so an image of another place is never taken for it.
  // `region`: the region the builder is asked for, so its snapshot is taken where the image must live.
  const wanted = placedName(variant, place)
  const found = await machines.snapshot(wanted)
  if (found?.state === 'available') return wanted
  // Waited on by id: Mason answers a name only while its snapshot is being taken or available.
  if (found?.state === 'creating') {
    say(`waiting for ${wanted}, which another run is building`)
    await machines.waitSnapshot(found.id)
    return wanted
  }
  const config = imageConfig()
  say(`building ${wanted} from ${config.base}`)
  let builder
  try {
    builder = await machines.make(
      requestOf({
        purpose: `${name}: build the image ${wanted}`,
        labels: [BUILDER_LABEL, ...labels],
        ttlMinutes: BUILDER_TTL_MINUTES,
        size: config.builderSize,
        minDiskGb: BUILDER_DISK_GB,
        region
      }),
      { say, onCreated: made => (builder = made) }
    )
    const refused = refuse(builder)
    if (refused != null) throw refused
    const host = remoteFor(builder.id)
    await host.waitForSsh()
    for (const from of variant.files) {
      const copied = await host.copyTo(from, `/root/${basename(from)}`)
      if (copied.code !== 0)
        throw new Error(`copying ${from} failed: ${copied.stderr}`)
    }
    const made = await host.ssh(variant.command)
    if (made.code !== 0)
      throw new Error(`${variant.label} failed: ${made.stderr.slice(-2000)}`)
    let taken
    try {
      taken = await machines.takeSnapshot(builder.id, {
        name: wanted,
        ttlHours: IMAGE_TTL_HOURS,
        mode: 'stop'
      })
    } catch (error) {
      // Another run took the name first: its snapshot is the same image.
      if (
        !(error instanceof MasonError) ||
        error.status !== 409 ||
        !/is taken/.test(error.message)
      )
        throw error
      say(`${wanted} is being taken by another run; waiting for it`)
      taken = await machines.snapshot(wanted)
      if (taken == null)
        throw new Error(
          `${wanted} was taken by another run, which no longer has it`
        )
    }
    await machines.waitSnapshot(taken.id)
  } finally {
    if (builder != null) await machines.destroy(builder.id)
  }
  return wanted
}
