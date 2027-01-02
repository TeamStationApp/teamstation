// TeamStation's reading of a hub device's capabilities. maestro-d stores
// each device's `capabilities` JSON as its host's config.json writes it and
// gives it no meaning. The generic capabilities sit at its top level; the one
// TeamStation-specific capability sits under the `teamstation` key, on the
// devices the bench webcam can see, and reads as the feature `bench-webcam`:
//
//   "capabilities": { "class": "ios-phone", "features": ["camera", "gpu"], "teamstation": { "benchWebcam": true } }
//
// Another installation may put any other keys beside these; they are ignored.
// Most features are set by hand in the configured `features`, and nothing
// checks them: `camera`, `microphone`, `push`, `gpu`, `keyboard-hardware`,
// `appearance`, `stopwatch`, `webcam`, `apple-music` and `tv-picture`, which
// says that an HDMI capture card is attached to this TV. Two come from a
// field of Mason's listing alone, and a configured `features` entry naming
// one is ignored: `network-shaping`, when it says `trafficShaping: true`
// (Mason or maestro-d has a traffic shaper configured for it, for
// setTrafficShape); and `memory-profiling`, when it says
// `memoryProfiling: true`, which is not in Mason yet (requested in mason#72).
// The README's "Device capabilities" says what each one promises.
// A device with no `class` matches nothing. A role's needs (from the spec,
// through the harness's normalizedNeeds) are one device class and the
// features it must have.

export const KEY = 'teamstation'

/** The feature a device has when TeamStation's key says the bench webcam sees it. */
export const BENCH_WEBCAM = 'bench-webcam'

export const DEVICE_CLASSES = [
  'ios-phone',
  'ipad',
  'android-phone',
  'android-tablet',
  'apple-tv'
]

/** The feature a device has when its listing says `trafficShaping: true`. */
export const NETWORK_SHAPING = 'network-shaping'

/** The feature set by hand on the TV whose HDMI capture card the testing secret `benchTv` names: the tests read its picture from the card. */
export const TV_PICTURE = 'tv-picture'

/** The feature a device has when its listing says `memoryProfiling: true`: Mason samples its per-process memory. Not in Mason yet (mason#72). */
export const MEMORY_PROFILING = 'memory-profiling'

/** The features the Mason listing's own fields give, by field: never read from the configured `features`. */
export const LISTED_FEATURES = {
  trafficShaping: NETWORK_SHAPING,
  memoryProfiling: MEMORY_PROFILING
}

/** What a role short of it is Blocked on, naming it (masonGap): what Mason must do for a physical device, listed or, for `appearance`, set by hand, and the hand-set `tv-picture`, which no wait brings to a TV without a card. */
export const MASON_FEATURES = [
  NETWORK_SHAPING,
  'appearance',
  TV_PICTURE,
  MEMORY_PROFILING
]

/** Older specs' words for a class, read until M4 converts them. */
const CLASS_ALIASES = { ios: 'ios-phone', android: 'android-phone' }

const isObject = value =>
  value != null && typeof value === 'object' && !Array.isArray(value)

/** The device's class and features, or undefined when it names no class. */
export function capabilitiesOf(device) {
  const blob = device?.capabilities
  if (!isObject(blob) || typeof blob.class !== 'string') return undefined
  // The listed features come from the listing's own fields alone: a configured network-shaping may name a phone no shaper serves.
  const listed = Object.values(LISTED_FEATURES)
  const features = Array.isArray(blob.features)
    ? blob.features.filter(
        feature => typeof feature === 'string' && !listed.includes(feature)
      )
    : []
  const own = blob[KEY]
  if (
    isObject(own) &&
    own.benchWebcam === true &&
    !features.includes(BENCH_WEBCAM)
  )
    features.push(BENCH_WEBCAM)
  for (const [field, feature] of Object.entries(LISTED_FEATURES)) {
    if (device[field] === true && !features.includes(feature))
      features.push(feature)
  }
  return { class: blob.class, features }
}

/** A role's needs as one class and the features beside it. */
export function needOf(needs) {
  const words = needs.map(word => CLASS_ALIASES[word] ?? word)
  const classes = words.filter(word => DEVICE_CLASSES.includes(word))
  if (classes.length !== 1)
    throw new Error(
      `a role names one device class, not ${classes.length === 0 ? 'none' : classes.join(' and ')} (${needs.join(', ')})`
    )
  return {
    class: classes[0],
    features: [...new Set(words.filter(word => !DEVICE_CLASSES.includes(word)))]
  }
}

/** Whether the device is of the role's class and has every feature it needs. */
export function matches(device, needs) {
  const own = capabilitiesOf(device)
  if (own == null) return false
  const need = needOf(needs)
  return (
    own.class === need.class &&
    need.features.every(feature => own.features.includes(feature))
  )
}

/** The words a blocked run names its role by: `ios-phone camera`. */
export const describeNeed = needs => {
  const need = needOf(needs)
  return [need.class, ...need.features].join(' ')
}

/**
 * Why the roles that must have a physical device (`roles`: no simulator can
 * serve them) could never be met because the mesh's devices lack a Mason
 * feature (MASON_FEATURES), or undefined. `mesh` is the mesh's physical
 * devices, each its own, excluded or not: a shortfall excludeDevices makes
 * keeps its own reason. A role needing a Mason feature is checked twice,
 * each a gap when `have < wanted` and `have < base` (some device that could
 * serve the role lacks only that feature):
 *
 * - its own needs: `wanted` the roles with the same needs, `have` the
 *   devices matching them, `base` those matching its needs without its
 *   Mason features;
 * - the class's devices with its Mason features, which every role of the
 *   class needing them competes for whatever else it needs (an
 *   `ios-phone network-shaping` and an `ios-phone network-shaping camera`
 *   want two shaped phones): `wanted` those roles, `have` the devices of the
 *   class with the Mason features, `base` the devices of the class.
 *
 * With no device of the base need, or every one already having the
 * feature, the ordinary reasons apply. `also(role)` is added to the reason
 * (the scheduler's ", and no simulator slots").
 */
export function masonGap(roles, mesh, hubs, also = () => '') {
  const count = needs => mesh.filter(device => matches(device, needs)).length
  /** The gap's reason for `wanted` roles of `baseNeeds` with `mason`, or undefined. */
  const gapOf = (role, mason, baseNeeds, wanted) => {
    const base = count(baseNeeds)
    const have = count([...baseNeeds, ...mason])
    if (have >= wanted || have >= base) return undefined
    // The feature named: the first the base devices are short of on its own, else the role's first.
    const feature =
      mason.find(one => count([...baseNeeds, one]) < Math.min(wanted, base)) ??
      mason[0]
    const what = baseNeeds.join(' ')
    const reason =
      have === 0
        ? `no physical ${what} on the mesh has ${mason.join(' and ')}`
        : `needs ${wanted} physical ${what} at once; the mesh has ${have} with ${mason.join(' and ')}`
    return `mason-gap:${feature}: ${reason} (asked: ${hubs})${also(role)}`
  }
  for (const role of roles) {
    const need = needOf(role.needs)
    const mason = need.features.filter(feature =>
      MASON_FEATURES.includes(feature)
    )
    if (mason.length === 0) continue
    const own = describeNeed(role.needs)
    const same = roles.filter(other => describeNeed(other.needs) === own).length
    const rivals = roles.filter(other => {
      const theirs = needOf(other.needs)
      return (
        theirs.class === need.class &&
        mason.every(feature => theirs.features.includes(feature))
      )
    }).length
    const gap =
      gapOf(
        role,
        mason,
        [
          need.class,
          ...need.features.filter(feature => !MASON_FEATURES.includes(feature))
        ],
        same
      ) ?? gapOf(role, mason, [need.class], rivals)
    if (gap != null) return gap
  }
  return undefined
}

/** The maestro-d platform a class runs on, and the Mason platform its builds are for. */
export function platformOf(deviceClass) {
  if (deviceClass === 'apple-tv') return { platform: 'ios', builds: 'tvos' }
  if (deviceClass === 'ios-phone' || deviceClass === 'ipad')
    return { platform: 'ios', builds: 'ios' }
  if (deviceClass.startsWith('android-'))
    return { platform: 'android', builds: 'android' }
  return undefined
}
