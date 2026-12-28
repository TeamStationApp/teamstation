import { GOOGLE_MAPS_SCRIPT } from '../../../src/test/googleMapsIntercept'
import {
  type MotionFlag,
  type MotionSamples,
  seriesOf
} from '../../core/motion'
import { scriptLiteral } from '../pageScript'
import type { Image, Rect } from '../streaming/surfaces/regions'

/**
 * What the map scenarios read off a built page's Content-Security-Policy, a
 * screenshot of a map and a change's samples, as values: no page, frame or
 * device here.
 */

/** The origins `cspFor` (`src/buildCsp.mjs`) builds a policy from. */
export interface PolicyOrigins {
  api: string | undefined
  socket: string | undefined
  media: string[]
  logs: string | undefined
}

/** The sources one directive of a `<meta>` policy names, in order. */
export function directiveSources(policy: string, name: string): string[] {
  for (const directive of policy.split(';')) {
    const [head, ...sources] = directive.trim().split(/\s+/)
    if (head === name) return sources
  }
  return []
}

/**
 * The origins a page's policy was built with, read back from it: the media
 * origins `media-src` names beside the page itself, and in `connect-src` the
 * API with its socket and the origin the page logs to. A stack's build takes
 * these from its own deployment, which a test does not know; rebuilding the
 * policy from them proves it holds nothing `cspFor` would not have put there.
 */
export function policyOrigins(policy: string): PolicyOrigins {
  const media = directiveSources(policy, 'media-src').filter(
    source => source !== "'self'" && source !== 'blob:'
  )
  const connect = directiveSources(policy, 'connect-src').filter(
    source => source !== "'self'" && !media.includes(source)
  )
  const socket = connect.find(source => /^wss?:\/\//i.test(source))
  const api =
    socket == null
      ? undefined
      : connect.find(source => source === socket.replace(/^ws/i, 'http'))
  const paired = api == null ? [] : [api, socket]
  // Anything else is the log origin; a second one is left out, so a policy
  // rebuilt from these differs from one that names it.
  const logs = connect.find(source => !paired.includes(source))
  return {
    api,
    socket: api == null ? undefined : socket,
    media,
    logs
  }
}

/**
 * `cspFor`'s signature. TypeScript reads the JavaScript default of its
 * second parameter, `undefined`, as that parameter's only type.
 */
export type PolicyBuilder = (
  origins: PolicyOrigins,
  bannerStylesheet?: string
) => string

/** Where the iOS app banner's stylesheet is, under the build's API. */
export const BANNER_STYLESHEET_PATH = '/node/ios-app-banner'

/** A hash source (`'sha256-…'`, `'sha384-…'`, `'sha512-…'`). */
const HASH = /^'sha(256|384|512)-[^']+'$/

/**
 * `script-src`'s sources: the hashes of the inline scripts it lets run, and
 * every other source.
 */
export function scriptSources(policy: string): {
  sources: string[]
  hashes: string[]
} {
  const all = directiveSources(policy, 'script-src')
  return {
    sources: all.filter(source => !HASH.test(source)),
    hashes: all.filter(source => HASH.test(source))
  }
}

/**
 * The banner stylesheet a page's policy was built with (`cspFor`'s second
 * argument), read back from it. Under an absolute API, `style-src` names it.
 * Under the page's own API, `cspFor` writes only the hash of the banner's
 * inline script, so any name stands for it. Undefined for a policy built
 * without the banner, whose `script-src` holds no hash.
 */
export function policyBanner(policy: string): string | undefined {
  const named = directiveSources(policy, 'style-src').find(source =>
    source.endsWith(BANNER_STYLESHEET_PATH)
  )
  if (named != null) return named
  return scriptSources(policy).hashes.length > 0
    ? `/api/v1${BANNER_STYLESHEET_PATH}`
    : undefined
}

/**
 * Google's sources a policy names other than its fonts, wildcards included.
 * The maps draw in a frame of their own, so the page names none.
 */
export function googleSourcesBeyondFonts(policy: string): string[] {
  return policy
    .split(/[\s;]+/)
    .filter(source => /^https:.*(googleapis|gstatic)\.com$/.test(source))
    .filter(source => !source.slice('https://'.length).startsWith('fonts.'))
}

/** The venue read the map scenarios use: its map settings and its fields. */
export interface VenueRead {
  map: Record<string, unknown>
  fields: Array<{
    id: string
    pin: { latitude: number; longitude: number } | null
  }>
}

/** A venue read with Google's key put in its map settings. */
export function keyedVenue(venue: VenueRead, key: string): VenueRead {
  return { ...venue, map: { ...venue.map, googleMapsApiKey: key } }
}

/** A mocked JSON answer, as maestro-d's `mockNetwork` takes it. */
export function jsonAnswer(body: unknown): {
  status: number
  headers: Record<string, string>
  body: string
} {
  return {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  }
}

/** The pages the map scenarios open, from the map-venue world's ids. */
export function mapPaths(ids: Record<string, string>): {
  field: string
  venue: string
  game: string
} {
  return {
    field: `/venues/${ids.venue}/fields/${ids.field}`,
    venue: `/venues/${ids.venue}`,
    game: `/games/${ids.game}?section=info`
  }
}

/** Whether a pixel of `image` at a point of the page, in CSS pixels, is `like`. */
function pixelIs(
  image: Image,
  scale: number,
  x: number,
  y: number,
  like: (r: number, g: number, b: number) => boolean
): boolean {
  const px = Math.floor(x * scale)
  const py = Math.floor(y * scale)
  if (px < 0 || py < 0 || px >= image.width || py >= image.height) return false
  const at = (py * image.width + px) * 4
  return like(image.data[at], image.data[at + 1], image.data[at + 2])
}

/** The share of a box's points, one every `step` CSS pixels, that are `like`. */
function shareOf(
  image: Image,
  scale: number,
  box: Rect,
  step: number,
  like: (r: number, g: number, b: number) => boolean
): number {
  let hit = 0
  let all = 0
  for (let y = box.y + step / 2; y < box.y + box.height; y += step)
    for (let x = box.x + step / 2; x < box.x + box.width; x += step) {
      all++
      if (pixelIs(image, scale, x, y, like)) hit++
    }
  return all === 0 ? 0 : hit / all
}

/**
 * Whether a screenshot shows `googleMapsStub.js`'s map in `box`: its red pin
 * just above the middle, on its green ground. `width` is the window's, in CSS
 * pixels, as `box` is.
 */
export function mapDrawn(image: Image, box: Rect, width: number): boolean {
  const scale = image.width / width
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  const pin = shareOf(
    image,
    scale,
    { x: middle.x - 4, y: middle.y - 17, width: 12, height: 12 },
    1,
    (r, g, b) => r > 180 && g < 110 && b < 100
  )
  const ground = shareOf(
    image,
    scale,
    box,
    6,
    (r, g, b) => r > 50 && r < 110 && g > r + 15 && g > b + 25 && g < 140
  )
  return pin > 0.8 && ground > 0.6
}

/**
 * The middle of the Retry button of a map document's own panel, by its green
 * (`#24452b`), in CSS pixels of the page; undefined where `box` has none.
 */
export function documentRetry(
  image: Image,
  box: Rect,
  width: number
): { x: number; y: number } | undefined {
  const scale = image.width / width
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  let count = 0
  for (let y = box.y; y < box.y + box.height; y += 2)
    for (let x = box.x; x < box.x + box.width; x += 2)
      if (
        pixelIs(
          image,
          scale,
          x,
          y,
          (r, g, b) =>
            Math.abs(r - 36) < 8 && Math.abs(g - 69) < 8 && Math.abs(b - 43) < 8
        )
      ) {
        count++
        left = Math.min(left, x)
        right = Math.max(right, x)
        top = Math.min(top, y)
        bottom = Math.max(bottom, y)
      }
  // A button of 44 px by more: a speck of the same green is not one.
  return count < 300 || bottom - top < 30 || right - left < 50
    ? undefined
    : { x: (left + right) / 2, y: (top + bottom) / 2 }
}

/** One map frame of the scene in one sample: whether it is the marked one. */
export interface WatchedFrame {
  marked: boolean
  /** Its opacity times its ancestors', 0 where it is hidden. */
  strength: number
  box: [number, number, number, number]
}

/** What `watchMapFrames` saw on one animation frame. */
export interface WatchedSample {
  t: number
  frames: WatchedFrame[]
  /** How tall the scene's page is, in all. */
  page: number
}

const NEAR = 0.02
const STILL_PX = 1

/** Whether a series only falls (`by` -1) or only rises (1). */
const oneWay = (series: number[], by: 1 | -1): boolean =>
  series.every((value, i) => i === 0 || (value - series[i - 1]) * by >= -NEAR)

/** Whether a series has a value part way: neither gone nor whole. */
const partWay = (series: number[]): boolean =>
  series.some(value => value > NEAR && value < 1 - NEAR)

/**
 * What keeps the samples from being one map frame fading into the next, in
 * words, and nothing where they are: for several samples both frames are
 * there, the marked one's strength falling and the other's rising, then the
 * other alone and whole, all in one box that does not move.
 */
export function crossFadeProblems(samples: WatchedSample[]): string[] {
  const problems: string[] = []
  const both = samples.filter(sample => sample.frames.length > 1)
  if (both.some(sample => sample.frames.length > 2))
    problems.push('three map frames at once')
  if (both.length < 2)
    problems.push(
      `two map frames at once in ${both.length} of ${samples.length} samples: the old one is swapped for the new`
    )
  const strengths = (marked: boolean): number[] =>
    both.flatMap(sample =>
      sample.frames
        .filter(frame => frame.marked === marked)
        .map(frame => frame.strength)
    )
  const old = strengths(true)
  const fresh = strengths(false)
  if (both.length > 1) {
    if (!oneWay(old, -1) || !partWay(old))
      problems.push(`the old frame does not fade out: ${old.join(' ')}`)
    if (!oneWay(fresh, 1) || !partWay(fresh))
      problems.push(`the new frame does not fade in: ${fresh.join(' ')}`)
  }
  const last = samples.at(-1)?.frames
  if (last?.length !== 1 || last[0].marked || last[0].strength < 1 - NEAR)
    problems.push('the new frame is not alone and whole at the end')
  problems.push(...stillProblems(samples))
  return problems
}

/** What moved, in words: a map frame's box, or the page's height. */
export function stillProblems(samples: WatchedSample[]): string[] {
  const problems: string[] = []
  const boxes = samples.flatMap(sample => sample.frames.map(({ box }) => box))
  if (
    boxes.some(box =>
      box.some((edge, i) => Math.abs(edge - boxes[0][i]) > STILL_PX)
    )
  )
    problems.push('the map’s box moved')
  if (samples.some(({ page }) => Math.abs(page - samples[0].page) > STILL_PX))
    problems.push('the page changed height')
  return problems
}

/** A line for each sample: how many map frames, which is marked, how strong. */
export function watchedLines(samples: WatchedSample[]): string[] {
  return samples.map(
    ({ t, frames, page }) =>
      `t=${Math.round(t)} frames=${frames.length} ${frames
        .map(
          ({ marked, strength, box }) =>
            `${marked ? 'marked' : 'unmarked'}=${strength} box=${box.join(',')}`
        )
        .join(' ')} page=${page}`
  )
}

/**
 * How strongly the elements named `label` are drawn on each frame of a motion
 * check: the strongest of them, and 0 where there is none.
 */
export function strengthsOf(samples: MotionSamples, label: string): number[] {
  const strengths = samples.frames.map(() => 0)
  for (const [id, series] of seriesOf(samples))
    if (samples.tracks[id].label === label)
      series.forEach((box, i) => {
        if (box != null) strengths[i] = Math.max(strengths[i], box[4])
      })
  return strengths
}

/** One edge of the first element named `label`, on each frame it is there. */
export function topsOf(
  samples: MotionSamples,
  label: string
): Array<number | undefined> {
  const tops = samples.frames.map((): number | undefined => undefined)
  for (const [id, series] of seriesOf(samples))
    if (samples.tracks[id].label === label)
      series.forEach((box, i) => {
        if (box != null) tops[i] ??= box[1]
      })
  return tops
}

/**
 * What keeps something from fading `in` or `out`, in words: it is drawn part
 * way on some frame, only ever goes one way, and ends whole or gone.
 */
export function fadeProblems(strengths: number[], way: 'in' | 'out'): string[] {
  const by = way === 'in' ? 1 : -1
  const end = way === 'in' ? 1 : 0
  return [
    ...(partWay(strengths) ? [] : [`no frame has it part way ${way}`]),
    ...(oneWay(strengths, by) ? [] : [`it does not only go ${way}`]),
    ...(Math.abs((strengths.at(-1) ?? -1) - end) <= NEAR
      ? []
      : [`it does not end ${way}`])
  ]
}

/**
 * Whether a flag is the one a couldn't-load panel's fade in makes: the map's
 * own frame hidden in one frame, in which the panel over it is whole.
 */
export function hiddenUnderPanel(
  flag: MotionFlag,
  samples: MotionSamples
): boolean {
  const panel = strengthsOf(samples, 'pin-map-unavailable')
  return (
    flag.kind === 'pop-out' &&
    flag.elements.every(element => element === 'pin-map') &&
    flag.frames.every(frame => panel[frame] >= 1 - NEAR)
  )
}

/** The error an event's card shows for a map it cannot place, and its spinner. */
export const MAP_ERROR = 'The address could not be located.'
export const MAP_SPINNER = 'Loading map'

/**
 * How strong the old error may still be as the map's space starts to shrink:
 * the space waits by the clock and the fade by the page's frames, so a page
 * that draws slowly has a little more of it left.
 */
export const fadedOut = (frameMs: number): number =>
  Math.min(0.4, Math.max(0.1, (frameMs - 10) * 0.02))

/**
 * Whether a flag is one the event card's space makes as it eases down to the
 * spinner and then opens for the map: the top of what is below the space, or
 * the bottom of a box that holds the space, going up before it goes down, on
 * a frame where the error has faded out and the spinner is on show.
 */
export function easedToSpinner(
  flag: MotionFlag,
  samples: MotionSamples,
  frameMs: number
): boolean {
  if (flag.kind !== 'backwards') return false
  const below = topsOf(samples, 'event-directions')[0]
  if (below == null) return false
  const error = strengthsOf(samples, MAP_ERROR)
  const spinner = strengthsOf(samples, MAP_SPINNER)
  const [name] = flag.elements
  const starts = [...seriesOf(samples)]
    .filter(([id]) => samples.tracks[id].label === name)
    .flatMap(([, series]) => (series[0] == null ? [] : [series[0]]))
  const holds = starts.some(
    box => box[1] < below - 1 && box[1] + box[3] > below
  )
  const isBelow = starts.some(box => box[1] >= below - 1)
  return (
    ((flag.edge === 'bottom' && holds) || (flag.edge === 'top' && isBelow)) &&
    flag.frames.every(
      frame => error[frame] < fadedOut(frameMs) && spinner[frame] > 0
    )
  )
}

/**
 * What cuts off the old error as the space under it closes, in words: the
 * address row going up while the error is still on show.
 */
export function cutOffProblems(
  samples: MotionSamples,
  frameMs: number
): string[] {
  const error = strengthsOf(samples, MAP_ERROR)
  const tops = topsOf(samples, 'event-directions')
  const rises = tops.findIndex((top, i) => {
    const before = i === 0 ? undefined : tops[i - 1]
    return top != null && before != null && top < before - 0.5
  })
  return rises > 0 && error[rises] >= fadedOut(frameMs)
    ? [`the space closes with the error at ${error[rises]}`]
    : []
}

/** How Google answers a map that asks for its script. */
export type GoogleAnswer = 'draws' | 'refuses' | 'silent'

/**
 * The stack's own map page, with Google's script answered inside it: by the
 * stub, by a refused key, or not at all. The page's sandboxed frame runs in a
 * process of its own, which Mason's network mocks do not reach, so a request
 * from inside it would go to Google. The rest of the page is as it was served.
 */
export function answeringPage(
  page: string,
  google: GoogleAnswer,
  stub: string
): string {
  const at = page.indexOf('<script>')
  if (at < 0) throw new Error('The map page has no script to go before')
  const prelude = `<script>(() => {
    const google = ${scriptLiteral(google)}
    const append = Node.prototype.appendChild
    const answer = src => {
      if (google === 'silent') return
      if (google === 'refuses') return window.gm_authFailure?.()
      // The stub reads its callback from the address it was loaded by.
      Object.defineProperty(document, 'currentScript', {
        configurable: true,
        get: () => ({ src })
      })
      try {
        ;(0, eval)(${scriptLiteral(stub)})
      } finally {
        delete document.currentScript
      }
    }
    Node.prototype.appendChild = function (node) {
      if (
        !(node instanceof HTMLScriptElement) ||
        !node.src.startsWith(${scriptLiteral(GOOGLE_MAPS_SCRIPT)})
      )
        return append.call(this, node)
      setTimeout(answer, 50, node.src)
      return node
    }
  })()</script>
    `
  return page.slice(0, at) + prelude + page.slice(at)
}
