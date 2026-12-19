/**
 * The Android input method window as the chat2 UI reads it
 * (`src/test/chat2Ui.ts` `observeAndroidIme`), from Mason's own
 * `keyboardVisible`: since Mason 2.1.0 it answers `{visible, state, frame?,
 * bottomInset}` on Android, `state` being `shown`, `hidden` or `animating`
 * and `frame` the keyboard's window in screen pixels.
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { masonCommand, masonGap } from '../../../core/masonGap'
import { BlockedError } from '../../../core/result'
import type {
  AndroidCaptureIme,
  Args,
  Bounds
} from '../../../rigs/chat2Maestro'

/** A Mason before 2.1.0 answers `keyboardVisible` with `visible` only. */
export const NO_ANDROID_IME_FRAME = masonGap(
  'android-ime-frame',
  'needs the Android input method window’s frame and state, which Mason ' +
    'keyboardVisible reports only from 2.1.0 (this one answered no state)'
)

/** `'open'` needs the keyboard's frame; `'state'` whether it is up at all. */
export type ImeMode = 'open' | 'state'

export interface Size {
  width: number
  height: number
}

/** What chat2Ui's `observeAndroidIme` answers. */
export interface ImeObservation {
  bounds?: Bounds
  state?: AndroidCaptureIme
  rawPath: string
  viewport: Size
}

/** Mason's `keyboardVisible` data, whether or not the client wraps it in `data`. */
export function keyboardData(answer: unknown): Args {
  const data = (answer as { data?: unknown } | null | undefined)?.data
  const value = data != null && typeof data === 'object' ? data : answer
  if (value == null || typeof value !== 'object')
    throw new Error(
      'Mason keyboardVisible gave no answer: ' + JSON.stringify(answer)
    )
  return value as Args
}

function frameOf(data: Args, screen: Size): Bounds {
  const frame = data.frame as Partial<Bounds> | undefined
  if (frame == null)
    throw new Error(
      'Mason keyboardVisible answered shown with no frame: ' +
        JSON.stringify(data)
    )
  const { x, y, width, height } = frame
  if (
    ![x, y, width, height].every(n => typeof n === 'number' && isFinite(n)) ||
    Number(width) <= 0 ||
    Number(height) <= 0 ||
    Number(x) < 0 ||
    Number(y) < 0 ||
    Number(x) + Number(width) > screen.width ||
    Number(y) + Number(height) > screen.height
  )
    throw new Error(
      `Mason keyboardVisible frame ${JSON.stringify(frame)} is not on the ` +
        `${screen.width}x${screen.height} screen`
    )
  return frame as Bounds
}

/**
 * Mason's answer as chat2Ui's contract has it, or `'animating'` while the
 * keyboard slides in or out (no answer yet). `shown` gives the frame,
 * scaled from `screen` pixels into `viewport` units, as `bounds` and as
 * the open state's `keyboard`, and `shown` with no frame fails naming it.
 * `hidden` (or `visible: false` with a state other than `shown`) is closed
 * in `'state'` mode, and in `'open'` mode the error chat2Ui's
 * `readAndroidIme` re-reads on a physical phone, since a keyboard can still
 * read hidden right after the tap that opens it.
 */
export function androidImeAnswer(
  answer: unknown,
  screen: Size,
  viewport: Size,
  mode: ImeMode
): { bounds?: Bounds; state: AndroidCaptureIme } | 'animating' {
  const data = keyboardData(answer)
  const state = data.state
  if (state === 'animating') return 'animating'
  if (state == null) throw new BlockedError(NO_ANDROID_IME_FRAME)
  // `visible` is false for a keyboard that is up but whose frame dumpsys did
  // not give (Mason sets it to state != hidden && frame != nil): only a state
  // that is not `shown` is closed by it.
  if (state === 'hidden' || (data.visible === false && state !== 'shown')) {
    if (mode === 'open')
      throw new Error(
        `Hidden, conflicting or unknown Android IME visibility (Mason: ${JSON.stringify(state)})`
      )
    return { state: { state: 'already-closed', flags: data } }
  }
  if (state !== 'shown')
    throw new Error(
      `Hidden, conflicting or unknown Android IME visibility (Mason: ${JSON.stringify(state)})`
    )
  const frame = frameOf(data, screen)
  const sx = viewport.width / screen.width
  const sy = viewport.height / screen.height
  const keyboard = {
    x: frame.x * sx,
    y: frame.y * sy,
    width: frame.width * sx,
    height: frame.height * sy
  }
  return { bounds: keyboard, state: { state: 'open', keyboard, flags: data } }
}

/** The device's screen in pixels, from Mason's `platformInfo`. */
export function screenOf(info: unknown): Size {
  const { screenWidth, screenHeight } = (info ?? {}) as Args
  const width = Number(screenWidth)
  const height = Number(screenHeight)
  assert(
    width > 0 && height > 0 && isFinite(width) && isFinite(height),
    'Mason platformInfo gave no screen size: ' + JSON.stringify(info)
  )
  return { width, height }
}

/**
 * The Mason device calls the IME read makes. `keyboardVisible` goes through
 * `command`, since its own method takes no options and so no `signal`.
 */
export interface ImeDevice {
  platformInfo: (options: { signal: AbortSignal }) => Promise<unknown>
  command: (
    name: 'keyboardVisible',
    // keyboardVisible takes no value: Mason's client refuses even a null one.
    value: undefined,
    options: { signal: AbortSignal }
  ) => Promise<unknown>
}

/** How long past the call's limit its last read may take to answer. */
export const IME_READ_MARGIN_MS = 2000

/**
 * Reads Mason's `keyboardVisible` until the keyboard is not animating,
 * every 100 ms within the call's limit (`timeoutMs`, at most 5000 ms), and
 * answers it in the device's screen pixels (the units of its hierarchy),
 * Mason's last answer written as JSON to the returned `rawPath`. A read
 * started within the limit has `readMarginMs` more to answer; one that
 * hangs past that is cut off, as is every read once the caller's `signal`
 * aborts.
 */
export async function observeAndroidIme(
  device: ImeDevice,
  options: {
    runDir: string
    mode: ImeMode
    signal?: AbortSignal
    timeoutMs?: number
    readMarginMs?: number
    steps?: Args[]
  }
): Promise<ImeObservation> {
  const limit = Math.min(5000, options.timeoutMs ?? 5000)
  const end = Date.now() + limit
  // One signal for every Mason call: the caller's, and the call's own limit
  // plus a margin for the last read, so a request that hangs cannot outlast
  // either, and a read started at the limit can still answer.
  const hung = AbortSignal.timeout(
    limit + (options.readMarginMs ?? IME_READ_MARGIN_MS)
  )
  const signal =
    options.signal == null ? hung : AbortSignal.any([options.signal, hung])
  const commands = { commands: ['keyboardVisible', 'platformInfo'] }
  const proof: Args = {
    name: 'Android IME read from Mason keyboardVisible',
    mode: options.mode,
    outcome: 'failed'
  }
  options.steps?.push(proof)
  try {
    const screen = screenOf(
      await masonCommand(
        'android-ime-frame',
        commands,
        async () => await device.platformInfo({ signal })
      )
    )
    const read = async (): Promise<unknown> => {
      signal.throwIfAborted()
      return await masonCommand(
        'android-ime-frame',
        commands,
        async () =>
          await device.command('keyboardVisible', undefined, { signal })
      )
    }
    let answer = await read()
    let reads = 1
    const rawPath = join(options.runDir, `android-ime-${randomUUID()}.json`)
    const keep = (): void => {
      writeFileSync(rawPath, JSON.stringify(answer, null, 2) + '\n', {
        flag: 'wx',
        mode: 0o600
      })
      Object.assign(proof, { rawPath, reads, screen })
    }
    for (;;) {
      let result: ReturnType<typeof androidImeAnswer>
      try {
        result = androidImeAnswer(answer, screen, screen, options.mode)
      } catch (error) {
        keep()
        throw error
      }
      if (result !== 'animating') {
        keep()
        Object.assign(proof, { bounds: result.bounds, outcome: 'passed' })
        return { ...result, rawPath, viewport: screen }
      }
      if (Date.now() + 100 > end) {
        keep()
        throw new Error(`Android IME still animating after ${limit} ms`)
      }
      await new Promise(resolve => setTimeout(resolve, 100))
      try {
        answer = await read()
      } catch (error) {
        if (!hung.aborted || options.signal?.aborted === true) throw error
        keep()
        throw new Error(
          `Android IME still animating after ${limit} ms (the next read did not answer)`
        )
      }
      reads++
    }
  } catch (error) {
    proof.error = error instanceof Error ? error.message : String(error)
    throw error
  }
}
