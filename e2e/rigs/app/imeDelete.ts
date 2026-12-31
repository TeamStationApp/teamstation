/**
 * Backspace on a phone's keyboard. On Android, the input method's own delete
 * key, tapped where the hierarchy draws it: Samsung's keyboard (honeyboard)
 * takes no injected Backspace key event out of an empty field, so a chosen
 * place's pill stays, but its on-screen key removes it. Where no input
 * method's delete key is drawn (another keyboard, or iOS), the driver's
 * `pressKey('Backspace')`.
 */
import { flatten, type Node } from '../coach/coachApp'

/** A node an input method draws: its view id names the keyboard. */
const IME_ID = /inputmethod|honeyboard/i
/** The delete key's label, on its text or its accessibility text. */
const DELETE_LABEL = /^(delete|backspace|del)$/i

export interface Point {
  x: number
  y: number
}

/**
 * The centre of the input method's delete key, in the hierarchy's units, or
 * undefined when no input method shows one. The key must sit inside the
 * largest input-method node, so an app's own "Delete" button is never it.
 */
export function imeDeleteKey(root: Node | undefined): Point | undefined {
  if (root == null) return undefined
  const nodes = flatten(root)
  let keyboard: Node['bounds']
  for (const node of nodes) {
    const bounds = node.bounds
    if (bounds == null || !IME_ID.test(node.id ?? '')) continue
    if (
      keyboard == null ||
      bounds.width * bounds.height > keyboard.width * keyboard.height
    )
      keyboard = bounds
  }
  if (keyboard == null) return undefined
  const board = keyboard
  for (const node of nodes) {
    const label = node.accessibilityText ?? node.text ?? ''
    if (node.bounds == null || !DELETE_LABEL.test(label)) continue
    const x = node.bounds.x + node.bounds.width / 2
    const y = node.bounds.y + node.bounds.height / 2
    if (
      x >= board.x &&
      x <= board.x + board.width &&
      y >= board.y &&
      y <= board.y + board.height
    )
      return { x: Math.round(x), y: Math.round(y) }
  }
  return undefined
}

interface DeleteDevice {
  hierarchy: () => Promise<unknown>
  tapOn: (selector: { point: string }) => Promise<unknown>
  pressKey: (key: 'Backspace') => Promise<unknown>
}

/**
 * Backspace once: on Android the input method's delete key by point when the
 * hierarchy shows one, else the driver's key event. Answers which it used.
 */
export async function pressBackspace(
  device: DeleteDevice,
  platform: 'ios' | 'android'
): Promise<'ime-key' | 'key-event'> {
  if (platform === 'android') {
    const key = imeDeleteKey((await device.hierarchy()) as Node | undefined)
    if (key != null) {
      await device.tapOn({ point: `${key.x},${key.y}` })
      return 'ime-key'
    }
  }
  await device.pressKey('Backspace')
  return 'key-event'
}
