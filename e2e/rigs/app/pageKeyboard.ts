import { screenBox } from '../app-shell/screenBox'
import { type Box, boxOf, flatten, type Node } from './keyboardDock'

/**
 * Where a phone's keyboard is. Android's accessibility tree holds no
 * keyboard: Mason's `keyboardVisible` answers its frame, in the screen's
 * pixels. An iPhone's tree holds it.
 */

/** What the rig asks of the attached phone. */
export interface KeyboardDevice {
  keyboardVisible: () => Promise<unknown>
  hierarchy: () => Promise<unknown>
  screenshot: () => Promise<Uint8Array>
}

/** A PNG's size, from its header. */
export function pngSize(png: Uint8Array): { width: number; height: number } {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  return { width: view.getUint32(16), height: view.getUint32(20) }
}

/** `frame`, in a picture's pixels, in the units of the hierarchy whose screen is `screen`. */
export function scaledFrame(
  frame: Box,
  picture: { width: number; height: number },
  screen: Box
): Box {
  const across = screen.width / picture.width
  const down = screen.height / picture.height
  return {
    x: screen.x + frame.x * across,
    y: screen.y + frame.y * down,
    width: frame.width * across,
    height: frame.height * down
  }
}

/** The frame in a `keyboardVisible` answer, once the keyboard has come to rest. */
export function shownFrame(answer: unknown): Box | undefined {
  const outer = answer as { data?: unknown } | null | undefined
  const said: { state?: unknown; frame?: Partial<Box> } | null | undefined =
    outer?.data ?? outer
  const { x, y, width, height } = said?.frame ?? {}
  if (said?.state !== 'shown') return undefined
  if (x == null || y == null || width == null || height == null)
    return undefined
  return { x, y, width, height }
}

/** The screen, in the hierarchy's units, as `screenBox` finds it. */
export function screenBoxOf(nodes: Node[]): Box {
  const screen = screenBox(
    nodes.map(node => ({ type: node.type, bounds: boxOf(node) }))
  )
  if (screen == null) throw new Error('the hierarchy has no boxes')
  return screen
}

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * The keyboard's frame in the hierarchy's units, once it is up and still. A
 * driver that answers no frame fails here, so no check passes for want of a
 * keyboard to compare with.
 */
export async function keyboardFrame(
  device: KeyboardDevice,
  timeoutMs = 8000
): Promise<Box> {
  const until = Date.now() + timeoutMs
  let last: Box | undefined
  for (;;) {
    const now = shownFrame(await device.keyboardVisible())
    if (now != null && last?.y === now.y && last.height === now.height) {
      const nodes = flatten((await device.hierarchy()) as Node)
      const picture = pngSize(await device.screenshot())
      return scaledFrame(now, picture, screenBoxOf(nodes))
    }
    last = now
    if (Date.now() > until)
      throw new Error('keyboardVisible answered no frame of a keyboard shown')
    await pause(250)
  }
}

/**
 * Where the action key (Next, Done) of an Android phone's keyboard is, as the
 * `x%,y%` of a tap. Gboard has it at the right end of its lowest row, whose
 * distance from the keyboard's foot goes with the keyboard's width.
 */
export function actionKeyPoint(keyboard: Box, screen: Box): string {
  const x = keyboard.x + keyboard.width * 0.92
  const y = keyboard.y + keyboard.height - keyboard.width * 0.223
  const across = ((x - screen.x) / screen.width) * 100
  const down = ((y - screen.y) / screen.height) * 100
  return `${across.toFixed(1)}%,${down.toFixed(1)}%`
}

/**
 * Presses the action key on an Android phone's keyboard, as a person does.
 * `pressKey` sends the Enter of a keyboard plugged in, on which React Native
 * puts the screen's keyboard away.
 */
export async function pressActionKey(
  device: KeyboardDevice & {
    tapOn: (options: {
      point: string
      retryTapIfNoChange: boolean
    }) => Promise<unknown>
  }
): Promise<void> {
  const keyboard = await keyboardFrame(device)
  const screen = screenBoxOf(flatten((await device.hierarchy()) as Node))
  await device.tapOn({
    point: actionKeyPoint(keyboard, screen),
    retryTapIfNoChange: false
  })
}

/**
 * The top of an iPhone's keyboard, from its tree: the `inputView`'s, which is
 * the keyboard's whole frame. The `Keyboard` node is its keys alone, which
 * start some points lower, and serves only where there is no `inputView`. A
 * closed keyboard's nodes can stay in the tree, parked below the window. With
 * none on the screen it fails, so no check passes for want of a keyboard.
 */
export function iphoneKeyboardTop(nodes: Node[]): number {
  const screen = boxOf(nodes[0])
  const bottom = screen == null ? Infinity : screen.y + screen.height
  const topOf = (name: string): number | undefined =>
    nodes
      .filter(node => node.type === name || node.id === name)
      .map(boxOf)
      .find(box => box != null && box.height > 0 && box.y < bottom)?.y
  const top = topOf('inputView') ?? topOf('Keyboard')
  if (top == null)
    throw new Error('no inputView and no Keyboard on the iPhone’s screen')
  return top
}
