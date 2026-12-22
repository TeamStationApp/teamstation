// A browser row's browsers, leased from the Mason mesh: the runner never
// starts a browser of its own for a row. The spec's browser need names the
// features a browser must carry (featuresFor); the mesh lists its browsers
// (`platform web`, `kind browser`) with the features each has. A row leases
// the free browser that carries every feature and the fewest others, never
// a GPU browser for a generic row (its pixels differ); among
// equals, the one on the node with fewer active leases, then by id. The
// runner asks the mesh before it makes a stack (browserGap), and leases the
// first browser before the scenario starts, so a row the mesh cannot serve
// is Blocked `runner:needs-mason-browser:<features>` before anything costly
// runs; each further `ctx.browser()` leases one more. Every lease is renewed
// at two thirds of its window and released, by its lease, when the session
// closes or the run ends, which frees the browser for the row's next lease.
import {
  isExcluded,
  isFree,
  leaseFirstFree,
  leasesByHub,
  nodeOf
} from './mesh.mjs'
import { Blocked } from './secrets.mjs'

/** The Blocked reason's prefix for a browser row the mesh cannot serve. */
export const BROWSER_GAP = 'runner:needs-mason-browser'

/** The browser codecs a decoder feature serves. */
const DECODED = new Set(['h264', 'aac', 'hevc'])

/**
 * The mesh features a browser need asks for, sorted: `gpu` for a GPU,
 * `videoDecode` for video or any codec it plays, and `hevc` for HEVC. A
 * need with none is served by any browser (generic).
 */
export function featuresFor(need) {
  const needs = need?.needs ?? []
  const codecs = need?.codecs ?? []
  const features = new Set()
  if (needs.includes('gpu')) features.add('gpu')
  if (
    needs.includes('video') ||
    [...needs, ...codecs].some(name => DECODED.has(name))
  )
    features.add('videoDecode')
  if ([...needs, ...codecs].includes('hevc')) features.add('hevc')
  return [...features].sort()
}

/** The features, as a Blocked reason or a log line names them. */
export const featureText = features =>
  features.length === 0 ? 'generic' : features.join('+')

/** Whether the device is one of the mesh's browsers. */
export const isBrowser = device =>
  device?.platform === 'web' && device?.kind === 'browser'

/** The features the mesh lists for a device. */
const featuresOf = device =>
  Array.isArray(device?.features) ? device.features.map(String) : []

/**
 * Whether a browser can serve these features: it carries every one, and a
 * generic need (no feature) never gets a GPU browser, which draws other
 * pixels than a plain one, so a generic row's goldens would depend on which
 * browser was free. A need for a decoder takes a GPU browser: Mason's
 * decoding browsers all carry `gpu`, so those rows' class is always `-gpu`.
 */
const serves = (device, features) =>
  features.every(feature => featuresOf(device).includes(feature)) &&
  (features.length > 0 || !featuresOf(device).includes('gpu'))

/**
 * The free browsers that serve `features` (serves), best first: the
 * fewest features beyond those asked, then the node with fewer active
 * leases, then the id. `taken` are ids this run already holds; `excluded`
 * (mesh.mjs excludedSet) are never candidates.
 */
export function browserCandidates(
  devices,
  features,
  { taken = new Set(), excluded } = {}
) {
  const counts = leasesByHub(devices)
  const extra = device => featuresOf(device).length - features.length
  return devices
    .filter(
      device =>
        isBrowser(device) &&
        isFree(device) &&
        !taken.has(device.id) &&
        !isExcluded(device, excluded) &&
        serves(device, features)
    )
    .sort(
      (a, b) =>
        extra(a) - extra(b) ||
        (counts.get(nodeOf(a)) ?? 0) - (counts.get(nodeOf(b)) ?? 0) ||
        String(a.id).localeCompare(String(b.id))
    )
}

/** Why no browser of the mesh's listing can serve these features: the Blocked reason, naming every browser listed. */
const noBrowser = (listed, features, excluded) => {
  const browsers = listed.filter(isBrowser)
  return `${BROWSER_GAP}:${featureText(features)}: no free Mason browser carries ${featureText(features)} (the mesh lists ${browsers.length === 0 ? 'no browser' : browsers.map(device => `${device.id}${featuresOf(device).length === 0 ? '' : ` [${featuresOf(device).join(', ')}]`}${isFree(device) ? '' : ' (held)'}`).join(', ')}${excluded == null || excluded.size === 0 ? '' : `; excluded: ${[...excluded].join(', ')}`})`
}

/** The mesh's browsers that serve the features and are not excluded or already this run's, held or free. */
const carriers = (listed, features, { taken, excluded } = {}) =>
  listed.filter(
    device =>
      isBrowser(device) &&
      !(taken?.has(device.id) ?? false) &&
      !isExcluded(device, excluded) &&
      serves(device, features)
  )

/**
 * Whether the mesh has a browser for the need: undefined when one carries
 * every feature (held by another holder or free: a held one is waited for),
 * else the Blocked reason. The runner asks before it brings a stack up, so a
 * row the mesh can never serve costs no stack.
 */
export function browserGap(listed, need, { taken, excluded } = {}) {
  const features = featuresFor(need)
  return carriers(listed, features, { taken, excluded }).length > 0
    ? undefined
    : noBrowser(listed, features, excluded)
}

/**
 * The browsers of one row, leased from the mesh through `maestro` (the
 * runner's connected Mason client) for the `need`. `lease()` answers the
 * next one, `{ id, version, features, holder, release }`; the first `lease()` is
 * the one `open` already took. `close()` releases every lease still held.
 * `prefer` is the browser a sweep claimed for the row: the first lease tries
 * it first when it is among the candidates (free, not excluded, serving the
 * features), and otherwise takes the usual ranking; later leases ignore it.
 * `claimedElsewhere()` names the browsers a sweep claimed for its other
 * rows: no lease takes one of them (it waits instead, naming them), read
 * afresh on each try, so a browser is free once its claim drops.
 */
export function browserPool(
  maestro,
  need,
  {
    ttlSec,
    holder,
    excluded,
    taken = new Set(),
    timers,
    waitMinutes = 0,
    prefer,
    claimedElsewhere = () => [],
    pollMs = 15_000,
    clock = () => Date.now(),
    sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
    say = () => {}
  } = {}
) {
  const features = featuresFor(need)
  const held = []
  let first
  let closed = false
  // The sweep's claimed browser, tried first by the first lease only.
  let preferred = prefer == null ? undefined : String(prefer)
  const take = async () => {
    const wanted = preferred
    preferred = undefined
    let toldPreferred = false
    // A browser held by another holder frees up: wait for it as a device role waits, never for one no browser carries.
    const until = clock() + waitMinutes * 60_000
    let said = false
    let leased
    for (;;) {
      if (closed)
        throw new Blocked(
          `${BROWSER_GAP}:${featureText(features)}: the run let its browsers go before this one was leased`
        )
      const listed = await maestro.devices()
      // Every lease leaves the browsers the sweep's other rows claimed to them, read afresh each time.
      const others = new Set([...claimedElsewhere()].map(String))
      const free = browserCandidates(listed, features, { taken, excluded })
      const ranked = free.filter(device => !others.has(String(device.id)))
      // Free browsers that serve this row, passed over only for another row's claim: named while waiting and when blocked.
      const claimedText =
        ranked.length === free.length
          ? ''
          : `; ${free
              .filter(device => others.has(String(device.id)))
              .map(device => device.id)
              .join(', ')} free but claimed by other rows of this sweep`
      const mine =
        wanted == null
          ? -1
          : ranked.findIndex(device => String(device.id) === wanted)
      if (wanted != null && mine < 0 && !toldPreferred) {
        say(`browser: preferred ${wanted} is not free; taking the best other`)
        toldPreferred = true
      }
      const found =
        mine <= 0
          ? ranked
          : [ranked[mine], ...ranked.slice(0, mine), ...ranked.slice(mine + 1)]
      leased = await leaseFirstFree(maestro, found, {
        ttlSec,
        holder,
        timers,
        say,
        role: 'browser',
        excluded
      })
      if (leased != null) break
      if (
        carriers(listed, features, { taken, excluded }).length === 0 ||
        clock() >= until
      )
        throw new Blocked(
          `${noBrowser(listed, features, excluded)}${claimedText}`
        )
      if (!said)
        say(
          `no free Mason browser carries ${featureText(features)} yet${claimedText}; waiting up to ${waitMinutes} min`
        )
      said = true
      await sleep(pollMs)
    }
    const id = String(leased.device.id)
    // Leased while the run was letting go: given back at once, as nothing would release it.
    if (closed) {
      await leased.release()
      throw new Blocked(
        `${BROWSER_GAP}:${featureText(features)}: the run let its browsers go while ${id} was being leased`
      )
    }
    taken.add(id)
    let releasing
    const browser = {
      id,
      version: String(leased.device.model ?? ''),
      // The browser's own features, which name its golden class (a GPU browser's is apart).
      features: featuresOf(leased.device),
      // The principal the mesh names as the lease's holder.
      holder: leased.handle?.lease?.holder,
      // Let go once; a release the hub refused stays held, so the run's close tries it again.
      release: async () => {
        releasing ??= (async () => {
          try {
            await leased.release()
          } catch (error) {
            releasing = undefined
            throw error
          }
          held.splice(held.indexOf(browser), 1)
          // Free again for this run's next lease.
          taken.delete(id)
          say(`released ${id}`)
        })()
        await releasing
      }
    }
    held.push(browser)
    say(`browser: ${featureText(features)} ${id} leased`)
    return browser
  }
  return {
    features,
    /** Leases the row's first browser, before the scenario starts. */
    open: async () => (first = await take()),
    lease: async () => {
      if (first != null) {
        const leased = first
        first = undefined
        return leased
      }
      return await take()
    },
    close: async () => {
      closed = true
      const errors = []
      for (const browser of [...held]) {
        try {
          await browser.release()
        } catch (error) {
          errors.push(`${browser.id}: ${error.message}`)
        }
      }
      if (errors.length > 0)
        throw new Error(`browser release failed: ${errors.join('; ')}`)
    }
  }
}
