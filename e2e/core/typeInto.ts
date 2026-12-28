import { onCloudAndroid, onCloudPhone } from './cloudPhone'
import { keyboardShowing } from './keyboard'
import { closeSavedPasswordSheet } from './savedPasswordSheet'
import { noteShortfall } from './shortfalls'

/**
 * Typing on a phone. WebDriverAgent drops or swaps a key when a field redraws
 * under a whole string, so a value that can be read back is checked, and a
 * miss is typed one character at a time. A cloud phone retypes the whole
 * string instead (`typeWholeOnCloud`).
 */

const wait = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** The driver's raw hierarchy, as text, or nothing when this device has none. */
export async function hierarchyText(device: any): Promise<string | undefined> {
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

/** What a text field holds, and the placeholder it shows while empty. */
export interface FieldState {
  value: string
  placeholder?: string
}

/**
 * What the last text field named `name` holds in a raw hierarchy, with its
 * placeholder where XCUITest gives one: an empty React Native field on an
 * iPhone reports its placeholder as its value. Nothing when no such field
 * is listed.
 */
export function textFieldState(
  raw: string,
  name: string
): FieldState | undefined {
  if (raw.trimStart().startsWith('{')) {
    const value = valueFromHierarchy(raw, name)
    return value == null ? undefined : { value }
  }
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const element = (
    raw.match(new RegExp(`<[^>]*\\bname="${escaped}"[^>]*>`, 'g')) ?? []
  )
    .filter(found => TEXT_FIELD.test(found))
    .at(-1)
  if (element == null) return undefined
  const value = /\bvalue="([^"]*)"/.exec(element)?.[1]
  const placeholder = /\bplaceholderValue="([^"]*)"/.exec(element)?.[1]
  return {
    value: value == null ? '' : decode(value),
    ...(placeholder == null ? {} : { placeholder: decode(placeholder) })
  }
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
  return raw == null ? undefined : textFieldsIn(raw)
}

/** What every named XCUITest text field in `raw` holds, as `readTextFields` reads it. */
function textFieldsIn(raw: string): Map<string, string> | undefined {
  if (raw.trimStart().startsWith('{')) return undefined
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

/**
 * What `field` holds, from one read of the tree, by its id and else by its
 * label, as `readField` reads each; and `''` for a secure field listed
 * without a value, which Safari lists an empty password field as. Read as
 * unknown, it let a password that went nowhere pass as typed.
 */
async function readFieldRef(
  device: any,
  field: FieldRef
): Promise<string | undefined> {
  const raw = await hierarchyText(device)
  if (raw == null || raw.trim() === '') return undefined
  return (
    valueFromHierarchy(raw, field.id) ??
    labelFieldValue(raw, field.name) ??
    emptySecureField(raw, field.id) ??
    emptySecureField(raw, field.name)
  )
}

/**
 * The value of the XCUITest text field named `name` in `raw` that typing
 * presses (`pickField`: the last on screen, else the last), where it is
 * listed with one; `''` where a non-secure field lists none (Safari's empty
 * field), nothing where no such field is listed or a secure one lists none,
 * never another field's value. The static label drawn above the field shares its name
 * (Safari names both by it) and is passed over, so the label's own text is
 * never read as the field's; so is a field an earlier screen Safari keeps
 * in the tree. A JSON tree is read as `valueFromHierarchy` reads it.
 */
function labelFieldValue(raw: string, name: string): string | undefined {
  if (raw.trimStart().startsWith('{')) return valueFromHierarchy(raw, name)
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const fields = [
    ...raw.matchAll(new RegExp(`<[^>]*\\bname="${escaped}"[^>]*>`, 'g'))
  ]
    .map(([element]) => element)
    .filter(element => TEXT_FIELD.test(element))
    .map(element => ({ element, bounds: xmlBounds(element) }))
  const screen = xmlBounds(/<XCUIElementTypeApplication\b[^>]*>/.exec(raw)?.[0])
  // A tree that lists no frames: the last such field.
  const field = (pickField(screen, fields, () => true) ?? fields.at(-1))
    ?.element
  if (field == null) return undefined
  const value = /\bvalue="([^"]*)"/.exec(field)?.[1]
  if (value != null) return decode(value)
  // Safari lists an empty field without a value; a secure one is left to
  // `emptySecureField` and the keyboard checks that read it.
  return /^<XCUIElementTypeSecureTextField\b/.test(field) ? undefined : ''
}

/** The frame an XCUITest element lists, or nothing where it lists none. */
function xmlBounds(element: string | undefined): Bounds | undefined {
  if (element == null) return undefined
  const read = (key: string): number | undefined => {
    const found = new RegExp(`\\b${key}="(-?[\\d.]+)"`).exec(element)?.[1]
    return found == null ? undefined : Number(found)
  }
  const [x, y, width, height] = ['x', 'y', 'width', 'height'].map(read)
  if (x == null || y == null || width == null || height == null)
    return undefined
  return { x, y, width, height }
}

/**
 * The node `isField` picks that typing presses, among `nodes` that have a
 * size: the last whose centre lies on `screen`, else the last. Two fields
 * can share a label (an earlier screen's field that Safari keeps in the
 * tree comes first), and the one showing is the later one; tapping,
 * dragging clear of the keyboard and reading back all take this node, so
 * none of them presses one field and reads the other.
 */
export function pickField<T extends { bounds?: Bounds; type?: string }>(
  screen: Bounds | undefined,
  nodes: T[],
  isField: (node: T) => boolean
): T | undefined {
  const sized = nodes.filter(
    node =>
      isField(node) &&
      node.type !== 'Keyboard' &&
      node.bounds != null &&
      node.bounds.width > 0 &&
      node.bounds.height > 0
  )
  const showing = sized.filter(node => centreOn(screen, node.bounds))
  return showing.at(-1) ?? sized.at(-1)
}

/** Whether the centre of `box` lies on `screen` (yes where either is unknown). */
function centreOn(
  screen: Bounds | undefined,
  box: Bounds | undefined
): boolean {
  if (screen == null || box == null) return true
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  return (
    x >= screen.x &&
    x < screen.x + screen.width &&
    y >= screen.y &&
    y < screen.y + screen.height
  )
}

/** `''` where an XCUITest secure field named `name` is listed without a value. */
function emptySecureField(raw: string, name: string): string | undefined {
  if (raw.trimStart().startsWith('{')) return undefined
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const element = new RegExp(
    `<XCUIElementTypeSecureTextField\\b[^>]*\\bname="${escaped}"[^>]*>`
  ).exec(raw)?.[0]
  return element == null || /\bvalue="/.test(element) ? undefined : ''
}

/** A secure field reports a bullet for each character instead of the text. */
function holds(actual: string, expected: string): boolean {
  if (actual === expected) return true
  return actual.length === expected.length && /^[•●*]+$/u.test(actual)
}

/**
 * `holds`, and a secure field's bullets one per character it holds: iOS
 * composes `e` and a combining accent into one `é` as they are typed, so a
 * decomposed password shows a bullet for each code point of its NFC form.
 */
export function fieldHolds(actual: string, expected: string): boolean {
  if (holds(actual, expected)) return true
  if (!/^[•●*]+$/u.test(actual)) return false
  const bullets = codePoints(actual)
  return (
    bullets === codePoints(expected) ||
    bullets === codePoints(expected.normalize('NFC'))
  )
}

/** How many code points `text` has: a secure field's bullets count them. */
function codePoints(text: string): number {
  return Array.from(text).length
}

/** How a device types: its platform, in a browser, and on a simulator or emulator. */
interface DeviceKind {
  /** `ios`, `android` or `web`; empty where the device cannot say. */
  platform: string
  web: boolean
  simulator: boolean
}

/** What `platformInfo` says of the device; a device that cannot say is neither. */
async function deviceKind(device: any): Promise<DeviceKind> {
  const unknown = { platform: '', web: false, simulator: false }
  if (typeof device.platformInfo !== 'function') return unknown
  try {
    const info = await device.platformInfo()
    const platform = String(info?.platform ?? '').toLowerCase()
    return {
      platform,
      web: platform === 'web',
      simulator: info?.isSimulator === true
    }
  } catch {
    return unknown
  }
}

/**
 * Whether the keyboard may be up on the device, as the keyboard check asks
 * it: only a `false` from a real device is no. A simulator's or emulator's
 * connected hardware keyboard hides the software one while the field holds
 * focus and takes keys, so its `false` cannot tell.
 */
async function keyboardMayBeUp(
  device: any,
  kind: DeviceKind
): Promise<boolean> {
  if (kind.simulator) return true
  return (await keyboardShowing(device)) !== false
}

/**
 * What `field` holds on the device path, read as `readFieldRef` reads it,
 * except a secure field listed without a value (XCUITest lists a field
 * Safari or the app typed a password into that way too): with the keyboard
 * up, it cannot tell, so nothing, unless another field's value changed from
 * `others` (what every field held before the typing), which fails naming
 * that field; with no keyboard, `''`, a password that went nowhere. On a
 * simulator, whose hardware keyboard hides the software one, the keyboard
 * counts as up only where the tree shows it on screen or shows the field
 * focused: there the app lists a secure field holding text with bullets, so
 * a value-less one with neither is most likely empty, and is typed again.
 */
async function readFieldRead(
  device: any,
  field: FieldRef,
  others: Map<string, string> | undefined,
  kind: DeviceKind
): Promise<string | undefined> {
  const raw = await hierarchyText(device)
  if (raw == null || raw.trim() === '') return undefined
  const value =
    valueFromHierarchy(raw, field.id) ?? labelFieldValue(raw, field.name)
  if (value != null) return value
  if (
    (emptySecureField(raw, field.id) ?? emptySecureField(raw, field.name)) ==
    null
  )
    return undefined
  const typedInto = kind.simulator
    ? (await focusedIn(device, field)) ||
      (await keyboardShowing(device)) === true
    : await keyboardMayBeUp(device, kind)
  if (!typedInto) return ''
  for (const [name, held] of textFieldsIn(raw) ?? []) {
    if (name === field.id || name === field.name) continue
    const was = others?.get(name)
    if (was != null && was !== held)
      throw neverTookText(field.name, `the keys went into ${name}`)
  }
  return undefined
}

/** Whether the device's tree shows `field`, by its id or label, focused. */
async function focusedIn(device: any, field: FieldRef): Promise<boolean> {
  return ((await treeOf(device)) ?? []).some(
    node =>
      node.focused === true &&
      (node.id === field.id ||
        node.id === field.name ||
        node.accessibilityText === field.name ||
        node.text === field.name)
  )
}

/**
 * How long typing a field again one key at a time may take, all its keys
 * together, at the least; and how long typing its first key alone, then
 * the rest, may take before it. A field that never takes text (seen on
 * Device Farm iPhones: the placeholder stays and no keyboard comes up)
 * otherwise costs a driver round trip and more per key, minutes for an
 * address and a password.
 */
export const SLOW_TYPING_MS = 30_000

/**
 * Each key's share of `typeIntoField`'s one-key typing, its pause after it
 * included. WebDriverAgent took about 1.5 s a key on an iPhone 15 on iOS
 * 26.5, so a 24-key password ran past SLOW_TYPING_MS with 10 keys in.
 */
export const SLOW_KEY_MS = 2500

/** How typing one key at a time goes: for how long, and how it sees the first key land. */
interface SlowTyping {
  /** For all the keys, from the first. */
  ms: number
  /** What the field holds, to see the first key in it; nothing where it cannot be read. */
  readBack?: () => Promise<string | undefined>
  /** For the first key to show. */
  readBackMs?: number
  /** Between keys; 150 ms unless given. */
  pauseMs?: number
  /** Whether what the field reads back holds what was typed; `holds` unless given. */
  same?: (actual: string, expected: string) => boolean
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

/**
 * The keys `text` is typed as, one a grapheme: a decomposed accent (e and
 * U+0301) is one key, as a keyboard sends it. Sent apart, the iOS driver
 * typed the lone combining mark as nothing the app took ("Wrong e-mail or
 * password" for 'Accent parity 9 e\u0301', iPhone 15, 2026-12-10). ASCII
 * text gives a key a character, as before.
 */
export function keysOf(text: string): string[] {
  return Array.from(
    new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text),
    part => part.segment
  )
}

/**
 * Types `text` one key at a time, and gives the field up once `slow` runs
 * out. Where the field can be read, the first key is read back before the
 * next is typed: a field that neither shows it nor grows holds no focus,
 * and every key after it would go nowhere until the budget ran out (an
 * iPhone 15 on iOS 26.5.2 ran 30 s with 0 of 24 keys in), so it fails at
 * once. A field the erase left text in grows by the key, and goes on.
 */
async function typeSlowly(
  device: any,
  name: string,
  text: string,
  slow: SlowTyping
): Promise<void> {
  const until = Date.now() + slow.ms
  const keys = keysOf(text)
  let typed = 0
  const late = (): Error =>
    neverTookText(
      name,
      `typing it one key at a time ran past ${slow.ms / 1000} s, ${typed} of ${keys.length} keys in`
    )
  const before =
    slow.readBack == null
      ? undefined
      : await within(slow.readBack(), until - Date.now(), late)
  for (const character of keys) {
    if (Date.now() >= until) throw late()
    await within(
      Promise.resolve(device.inputText({ text: character })),
      until - Date.now(),
      late
    )
    typed++
    if (typed === 1 && slow.readBack != null) {
      const shown = await within(
        readBackWithin(
          slow.readBack,
          character,
          slow.readBackMs ?? 0,
          slow.same
        ),
        until - Date.now(),
        late
      )
      if (
        shown != null &&
        !(slow.same ?? holds)(shown, character) &&
        shown.length <= (before?.length ?? 0)
      )
        throw neverTookText(
          name,
          `typing it one key at a time, the first key never landed (it reads back ${shown.length} characters)`
        )
    }
    await wait(slow.pauseMs ?? 150)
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
  await typeSlowly(device, name, text, { ms })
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
  await write(device, name, text, { ms: SLOW_TYPING_MS })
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
  /**
   * For typing the first key alone, then the rest; and the least typing the
   * field again one key at a time has. SLOW_TYPING_MS by default.
   */
  slowTypingMs?: number
  /** Each key's share of typing the field one key at a time; SLOW_KEY_MS by default. */
  keyMs?: number
  /** On a cloud phone, for the field to read back what was typed; CLOUD_READ_BACK_MS by default. */
  readBackMs?: number
  /** For the focused field and the keyboard to stop moving; STILL_MS by default. */
  stillMs?: number
  /** For a tapped field's keyboard to come up before it is tapped again; KEYBOARD_RISE_MS by default. */
  keyboardMs?: number
}

/** How long a focused field and its keyboard may go on moving before typing starts anyway. */
export const STILL_MS = 2000

/** A node as the normalized tree gives it, as far as focus goes. */
export interface FocusNode {
  id?: string
  text?: string
  accessibilityText?: string
  focused?: boolean
  /** False on a disabled node; an enabled one may list nothing. */
  enabled?: boolean
  /** Set by `treeOf` on a node under a `WebView`: the page's own, not the browser's. */
  inPage?: boolean
  type?: string
  bounds?: { x: number; y: number; width: number; height: number }
  children?: FocusNode[]
}

/**
 * The device's hierarchy, flattened, each node of a web page marked
 * `inPage`, or nothing when this device has none or it could not be read.
 * Mason answers a failed read in two more ways: `{}` for an empty page
 * source, and the home screen's tree while Safari is in front. So a tree
 * with nothing in it at all is unread, and so is one with no web page in it where
 * the field is known to be a page's (`inPage`).
 */
async function treeOf(
  device: any,
  inPage?: boolean
): Promise<FocusNode[] | undefined> {
  if (typeof device.hierarchy !== 'function') return undefined
  try {
    const all: FocusNode[] = []
    const walk = (node: FocusNode | undefined, inPage: boolean): void => {
      if (node == null) return
      all.push(inPage ? { ...node, inPage } : node)
      for (const child of node.children ?? [])
        walk(child, inPage || node.type === 'WebView')
    }
    const root = (await device.hierarchy()) as FocusNode | undefined
    walk(root, false)
    if (root == null || Object.keys(root).length === 0) return undefined
    if (inPage === true && !all.some(({ type }) => type === 'WebView'))
      return undefined
    return all
  } catch {
    return undefined
  }
}

/**
 * `treeOf`, a look that fails taken again within `ms`: a tree that could not
 * be read says nothing of a sheet over the field. One look slow to fail can
 * take all of `ms`, so one more is always taken after it. Nothing when none
 * could be read.
 */
async function treeWithin(
  device: any,
  ms: number,
  inPage?: boolean
): Promise<FocusNode[] | undefined> {
  const until = Date.now() + ms
  for (let late = 0; ;) {
    const nodes = await treeOf(device, inPage)
    if (nodes != null || typeof device.hierarchy !== 'function') return nodes
    if (Date.now() >= until && ++late > 1) return undefined
    await wait(100)
  }
}

/** The failure where nothing says what is on the screen; it names the field alone. */
const unreadable = (field: FieldRef): Error =>
  new Error(
    `${field.name} was not typed: the screen could not be read to see which field holds the keyboard`
  )

/**
 * Which field Safari's form toolbar says has the focus: `here` for the one
 * `isField` picks (`pickField`), `elsewhere` for another, or nothing where
 * it cannot tell. While a page's field holds the keyboard, Safari disables
 * Previous on the page's first field and Next on its last; with neither
 * disabled a field between them has the focus. The toolbar is the browser's
 * own three buttons, never a page's that share their names, and the fields
 * are the page's enabled ones. Safari can keep an earlier screen's field in
 * the tree, off the screen, and nothing shows whether its buttons count it,
 * so the answer is given only where counting it and not agree.
 *
 * Safari's buttons also stop at a page's menus and time fields, which are no
 * text fields here. So with neither disabled it says nothing, even of the
 * first field or the last, which may have a menu beyond it; nor does one
 * disabled button prove that Safari counts a field off the screen. The one
 * exception is a password field listed last, with Previous alone disabled:
 * a sign-in form has no menu below its password, so the focus is on the
 * field above, though that has been scrolled off the screen.
 */
export function toolbarFocus(
  nodes: FocusNode[],
  isField: (node: FocusNode) => boolean
): 'here' | 'elsewhere' | undefined {
  const screen = nodes[0]?.bounds
  const [previous, next, done] = FORM_TOOLBAR_BUTTONS.map(id =>
    nodes.find(
      node =>
        node.id === id &&
        node.inPage !== true &&
        // iOS can leave a closed keyboard listed below the screen.
        centreOn(screen, node.bounds)
    )
  )
  if (previous == null || next == null || done == null) return undefined
  const fields = nodes.filter(
    node =>
      node.inPage === true &&
      node.enabled !== false &&
      TEXT_FIELD_TYPE.test(node.type ?? '')
  )
  const tapped = pickField(screen, fields, isField)
  if (tapped == null) return undefined
  const onFirst = previous.enabled === false
  const onLast = next.enabled === false
  const among = (counted: FocusNode[]): 'here' | 'elsewhere' | undefined => {
    if (onFirst && onLast)
      return counted.length === 1 && counted[0] === tapped ? 'here' : undefined
    if (!onFirst && !onLast) return undefined
    return (onFirst ? counted[0] : counted.at(-1)) === tapped
      ? 'here'
      : 'elsewhere'
  }
  const secure = /SecureTextField/i.test(tapped.type ?? '')
  if (secure && onFirst && !onLast && fields.length > 1)
    if (fields.at(-1) === tapped) return 'elsewhere'
  const answer = among(fields)
  const showing = fields.filter(node => centreOn(screen, node.bounds))
  return among(showing) === answer ? answer : undefined
}

/** Where the focus is, and what said so: a node marked focused, or Safari's form toolbar. */
interface FocusSeen {
  focus: 'here' | 'elsewhere' | 'unknown'
  by?: 'node' | 'toolbar'
  /** The tree could be read at no look, though the device has one. */
  unread?: boolean
}

/**
 * `focusOf`, with what decided its answer. A look that fails is taken again
 * within `focusMs`, and once more after it; when that fails too, the last
 * look that was read answers. One look alone never says `elsewhere`, however
 * long it took: the toolbar may still have been changing.
 */
async function focusSeen(
  device: any,
  isField: (node: FocusNode) => boolean,
  timing: Required<FocusTiming>,
  inPage?: boolean
): Promise<FocusSeen> {
  const start = Date.now()
  let last: FocusSeen | undefined
  for (let late = 0; ;) {
    const nodes = await treeOf(device, inPage)
    if (nodes == null) {
      if (typeof device.hierarchy !== 'function') return { focus: 'unknown' }
      if (Date.now() - start >= timing.focusMs && ++late > 1)
        return last ?? { focus: 'unknown', unread: true }
      await wait(100)
      continue
    }
    const focused = nodes.filter(node => node.focused === true)
    const by = focused.length > 0 ? 'node' : 'toolbar'
    const told = by === 'toolbar' ? toolbarFocus(nodes, isField) : undefined
    if (focused.some(isField) || told === 'here') return { focus: 'here', by }
    const waited = Date.now() - start
    const untold = by === 'toolbar' && told == null
    if (untold && waited >= timing.anyFocusMs) return { focus: 'unknown' }
    if (waited >= timing.focusMs && last != null)
      return untold ? { focus: 'elsewhere' } : { focus: 'elsewhere', by }
    last = untold ? { focus: 'unknown' } : { focus: 'elsewhere', by }
    await wait(100)
  }
}

/**
 * Whether the tapped field holds focus: `here`, `elsewhere` when another
 * node reports it, or `unknown` when nothing does (a tree without focus, as
 * iOS and the web give). In Safari on an iPhone no node reports it, and the
 * form toolbar answers instead, where it can tell (`toolbarFocus`). With
 * `inPage` the field is a web page's, and a tree without the page is unread.
 */
export async function focusOf(
  device: any,
  isField: (node: FocusNode) => boolean,
  timing: Required<FocusTiming>,
  inPage?: boolean
): Promise<'here' | 'elsewhere' | 'unknown'> {
  return (await focusSeen(device, isField, timing, inPage)).focus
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

/** Where a node lies, in the app's points. */
export type Bounds = NonNullable<FocusNode['bounds']>

/** How far above the keyboard a bar it raises may reach: the iPad's shortcut bar, Safari's form toolbar. */
const BAR_MAX = 120

/**
 * `box` in the app's axes, and whether it was listed turned: on an iPad in
 * landscape XCUITest lists the keyboard in the portrait axes (370 wide and
 * 1210 tall in a 1210 by 834 app), so a node taller than the screen is read
 * turned: its width is its height, and its x its distance up from the
 * screen's bottom, counted from `base`'s (the keyboard's own x, 3 there).
 */
function inAppAxes(
  screen: Bounds,
  box: Bounds,
  base: number = box.x
): { box: Bounds; turned: boolean } {
  if (box.height <= screen.height + 1) return { box, turned: false }
  return {
    box: {
      x: screen.x,
      y: screen.y + screen.height - (box.x - base) - box.width,
      width: box.height,
      height: box.width
    },
    turned: true
  }
}

/** Whether `box` reaches into the screen: a parked keyboard sits wholly past one edge. */
function reachesInto(screen: Bounds, box: Bounds): boolean {
  return (
    box.y < screen.y + screen.height &&
    box.y + box.height > screen.y &&
    box.x < screen.x + screen.width &&
    box.x + box.width > screen.x
  )
}

/**
 * The on-screen keyboard's node, in the app's axes, or nothing when the
 * tree shows none on screen. iOS 27 leaves a closed keyboard's node parked
 * past the window (y 869 on an 852 pt phone, `keyboardOnScreen`); a node
 * listed turned is checked in the portrait axes it is listed in, where a
 * parked one lies past the portrait screen's edge.
 */
function keyboardOf(
  screen: Bounds,
  nodes: FocusNode[]
): { node: FocusNode; box: Bounds; listedX: number } | undefined {
  for (const node of nodes) {
    if (node.type !== 'Keyboard' || node.bounds == null) continue
    const { box, turned } = inAppAxes(screen, node.bounds)
    const listed = turned
      ? {
          x: screen.x,
          y: screen.y,
          width: screen.height,
          height: screen.width
        }
      : screen
    if (reachesInto(listed, node.bounds))
      return { node, box, listedX: node.bounds.x }
  }
  return undefined
}

/**
 * Where the on-screen keyboard's top edge is, in the app's points, or
 * nothing when the tree shows no keyboard on screen (`keyboardOf`).
 */
export function keyboardTop(
  screen: Bounds | undefined,
  nodes: FocusNode[]
): number | undefined {
  if (screen == null) return undefined
  return keyboardOf(screen, nodes)?.box.y
}

/** The ids of the buttons on Safari's form toolbar. */
const FORM_TOOLBAR_BUTTONS = ['Previous', 'Next', 'Done']

/** Whether `node` is Safari's form toolbar: a toolbar that holds all three of its buttons. */
function isFormToolbar(node: FocusNode): boolean {
  if (node.type !== 'Toolbar') return false
  const holdsId = (within: FocusNode, id: string): boolean =>
    (within.children ?? []).some(child => child.id === id || holdsId(child, id))
  return FORM_TOOLBAR_BUTTONS.every(id => holdsId(node, id))
}

/** The id Safari gives its address bar at the foot of the screen starts so. */
const ADDRESS_CAPSULE = 'CapsuleNavigationBar'
/** How far above the form toolbar the capsule may end and still stand on it: 10 points on an iPhone 15. */
const CAPSULE_GAP = 20

/**
 * The top of what the keyboard covers: the keyboard's top, or higher where
 * a bar listed apart from it stands on it, Safari's Previous/Next/Done
 * toolbar or the iPad's shortcut bar (58 points above the Keyboard node).
 * A bar is a node other than `field` whose bottom meets the keyboard's top
 * and that spans half the screen's width, no taller than BAR_MAX. Safari's
 * toolbar ends above the keyboard, so it is found by its buttons, and
 * measured from its own top edge (`isFormToolbar`): it takes the taps above
 * its buttons too, 5 points of them on an iPhone 15. A tree that lists the
 * buttons alone is measured from those. With its address bar at the foot of
 * the screen, Safari lifts a small capsule of it onto that toolbar (y 451
 * to 483, over a toolbar at 493), and that counts as well: both recorded
 * taps on a field that ran under it were lost, each 15 points above its
 * listed top. An address bar elsewhere, as at the top, covers nothing here.
 * Nothing when no keyboard is on screen.
 */
export function coveredFrom(
  screen: Bounds | undefined,
  nodes: FocusNode[],
  field?: FocusNode
): number | undefined {
  if (screen == null) return undefined
  const keyboard = keyboardOf(screen, nodes)
  if (keyboard == null) return undefined
  const top = keyboard.box.y
  let covered = top
  for (const node of nodes) {
    if (
      node === keyboard.node ||
      node === field ||
      node === nodes[0] ||
      node.bounds == null ||
      node.type === 'Keyboard'
    )
      continue
    const { box } = inAppAxes(screen, node.bounds, keyboard.listedX)
    if (box.y >= top || box.y < top - BAR_MAX) continue
    const toolbar =
      FORM_TOOLBAR_BUTTONS.includes(node.id ?? '') || isFormToolbar(node)
    const bar =
      Math.abs(box.y + box.height - top) <= 4 &&
      box.height <= BAR_MAX &&
      box.width >= screen.width / 2
    if (toolbar || bar) covered = Math.min(covered, box.y)
  }
  const bars = covered
  for (const { id, bounds } of nodes) {
    if (bounds == null || id?.startsWith(ADDRESS_CAPSULE) !== true) continue
    const bottom = bounds.y + bounds.height
    if (bounds.y < bars && bottom >= bars - CAPSULE_GAP)
      covered = Math.min(covered, bounds.y)
  }
  return covered
}

/**
 * Drags the form up until the field `isField` picks sits above what the
 * on-screen keyboard covers (`coveredFrom`: the keyboard and any bar
 * standing on it), at most three drags, each by what is still covered plus
 * twice the field's height. A keyboard that rose for the e-mail field
 * covers the password field on an iPad in landscape (L110), and Mason taps
 * there without refusing: the tap lands on the keyboard or its bar and the
 * password goes into the e-mail field. The drag starts two fifths of the
 * way down to what is covered, clear of the bars; on the sign-in card,
 * shorter than the screen, the drag puts the keyboard away (Screen's
 * `keyboardDismissMode`). A cloud phone, where every look at the tree is a
 * round trip to AWS, a device whose tree shows no keyboard, and one that
 * cannot drag are left as they are.
 */
async function dragAboveKeyboard(
  device: any,
  isField: (node: FocusNode) => boolean,
  read: () => Promise<FocusNode[] | undefined>
): Promise<void> {
  if (typeof device.swipe !== 'function' || onCloudPhone(device)) return
  for (let drag = 0; drag < 3; drag++) {
    const nodes = await read()
    if (nodes == null || nodes.length === 0) return
    const screen = nodes[0].bounds
    const fieldNode = pickField(screen, nodes, isField)
    const field = fieldNode?.bounds
    const top = coveredFrom(screen, nodes, fieldNode)
    if (screen == null || top == null || field == null) return
    const bottom = field.y + field.height
    if (bottom < top - 8) return
    const x = Math.round(screen.x + screen.width / 2)
    const from = Math.round(screen.y + (top - screen.y) * 0.4)
    await device.swipe({
      startX: x,
      startY: from,
      endX: x,
      endY: Math.max(
        Math.round(screen.y + 1),
        Math.round(from - (bottom - top) - field.height * 2)
      ),
      duration: 1000
    })
    await wait(500)
  }
}

/**
 * Taps the field `tapping` names (`fieldTap`): by its selector, or where
 * `atNode` asks, at the centre of the node `isField` picks, looked up
 * afresh for each tap (by the selector only where no such node has bounds;
 * where its centre is off the screen or under the keyboard, `nodePoint`,
 * it is taken as a refusal, never tapped by the id its label shares).
 * Before the first tap the form is dragged clear of the keyboard, measuring
 * that same node. When maestro-d refuses because the keyboard is over
 * the field, gets it out of the way and taps again: on Android by hiding
 * the keyboard (except on a cloud phone), then, still covered, by scrolling the field into view. On
 * iOS hiding the keyboard sends Return, and the e-mail field's Return sends
 * the form before the password is in it, so there it only scrolls. A tap
 * that is still refused fails with the first refusal. A look at the tree
 * that fails is taken again within `ms`; where none can be read, a field that
 * may be a page's is not tapped by its id either.
 */
async function tapUncovered(
  device: any,
  tapping: FieldTap,
  field: FieldRef,
  ms: number,
  inPage: boolean | undefined
): Promise<void> {
  const { selector, isField, atNode } = tapping
  const read = async (): Promise<FocusNode[] | undefined> =>
    await treeWithin(device, ms, inPage)
  const tap = async (): Promise<void> => {
    if (!atNode) return await device.tapOn(selector)
    const nodes = await read()
    if (nodes == null && (await maybeInPage(device, inPage)))
      throw unreadable(field)
    const point = nodePoint(nodes ?? [], isField)
    // Covered or off the screen: the bare id may press the static label
    // that shares it, which maestro-d does not refuse, so this counts as
    // the refusal and the keyboard is cleared as for one.
    if (point === 'covered')
      throw new Error(
        `${selector.id ?? selector.text} lies off the screen or the keyboard is covering it`
      )
    await device.tapOn(point ?? selector)
  }
  await dragAboveKeyboard(device, isField, read)
  let covered: unknown
  try {
    await tap()
    return
  } catch (error) {
    if (!coveredByKeyboard(error)) throw error
    covered = error
  }
  // Not on a cloud Android phone, where hideKeyboard sends the app behind
  // the launcher (onCloudAndroid): there the field is scrolled into view.
  if (
    typeof device.hideKeyboard === 'function' &&
    (await isAndroid(device)) &&
    !(await onCloudAndroid(device))
  ) {
    await device.hideKeyboard().catch(() => undefined)
    try {
      await tap()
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
      await tap()
      return
    } catch (error) {
      if (!coveredByKeyboard(error)) throw error
    }
  }
  throw covered
}

/** The tree's kinds of text field, on each surface, which a label's own static text is not. */
const TEXT_FIELD_TYPE =
  /TextField|SecureTextField|TextView|SearchField|EditText|textbox/i

/** Whether the tree gives `node` no id and no label. */
const nameless = (node: FocusNode): boolean =>
  (node.id ?? '') === '' && (node.accessibilityText ?? '') === ''

/** How `focusField` taps a field, and how it knows the tapped node. */
export interface FieldTap {
  selector: { id?: string; text?: string }
  isField: (node: FocusNode) => boolean
  /** Tap the centre of the node `isField` picks, not `selector`. */
  atNode: boolean
}

/**
 * How to tap `field` in `nodes`, and how to know the tapped node: by its id
 * where a node has it; else, where a text field's id is the label (Safari
 * names a web field by its label, never its testID, and the static label
 * drawn above the field shares that id), at that text field's own place
 * on screen: Mason's iOS drivers put an editable match first before they
 * apply an index, and with none pick the deepest match, so neither an
 * index counted in tree order nor the bare id is sure to reach the field,
 * and a point tap presses it where it lies, as Safari's sheets need; else
 * by its label's text. Android may list a field by its placeholder alone,
 * with neither id nor label: where that is the one text field on the screen,
 * it is the field the label's tap reached.
 */
export function fieldTap(nodes: FocusNode[], field: FieldRef): FieldTap {
  if (nodes.some(node => node.id === field.id))
    return {
      selector: { id: field.id },
      isField: node => node.id === field.id,
      atNode: false
    }
  const isLabelField = (node: FocusNode): boolean =>
    node.id === field.name && TEXT_FIELD_TYPE.test(node.type ?? '')
  if (nodes.some(isLabelField))
    return { selector: { id: field.name }, isField: isLabelField, atNode: true }
  const typed = nodes.filter(node => (node.type ?? '').includes('EditText'))
  const alone = typed.length === 1 && nameless(typed[0])
  return {
    selector: { text: field.name },
    isField: node =>
      (alone && (node.type ?? '').includes('EditText') && nameless(node)) ||
      node.id === field.name ||
      node.accessibilityText === field.name ||
      node.text === field.name,
    atNode: false
  }
}

/**
 * The centre of the node `isField` picks (`pickField`), as a point tap
 * takes it; nothing where the tree has no such node with bounds; and
 * `'covered'` where that centre lies off the screen or on what the
 * keyboard covers (`coveredFrom`), or the field runs under Safari's address
 * capsule, whose lost taps were above its listed top. maestro-d never
 * refuses a point tap, so one there would press the keyboard or its bar, typing a stray key
 * into the focused field, and the bare id may press the static label
 * above it; `tapUncovered` clears the keyboard and looks again.
 */
function nodePoint(
  nodes: FocusNode[],
  isField: (node: FocusNode) => boolean
): { point: string } | 'covered' | undefined {
  const screen = nodes[0]?.bounds
  const node = pickField(screen, nodes, isField)
  const box = node?.bounds
  if (box == null) return undefined
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  if (screen != null) {
    const covered = coveredFrom(screen, nodes, node)
    const underCapsule = nodes.some(
      ({ id, bounds }) =>
        id?.startsWith(ADDRESS_CAPSULE) === true &&
        bounds != null &&
        bounds.y === covered &&
        box.y + box.height > covered
    )
    if (
      !centreOn(screen, box) ||
      (covered != null && y >= covered) ||
      underCapsule
    )
      return 'covered'
  }
  return { point: `${Math.round(x)},${Math.round(y)}` }
}

/**
 * Taps `field` as `fieldTap` says: by its id when the tree has a node
 * with it, else at the text field whose id is its label, else by its
 * label's text; and where the tree reports focus waits for the field to hold it.
 * A tap that leaves another field focused is tried once more; a second
 * miss fails, so text never goes into the wrong field unseen. Android's
 * tree gives a field no value to read back, so this is its only check. A
 * first tap that Safari's form toolbar says left the focus on another field
 * is listed in the run's shortfalls.
 * A tap the keyboard covers goes through `tapUncovered`. iOS's
 * saved-password sheet, where the tree read for the tap shows it up already,
 * is closed before the tap (`closeSheet`), and looked for again before the
 * second: a tap at a field under it could fill the saved password. For the
 * same reason an iPhone's field is not tapped while the tree cannot be read,
 * unless it is known to be an app's own (`before`, the tap before this one).
 * The keyboard may follow a closed sheet and move the form, so the field is
 * waited on to hold still before the tap. Each tap goes by the tree read for
 * it, where that lists the field.
 */
async function focusField(
  device: any,
  field: FieldRef,
  timing: Required<FocusTiming> & Pick<TypingTiming, 'stillMs'>,
  before?: Focused
): Promise<Focused> {
  const stillMs = timing.stillMs ?? STILL_MS
  let closedSheet = false
  let inPage = before?.inPage
  let tapping = fieldTap([], field)
  let listed = false
  const goBy = (nodes: FocusNode[] | undefined): void => {
    if (nodes == null) return
    const now = fieldTap(nodes, field)
    const tapped = pickField(nodes[0]?.bounds, nodes, now.isField)
    if (tapped != null) inPage = tapped.inPage === true
    if (nodes.some(now.isField) || !listed) tapping = now
    listed ||= nodes.some(now.isField)
  }
  for (let tap = 1; tap <= 2; tap++) {
    let nodes = await treeWithin(device, stillMs, inPage)
    if (nodes == null && (await maybeInPage(device, inPage)))
      throw unreadable(field)
    if (nodes != null && inPage == null)
      nodes = await treeWithField(device, field, nodes)
    goBy(nodes)
    const closed = await closeSheet(device, field, timing, inPage, nodes ?? [])
    if (closed) {
      closedSheet = true
      noteSheet(
        field,
        `was up before the ${tap === 1 ? '' : 'second '}tap; closed`
      )
      goBy(await treeWithin(device, stillMs, inPage))
    }
    const { isField } = tapping
    if (closed) await holdStill(device, isField, stillMs, inPage)
    await tapUncovered(device, tapping, field, stillMs, inPage)
    const { focus, by } = await focusSeen(device, isField, timing, inPage)
    if (focus !== 'elsewhere') {
      await holdStill(device, isField, stillMs, inPage)
      return { isField, closedSheet, inPage }
    }
    if (tap === 1 && by === 'toolbar') noteLostTap(field.name)
  }
  throw new Error(
    `${field.name} never took focus: another field kept it after two taps`
  )
}

/** Lists in the run's result a first tap on the field `name` that Safari's page ignored. */
export function noteLostTap(name: string): void {
  noteShortfall({
    step: `typing ${name}`,
    tool: 'safari-field-tap',
    why: `${name}: a tap in Safari left the focus on another field; tapped again`,
    issue: 'A tap on a field in iPhone Safari leaves the focus where it was'
  })
}

/**
 * `nodes`, or on an iPhone, where they list neither the field nor a web page,
 * what one of two more looks gives: the home screen's tree can come for a
 * page's for a moment, and it shows no sheet that is up. Else the last read.
 */
async function treeWithField(
  device: any,
  field: FieldRef,
  nodes: FocusNode[]
): Promise<FocusNode[]> {
  const lists = (): boolean =>
    nodes.some(fieldTap(nodes, field).isField) ||
    nodes.some(({ type }) => type === 'WebView')
  if (lists() || (await deviceKind(device)).platform !== 'ios') return nodes
  for (let look = 0; look < 2 && !lists(); look++) {
    await wait(100)
    nodes = (await treeOf(device)) ?? nodes
  }
  return nodes
}

/**
 * Whether a field may be a page's in Safari: it is a page's, or no tree ever
 * listed it. Not in a browser of the desktop or on Android, which have neither
 * iOS's saved-password sheet nor Safari's toolbar. A device without a tree
 * cannot tell, and goes on.
 */
async function maybeInPage(
  device: any,
  inPage: boolean | undefined
): Promise<boolean> {
  if (typeof device.hierarchy !== 'function' || inPage === false) return false
  const { platform } = await deviceKind(device)
  return platform !== 'web' && platform !== 'android'
}

/** What `focusField` did: how it knows the field it tapped, and whether it closed a sheet first. */
interface Focused {
  isField: (node: FocusNode) => boolean
  closedSheet: boolean
  /** Whether the field is a web page's; undefined where no tree listed it. */
  inPage?: boolean
}

/**
 * Closes iOS's saved-password sheet when it is up (`closeSavedPasswordSheet`),
 * in `seen` where the tree was just read. Answers whether it closed one.
 */
async function closeSheet(
  device: any,
  field: FieldRef,
  timing: Pick<TypingTiming, 'stillMs'>,
  inPage: boolean | undefined,
  seen?: FocusNode[]
): Promise<boolean> {
  const ms = timing.stillMs ?? STILL_MS
  return await closeSavedPasswordSheet(
    device,
    field.name,
    async () => (await treeOf(device, inPage)) ?? [],
    ms,
    seen ?? (await treeWithin(device, ms, inPage)) ?? []
  )
}

/** Lists a closed saved-password sheet in the run's result, once a field. */
function noteSheet(field: FieldRef, what: string): void {
  noteShortfall({
    step: `typing ${field.name}`,
    tool: 'ios-saved-password-sheet',
    why: `iOS's saved-password sheet ${what}`,
    issue: "Mason clears the saved passwords of a test phone's browser"
  })
}

/**
 * Waits, up to `ms`, for the field and the keyboard to be where they were a
 * look before. A keyboard coming up lifts the view under it, and on iOS 27
 * keys typed while it rises are lost after the first ("e2e+team" read back
 * "eteam"). Where the tree has neither, there is nothing to wait for. A look
 * that fails says nothing of that, and is taken again.
 */
async function holdStill(
  device: any,
  isField: (node: FocusNode) => boolean,
  ms: number,
  inPage: boolean | undefined
): Promise<void> {
  if (typeof device.hierarchy !== 'function') return
  const where = async (): Promise<string | undefined> => {
    const nodes = await treeOf(device, inPage)
    if (nodes == null) return 'unread'
    const moving = nodes.filter(
      node => node.bounds != null && (isField(node) || node.type === 'Keyboard')
    )
    return moving.length === 0
      ? undefined
      : JSON.stringify(moving.map(node => node.bounds))
  }
  const until = Date.now() + ms
  let last = await where()
  while (last != null && Date.now() < until) {
    await wait(100)
    const now = await where()
    if (now === last && now !== 'unread') return
    last = now
  }
}

/** maestro-d's refusal to type when no keyboard came up and nothing took focus. */
const NO_KEYBOARD = /no keyboard appeared/i

/**
 * Focuses `field`, erases it and types `text`. A tap can leave no keyboard
 * up, though the field is in plain view: maestro-d then refuses to type
 * (seen in Safari on a hub iPhone, where the tree reports no focus to wait
 * for). The field is tapped, erased and typed once more; a second refusal
 * fails as the first did. Before typing one key at a time the field is
 * focused twice: the keyboard rising under the first tap can scroll the
 * form (Safari's sign-in form, its title at y -30), leaving the field
 * elsewhere and unfocused, so it is tapped again where it rests once it
 * holds still, and its focus confirmed where the tree reports focus. A
 * saved-password sheet closed at either of those is told to `keyboardUp`.
 * Safari's form toolbar comes up with the keyboard, which may be after the
 * tap's own check, so once the keyboard is up the focus is looked at once
 * more: on another field, nothing is erased or typed, and it fails. So it
 * does where that look cannot be read at all, unless the field is known to be
 * an app's own: in Safari the keys could go to the field before it.
 */
async function writeField(
  device: any,
  field: FieldRef,
  text: string,
  slow: SlowTyping | undefined,
  timing: Required<FocusTiming> & Pick<TypingTiming, 'stillMs' | 'keyboardMs'>,
  beforeTyping?: () => Promise<void>,
  confirmKeyboard?: DeviceKind
): Promise<void> {
  const once = async (): Promise<void> => {
    let focused = await focusField(device, field, timing)
    if (slow != null) focused = await focusAgain(device, field, timing, focused)
    if (confirmKeyboard != null) {
      const { isField, inPage } = await keyboardUp(
        device,
        field,
        timing,
        confirmKeyboard,
        focused
      )
      const now = await focusSeen(
        device,
        isField,
        { ...timing, anyFocusMs: 0 },
        inPage
      )
      if (now.focus === 'elsewhere')
        throw new Error(
          `${field.name} never took focus: another field holds the keyboard`
        )
      if (now.unread === true && (await maybeInPage(device, inPage)))
        throw unreadable(field)
    }
    if (typeof device.eraseText === 'function') {
      await device.eraseText({ characters: Math.max(text.length + 8, 80) })
    }
    if (beforeTyping != null) await beforeTyping()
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

/** `focusField` once more, a sheet closed the time before (`before`) still counted. */
async function focusAgain(
  device: any,
  field: FieldRef,
  timing: Required<FocusTiming> & Pick<TypingTiming, 'stillMs'>,
  before: Focused
): Promise<Focused> {
  const now = await focusField(device, field, timing, before)
  return {
    isField: now.isField,
    closedSheet: now.closedSheet || before.closedSheet,
    inPage: now.inPage ?? before.inPage
  }
}

/** How long a tapped field's keyboard has to come up before the field is tapped again. */
export const KEYBOARD_RISE_MS = 1000
const KEYBOARD_POLL_MS = 200

/**
 * Waits for the tapped field to take keys before the first is typed: a tap
 * that left no keyboard up within `keyboardMs` (L110, a tablet's password
 * field) is tapped again, up to twice more, and a field still without one
 * fails, naming the field, never the text, unless the tree shows the field
 * focused (a hardware keyboard keeps the software one down). A device that
 * cannot tell goes on.
 *
 * iOS can show its saved-password sheet in the keyboard's place. It is looked
 * for only once a wait for the keyboard has run out, closed, and the keyboard
 * given one wait of its own before the field is tapped again. Once a sheet
 * was closed for the field, here or in `focusField` (`focused`), the keyboard
 * may still be rising when it is first seen, and keys typed then are lost, so
 * the field and the keyboard are waited on to hold still (`holdStill`).
 * Answers what the last `focusField` did.
 */
async function keyboardUp(
  device: any,
  field: FieldRef,
  timing: Required<FocusTiming> & Pick<TypingTiming, 'stillMs' | 'keyboardMs'>,
  kind: DeviceKind,
  focused: Focused
): Promise<Focused> {
  const ms = timing.keyboardMs ?? KEYBOARD_RISE_MS
  for (let tap = 1; !(await keyboardWithin(device, kind, ms)); tap++) {
    const inPlace = await closeSheet(device, field, timing, focused.inPage)
    if (inPlace) {
      focused = { ...focused, closedSheet: true }
      const up = await keyboardWithin(device, kind, ms)
      noteSheet(
        field,
        `came up in place of the keyboard; closed, and ${up ? 'the' : 'no'} keyboard came up`
      )
      if (up) break
    }
    if (tap >= 3) {
      if (await focusedIn(device, field)) return focused
      throw new Error(
        inPlace
          ? `${field.name} never took focus: iOS's saved-password sheet came up in place of the keyboard after three taps`
          : `${field.name} never took focus: no keyboard came up after three taps`
      )
    }
    focused = await focusAgain(device, field, timing, focused)
  }
  if (focused.closedSheet)
    await holdStill(
      device,
      focused.isField,
      timing.stillMs ?? STILL_MS,
      focused.inPage
    )
  return focused
}

/** Whether the keyboard may be up (`keyboardMayBeUp`) within `ms`, asked every KEYBOARD_POLL_MS. */
async function keyboardWithin(
  device: any,
  kind: DeviceKind,
  ms: number
): Promise<boolean> {
  const until = Date.now() + ms
  for (;;) {
    if (await keyboardMayBeUp(device, kind)) return true
    if (Date.now() >= until) return false
    await wait(KEYBOARD_POLL_MS)
  }
}

/**
 * How long a cloud phone's field has to read back the whole string it was
 * given, read again every READ_BACK_POLL_MS. On a Device Farm iPhone the
 * first read after typing already held the final value (each read takes
 * about 0.6 s), so this only covers a slow frame.
 */
export const CLOUD_READ_BACK_MS = 2000
const READ_BACK_POLL_MS = 200

/** What `readBack` gives once the field holds `text`, or after `ms` the last it read. */
async function readBackWithin(
  readBack: () => Promise<string | undefined>,
  text: string,
  ms: number,
  same: (actual: string, expected: string) => boolean = holds
): Promise<string | undefined> {
  const start = Date.now()
  for (;;) {
    const held = await readBack()
    if (held == null || same(held, text) || Date.now() - start >= ms) {
      return held
    }
    await wait(READ_BACK_POLL_MS)
  }
}

/** What the field holds, by its id and else by its label, placeholder and all. */
async function readFieldState(
  device: any,
  field: FieldRef
): Promise<FieldState | undefined> {
  const raw = await hierarchyText(device)
  if (raw == null || raw.trim() === '') return undefined
  return textFieldState(raw, field.id) ?? textFieldState(raw, field.name)
}

/**
 * Empties the focused field when it still holds text after `eraseText`:
 * maestro-d 3.4.7's Appium driver erases nothing under Appium 3 (Device
 * Farm's iPhones), so a retyped address went in beside the first and read
 * back twice as long. The keyboard's delete key, typed as text in one
 * `inputText`, empties it; a field showing only its placeholder is empty.
 */
async function emptyLeftovers(device: any, field: FieldRef): Promise<void> {
  const state = await readFieldState(device, field)
  if (state == null || state.value === '' || state.value === state.placeholder)
    return
  await device.inputText({ text: '\b'.repeat(state.value.length + 8) })
}

/**
 * Typing on a cloud phone (`onCloudPhone`): every call is a round trip to
 * AWS, a single key costing about 2.6 s on a Device Farm iPhone, so 30 s
 * fits ten keys of a 48-character address and typing one key at a time can
 * never finish. The whole string goes in instead (about 3 s), and the
 * driver retypes characters a redrawn field dropped. The field is read back
 * until it holds the text or `readBackMs` pass, and a field still
 * short gets its first key alone and then the rest, once
 * (`typeFirstKeyThenRest`), and is then emptied and given the whole string
 * again, for up to `slowTypingMs`. A field that never takes it fails,
 * naming the field and what it reads back, never the text.
 */
async function typeWholeOnCloud(
  device: any,
  field: FieldRef,
  text: string,
  timing: Required<TypingTiming>,
  readBack: () => Promise<string | undefined>
): Promise<void> {
  const attempt = async (): Promise<string | undefined> => {
    await writeField(device, field, text, undefined, timing, async () => {
      await emptyLeftovers(device, field)
    })
    return await readBackWithin(readBack, text, timing.readBackMs)
  }
  let tries = 1
  let held = await attempt()
  if (held == null || holds(held, text)) return
  // A field that redraws on its first key (the app's TextField) loses keys
  // typed meanwhile, and a password field empties itself as it redraws, so
  // a whole string can miss on every try: the first key alone, then the
  // rest, once, as on a bench phone, before the whole string again.
  const rest = await typeFirstKeyThenRest(
    device,
    field,
    text,
    timing,
    readBack,
    async () => {
      await emptyLeftovers(device, field)
    }
  ).catch(() => false)
  if (rest) return
  const until = Date.now() + timing.slowTypingMs
  const late = (): Error =>
    neverTookText(
      field.name,
      `typing it whole again ran past ${timing.slowTypingMs / 1000} s, ${tries} tries in`
    )
  while (Date.now() < until) {
    tries++
    held = await within(attempt(), until - Date.now(), late)
    if (held == null || holds(held, text)) return
  }
  throw neverTookText(
    field.name,
    `typed whole ${tries} times, it reads back ${held?.length ?? 0} characters, not the ${text.length} typed`
  )
}

/**
 * A retype for a field that dropped keys while it redrew on its first one
 * (the app's TextField switches style and mounts its Clear button as it
 * goes from empty to filled, and keys typed meanwhile are lost; measured on
 * iOS 26 and 27): the first key alone, a wait until the field shows it,
 * then the rest whole into a field that no longer changes. Answers whether
 * the field then holds the text; a miss goes on to one key at a time.
 */
async function typeFirstKeyThenRest(
  device: any,
  field: FieldRef,
  text: string,
  timing: Required<TypingTiming>,
  readBack: () => Promise<string | undefined>,
  beforeTyping?: () => Promise<void>,
  confirmKeyboard?: DeviceKind,
  same: (actual: string, expected: string) => boolean = holds
): Promise<boolean> {
  if (text.length < 2) return false
  await writeField(
    device,
    field,
    text.slice(0, 1),
    undefined,
    timing,
    beforeTyping,
    confirmKeyboard
  )
  const first = await readBackWithin(
    readBack,
    text.slice(0, 1),
    timing.readBackMs,
    same
  )
  if (first == null || !same(first, text.slice(0, 1))) return false
  await device.inputText({ text: text.slice(1) })
  const held = await readBackWithin(readBack, text, timing.readBackMs, same)
  return held == null || same(held, text)
}

/** `device`, each of whose calls throws once `stopped()`. */
function stoppable(device: any, stopped: () => boolean): any {
  return new Proxy(device, {
    get(target, key) {
      const value = target[key]
      if (typeof value !== 'function') return value
      return (...args: unknown[]) => {
        if (stopped()) throw new Error('given up on for time')
        return value.apply(target, args)
      }
    }
  })
}

/**
 * How long `typeIntoField` gives typing `text` one key at a time, apart from
 * the tries before it: each key's share and one key's more, and the first
 * key's read-back, never less than `slowTypingMs`. A slow phone finishes a
 * 24-key password in it (about 40 s at 1.5 s a key).
 */
function oneKeyMs(
  text: string,
  timing: Pick<Required<TypingTiming>, 'slowTypingMs' | 'keyMs' | 'readBackMs'>
): number {
  return Math.max(
    timing.slowTypingMs,
    (text.length + 1) * timing.keyMs + timing.readBackMs
  )
}

/**
 * `typeInto` for a field the app gives an id: tapped by that id (by its
 * label on a build or surface without it), focus confirmed where the tree
 * reports focus, then typed and, where the driver reports values, read
 * back by id or label; on a miss the first key is typed alone and the rest
 * whole (`typeFirstKeyThenRest`, for up to `slowTypingMs`), and only then,
 * the field tapped again, slowly (`oneKeyMs`). A first key that does not
 * show fails at once, and a field still short after the slow typing fails,
 * each naming the field and how much of the text it shows, never the text.
 * On a cloud phone a miss gets the first key and the rest once, then the
 * whole string again, never one key at a time (`typeWholeOnCloud`).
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
    keyMs: SLOW_KEY_MS,
    readBackMs: CLOUD_READ_BACK_MS,
    stillMs: STILL_MS,
    keyboardMs: KEYBOARD_RISE_MS,
    ...focus
  }
  if (onCloudPhone(device)) {
    await typeWholeOnCloud(device, field, text, timing, async () => {
      return await readFieldRef(device, field)
    })
    return
  }
  const kind = await deviceKind(device)
  if (kind.web) {
    await typeOnWeb(device, field, text, timing, kind)
    return
  }
  const others = await readTextFields(device)
  const readBack = async (): Promise<string | undefined> =>
    await readFieldRead(device, field, others, kind)
  await writeField(device, field, text, undefined, timing, undefined, kind)
  const actual = await readBack()
  if (actual == null || fieldHolds(actual, text)) return
  // Given up on for time, the retry may still answer later: each device
  // call it makes from then on throws, so it starts no tap, erase or key
  // over the slow typing. A call already sent when time ran out can land.
  let abandoned = false
  const retried = await within(
    typeFirstKeyThenRest(
      stoppable(device, () => abandoned),
      field,
      text,
      timing,
      readBack,
      undefined,
      kind,
      fieldHolds
    ),
    timing.slowTypingMs,
    () => {
      abandoned = true
      return new Error('first key, then the rest: out of time')
    }
  ).catch(() => false)
  if (retried) return
  await writeField(
    device,
    field,
    text,
    {
      ms: oneKeyMs(text, timing),
      readBack,
      readBackMs: timing.readBackMs,
      same: fieldHolds
    },
    timing,
    undefined,
    kind
  )
  const after = await readBack()
  if (after == null || fieldHolds(after, text)) return
  throw neverTookText(
    field.name,
    `after typing it one key at a time it reads back ${after.length} characters, not the ${text.length} typed`
  )
}

/** `value` as a literal in a page script, nothing in it able to end the script. */
function pageLiteral(value: unknown): string {
  return JSON.stringify(value).replace(
    /[<>/\u2028\u2029]/g,
    char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
  )
}

/**
 * A page script's statements finding `field`'s input as `element`: the
 * inputs its test id marks, else those its label names; of them the
 * focused one, else the first shown (`offsetParent`), else the first. On
 * the web React Navigation keeps earlier screens mounted and hidden, and a
 * hidden input with the same label must not be read or set instead.
 */
function findOnPage(field: FieldRef): string {
  return (
    `const inputOf = found => found.matches('input,textarea') ? found : found.querySelector('input,textarea');` +
    `const byId = [...document.querySelectorAll('[data-testid=' + JSON.stringify(${pageLiteral(field.id)}) + ']')].map(inputOf).filter(found => found != null);` +
    `const matching = byId.length > 0 ? byId : [...document.querySelectorAll('input,textarea')].filter(found => found.getAttribute('aria-label') === ${pageLiteral(field.name)});` +
    `const element = matching.find(found => found === document.activeElement) ?? matching.find(found => found.offsetParent != null) ?? matching[0];`
  )
}

/** What the page's `field` holds, or nothing when the page has no such field or cannot say. */
async function readOnPage(
  device: any,
  field: FieldRef
): Promise<string | undefined> {
  if (typeof device.evalBrowserScript !== 'function') return undefined
  try {
    const reply = (await device.evalBrowserScript({
      script: `${findOnPage(field)}return JSON.stringify(element == null ? null : String(element.value))`
    })) as { data?: unknown } | undefined
    const data = reply?.data
    const value = typeof data === 'string' ? JSON.parse(data) : data
    return typeof value === 'string' ? value : undefined
  } catch {
    return undefined
  }
}

/** Sets the page's `field` to `text` as React hears a keystroke: its native setter, then an `input` event. */
async function setOnPage(
  device: any,
  field: FieldRef,
  text: string
): Promise<void> {
  await device.evalBrowserScript({
    script:
      `${findOnPage(field)}if (element == null) throw new Error('no field');` +
      `const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;` +
      `Object.getOwnPropertyDescriptor(proto, 'value').set.call(element, ${pageLiteral(text)});` +
      `element.dispatchEvent(new Event('input', { bubbles: true }));return JSON.stringify(true)`
  })
}

/**
 * Typing in a browser (Mason's web device), whose tree gives a field no
 * value: the field is read back through the page. A miss is erased and
 * typed one key at a time, 25 ms apart; still short, the value is set
 * through the page and the shortfall noted, naming the field. A field that
 * still does not hold the text fails, naming the field, never the text.
 */
async function typeOnWeb(
  device: any,
  field: FieldRef,
  text: string,
  timing: Required<TypingTiming>,
  kind: DeviceKind
): Promise<void> {
  const same = (held: string | undefined): boolean =>
    held == null || held === text
  await writeField(device, field, text, undefined, timing, undefined, kind)
  if (same(await readOnPage(device, field))) return
  await writeField(
    device,
    field,
    text,
    { ms: oneKeyMs(text, timing), pauseMs: 25 },
    timing,
    undefined,
    kind
  )
  if (same(await readOnPage(device, field))) return
  await setOnPage(device, field, text)
  noteShortfall({
    step: `typing ${field.name}`,
    tool: 'mason-web-input',
    why: `${field.name}: Mason web inputText dropped keys; set by value`,
    issue: 'Mason web inputText drops keys in a controlled input'
  })
  const after = await readOnPage(device, field)
  if (same(after)) return
  throw neverTookText(
    field.name,
    `set by value it reads back ${after?.length ?? 0} characters, not the ${text.length} typed`
  )
}
