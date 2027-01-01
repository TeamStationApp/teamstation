import { HarnessError } from '../../core/result'
import {
  eachGrayFrame,
  frameTimes,
  recordingSeconds,
  recordMeasured,
  videoSize
} from '../../core/video'
import { tapPoint } from '../tapPoint'
import {
  label,
  type Node,
  type OfflinePhone,
  type Rect
} from './offlineScreens'
import {
  type FrameRegion,
  frameTimesMs,
  latestTimeMs,
  provenBefore,
  SETTLED_MS,
  type SwapFrame,
  swapFrame
} from './timing'

/**
 * One Confirm Swap, recorded: Mason records the phone's screen from before
 * the sheet opens to three seconds after the tap, the recording is kept in the
 * run directory, and its frames are read for when the swap is drawn
 * (`timing.ts`). A frame after the tap is timed on the runner's clock from
 * when the recording's start was answered; the frame before the tap that
 * the swap is compared with must be proven drawn before it, timed back from
 * when the recording's stop was answered (`provenBefore`). A recording that
 * began, or stopped, so late that no frame is proven before the tap is the harness's
 * fault: `recordedSwap` throws a `HarnessError`, never a failure.
 */

export interface SwapRead {
  /** When the pitch before it was tapped, ms since 1970, with `places`. */
  pitchedAtMs?: number
  /** When Confirm Swap was tapped, ms since 1970. */
  tappedAtMs: number
  /** From the recording: the tap to the sheet gone and the sides exchanged. */
  timing: SwapFrame
  /** The latest the swap can have been drawn, ms since 1970. */
  drawnByMs?: number
  /** Once settled, the scorer is drawn, not "Loading game". */
  painted: boolean
  /** Once settled, the fielders are the other side's. */
  exchanged: boolean
  before: string[]
  after: string[]
  /** Two seconds after the tap, with `midway`: the sheet still open, or not. */
  sheetOpenMidway?: boolean
}

/**
 * How long the recording runs before the tap. A phone may begin drawing its
 * recording well after its start is answered: the lead gives it time to
 * draw frames that are proven before the tap. The sheet opens within it.
 */
export const LEAD_MS = 3000

/** How long the open sheet stands still before the tap. */
const SHEET_STILL_MS = 1000

/** How long the menu and the sheet are given to open, tapped by point. */
const OPENING_MS = 800

const CONFIRM = /^(Confirm Swap|Reset and Swap)$/

/** Where a pitch and the swap after it are tapped, and the sheet's area. */
export interface SwapPlaces {
  ball: Node
  menu: Node
  item: Node
  confirm: Node
  sheet: Rect
}

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** Every fourth pixel each way of `rect` (in frame pixels), copied. */
export function crop(
  frame: { width: number; data: Uint8Array },
  rect: Rect
): Uint8Array {
  const out: number[] = []
  for (let y = rect.y; y < rect.y + rect.height; y += 4)
    for (let x = rect.x; x < rect.x + rect.width; x += 4)
      out.push(frame.data[y * frame.width + x])
  return Uint8Array.from(out)
}

/** A rectangle in screen points as frame pixels, kept inside the frame. */
export function inFrame(
  b: Rect,
  scale: number,
  size: { width: number; height: number }
): Rect {
  const x = Math.max(0, Math.floor(b.x * scale))
  const y = Math.max(0, Math.floor(b.y * scale))
  return {
    x,
    y,
    width: Math.max(1, Math.min(size.width - x, Math.ceil(b.width * scale))),
    height: Math.max(1, Math.min(size.height - y, Math.ceil(b.height * scale)))
  }
}

/** Confirm Swap on the open sheet. */
const confirmOn = async (phone: OfflinePhone): Promise<Node | undefined> =>
  await phone.waitFor(
    CONFIRM,
    10000,
    n => (n.type ?? '').includes('Button') || phone.platform === 'android'
  )

/** The sheet from above its line `text` to below `button`, screen-wide. */
function sheetArea(phone: OfflinePhone, text: Rect, button: Rect): Rect {
  const top = Math.min(text.y, button.y) - 12
  return {
    x: 0,
    y: top,
    width: phone.screen.width,
    height: button.y + button.height + 12 - top
  }
}

/**
 * Reads the places a pitch and its swap are tapped at, opening the sheet once
 * and cancelling it: a phone takes seconds to read its screen while scoring
 * is drawn, too long for a swap that must follow its pitch within the
 * request deadline. Read with a pitch thrown, as the swap will find it.
 */
export async function swapPlaces(phone: OfflinePhone): Promise<SwapPlaces> {
  const placed = (what: string, node: Node | undefined): Node => {
    if (node?.bounds == null)
      throw new HarnessError(`no ${what} to read the place of`)
    return node
  }
  // The lowest: the undo bar above the button names the pitch thrown, Ball.
  const ball = placed(
    'Ball',
    (await phone.nodes())
      .filter(n => label(n) === 'Ball' && phone.onScreen(n))
      .sort((a, b) => b.bounds!.y - a.bounds!.y)[0]
  )
  const menu = placed(
    'scoring menu',
    await phone.waitFor(/^Open scoring menu$/)
  )
  await phone.tapNode(menu)
  await pause(OPENING_MS)
  const item = placed(
    'Swap Home and Away',
    await phone.waitFor(/^Swap Home and Away/)
  )
  await phone.tapNode(item)
  await pause(SHEET_STILL_MS)
  const text = placed(
    "swap sheet's line",
    await phone.waitFor(/will bat first/)
  )
  const confirm = placed('Confirm Swap', await confirmOn(phone))
  await phone.tap(/^Cancel$/)
  if ((await phone.gone(CONFIRM, 10000)) == null)
    throw new HarnessError('the swap sheet stayed open after Cancel')
  return {
    ball,
    menu,
    item,
    confirm,
    sheet: sheetArea(phone, text.bounds!, confirm.bounds!)
  }
}

/** Taps `n`'s centre and waits for nothing: no settling, no second tap. */
async function tapAtOnce(phone: OfflinePhone, n: Node): Promise<void> {
  const b = n.bounds!
  await phone.m.tapOnPoint({
    ...tapPoint({ x: b.x + b.width / 2, y: b.y + b.height / 2 }),
    waitToSettleTimeoutMs: 0,
    retryTapIfNoChange: false
  })
}

/**
 * Opens Swap Home and Away and taps Confirm Swap, all while the screen is
 * recorded as `<name>.mp4`; `midway` runs two seconds after the tap (a
 * checkpoint of the stalled sheet). With `places` a pitch is thrown first and
 * every tap goes to its place there, nothing read in between; `pitchedAtMs`
 * then says when. Leaves the sheet closed. Undefined when the sheet offers no
 * Confirm Swap.
 */
export async function recordedSwap(
  phone: OfflinePhone,
  name: string,
  { midway, places }: { midway?: () => Promise<void>; places?: SwapPlaces } = {}
): Promise<SwapRead | undefined> {
  const was = await phone.nodes()
  const before = phone.fielders(was)
  const plates = phone.fielderNodes(was)
  // The scoreboard is drawn, not in the hierarchy: the band under the menu.
  const menu = was.find(n => label(n) === 'Open scoring menu')?.bounds
  const scoreboard = {
    x: 0,
    y: menu == null ? phone.screen.height * 0.15 : menu.y + menu.height,
    width: phone.screen.width,
    height: phone.screen.width * 0.2
  }
  let pitchedAt: number | undefined
  let tappedAt = 0
  let actedAt = 0
  let sheet: Rect | undefined
  let sheetOpenMidway: boolean | undefined
  const { file, startedAtMs, stoppedAtMs } = await recordMeasured(
    phone.m,
    phone.ctx.runDir,
    name,
    async () => {
      const began = Date.now()
      let confirm: Node | undefined
      if (places == null) {
        const text = await phone.swapSheetText()
        confirm = await confirmOn(phone)
        if (confirm?.bounds == null || text?.bounds == null) return
        sheet = sheetArea(phone, text.bounds, confirm.bounds)
      } else {
        pitchedAt = Date.now()
        for (const place of [places.ball, places.menu, places.item]) {
          await tapAtOnce(phone, place)
          await pause(OPENING_MS)
        }
        confirm = places.confirm
        sheet = places.sheet
      }
      await pause(Math.max(SHEET_STILL_MS, LEAD_MS - (Date.now() - began)))
      tappedAt = Date.now()
      await phone.tapNode(confirm)
      if (midway != null) {
        await pause(Math.max(0, 2000 - (Date.now() - tappedAt)))
        sheetOpenMidway = (await phone.find(CONFIRM)) != null
        await midway()
      }
      await pause(Math.max(0, 3000 - (Date.now() - tappedAt)))
      actedAt = Date.now()
    }
  )
  if (sheet == null) return undefined
  if ((await phone.gone(CONFIRM, 30000)) == null)
    await phone.tryTap(/^Cancel$/, 3000)
  const settled = await phone.nodes()
  const after = phone.fielders(settled)
  let timing: SwapFrame & { drawnByMs?: number }
  try {
    timing = await readSwap(
      file,
      { startedAtMs, stoppedAtMs },
      tappedAt,
      phone.screen.width,
      [
        { what: 'the sheet area', rect: sheet, mustChange: true },
        { what: 'the scoreboard', rect: scoreboard, mustChange: true },
        ...[...plates, ...phone.fielderNodes(settled)].map((p: Node, i) => ({
          what: `nameplate ${i + 1}`,
          rect: p.bounds!,
          mustChange: false
        }))
      ]
    )
  } catch (error) {
    timing = {
      detail: `the recording could not be read: ${(error as Error).message}`
    }
  }
  if (timing.lateStart === true)
    throw new HarnessError(
      `${timing.detail}; the stop was answered ${stoppedAtMs - actedAt} ms after it was asked`
    )
  return {
    ...(pitchedAt == null ? {} : { pitchedAtMs: pitchedAt }),
    tappedAtMs: tappedAt,
    timing,
    ...(timing.drawnByMs == null ? {} : { drawnByMs: timing.drawnByMs }),
    painted: phone.scorerPainted(settled),
    exchanged:
      before.length >= 5 &&
      after.length >= 5 &&
      !after.some(n => before.includes(n)),
    before,
    after,
    ...(sheetOpenMidway == null ? {} : { sheetOpenMidway })
  }
}

/** The recording's frames, cropped to each area, against the tap. */
async function readSwap(
  file: string,
  recorded: { startedAtMs: number; stoppedAtMs: number },
  tapAt: number,
  screenWidth: number,
  areas: Array<{ what: string; rect: Rect; mustChange: boolean }>
): Promise<SwapFrame & { drawnByMs?: number }> {
  const pts = frameTimes(file)
  const times = frameTimesMs(recorded.startedAtMs, pts)
  const end = recordingSeconds(file)
  const proven = provenBefore(times, pts, recorded.stoppedAtMs, tapAt, end)
  const size = videoSize(file)
  const scale = size.width / screenWidth
  const regions: FrameRegion[] = areas.map(area => ({
    what: area.what,
    mustChange: area.mustChange,
    crops: []
  }))
  const rects = areas.map(area => inFrame(area.rect, scale, size))
  await eachGrayFrame(file, size, frame => {
    regions.forEach((region, i) => region.crops.push(crop(frame, rects[i])))
  })
  const found = swapFrame(times, tapAt, regions, SETTLED_MS, proven)
  return {
    ...found,
    ...(found.index == null
      ? {}
      : {
          drawnByMs: latestTimeMs(pts, recorded.stoppedAtMs, found.index, end)
        }),
    detail: `${found.detail}; ${file}`
  }
}
