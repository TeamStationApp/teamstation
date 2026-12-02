/**
 * Typing on a phone. WebDriverAgent drops or swaps a key when a field redraws
 * under a whole string, so a value that can be read back is checked, and a
 * miss is typed one character at a time.
 */

const wait = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** The driver's raw hierarchy, as text, or nothing when this device has none. */
async function hierarchyText(device: any): Promise<string | undefined> {
  if (typeof device.hierarchyRaw !== 'function') return undefined
  try {
    const raw = await device.hierarchyRaw()
    return typeof raw === 'string'
      ? raw
      : Buffer.from(raw as Uint8Array).toString('utf8')
  } catch {
    return undefined
  }
}

function decode(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

/** The value a field reports in a raw hierarchy, when the driver includes one. */
export function valueFromHierarchy(
  raw: string,
  name: string
): string | undefined {
  if (raw.trimStart().startsWith('{')) {
    let flat: { nodes?: Array<{ identifier?: string; value?: string }> }
    try {
      flat = JSON.parse(raw)
    } catch {
      return undefined
    }
    return flat.nodes?.find(node => node.identifier === name)?.value
  }
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const element = new RegExp(`<[^>]*\\bname="${escaped}"[^>]*>`).exec(raw)?.[0]
  if (element == null) return undefined
  const value = /\bvalue="([^"]*)"/.exec(element)?.[1]
  return value == null ? undefined : decode(value)
}

/** XCUITest's kinds of text field, which a label's own static text is not. */
const TEXT_FIELD =
  /^<XCUIElementType(?:TextField|SecureTextField|TextView|SearchField)\b/

/**
 * What the last text field named `name` holds in a raw hierarchy: `''` for
 * one XCUITest lists without a value, nothing when no such field is listed
 * (Android's tree, and the web's, give a field no value). A label drawn as
 * static text above the field shares its name and is passed over.
 */
export function textFieldValue(raw: string, name: string): string | undefined {
  if (raw.trimStart().startsWith('{')) return valueFromHierarchy(raw, name)
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const element = (
    raw.match(new RegExp(`<[^>]*\\bname="${escaped}"[^>]*>`, 'g')) ?? []
  )
    .filter(found => TEXT_FIELD.test(found))
    .at(-1)
  if (element == null) return undefined
  const value = /\bvalue="([^"]*)"/.exec(element)?.[1]
  return value == null ? '' : decode(value)
}

/** What the text field `name` holds, where the device's raw tree says. */
export async function readTextField(
  device: any,
  name: string
): Promise<string | undefined> {
  const raw = await hierarchyText(device)
  if (raw == null || raw.trim() === '') return undefined
  return textFieldValue(raw, name)
}

/**
 * What every named XCUITest text field holds, by name (the last of a name),
 * or nothing where the device's raw tree values no field.
 */
export async function readTextFields(
  device: any
): Promise<Map<string, string> | undefined> {
  const raw = await hierarchyText(device)
  if (raw == null || raw.trimStart().startsWith('{')) return undefined
  const held = new Map<string, string>()
  for (const [element] of raw.matchAll(/<[^>]*>/g)) {
    if (!TEXT_FIELD.test(element)) continue
    const name = /\bname="([^"]*)"/.exec(element)?.[1]
    if (name == null || name === '') continue
    const value = /\bvalue="([^"]*)"/.exec(element)?.[1]
    held.set(decode(name), value == null ? '' : decode(value))
  }
  return held.size === 0 ? undefined : held
}

async function readField(
  device: any,
  name: string
): Promise<string | undefined> {
  const raw = await hierarchyText(device)
  if (raw == null || raw.trim() === '') return undefined
  return valueFromHierarchy(raw, name)
}

/** A secure field reports a bullet for each character instead of the text. */
function holds(actual: string, expected: string): boolean {
  if (actual === expected) return true
  return actual.length === expected.length && /^[•●*]+$/u.test(actual)
}

/**
 * How long typing a field again one key at a time may take, all its keys
 * together. A field that never takes text (seen on Device Farm iPhones: the
 * placeholder stays and no keyboard comes up) otherwise costs a driver round
 * trip and more per key, minutes for an address and a password.
 */
export const SLOW_TYPING_MS = 30_000

/** When typing one key at a time gives up: at `until`, a budget of `ms`. */
interface SlowTyping {
  until: number
  ms: number
}

function slowTyping(ms: number): SlowTyping {
  return { until: Date.now() + ms, ms }
}

/** The failure of a field that would not take what was typed into it. Never names the text. */
function neverTookText(name: string, why: string): Error {
  return new Error(`${name} never took the text typed into it: ${why}`)
}

/** `promise`, or `late()`'s error once `ms` pass first. */
async function within<T>(
  promise: Promise<T>,
  ms: number,
  late: () => Error
): Promise<T> {
  // Settled late, its outcome is no one's.
  promise.catch(() => undefined)
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => {
            reject(late())
          },
          Math.max(0, ms)
        )
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** Types `text` one key at a time, and gives the field up once `slow` runs out. */
async function typeSlowly(
  device: any,
  name: string,
  text: string,
  slow: SlowTyping
): Promise<void> {
  let typed = 0
  const late = (): Error =>
    neverTookText(
      name,
      `typing it one key at a time ran past ${slow.ms / 1000} s, ${typed} of ${text.length} keys in`
    )
  for (const character of text) {
    if (Date.now() >= slow.until) throw late()
    await within(
      Promise.resolve(device.inputText({ text: character })),
      slow.until - Date.now(),
      late
    )
    typed++
    await wait(150)
  }
}

/**
 * Types `text` into the focused field `name` one key at a time, for up to
 * `ms` in all: a field that redraws under a whole string keeps each key
 * typed on its own. Past `ms` it fails, naming the field, never the text.
 */
export async function typeKeys(
  device: any,
  name: string,
  text: string,
  ms: number = SLOW_TYPING_MS
): Promise<void> {
  await typeSlowly(device, name, text, slowTyping(ms))
}

async function write(
  device: any,
  name: string,
  text: string,
  slow: SlowTyping | undefined
): Promise<void> {
  await device.tapOn({ text: name })
  if (typeof device.eraseText === 'function') {
    await device.eraseText({ characters: Math.max(text.length + 8, 80) })
  }
  if (slow == null) {
    await device.inputText({ text })
    return
  }
  await typeSlowly(device, name, text, slow)
}

/**
 * Replaces whatever `name` holds with `text`. When the driver reports the
 * field's value and the first try is short, types one character at a time,
 * for up to SLOW_TYPING_MS.
 */
export async function typeInto(
  device: any,
  name: string,
  text: string
): Promise<void> {
  await write(device, name, text, undefined)
  const actual = await readField(device, name)
  if (actual == null || holds(actual, text)) return
  await write(device, name, text, slowTyping(SLOW_TYPING_MS))
}

/** A form field as a test finds it: by the id the app gives it, and by its label. */
export interface FieldRef {
  /** The field's id where the app sets one (its testID, Android's resource id). */
  id: string
  /** The field's label, which every surface reads it by. */
  name: string
}

/** How long a tapped field has to report focus, where the tree reports focus. */
export interface FocusTiming {
  /** For the tapped field to take focus while another field reports it. */
  focusMs?: number
  /** With no node reporting focus at all, for the tree to report any. */
  anyFocusMs?: number
}

/** `typeIntoField`'s timing: the focus's, and the slow typing's. */
export interface TypingTiming extends FocusTiming {
  /** For typing the field again one key at a time; SLOW_TYPING_MS by default. */
  slowTypingMs?: number
}

/** A node as the normalized tree gives it, as far as focus goes. */
export interface FocusNode {
  id?: string
  text?: string
  accessibilityText?: string
  focused?: boolean
  children?: FocusNode[]
}

/** The device's hierarchy, flattened, or nothing when this device has none. */
async function treeOf(device: any): Promise<FocusNode[] | undefined> {
  if (typeof device.hierarchy !== 'function') return undefined
  try {
    const all: FocusNode[] = []
    const walk = (node: FocusNode | undefined): void => {
      if (node == null) return
      all.push(node)
      for (const child of node.children ?? []) walk(child)
    }
    walk((await device.hierarchy()) as FocusNode)
    return all
  } catch {
    return undefined
  }
}

/**
 * Whether the tapped field holds focus: `here`, `elsewhere` when another
 * node reports it, or `unknown` when nothing does (a tree without focus,
 * as iOS and the web give).
 */
export async function focusOf(
  device: any,
  isField: (node: FocusNode) => boolean,
  timing: Required<FocusTiming>
): Promise<'here' | 'elsewhere' | 'unknown'> {
  const start = Date.now()
  for (;;) {
    const nodes = await treeOf(device)
    if (nodes == null) return 'unknown'
    const focused = nodes.filter(node => node.focused === true)
    if (focused.some(isField)) return 'here'
    const waited = Date.now() - start
    if (focused.length === 0 && waited >= timing.anyFocusMs) return 'unknown'
    if (waited >= timing.focusMs) return 'elsewhere'
    await wait(100)
  }
}

/** maestro-d's refusal to tap a field the on-screen keyboard is over. */
const KEYBOARD_COVERS = /keyboard is covering it/i

function coveredByKeyboard(error: unknown): boolean {
  return KEYBOARD_COVERS.test(
    error instanceof Error ? error.message : String(error)
  )
}

/** Whether the device says it is Android; a device that cannot say is not. */
async function isAndroid(device: any): Promise<boolean> {
  if (typeof device.platformInfo !== 'function') return false
  try {
    const info = await device.platformInfo()
    return String(info?.platform ?? '').toLowerCase() === 'android'
  } catch {
    return false
  }
}

/** How long a covered field's scroll into view may take. */
const SCROLL_MS = 10000

/**
 * Taps `selector`, and when maestro-d refuses because the keyboard is over
 * the field, gets it out of the way and taps again: on Android by hiding
 * the keyboard, then, still covered, by scrolling the field into view. On
 * iOS hiding the keyboard sends Return, and the e-mail field's Return sends
 * the form before the password is in it, so there it only scrolls. A tap
 * that is still refused fails with the first refusal.
 */
async function tapUncovered(device: any, selector: object): Promise<void> {
  let covered: unknown
  try {
    await device.tapOn(selector)
    return
  } catch (error) {
    if (!coveredByKeyboard(error)) throw error
    covered = error
  }
  if (typeof device.hideKeyboard === 'function' && (await isAndroid(device))) {
    await device.hideKeyboard().catch(() => undefined)
    try {
      await device.tapOn(selector)
      return
    } catch (error) {
      if (!coveredByKeyboard(error)) throw error
    }
  }
  if (typeof device.scrollUntilVisible === 'function') {
    await device
      .scrollUntilVisible({
        element: selector,
        direction: 'DOWN',
        timeout: SCROLL_MS
      })
      .catch(() => undefined)
    try {
      await device.tapOn(selector)
      return
    } catch (error) {
      if (!coveredByKeyboard(error)) throw error
    }
  }
  throw covered
}

/**
 * Taps `field` by its id when the tree has a node with it, else by its
 * label, and where the tree reports focus waits for the field to hold it.
 * A tap that leaves another field focused is tried once more; a second
 * miss fails, so text never goes into the wrong field unseen. Android's
 * tree gives a field no value to read back, so this is its only check.
 * A tap the keyboard covers goes through `tapUncovered`.
 */
async function focusField(
  device: any,
  field: FieldRef,
  timing: Required<FocusTiming>
): Promise<void> {
  const byId = ((await treeOf(device)) ?? []).some(node => node.id === field.id)
  const selector = byId ? { id: field.id } : { text: field.name }
  const isField = (node: FocusNode): boolean =>
    byId
      ? node.id === field.id
      : node.id === field.name ||
        node.accessibilityText === field.name ||
        node.text === field.name
  for (let tap = 1; tap <= 2; tap++) {
    await tapUncovered(device, selector)
    if ((await focusOf(device, isField, timing)) !== 'elsewhere') return
  }
  throw new Error(
    `${field.name} never took focus: another field kept it after two taps`
  )
}

/** maestro-d's refusal to type when no keyboard came up and nothing took focus. */
const NO_KEYBOARD = /no keyboard appeared/i

/**
 * Focuses `field`, erases it and types `text`. A tap can leave no keyboard
 * up, though the field is in plain view: maestro-d then refuses to type
 * (seen in Safari on a hub iPhone, where the tree reports no focus to wait
 * for). The field is tapped, erased and typed once more; a second refusal
 * fails as the first did.
 */
async function writeField(
  device: any,
  field: FieldRef,
  text: string,
  slow: SlowTyping | undefined,
  timing: Required<FocusTiming>
): Promise<void> {
  const once = async (): Promise<void> => {
    await focusField(device, field, timing)
    if (typeof device.eraseText === 'function') {
      await device.eraseText({ characters: Math.max(text.length + 8, 80) })
    }
    if (slow == null) {
      await device.inputText({ text })
      return
    }
    await typeSlowly(device, field.name, text, slow)
  }
  try {
    await once()
  } catch (error) {
    if (
      !NO_KEYBOARD.test(error instanceof Error ? error.message : String(error))
    )
      throw error
    await once()
  }
}

/**
 * `typeInto` for a field the app gives an id: tapped by that id (by its
 * label on a build or surface without it), focus confirmed where the tree
 * reports focus, then typed and, where the driver reports values, read
 * back by id or label and typed slowly on a miss. The slow typing has
 * `slowTypingMs` in all, and a field still short after it fails, naming
 * the field and how much of the text it shows, never the text.
 */
export async function typeIntoField(
  device: any,
  field: FieldRef,
  text: string,
  focus: TypingTiming = {}
): Promise<void> {
  const timing = {
    focusMs: 2000,
    anyFocusMs: 500,
    slowTypingMs: SLOW_TYPING_MS,
    ...focus
  }
  const readBack = async (): Promise<string | undefined> =>
    (await readField(device, field.id)) ?? (await readField(device, field.name))
  await writeField(device, field, text, undefined, timing)
  const actual = await readBack()
  if (actual == null || holds(actual, text)) return
  await writeField(device, field, text, slowTyping(timing.slowTypingMs), timing)
  const after = await readBack()
  if (after == null || holds(after, text)) return
  throw neverTookText(
    field.name,
    `after typing it one key at a time it reads back ${after.length} characters, not the ${text.length} typed`
  )
}
