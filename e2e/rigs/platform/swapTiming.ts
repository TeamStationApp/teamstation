import {
  eachGrayFrame,
  frameTimes,
  recordScreen,
  videoSize
} from '../../core/video'
import {
  label,
  type Node,
  type OfflinePhone,
  type Rect
} from './offlineScreens'
import {
  type FrameRegion,
  frameTimesMs,
  type SwapFrame,
  swapFrame
} from './timing'

/**
 * One Confirm Swap, recorded: maestro-d records the phone's screen from the
 * open sheet to three seconds after the tap, the recording is kept in the
 * run directory, and its frames are read for when the swap is drawn
 * (`timing.ts`). A frame is timed on the runner's clock from when the
 * recording was asked for, which is no later than it began, so a frame is
 * never timed before it was drawn; the tap is timed before it is sent.
 */

export interface SwapRead {
  /** From the recording: the tap to the sheet gone and the sides exchanged. */
  timing: SwapFrame
  /** Once settled, the scorer is drawn, not "Loading game". */
  painted: boolean
  /** Once settled, the fielders are the other side's. */
  exchanged: boolean
  before: string[]
  after: string[]
  /** Two seconds after the tap, with `midway`: the sheet still open, or not. */
  sheetOpenMidway?: boolean
}

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** Every fourth pixel each way of `rect` (in frame pixels), copied. */
function crop(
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
function inFrame(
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

/**
 * Opens Swap Home and Away and taps Confirm Swap while the screen is
 * recorded as `<name>.mp4`; `midway` runs two seconds after the tap (a
 * checkpoint of the stalled sheet). Leaves the sheet closed. Undefined when
 * the sheet offers no Confirm Swap.
 */
export async function recordedSwap(
  phone: OfflinePhone,
  name: string,
  midway?: () => Promise<void>
): Promise<SwapRead | undefined> {
  const was = await phone.nodes()
  const before = phone.fielders(was)
  const plates = phone.fielderNodes(was)
  const text = await phone.swapSheetText()
  const confirm = await phone.waitFor(
    /^(Confirm Swap|Reset and Swap)$/,
    10000,
    n => (n.type ?? '').includes('Button') || phone.platform === 'android'
  )
  if (confirm?.bounds == null || text?.bounds == null) return undefined
  const button = confirm.bounds
  const top = Math.min(text.bounds.y, button.y) - 12
  const sheet = {
    x: 0,
    y: top,
    width: phone.screen.width,
    height: button.y + button.height + 12 - top
  }
  // The scoreboard is drawn, not in the hierarchy: the band under the menu.
  const menu = was.find(n => label(n) === 'Open scoring menu')?.bounds
  const scoreboard = {
    x: 0,
    y: menu == null ? phone.screen.height * 0.15 : menu.y + menu.height,
    width: phone.screen.width,
    height: phone.screen.width * 0.2
  }
  let tappedAt = 0
  let sheetOpenMidway: boolean | undefined
  const { file, startedAtMs } = await recordScreen(
    phone.m,
    phone.ctx.runDir,
    name,
    async () => {
      // The recording's first frames come a moment after it is asked for.
      await pause(500)
      tappedAt = Date.now()
      await phone.tapNode(confirm)
      if (midway != null) {
        await pause(Math.max(0, 2000 - (Date.now() - tappedAt)))
        sheetOpenMidway =
          (await phone.find(/^(Confirm Swap|Reset and Swap)$/)) != null
        await midway()
      }
      await pause(Math.max(0, 3000 - (Date.now() - tappedAt)))
    }
  )
  if ((await phone.gone(/^(Confirm Swap|Reset and Swap)$/, 30000)) == null)
    await phone.tryTap(/^Cancel$/, 3000)
  const settled = await phone.nodes()
  const after = phone.fielders(settled)
  let timing: SwapFrame
  try {
    timing = await readSwap(file, startedAtMs, tappedAt, phone.screen.width, [
      { what: 'the sheet area', rect: sheet, mustChange: true },
      { what: 'the scoreboard', rect: scoreboard, mustChange: true },
      ...[...plates, ...phone.fielderNodes(settled)].map((p: Node, i) => ({
        what: `nameplate ${i + 1}`,
        rect: p.bounds!,
        mustChange: false
      }))
    ])
  } catch (error) {
    timing = {
      detail: `the recording could not be read: ${(error as Error).message}`
    }
  }
  return {
    timing,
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
  startedAtMs: number,
  tapAt: number,
  screenWidth: number,
  areas: Array<{ what: string; rect: Rect; mustChange: boolean }>
): Promise<SwapFrame> {
  const times = frameTimesMs(startedAtMs, frameTimes(file))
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
  const found = swapFrame(times, tapAt, regions)
  return { ...found, detail: `${found.detail}; ${file}` }
}
