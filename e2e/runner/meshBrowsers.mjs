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
//
// The mesh runs more than one Chromium build, and a golden's class carries
// Chrome's major (goldens.ts browserClassOf), so a golden row leases only
// browsers of GOLDEN_CHROMIUM_BUILD: its need carries the build (goldenNeed),
// and a row whose build no free browser runs waits for one, as for a held
// browser, never taking another build.
//
// A need with `devtools` (a row that reads Chrome's memory) leases only a
// browser Mason can forward DevTools to, on a lease that may forward ports,
// and hands the harness the forward's address on this machine (mesh.mjs
// devtoolsForwards). The forward is removed before its lease is released.
import {
  isExcluded,
  isFree,
  leaseFirstFree,
  leasesByHub,
  MEMORY_GAP,
  nodeOf
} from './mesh.mjs'
import { Blocked } from './secrets.mjs'

/**
 * The one Chromium build (Chrome's major, as the mesh lists it in a
 * browser's `model`) every golden row's mesh browser runs: the build its
 * `-mesh` pins were taken on. The one place the repo names it.
 */
export const GOLDEN_CHROMIUM_BUILD = '158'

/** The Blocked reason's prefix for a browser row the mesh cannot serve. */
export const BROWSER_GAP = 'runner:needs-mason-browser'

/** The browser need for a page whose DevTools a forward reaches, and the forward target Mason lists for it. */
const DEVTOOLS = 'devtools'

/** The browser codecs a decoder feature serves. */
const DECODED = new Set(['h264', 'aac', 'hevc'])

/**
 * The mesh features a browser need asks for, sorted: `gpu` for a GPU,
 * `videoDecode` for video or any codec it plays, `hevc` for HEVC, and
 * `devtools` for a page a DevTools forward reaches (featuresOf). A need
 * with none is served by any browser (generic).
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
  if (needs.includes(DEVTOOLS)) features.add(DEVTOOLS)
  return [...features].sort()
}

/** The features, as a Blocked reason or a log line names them. */
export const featureText = features =>
  features.length === 0 ? 'generic' : features.join('+')

/**
 * A golden row's browser need: the need (generic when none), held to
 * GOLDEN_CHROMIUM_BUILD.
 */
export const goldenNeed = need => ({
  role: 'browser',
  needs: [],
  ...need,
  build: GOLDEN_CHROMIUM_BUILD
})

/** What a need asks for, as a Blocked reason or a log line names it: its features, and its build when it has one. */
const needText = (features, build) =>
  `${featureText(features)}${build == null ? '' : `@chromium-${build}`}`

/** A browser's Chromium build: Chrome's major in the `model` the mesh lists (`Chrome/158.0.…`), as browserClassOf reads it. */
export const buildOf = device =>
  /\/(\d+)\./.exec(String(device?.model ?? ''))?.[1]

/** Whether the device is one of the mesh's browsers. */
export const isBrowser = device =>
  device?.platform === 'web' && device?.kind === 'browser'

/** The features the mesh lists for a device, and `devtools` when it lists that forward target for it. */
const featuresOf = device => [
  ...(Array.isArray(device?.features) ? device.features.map(String) : []),
  ...(Array.isArray(device?.forwardTargets) &&
  device.forwardTargets.includes(DEVTOOLS)
    ? [DEVTOOLS]
    : [])
]

/**
 * Whether a need with these features (featuresFor) is served by a GPU
 * browser, so its golden class ends `-gpu` (meshSession.ts
 * meshBrowserClass). A generic need (no feature) never gets one, which draws
 * other pixels than a plain one, so a generic row's goldens would depend on
 * which browser was free. A need with any feature always does: `gpu` asks
 * for it, and serves takes a decoding browser only when it carries `gpu`, so
 * the class predicted here is the class the lease gets. Known before any
 * lease, so the run blocks early only on a missing pin of this class.
 * `devtools` is Mason's reach, not the browser's drawing: it asks for none.
 */
export const takesGpuBrowser = features =>
  features.some(feature => feature !== DEVTOOLS)

/**
 * Whether a browser can serve these features: it carries every one, and it
 * is a GPU browser exactly when the need takes one (takesGpuBrowser). A
 * decoding browser without `gpu` serves no need, so a lease never draws a
 * class the run did not fetch pins for.
 */
const serves = (device, features, build) =>
  features.every(feature => featuresOf(device).includes(feature)) &&
  featuresOf(device).includes('gpu') === takesGpuBrowser(features) &&
  (build == null || buildOf(device) === build)

/**
 * The free browsers that serve `features` (serves), best first: the
 * fewest features beyond those asked, then, for a row with no `build` (not a
 * golden row), browsers of another build than GOLDEN_CHROMIUM_BUILD, so plain
 * rows leave the pinned build to golden rows and take it only when nothing
 * else is free, then the node with fewer active leases, then the id. `taken`
 * are ids this run already holds; `excluded` (mesh.mjs excludedSet) are
 * never candidates; with a `build` (a golden row's), only browsers of that
 * Chromium build are.
 */
export function browserCandidates(
  devices,
  features,
  { taken = new Set(), excluded, build } = {}
) {
  const counts = leasesByHub(devices)
  const extra = device => featuresOf(device).length - features.length
  const pinned = device =>
    build == null && buildOf(device) === GOLDEN_CHROMIUM_BUILD ? 1 : 0
  return devices
    .filter(
      device =>
        isBrowser(device) &&
        isFree(device) &&
        !taken.has(device.id) &&
        !isExcluded(device, excluded) &&
        serves(device, features, build)
    )
    .sort(
      (a, b) =>
        extra(a) - extra(b) ||
        pinned(a) - pinned(b) ||
        (counts.get(nodeOf(a)) ?? 0) - (counts.get(nodeOf(b)) ?? 0) ||
        String(a.id).localeCompare(String(b.id))
    )
}

/**
 * Why a listed browser is not free (mesh.mjs isFree), as the Blocked reasons
 * name it: `not ready` (its node down or re-preparing, whatever else it is
 * listed as), `held` (another holder's lease), `in use` (busy or attached)
 * or `not available`; undefined when it is free. `not ready` comes first
 * because a lease, busy or attached outlives the node going down; `not
 * available` comes last because Mason lists a leased browser not available
 * too.
 */
const stateOf = device =>
  device.ready === false
    ? 'not ready'
    : device.lease != null
      ? 'held'
      : device.busy === true || device.attached === true
        ? 'in use'
        : device.available === false
          ? 'not available'
          : undefined

/**
 * Why no browser of the mesh's listing can serve these features: the
 * Blocked reason, naming every browser listed with its state when it is not
 * free (stateOf), and its build when the need holds one (a golden row's).
 */
const noBrowser = (listed, features, excluded, build) => {
  const browsers = listed.filter(isBrowser)
  const what =
    build == null
      ? featureText(features)
      : `${featureText(features)} on Chromium ${build} (a golden row runs only on GOLDEN_CHROMIUM_BUILD)`
  return `${BROWSER_GAP}:${needText(features, build)}: no free Mason browser carries ${what} (the mesh lists ${browsers.length === 0 ? 'no browser' : browsers.map(device => `${device.id}${build == null ? '' : ` chromium-${buildOf(device) ?? 'unknown'}`}${featuresOf(device).length === 0 ? '' : ` [${featuresOf(device).join(', ')}]`}${stateOf(device) == null ? '' : ` (${stateOf(device)})`}`).join(', ')}${excluded == null || excluded.size === 0 ? '' : `; excluded: ${[...excluded].join(', ')}`})`
}

/** The mesh's browsers that serve the features (and build) and are not excluded or already this run's, held or free. */
const carriers = (listed, features, { taken, excluded, build } = {}) =>
  listed.filter(
    device =>
      isBrowser(device) &&
      !(taken?.has(device.id) ?? false) &&
      !isExcluded(device, excluded) &&
      serves(device, features, build)
  )

/**
 * Whether the mesh has a browser for the need: undefined when one carries
 * every feature (held by another holder or free: a held one is waited for),
 * else the Blocked reason. The runner asks before it brings a stack up, so a
 * row the mesh can never serve costs no stack.
 */
export function browserGap(listed, need, { taken, excluded } = {}) {
  const features = featuresFor(need)
  const build = need?.build
  const found = wanted =>
    carriers(listed, wanted, { taken, excluded, build }).length > 0
  if (found(features)) return undefined
  // A browser serves the rest of the need: what is missing is Mason's forward to it.
  const rest = features.filter(feature => feature !== DEVTOOLS)
  if (rest.length < features.length && found(rest))
    return `${MEMORY_GAP}: Mason lists no DevTools forward to a browser that carries ${featureText(rest)}, so its memory cannot be read`
  return noBrowser(listed, features, excluded, build)
}

/**
 * Whether a browser that serves the need can be had now or once its holder
 * lets go: undefined when one carrier (browserGap) is free, held by a lease
 * or in use by another session, else, when every carrier is listed not
 * ready or not available (its node down or re-preparing), the Blocked
 * reason naming each one's state. A carrier listed not ready is down even
 * while a lease, busy or attached is still on it (stateOf). The doctor asks
 * it, so a fleet whose browsers are all down is never reported as merely
 * held.
 */
export function browserDown(listed, need, { taken, excluded } = {}) {
  const features = featuresFor(need)
  const build = need?.build
  const found = carriers(listed, features, { taken, excluded, build })
  if (
    found.length === 0 ||
    found.some(device => {
      const state = stateOf(device)
      return state == null || state === 'held' || state === 'in use'
    })
  )
    return undefined
  return `${BROWSER_GAP}:${needText(features, build)}: every Mason browser that carries ${featureText(features)} is listed not ready or not available (${found.map(device => `${device.id} (${stateOf(device)})`).join(', ')})`
}

/**
 * The browsers of one row, leased from the mesh through `maestro` (the
 * runner's connected Mason client) for the `need`. `lease()` answers the
 * next one, `{ id, version, features, holder, release }`, with `devtools`,
 * its DevTools forward's address, when the need asks for it; the first `lease()` is
 * the one `open` already took. `close()` releases every lease still held.
 * `prefer` is the browser a sweep claimed for the row: the first lease tries
 * it first when it is among the candidates (free, not excluded, serving the
 * features), and otherwise takes the usual ranking; later leases ignore it.
 * `claimedElsewhere()` names the browsers a sweep claimed for its other
 * rows: no lease takes one of them (it waits instead, naming them), read
 * afresh on each try, so a browser is free once its claim drops. A need
 * with a `build` (goldenNeed) leases only browsers of that build, and waits
 * for one as for a held browser, never taking another build. `forwards`
 * (mesh.mjs devtoolsForwards) serves a need with `devtools`.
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
    forwards,
    pollMs = 15_000,
    clock = () => Date.now(),
    sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
    say = () => {}
  } = {}
) {
  const features = featuresFor(need)
  const build = need?.build
  const asked = needText(features, build)
  const forwarding = features.includes(DEVTOOLS)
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
          `${BROWSER_GAP}:${asked}: the run let its browsers go before this one was leased`
        )
      const listed = await maestro.devices()
      // Every lease leaves the browsers the sweep's other rows claimed to them, read afresh each time.
      const others = new Set([...claimedElsewhere()].map(String))
      const free = browserCandidates(listed, features, {
        taken,
        excluded,
        build
      })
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
        excluded,
        ...(forwarding ? { forwards } : {})
      })
      if (leased != null) break
      if (
        carriers(listed, features, { taken, excluded, build }).length === 0 ||
        clock() >= until
      )
        throw new Blocked(
          `${noBrowser(listed, features, excluded, build)}${build != null && clock() >= until && waitMinutes > 0 ? `; waited ${waitMinutes} min for one, and took no other build` : ''}${claimedText}`
        )
      if (!said)
        say(
          `no free Mason browser carries ${asked} yet${claimedText}; waiting up to ${waitMinutes} min`
        )
      said = true
      await sleep(pollMs)
    }
    const id = String(leased.device.id)
    // Leased while the run was letting go: given back at once, as nothing would release it.
    if (closed) {
      await leased.release()
      throw new Blocked(
        `${BROWSER_GAP}:${asked}: the run let its browsers go while ${id} was being leased`
      )
    }
    // Refused, the browser goes back at once: nothing would release it.
    const forward = forwarding
      ? await forwards.open(id, leased.handle.lease.id).catch(async error => {
          await leased
            .release()
            .catch(late => say(`${id} was not released: ${late.message}`))
          throw error
        })
      : undefined
    let forwarded = forward != null
    taken.add(id)
    let releasing
    const browser = {
      id,
      version: String(leased.device.model ?? ''),
      // The browser's own features, which name its golden class (a GPU browser's is apart).
      features: featuresOf(leased.device),
      // The principal the mesh names as the lease's holder.
      holder: leased.handle?.lease?.holder,
      ...(forward == null ? {} : { devtools: forward.address }),
      // Let go once; a release the hub refused stays held, so the run's close tries it again.
      release: async () => {
        releasing ??= (async () => {
          try {
            // The forward goes first. One Mason would not remove ends with the lease, so it never keeps the lease.
            if (forwarded) {
              forwarded = false
              await forward.close().catch(error => say(error.message))
            }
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
    say(`browser: ${asked} ${id} leased`)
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
