// A simulator or emulator, made on a Mason node, for a role whose spec says
// `simulator: 'allowed'` and that no free physical device meets, through the
// Mason client's `catalog`, `createDevice` and `deleteDevice` (maestro-d's
// calls, as the client keeps them). classes.json maps a device class to its
// iOS simulator type or Android AVD profile. The node's catalog
// (`device catalog --hub H --available`) says whether it can make one; `device create --platform ios --type <type> --hub H` or
// `--platform android --profile <profile> --hub H` makes and boots it, under
// a name of the run's (`e2e-<run>-<role>`), and it is deleted at release,
// whatever ended the run. A hub that shares only the devices its config.json
// lists answers a create with a refusal ("this hub shares only config.json
// <devices>"), and one that shares none "this hub shares only nothing; a
// remote caller cannot create … (FORBIDDEN)": it cannot make a simulator, so
// the next hub is asked, and with none left the role is blocked, never a
// harness error.
import { readFileSync } from 'node:fs'

import { needOf } from './capabilities.mjs'
import { leaseDevice } from './mesh.mjs'
import { Blocked } from './secrets.mjs'

/**
 * Whether a hub refused a device create because it shares only the devices
 * its config.json lists, or none ("shares only nothing"), or answered a
 * remote caller's create FORBIDDEN: no device available there, not a fault.
 */
export const sharesOnlyConfigDevices = error => {
  const message = String(error?.message ?? error)
  return (
    /\bshares only\b/i.test(message) ||
    (error?.code === 'FORBIDDEN' && /\bcannot create\b/i.test(message))
  )
}

export const CLASSES = JSON.parse(
  readFileSync(new URL('./classes.json', import.meta.url), 'utf8')
)

/** What `createDevice` is asked for a class on a hub whose catalog is `catalog`, or undefined when it cannot make one. */
export function createOptions(
  deviceClass,
  catalog,
  { name, hub },
  classes = CLASSES
) {
  const wanted = classes[deviceClass]
  if (wanted == null) return undefined
  if (wanted.platform === 'ios') {
    const types = catalog?.ios?.deviceTypes ?? []
    const exact = types.find(type => type.name === wanted.type)
    const family = types
      .filter(type => type.productFamily === wanted.family)
      .at(-1)
    const type = exact ?? family
    if (
      type == null ||
      (catalog.ios.runtimes ?? []).every(runtime => runtime.available === false)
    )
      return undefined
    return { platform: 'ios', name, type: type.name, hub, boot: true }
  }
  const profiles = catalog?.android?.profiles ?? []
  const images = catalog?.android?.images ?? []
  if (
    !profiles.includes(wanted.profile) ||
    !images.some(image => image.installed)
  )
    return undefined
  return { platform: 'android', name, profile: wanted.profile, hub, boot: true }
}

/**
 * Makes a simulator or emulator for the role on the first of `hubs` that can
 * (they come least leased first), leases it, and answers it with a release
 * that also deletes it. Blocks when no hub can make one.
 */
export async function createFallback(
  maestro,
  { role, needs, run, hubs, ttlSec, holder, say = () => {}, timers }
) {
  const need = needOf(needs)
  const name = `e2e-${run}-${role}`
  // Hubs that refused the create: they share only their config.json devices.
  const refused = []
  for (const hub of hubs) {
    let catalog
    try {
      catalog = await maestro.catalog({ hub, available: true })
    } catch (error) {
      say(`${hub}'s catalog did not answer: ${error.message}`)
      continue
    }
    const options = createOptions(need.class, catalog, { name, hub })
    if (options == null) continue
    say(
      `device create --platform ${options.platform} --name ${name} ${options.type == null ? `--profile ${options.profile}` : `--type '${options.type}'`} --hub ${hub}`
    )
    let made
    try {
      made = await maestro.createDevice(options)
    } catch (error) {
      if (!sharesOnlyConfigDevices(error)) throw error
      say(`${hub} makes no simulators for this run: ${error.message}`)
      refused.push(hub)
      continue
    }
    let leased
    try {
      leased = await leaseDevice(maestro, made, { ttlSec, holder, timers })
    } catch (error) {
      await maestro.deleteDevice(made.id).catch(() => undefined)
      throw error
    }
    return {
      ...leased,
      created: true,
      release: async () => {
        try {
          await leased.release()
        } finally {
          await maestro.deleteDevice(made.id)
          say(`device delete ${made.id}`)
        }
      }
    }
  }
  const why =
    refused.length === 0
      ? ''
      : `; ${refused.join(', ')} refused to make one (${refused.length === 1 ? 'it shares' : 'they share'} only config.json devices, or none)`
  throw new Blocked(
    `no free physical ${[need.class, ...need.features].join(' ')}, and no hub can make a simulator for it (asked: ${hubs.join(', ')}${why})`
  )
}
