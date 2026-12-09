/**
 * The legacy native chat follow-up runner,
 * on the harness: the app on a hub phone signed in as Hawks' coach, its
 * chat device linked by the coach's own provider, and each of the legacy
 * runner's modes a scenario's. The modes' navigation and assertions are
 * the legacy runner's; what it read from private fixture files is made on
 * the scenario's stack (`nativeChatScenes.ts`), and its pictures, hierarchies
 * and recordings are the run's artifacts.
 */
import assert from 'node:assert/strict'
import { copyFileSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'

import { PNG } from 'pngjs'

import {
  type ChatConversation,
  type ChatMessage,
  REQUEST_DEADLINE_MS,
  type TeamStationClient
} from '../../../../src/common/api'
import { chatRowText, nativeRowInList } from '../../../../src/test/chatRows'
import { dismissNotificationAskOn } from '../../../../src/test/notificationAsk'
import { BlockedError } from '../../../core/result'
import type { HarnessContext } from '../../../core/spec'
import { PHONE_SCHEME } from '../../../rigs/app/pointAtStack'
import {
  type ChatFaultRelay,
  chatFaultRelay,
  type RelayAudit,
  UNTIL_CLEAR
} from '../../../rigs/chat/chatFaultRelay'
import type { ChatLinkFixture } from '../../../rigs/chat/messageLinkFixture'
import { chatAppKind, chatLinkUi } from '../../../rigs/chat/messageLinkUi'
import {
  NAV_BAR_BUTTONS,
  recentPickerPhoto,
  tapImportedPhoto
} from '../../../rigs/chat2Maestro'
import { nativeHistoryRecovery } from '../native-recovery/nativeHistoryRecovery'
import { nativeRecoveryPermissions } from '../native-recovery/recoveryPermissions'
import { nativeWorld, prepareNativeScene } from './nativeChatScenes'

interface Bounds {
  x: number
  y: number
  width: number
  height: number
}
interface Hierarchy {
  type?: string
  text?: string
  label?: string
  value?: string
  hint?: string
  id?: string
  bounds?: Bounds
  enabled?: boolean
  children?: Hierarchy[]
}
interface Device {
  stopApp: (options: object) => Promise<unknown>
  launchApp: (options: object) => Promise<unknown>
  openLink: (options: { link: string }) => Promise<unknown>
  tapOn: (options: object) => Promise<unknown>
  tapOnPoint: (options: object) => Promise<unknown>
  longPressOn: (options: object) => Promise<unknown>
  dragAndDrop: (options: object) => Promise<unknown>
  inputText: (options: { text: string }) => Promise<unknown>
  pressKey: (options: { key: string }) => Promise<unknown>
  eraseText: (options?: object) => Promise<unknown>
  hideKeyboard: (options?: object) => Promise<unknown>
  pasteText: (options?: object) => Promise<unknown>
  setClipboard: (options: { text: string }) => Promise<unknown>
  copyTextFrom: (options: object) => Promise<{
    data?: unknown
    element?: { class?: string; visible?: boolean }
  }>
  startRecording: (options: { path: string }) => Promise<unknown>
  stopRecording: (options: { path: string }) => Promise<unknown>
  addMedia: (options: { files: string[] }) => Promise<unknown>
  back: (options?: object) => Promise<unknown>
  swipe: (options: object) => Promise<unknown>
  scrollUntilVisible: (options: object) => Promise<unknown>
  setOrientation: (options: { orientation: string }) => Promise<unknown>
  assertVisible: (options: object) => Promise<unknown>
  assertNotVisible: (options: object) => Promise<unknown>
  screenshot: () => Promise<Uint8Array>
  hierarchy: () => Promise<Hierarchy>
  hierarchyRaw: () => Promise<Uint8Array>
  platformInfo: () => Promise<unknown>
  detach: () => Promise<unknown>
  artifact: (file: string) => Promise<Uint8Array>
}
async function until<T>(
  description: string,
  read: () => Promise<T | undefined>,
  timeout = 30000
): Promise<T> {
  const end = Date.now() + timeout
  for (;;) {
    const value = await read()
    if (value != null) return value
    assert(Date.now() < end, description)
    await new Promise(resolve => setTimeout(resolve, 250))
  }
}

/** A scene's input the mode cannot run without. */
function need<T>(value: T | undefined, what: string): T {
  assert(value != null, `The ${what} scene is required`)
  return value
}

/** A screenshot's pixel size. */
function pngSize(file: string): { width: number; height: number } {
  const { width, height } = PNG.sync.read(readFileSync(file))
  return { width, height }
}

/** A rectangle of a screenshot as packed RGB, row by row. */
function pngCrop(
  file: string,
  crop: { x: number; y: number; width: number; height: number }
): Buffer {
  const png = PNG.sync.read(readFileSync(file))
  assert(
    crop.x >= 0 &&
      crop.y >= 0 &&
      crop.width > 0 &&
      crop.height > 0 &&
      crop.x + crop.width <= png.width &&
      crop.y + crop.height <= png.height,
    'The sampled rectangle must lie inside the screenshot'
  )
  const out = Buffer.alloc(crop.width * crop.height * 3)
  for (let row = 0; row < crop.height; row++)
    for (let column = 0; column < crop.width; column++) {
      const from = ((crop.y + row) * png.width + crop.x + column) * 4
      const to = (row * crop.width + column) * 3
      out[to] = png.data[from]
      out[to + 1] = png.data[from + 1]
      out[to + 2] = png.data[from + 2]
    }
  return out
}

/**
/** The legacy runner's arguments, each now a scenario's mode. */
export type NativeMode =
  | 'core'
  | 'locked-link'
  | 'inspect-unready'
  | 'inspect'
  | 'intact-record'
  | 'intact-compare'
  | 'recovery-permissions'
  | 'recovery-draft'
  | 'recovery-retry'
  | 'list-terminal'
  | 'hold-probe'
  | 'fault-pending-send'
  | 'attachment-quote'
  | 'locked-setup'
  | 'locked-phase1'
  | 'locked-phase2'
  | 'locked-unpin'
  | 'locked-sync'
  | 'jump-record'
  | 'captures'
  | 'fault-cancel'
  | 'fault-send'
  | 'fault-page'
  | 'fault-empty'
  | 'media-bounds'
  | 'video-record'
  | 'nested-record'
  | 'attachment-short'
  | 'deep'
  | 'attachment-probe'
  | 'quote-hold-probe'
  | 'owned-delete-live'
  | 'restricted'
  | 'read-fixture'
  | 'picker-document-large'
  | 'picker-large'
  | 'picker'
  | 'picker-inspect'
  | 'reply-probe'
  | 'reply-capture'
  | 'return-key'
  | 'reply-send'
  | 'messages'
  | 'retention'
  | 'top-retention'
  | 'bands'

/** The core path's checks, each its own scenario after the list opens. */
export type CoreStep =
  | 'messages-readable'
  | 'short-hold'
  | 'moving-hold'
  | 'outside-dismiss'
  | 'back-dismiss'
  | 'preferences'
  | 'draft'

export interface NativeRunOptions {
  /** For `core`: the one check to make. */
  core?: CoreStep
  /** For `restricted`: which restricted chat. */
  restricted?: 'closed' | 'readOnly'
  /** For `fault-send`: stop after its first check, which needs no fault. */
  untilFault?: boolean
  /** For `locked-link`: first prove the unlinked phone cannot compose (E6). */
  unlinkedCheck?: boolean
}

/** What an upgrade must keep, read from the phone and the API. */
interface IntactSnapshot {
  words: string[]
  messages: Awaited<ReturnType<TeamStationClient['chatMessages']>>
  epochs: Awaited<ReturnType<TeamStationClient['chatEpochs']>>['epochs']
}

export const DOCUMENT_MISSING =
  'needs a document over the 100 MB attachment limit in the phone’s Files (Downloads), placed before the run: the harness cannot put a file on a hub device, and the legacy run used one staged by hand'

/** Modes whose document must already be on the phone (DOCUMENT_MISSING). */
const DOCUMENT_MODES = new Set<NativeMode>(['picker-document-large'])

/**
 * The send-fault and history-recovery modes, which fault the coach's
 * requests through the chat fault relay.
 */
const RELAY_MODES = new Set<NativeMode>([
  'fault-pending-send',
  'fault-send',
  'fault-page',
  'fault-empty',
  'fault-cancel',
  'recovery-draft',
  'recovery-retry'
])
const UI_LINK_MODES = new Set<NativeMode>([
  'locked-link',
  'locked-setup',
  'locked-phase1',
  'locked-phase2',
  'locked-unpin',
  'locked-sync',
  'recovery-permissions'
])

/**
 * Runs one of the legacy runner's modes on the phone the runner attached
 * for `phone`, and answers the checks it passed, in order, for the spec to
 * hold against the legacy runner's `PASS` lines.
 */
export async function runNativeMode(
  ctx: HarnessContext,
  mode: NativeMode,
  options: NativeRunOptions = {}
): Promise<string[]> {
  const checks: string[] = []
  await runMode(ctx, mode, options, checks)
  return checks
}

async function runMode(
  ctx: HarnessContext,
  mode: NativeMode,
  options: NativeRunOptions,
  checks: string[]
): Promise<void> {
  // `fault-send` stopped before its fault makes no relay.
  const relayed =
    RELAY_MODES.has(mode) &&
    !(mode === 'fault-send' && options.untilFault === true)
  if (relayed && ctx.stack.control == null)
    throw new BlockedError('the stack has no control routes')
  if (DOCUMENT_MODES.has(mode)) throw new BlockedError(DOCUMENT_MISSING)
  assert(
    ctx.surface === 'ios-app' || ctx.surface === 'android-app',
    'A native app surface is required'
  )
  const platform: 'ios' | 'android' =
    ctx.surface === 'ios-app' ? 'ios' : 'android'
  const appId = ctx.app(chatAppKind(platform))
  // Every phone runs a build with conversation row ids.
  const legacyRows = false
  const sourceStage = 'M4'
  const results: Record<string, unknown> = {
    platform,
    stage: sourceStage,
    checks
  }
  let stage = 'setup'
  const world = await nativeWorld(ctx)
  const branch =
    mode === 'restricted'
      ? `restricted-${options.restricted ?? 'closed'}`
      : mode
  // A scene that cannot be made leaves no engine of this run behind.
  const { fixture, scene } = await prepareNativeScene(
    ctx,
    world,
    branch,
    platform,
    appId
  ).catch(async (error: unknown) => {
    await world.stop()
    throw error
  })
  const hidden = [
    fixture.actor.password,
    fixture.apiUrl,
    fixture.conversationId,
    ...fixture.originalMessageIds
  ]

  /**
   * The Chat tab row of a conversation: by its `chat-conversation-<id>` test
   * id, or, for a legacy build without row ids, by its title as `chatRows`
   * matches it (iOS names a row `title, preview, unread`). The fixture's own
   * conversation is known by id even when only its label is given.
   */
  function chatRow(
    label: string,
    conversationId?: string
  ): { id: string } | { text: string } {
    const id =
      conversationId ??
      (label === fixture.conversationLabel ? fixture.conversationId : undefined)
    return id != null && !legacyRows
      ? { id: `chat-conversation-${id}` }
      : { text: chatRowText(label, platform === 'ios' ? 'ios' : 'android') }
  }

  /**
   * A leased iPhone's keyboard can drop or reorder fast input (an e-mail lost
   * its "@ch"): there, type fixture text one character at a time. A
   * physical Android phone replaces the field on every input, so Android
   * always types the whole value at once.
   */
  async function typeFixtureText(m: Device, text: string): Promise<void> {
    if (platform !== 'ios') {
      await m.inputText({ text })
      return
    }
    for (const character of text) await m.inputText({ text: character })
  }

  /**
   * A long multiline post into the focused composer, exactly. On Android it
   * is pasted: typed key by key a whole post outlasts the driver's request
   * timeout, and some phones replace the field on every input. An iPhone
   * keeps each request but drops one's leading or trailing newline, so it
   * types a few lines a request, each ending one character into the next
   * line.
   */
  async function typeLines(m: Device, text: string): Promise<void> {
    if (platform === 'android') {
      await m.setClipboard({ text })
      // The composer was just tapped; paste once it is on the screen.
      await until(
        'The composer to paste into',
        async () =>
          flatten(await m.hierarchy()).some(
            node => node.id === 'chat-composer' && node.bounds != null
          )
            ? true
            : undefined,
        8000
      )
      await m.pasteText()
      return
    }
    let from = 0
    while (from < text.length) {
      let to = from
      for (let breaks = 0; breaks < 4 && to < text.length; breaks += 1) {
        const next = text.indexOf('\n', to)
        to = next < 0 ? text.length : next + 2
      }
      to = Math.min(to, text.length)
      await m.inputText({ text: text.slice(from, to) })
      from = to
    }
  }

  // A Galaxy's navigation bar buttons are the system's, never the app's.
  function flatten(node: Hierarchy | Hierarchy[]): Hierarchy[] {
    if (Array.isArray(node)) return node.flatMap(flatten)
    const children = (node.children ?? []).flatMap(flatten)
    return NAV_BAR_BUTTONS.has(node.id ?? '') ? children : [node, ...children]
  }

  function strings(nodes: Hierarchy[]): string[] {
    return nodes.flatMap(node =>
      [node.text, node.label, node.value, node.hint].filter(
        (value): value is string => typeof value === 'string' && value !== ''
      )
    )
  }

  // Android's file picker reopens in the folder it last showed, and Back
  // first walks up its folders. The first Back is for the picker just
  // opened (the photo picker's nodes carry no ids to recognise it by);
  // press again only while a file picker is in front, until the chat
  // composer is back. A picker that is still closing shows the screen Back
  // was pressed on, so press again only once that screen has changed, or
  // has stayed put for 3 s.
  async function backOutOfPicker(device: Device, what: string): Promise<void> {
    const picker =
      /^com\.(google\.)?android\.(documentsui|providers\.media[\w.]*|photopicker):id\//
    let pressed: { screen: string; at: number } | undefined
    await until(`${what} must open over the chat`, async () =>
      flatten(await device.hierarchy()).some(
        node => node.id === 'chat-composer'
      )
        ? undefined
        : true
    )
    await until(
      `${what} must close and return to the chat composer`,
      async () => {
        const nodes = flatten(await device.hierarchy())
        if (nodes.some(node => node.id === 'chat-composer')) return true
        if (pressed != null && !nodes.some(node => picker.test(node.id ?? '')))
          return undefined
        const screen = strings(nodes).join('\n')
        if (pressed?.screen !== screen || Date.now() - pressed.at > 3000) {
          await device.back()
          pressed = { screen, at: Date.now() }
        }
        return undefined
      },
      15000
    )
  }

  // A quote of an original older than the loaded history names neither its
  // author nor its snippet until that original loads.
  function isQuoteJump(label: string | undefined): boolean {
    return (
      label?.startsWith('Jump to message from ') === true ||
      label === 'Jump to the earlier message this replies to'
    )
  }

  // Quotes of different unloaded originals share that label, so a tap goes to
  // the identified row's own quote rather than the first matching text.
  async function tapRowQuote(device: Device, rowId: string): Promise<void> {
    const row = flatten(await device.hierarchy()).find(
      node => node.id === rowId
    )
    const quote =
      row == null
        ? undefined
        : flatten(row).find(
            node =>
              (isQuoteJump(node.text) || isQuoteJump(node.label)) &&
              node.bounds != null
          )?.bounds
    assert(quote != null, 'The identified row must expose its own quote jump')
    await device.tapOnPoint({
      point: `${Math.round(quote.x + quote.width / 2)},${Math.round(quote.y + quote.height / 2)}`
    })
  }

  function xmlText(value: string): string {
    const named: Record<string, string> = {
      amp: '&',
      lt: '<',
      gt: '>',
      quot: '"',
      apos: "'"
    }
    return value.replace(
      /&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi,
      (_all, entity: string) => {
        if (entity.startsWith('#x'))
          return String.fromCodePoint(Number.parseInt(entity.slice(2), 16))
        if (entity.startsWith('#'))
          return String.fromCodePoint(Number.parseInt(entity.slice(1), 10))
        return named[entity.toLowerCase()]
      }
    )
  }

  let singleComposerReadVerified = false
  const ambiguousComposerLabels = new Set([
    'Message',
    'Message Message',
    'Message draft'
  ])

  async function rawComposerValue(device: Device): Promise<string> {
    const raw = await until(
      'Settled native composer accessibility element required',
      async () => {
        const raw = Buffer.from(await device.hierarchyRaw()).toString('utf8')
        return /<[^>]*(?:name|resource-id|identifier)="[^"]*chat-composer"[^>]*>/.test(
          raw
        )
          ? raw
          : undefined
      },
      15000
    )
    return composerValueFromRaw(raw)
  }

  async function composerValue(device: Device): Promise<string> {
    if (platform !== 'ios' || mode !== 'fault-pending-send')
      return await rawComposerValue(device)
    const extracted = await device.copyTextFrom({
      id: 'chat-composer',
      timeout: 10000
    })
    assert.equal(
      extracted.element?.class,
      'XCUIElementTypeTextView',
      'Exact named native composer field required'
    )
    assert.equal(
      typeof extracted.data,
      'string',
      'Single native composer read must return text'
    )
    const text = extracted.data as string
    // An empty UITextView can expose its label twice. Compare ambiguous text
    // with the raw value, preserving a legitimate draft equal to that label.
    if (!singleComposerReadVerified || ambiguousComposerLabels.has(text)) {
      const raw = await rawComposerValue(device)
      if (raw !== text) {
        assert.equal(
          raw,
          '',
          'Nonempty native field extraction must equal its raw value'
        )
        ambiguousComposerLabels.add(text)
      }
      singleComposerReadVerified = true
      results.singleElementComposerReads = [
        ...((results.singleElementComposerReads as object[] | undefined) ?? []),
        {
          at: Date.now(),
          method: 'Maestro exact UITextView read compared with raw value',
          value: raw,
          ambiguousLabelChecked: true
        }
      ]
      return raw
    }
    results.singleElementComposerReads = [
      ...((results.singleElementComposerReads as object[] | undefined) ?? []),
      {
        at: Date.now(),
        method: 'Maestro copyTextFrom exact chat-composer UITextView',
        value: text,
        initialRawComparisonPassed: true
      }
    ]
    return text
  }

  function composerValueFromRaw(raw: string): string {
    const element =
      /<[^>]*(?:name|resource-id|identifier)="[^"]*chat-composer"[^>]*>/.exec(
        raw
      )?.[0]
    assert(element != null, 'Native composer element must be present')
    if (platform === 'android' && /\bshowing-hint="true"/.test(element))
      return ''
    const value =
      /\bvalue="([^"]*)"/.exec(element)?.[1] ??
      /\btext="([^"]*)"/.exec(element)?.[1]
    // XCUITest omits value entirely for an empty UITextView.
    assert(
      value != null || platform === 'ios',
      'Native composer value must be readable'
    )
    return xmlText(value ?? '')
  }

  async function clearNativeComposer(
    device: Device,
    text: string
  ): Promise<void> {
    if (platform === 'android') {
      // Real cursor/edit keys avoid accessibility Clear silently preserving a
      // controlled input. The known text length bounds both operations.
      let rightKeys = text.length
      while (rightKeys-- > 0) await device.pressKey({ key: 'DPAD_RIGHT' })
      let deleteKeys = text.length
      while (deleteKeys-- > 0) await device.pressKey({ key: 'BACKSPACE' })
    } else if (text.length > 0)
      await device.eraseText({ characters: text.length })
    assert.equal(
      await composerValue(device),
      '',
      'Normal native edit keys must clear the exact current draft'
    )
  }

  async function reveal(
    device: Device,
    element: { id?: string; text?: string },
    first: 'UP' | 'DOWN' = 'UP'
  ): Promise<void> {
    try {
      await device.assertVisible({ ...element, timeout: 500 })
      return
    } catch {
      // Native routes retain their prior offset, so either direction can be needed.
    }
    for (const direction of [first, first === 'UP' ? 'DOWN' : 'UP']) {
      try {
        await device.scrollUntilVisible({ element, direction, timeout: 20000 })
        await device.assertVisible({ ...element, timeout: 1000 })
        return
      } catch {
        // WDA has no scrollUntilVisible.from option; use its supported gestures.
      }
    }
    await device.assertVisible({ ...element, timeout: 1000 })
  }

  async function settleAndroidReplyContent(
    device: Device,
    rowId: string,
    bodyText: string
  ): Promise<void> {
    if (platform !== 'android') return
    await reveal(device, { text: bodyText })
    let previous: { body: Bounds; quote: Bounds } | undefined
    await until(
      'Exact reply body and quote must settle inside the current pane',
      async () => {
        const nodes = flatten(await device.hierarchy())
        const row = nodes.find(node => node.id === rowId)
        const viewport = messageViewport(nodes, rowId)
        const children = row == null ? [] : flatten(row)
        const body = children.find(
          node =>
            (node.text === bodyText || node.label === bodyText) &&
            node.bounds != null
        )?.bounds
        const quote = children.find(
          node =>
            (isQuoteJump(node.text) || isQuoteJump(node.label)) &&
            node.bounds != null
        )?.bounds
        if (viewport == null) {
          previous = undefined
          return undefined
        }
        if (
          body == null ||
          quote == null ||
          body.y < viewport.y + 12 ||
          quote.y < viewport.y + 12
        ) {
          const x = Math.round(viewport.x + viewport.width * 0.5)
          await device.dragAndDrop({
            from: {
              point: `${x},${Math.round(viewport.y + viewport.height * 0.35)}`
            },
            to: {
              point: `${x},${Math.round(viewport.y + viewport.height * 0.55)}`
            },
            holdDuration: 10,
            duration: 400
          })
          previous = undefined
          return undefined
        }
        if (
          body.y + body.height > viewport.y + viewport.height - 12 ||
          quote.y + quote.height > viewport.y + viewport.height - 12
        ) {
          const x = Math.round(viewport.x + viewport.width * 0.5)
          await device.dragAndDrop({
            from: {
              point: `${x},${Math.round(viewport.y + viewport.height * 0.65)}`
            },
            to: {
              point: `${x},${Math.round(viewport.y + viewport.height * 0.45)}`
            },
            holdDuration: 10,
            duration: 400
          })
          previous = undefined
          return undefined
        }
        const stable =
          previous != null &&
          Math.abs(previous.body.y - body.y) < 1 &&
          Math.abs(previous.body.height - body.height) < 1 &&
          Math.abs(previous.quote.y - quote.y) < 1 &&
          Math.abs(previous.quote.height - quote.height) < 1
        previous = { body, quote }
        return stable ? true : undefined
      },
      15000
    )
  }

  function messageViewport(
    nodes: Hierarchy[],
    rowId?: string
  ): Bounds | undefined {
    const scroll = (
      nodes.find(
        node => node.id === 'chat-message-history' && node.bounds != null
      ) ??
      nodes.find(
        node =>
          node.type?.includes('ScrollView') === true &&
          node.bounds != null &&
          flatten(node).some(child =>
            rowId == null
              ? child.id?.startsWith('chat-message-') === true
              : child.id === rowId
          )
      )
    )?.bounds
    if (scroll == null) return
    // The native scroll view can extend under the fixed header and composer.
    const header = nodes.find(
      node => node.id === 'chat-conversation-identity'
    )?.bounds
    const composer = (
      nodes.find(
        node => node.id === 'chat-composer-band' && node.bounds != null
      ) ?? nodes.find(node => node.id === 'chat-composer')
    )?.bounds
    const pins = nodes.find(node => node.id === 'chat-pinned-band')?.bounds
    const top = Math.max(
      scroll.y,
      header == null ? scroll.y : header.y + header.height,
      pins == null ? scroll.y : pins.y + pins.height
    )
    const bottom = Math.min(scroll.y + scroll.height, composer?.y ?? Infinity)
    return bottom > top
      ? { ...scroll, y: top, height: bottom - top }
      : undefined
  }

  /** The part of an actual message body that can receive a gesture. */
  function visibleBodyPoint(
    body: Bounds,
    viewport: Bounds
  ): { x: number; y: number } | undefined {
    const top = Math.max(body.y, viewport.y + 8)
    const bottom = Math.min(
      body.y + body.height,
      viewport.y + viewport.height - 8
    )
    const left = Math.max(body.x, viewport.x)
    const right = Math.min(body.x + body.width, viewport.x + viewport.width)
    if (
      right <= left ||
      bottom <= top ||
      bottom - top < Math.min(body.height, 44)
    )
      return
    return {
      x: Math.round((left + right) / 2),
      y: Math.round((top + bottom) / 2)
    }
  }

  async function dismissMessageSpotlight(device: Device): Promise<void> {
    const nodes = flatten(await device.hierarchy())
    const frame = nodes.find(
      node => node.id === 'chat-message-spotlight'
    )?.bounds
    const controls = nodes.find(
      node => node.id === 'chat-message-spotlight-controls'
    )?.bounds
    assert(frame != null && controls != null, 'Measured spotlight required')
    // The panel keeps a horizontal gutter even when the keyboard is open.
    // Pick the wider side and stay level with the visible controls.
    const right = controls.x + controls.width
    const leftGap = controls.x - frame.x
    const rightGap = frame.x + frame.width - right
    assert(
      Math.max(leftGap, rightGap) >= 2,
      'Spotlight backdrop must be reachable'
    )
    const x = leftGap >= rightGap ? frame.x + leftGap / 2 : right + rightGap / 2
    const top = Math.max(frame.y, controls.y)
    const bottom = Math.min(
      frame.y + frame.height,
      controls.y + controls.height
    )
    assert(bottom > top, 'Spotlight controls must be visible')
    await device.tapOnPoint({
      point: `${Math.round(x)},${Math.round((top + bottom) / 2)}`
    })
    await until('The spotlight must dismiss after a backdrop tap', async () =>
      flatten(await device.hierarchy()).some(
        node => node.id === 'chat-message-spotlight'
      )
        ? undefined
        : true
    )
  }

  async function physicalMessageHold(
    device: Device,
    rowId: string,
    bodyText: string,
    duration: number
  ): Promise<void> {
    await reveal(device, { id: rowId })
    let previous: Bounds | undefined
    let parent: Bounds | undefined
    let viewport: Bounds | undefined
    const bounds = await until(
      'Actual native message must settle before a physical hold',
      async () => {
        const tree = await device.hierarchy()
        const nodes = flatten(tree)
        const row = nodes.find(node => node.id === rowId)
        parent = row?.bounds
        const body =
          row == null
            ? undefined
            : flatten(row).find(
                node =>
                  (node.text === bodyText || node.label === bodyText) &&
                  node.bounds != null
              )
        const current = body?.bounds
        viewport = messageViewport(nodes, rowId)
        assert(
          viewport != null,
          'Actual message viewport required for physical hold'
        )
        results.physicalHoldPreparation = {
          rowId,
          row: parent,
          body: current,
          viewport,
          observedAt: Date.now()
        }
        if (current == null || visibleBodyPoint(current, viewport) == null) {
          assert(
            parent != null,
            'Exact identified row required before body preparation'
          )
          const x = Math.round(viewport.x + viewport.width * 0.5)
          const down = (current ?? parent).y < viewport.y + 8
          const upper = Math.round(viewport.y + viewport.height * 0.3)
          const lower = Math.round(viewport.y + viewport.height * 0.7)
          await device.dragAndDrop({
            from: { point: `${x},${down ? upper : lower}` },
            to: { point: `${x},${down ? lower : upper}` },
            holdDuration: 10,
            duration: 400
          })
          previous = undefined
          return undefined
        }
        assert(
          current.width > 0 && current.height > 0,
          'Actual identified message body bounds required'
        )
        const stable =
          previous != null &&
          Math.abs(previous.x - current.x) < 1 &&
          Math.abs(previous.y - current.y) < 1
        previous = current
        return stable ? current : undefined
      },
      // Two WDA hierarchy reads in a retained iPhone conversation can each
      // take several seconds, even when the target is already on screen.
      platform === 'ios' ? 60000 : 15000
    )
    assert(viewport != null)
    const point = visibleBodyPoint(bounds, viewport)
    assert(
      point != null,
      'The identified message must have a visible gesture target'
    )
    const { x, y } = point
    results.physicalHoldReceipts = [
      ...((results.physicalHoldReceipts as object[] | undefined) ?? []),
      {
        rowId,
        body: bounds,
        row: parent,
        viewport,
        point: { x, y },
        requestedDurationMs: duration,
        stationary: true,
        issuedAt: Date.now()
      }
    ]
    if (platform === 'android')
      await device.swipe({ startX: x, startY: y, endX: x, endY: y, duration })
    else {
      assert(
        parent != null && parent.width > 0 && parent.height > 0,
        'Actual native row bounds required'
      )
      const relativeX = ((x - parent.x) / parent.width) * 100
      const relativeY = ((y - parent.y) / parent.height) * 100
      assert(
        relativeX >= 0 &&
          relativeX <= 100 &&
          relativeY >= 0 &&
          relativeY <= 100,
        'Body point must be inside selected native row'
      )
      await device.longPressOn({
        id: rowId,
        point: `${relativeX}%,${relativeY}%`,
        duration
      })
    }
  }

  async function tapVisibleControl(
    device: Device,
    label: string | ((node: Hierarchy) => boolean)
  ): Promise<void> {
    // flatten leaves out a Galaxy's three-button navigation bar
    // (NAV_BAR_BUTTONS), whose Back closes the app at its root.
    const node = await until(
      'Actual native control must be present',
      async () =>
        flatten(await device.hierarchy()).find(
          node =>
            (typeof label === 'string'
              ? node.text === label || node.label === label
              : label(node)) &&
            node.bounds != null &&
            node.bounds.width > 0 &&
            node.bounds.height > 0
        ),
      10000
    )
    const bounds = node.bounds!
    await device.tapOnPoint({
      point: `${Math.round(bounds.x + bounds.width / 2)},${Math.round(bounds.y + bounds.height / 2)}`
    })
  }

  /**
   * Scrolls the message action panel until `label` shows. The panel is a
   * scroller above the keyboard; under a tall keyboard (a Galaxy's, with
   * its toolbar) its last actions start below the fold, and Android's
   * hierarchy leaves out what is scrolled out of sight.
   */
  async function revealMenuAction(label: string): Promise<void> {
    for (let swipe = 0; swipe < 3; swipe++) {
      const nodes = flatten(await m.hierarchy())
      if (strings(nodes).includes(label)) return
      const panel = nodes.find(
        node => node.id === 'chat-message-spotlight-panel'
      )?.bounds
      if (panel == null || panel.height < 120) return
      const x = Math.round(panel.x + panel.width / 2)
      await m.swipe({
        startX: x,
        startY: Math.round(panel.y + panel.height - 40),
        endX: x,
        endY: Math.round(panel.y + 40),
        duration: 400
      })
      await new Promise(resolve => setTimeout(resolve, 500))
    }
  }

  async function tapStableControl(
    device: Device,
    label: string
  ): Promise<void> {
    let prior: Bounds | undefined
    const bounds = await until(
      'Native picker control must finish layout before selection',
      async () => {
        const current = flatten(await device.hierarchy()).find(
          node =>
            (node.text === label || node.label === label) && node.bounds != null
        )?.bounds
        if (current == null) return undefined
        const stable =
          prior != null &&
          Math.abs(prior.x - current.x) < 1 &&
          Math.abs(prior.y - current.y) < 1
        prior = current
        return stable ? current : undefined
      },
      15000
    )
    await device.tapOnPoint({
      point: `${Math.round(bounds.x + bounds.width / 2)},${Math.round(bounds.y + bounds.height / 2)}`
    })
  }

  function pass(check: string): void {
    ;(results.checks as string[]).push(check)
    console.log(`PASS ${platform} ${check}`)
  }
  const m = ctx.attached('phone') as Device
  const device: Device = m
  let recording = false
  let recordingName = ''
  let restorePendingPreferences: (() => Promise<void>) | undefined
  /** The chat fault relay, for a mode that faults the coach's requests. */
  let relay: ChatFaultRelay | undefined
  /** Whether the body threw, so the relay clear's failure never hides it. */
  let bodyFailed = false
  /** Starts maestro-d's recording of the phone's screen, kept as `<name>.mp4`. */
  async function startRecording(name: string): Promise<void> {
    await m.startRecording({ path: name })
    recordingName = name
    recording = true
  }
  async function stopRecording(): Promise<void> {
    recording = false
    const stopped = await m.stopRecording({ path: recordingName })
    const data = (stopped as { data?: unknown } | null)?.data
    const file =
      typeof data === 'string' && data !== ''
        ? data
        : `recordings/${recordingName}.mp4`
    writeFileSync(ctx.artifact(`${recordingName}.mp4`), await m.artifact(file))
  }
  /** iOS may ask once whether to open a link in the app. */
  async function acceptOpenPrompt(): Promise<void> {
    try {
      await m.assertVisible({ text: '^Open$', timeout: 2500 })
    } catch {
      return
    }
    await m.tapOn({ text: '^Open$' })
  }
  try {
    // The coach in the mode's conversation, named for the platform as the
    // legacy relay's actors were.
    relay = relayed
      ? chatFaultRelay(ctx.stack.control, {
          [platform]: {
            userId: fixture.actor.userId,
            conversationId:
              mode === 'fault-pending-send'
                ? need(scene.pending, 'pending').conversationId
                : mode === 'recovery-draft' || mode === 'recovery-retry'
                  ? need(scene.recovery, 'recovery').conversationId
                  : need(scene.deep, 'deep').conversationId
          }
        })
      : undefined
    const faults: ChatFaultRelay = relay ?? {
      control: async () => {
        throw new Error(`the ${mode} mode makes no chat fault relay`)
      },
      audit: async () => {
        throw new Error(`the ${mode} mode makes no chat fault relay`)
      },
      held: async () => {
        throw new Error(`the ${mode} mode makes no chat fault relay`)
      }
    }
    const approver = scene.approver ?? (await world.provider('Hc'))
    if (!UI_LINK_MODES.has(mode)) {
      // Signed in through the app's own form, its chat device linked by the
      // coach's provider, as the retained phone was before each mode.
      const link: ChatLinkFixture = {
        origin: world.origin,
        people: { observer: approver.person, sender: approver.person },
        keysDir: world.runDir,
        observer: { actor: 'observer', keyFile: approver.keyFile },
        sender: { actor: 'sender', keyFile: approver.keyFile },
        conversationId: fixture.conversationId
      }
      const { enter } = await chatLinkUi(ctx, link, approver, platform)
      await enter()
      await m.openLink({ link: `${PHONE_SCHEME}://chat` })
      await acceptOpenPrompt()
    }
    const api: TeamStationClient = await world.client('Hc')
    // Android asks for notifications on its own time, over whatever is on
    // show: answered Don't allow wherever a step waits on the screen.
    const notificationAsked = (nodes: Hierarchy[]): boolean =>
      platform === 'android' &&
      strings(nodes).some(label =>
        /^Allow .+ to send you notifications\?$/.test(label)
      )
    if (notificationAsked(flatten(await m.hierarchy())))
      await m.tapOn({ text: "^Don['’]t allow$" })

    if (UI_LINK_MODES.has(mode)) {
      // The runner hands over a fresh install pointed at the stack, so the
      // phone signs in and links through the app's own screens.
      stage = 'normal-disposable-native-link'
      const loginLabels = await until(
        'Owned disposable launch must settle its normal authentication route',
        async () => {
          const labels = strings(flatten(await m.hierarchy()))
          if (
            labels.includes('Sign in') &&
            !labels.includes('Use a password instead') &&
            !labels.includes('Sign in to TeamStation') &&
            !labels.some(label => label.startsWith('Account, '))
          ) {
            await m.tapOn({ text: '^Sign in$' })
            return undefined
          }
          return labels.some(label => label.startsWith('Account, ')) ||
            labels.includes('Use a password instead') ||
            labels.includes('Sign in to TeamStation')
            ? labels
            : undefined
        },
        60000
      )
      if (!loginLabels.some(label => label.startsWith('Account, '))) {
        if (loginLabels.includes('Use a password instead'))
          await m.tapOn({ text: 'Use a password instead' })
        await m.assertVisible({ text: 'E-mail address', timeout: 60000 })
        await m.tapOn({ text: 'E-mail address' })
        await m.eraseText()
        await typeFixtureText(m, fixture.actor.email)
        if (platform === 'android') await m.hideKeyboard()
        else await m.tapOn({ text: 'Sign in to TeamStation' })
        await m.tapOn({ text: 'Password' })
        await m.eraseText()
        await typeFixtureText(m, fixture.actor.password)
        if (platform === 'android') await m.hideKeyboard()
        else {
          // Blur the secure field before tapping a button below the keyboard.
          await m.tapOn({ text: 'Sign in to TeamStation' })
        }
        const signInButton = flatten(await m.hierarchy())
          .filter(
            node =>
              (node.text === 'Sign in' || node.label === 'Sign in') &&
              node.bounds != null
          )
          .sort((a, b) => b.bounds!.y - a.bounds!.y)[0]
        assert(signInButton?.bounds != null, 'Sign-in action must be visible')
        await m.tapOnPoint({
          point: `${Math.round(signInButton.bounds.x + signInButton.bounds.width / 2)},${Math.round(signInButton.bounds.y + signInButton.bounds.height / 2)}`
        })
        await m.assertNotVisible({
          text: 'Sign in to TeamStation',
          timeout: 60000
        })
      }
      await until(
        'Normal sign-in must expose the actual account',
        async () =>
          strings(flatten(await m.hierarchy())).some(label =>
            label.startsWith('Account, ')
          )
            ? true
            : undefined,
        60000
      )
      // The system password dialog can arrive after the first account frame.
      for (let check = 0; check < 3; check++) {
        if (strings(flatten(await m.hierarchy())).includes('Not Now'))
          await tapVisibleControl(m, 'Not Now')
        await new Promise(resolve => setTimeout(resolve, 350))
      }
      await m.assertVisible({ text: 'Chat', timeout: 60000 })
      const tab = flatten(await m.hierarchy())
        .filter(
          node =>
            (node.text === 'Chat' || node.label === 'Chat') &&
            node.bounds != null
        )
        .sort((a, b) => b.bounds!.y - a.bounds!.y)[0]
      assert(tab?.bounds != null, 'Owned new app must expose Chat tab')
      await m.tapOnPoint({
        point: `${Math.round(tab.bounds.x + tab.bounds.width / 2)},${Math.round(tab.bounds.y + tab.bounds.height / 2)}`
      })
      await m.assertVisible({ text: 'Link this device', timeout: 60000 })
      if (options.unlinkedCheck === true) {
        const nodes = flatten(await m.hierarchy())
        assert(!nodes.some(node => node.id === 'chat-composer'))
        assert(!strings(nodes).includes('Send'))
        results.unlinkedCompositionBlocked = true
        writeFileSync(
          ctx.artifact(`${platform}-unlinked-blocked.png`),
          await m.screenshot()
        )
      }
      const code = await until(
        'Normal new-device six-digit code must be visible',
        async () =>
          strings(flatten(await m.hierarchy()))
            .flatMap(label => {
              const accessible = /^Six-digit code (\d{6})$/.exec(label)?.[1]
              return (
                accessible ??
                (/^\d{3}\s\d{3}$/.test(label) ? label.replace(/\s/g, '') : [])
              )
            })
            .find(Boolean),
        30000
      )
      hidden.push(code)
      // The matched provider approves the request the phone shows.
      await approver.approve(code, platform)
      await until(
        'Normal matched provider identity-link approval required',
        async () =>
          strings(flatten(await m.hierarchy())).includes('Chats')
            ? true
            : undefined,
        180000
      )
      // The workspace heading can already exist behind the linking gate.
      // Only its dismissal proves the provider actually completed approval.
      await m.assertNotVisible({ text: 'Link this device', timeout: 180000 })
      results.identityLinked = {
        actorUserId: fixture.actor.userId,
        normalUi: true,
        historyApproval: false
      }
      writeFileSync(
        ctx.artifact(`${platform}-locked-linked.png`),
        await m.screenshot()
      )
      if (mode === 'locked-link') {
        pass(
          'owned disposable native identity linked through normal provider approval'
        )
        return
      }
    }
    if (
      platform === 'ios' &&
      [
        'hold-probe',
        'messages',
        'picker',
        'picker-large',
        'picker-document-large'
      ].includes(mode)
    ) {
      // A retained phone can resume its previous tab or conversation. Start
      // these message and picker checks at the list to select their fixture.
      await m.assertVisible({ text: '^Chat$', timeout: 60000 })
      await m.openLink({ link: `${PHONE_SCHEME}://chat` })
    } else {
      await m.assertVisible({ text: 'Chat', timeout: 60000 })
      const chatTab = flatten(await m.hierarchy())
        .filter(
          node =>
            (node.text === 'Chat' || node.label === 'Chat') &&
            node.bounds != null
        )
        .sort((a, b) => b.bounds!.y - a.bounds!.y)[0]
      assert(
        chatTab?.bounds != null,
        'Retained app must expose the native Chat tab'
      )
      await m.tapOnPoint({
        point: `${Math.round(chatTab.bounds.x + chatTab.bounds.width / 2)},${Math.round(chatTab.bounds.y + chatTab.bounds.height / 2)}`
      })
    }
    if (mode === 'inspect-unready') {
      const tree = await m.hierarchy()
      writeFileSync(
        ctx.artifact(`${platform}-m2-unready-hierarchy.json`),
        JSON.stringify(tree, null, 2)
      )
      writeFileSync(
        ctx.artifact(`${platform}-m2-unready.png`),
        await m.screenshot()
      )
      writeFileSync(
        ctx.artifact(`${platform}-m2-unready-labels.json`),
        JSON.stringify({ platform, labels: strings(flatten(tree)) }, null, 2)
      )
      return
    }
    await m.assertVisible({ text: 'Chats', timeout: 60000 })
    // The Chat tab asks about notifications once per person per device.
    await dismissNotificationAskOn(m)
    const initialRow = chatRow(fixture.conversationLabel)
    await reveal(m, initialRow, 'DOWN')
    await m.assertVisible({ ...initialRow, timeout: 60000 })
    const tree = await m.hierarchy()
    writeFileSync(
      ctx.artifact(`${platform}-m2-initial-hierarchy.json`),
      JSON.stringify(tree, null, 2)
    )
    writeFileSync(
      ctx.artifact(`${platform}-m2-initial.png`),
      await m.screenshot()
    )
    results.deviceInfo = await m.platformInfo()
    results.appId = appId
    pass('retained account opened the M2 list')
    if (mode === 'inspect') {
      writeFileSync(
        ctx.artifact(`${platform}-m2-labels.json`),
        JSON.stringify({ platform, labels: strings(flatten(tree)) }, null, 2)
      )
      return
    }
    const rows = await api.chatConversations()
    const target = rows.find(row => row.id === fixture.conversationId)
    assert(target != null, 'Supplied fixture conversation must be accessible')
    results.originalPreferences = target.preferences
    results.originalRows = rows.map(row => ({
      id: row.id,
      kind: row.kind,
      lastPostAt: row.lastPostAt,
      preferences: row.preferences
    }))
    async function current(): Promise<ChatConversation> {
      const value = (await api.chatConversations()).find(
        row => row.id === fixture.conversationId
      )
      assert(value != null, 'Fixture conversation must remain accessible')
      return value
    }
    async function list(): Promise<void> {
      const onList = (nodes: Hierarchy[]): boolean =>
        legacyRows
          ? strings(nodes).some(value =>
              value.startsWith('Conversation actions: ')
            )
          : nodes.some(
              // The open chat header is chat-conversation-identity, not a row.
              node => node.id?.startsWith('chat-conversation-cnv_') === true
            )
      if (onList(flatten(await m.hierarchy()))) return
      if (platform === 'android') {
        for (let attempt = 0; attempt < 3; attempt++) {
          const nodes = await until(
            'Current native route must settle',
            async () => {
              const nodes = flatten(await m.hierarchy())
              if (notificationAsked(nodes)) {
                await m.tapOn({ text: "^Don['’]t allow$" })
                return undefined
              }
              return onList(nodes) ||
                strings(nodes).includes('Back') ||
                strings(nodes).includes('Chat')
                ? nodes
                : undefined
            },
            10000
          )
          if (onList(nodes)) return
          if (!strings(nodes).includes('Back')) {
            const tab = nodes
              .filter(
                node =>
                  (node.text === 'Chat' || node.label === 'Chat') &&
                  node.bounds != null
              )
              .sort((a, b) => b.bounds!.y - a.bounds!.y)[0]?.bounds
            assert(
              tab != null,
              'Cold retained launch must expose its native Chat tab'
            )
            await m.tapOnPoint({
              point: `${Math.round(tab.x + tab.width / 2)},${Math.round(tab.y + tab.height / 2)}`
            })
            await until(
              'Cold retained Chat tab must reopen the list',
              async () =>
                onList(flatten(await m.hierarchy())) ? true : undefined,
              30000
            )
            await dismissNotificationAskOn(m)
            return
          }
          await tapVisibleControl(m, 'Back')
          const arrived = await until(
            'Back must settle before another navigation action',
            async () =>
              onList(flatten(await m.hierarchy())) ? true : undefined,
            2000
          ).catch(() => undefined)
          if (arrived === true) return
        }
      } else await m.openLink({ link: `${PHONE_SCHEME}://chat` })
      await until('Native conversation rows remain available', async () => {
        const nodes = flatten(await m.hierarchy())
        if (
          platform === 'ios' &&
          strings(nodes).includes('Open in “TeamStation”?')
        ) {
          await tapVisibleControl(m, 'Open')
          return undefined
        }
        return onList(nodes) ? true : undefined
      })
    }
    async function scopedOpen(
      id: string,
      uniquePreview: string
    ): Promise<void> {
      if (platform === 'ios' && legacyRows) {
        await m.openLink({
          link: `${PHONE_SCHEME}://chat/${encodeURIComponent(id)}`
        })
        // A newly installed app asks once before opening its URL scheme.
        for (let check = 0; check < 3; check++) {
          const labels = strings(flatten(await m.hierarchy()))
          if (labels.includes('Open in “TeamStation”?'))
            await tapVisibleControl(m, 'Open')
          await new Promise(resolve => setTimeout(resolve, 250))
        }
        return
      }
      await list()
      const conversations = await api.chatConversations()
      const selected = conversations.find(row => row.id === id)
      assert(selected != null, 'Scope must be accessible to the current actor')
      const rowId = `chat-conversation-${id}`
      if (!legacyRows) {
        await reveal(m, { id: rowId })
        await m.tapOn({ id: rowId })
        await m.assertVisible({ id: 'chat-composer', timeout: 30000 })
        await dismissNotificationAskOn(m)
        return
      }
      const title = selected.title
      const titleUnique =
        title != null &&
        conversations.filter(row => row.title === title).length === 1
      const target = titleUnique ? title : uniquePreview
      await m
        .scrollUntilVisible({
          element: { text: target },
          direction: 'UP',
          timeout: 30000
        })
        .catch(
          async () =>
            await m.scrollUntilVisible({
              element: { text: target },
              direction: 'DOWN',
              timeout: 30000
            })
        )
      const selectedRow = await until(
        'Unique scope title or private preview must be selectable',
        async () =>
          flatten(await m.hierarchy()).find(
            node =>
              node.bounds != null &&
              (node.text === target ||
                node.label === target ||
                node.text?.startsWith(target) === true)
          )
      )
      const bounds = selectedRow.bounds!
      await m.tapOnPoint({
        point: `${Math.round(bounds.x + bounds.width / 2)},${Math.round(bounds.y + bounds.height / 2)}`
      })
      await dismissNotificationAskOn(m)
    }
    async function open(): Promise<void> {
      await scopedOpen(fixture.conversationId, fixture.targetText)
      await revealMessage(fixture.conversationId, fixture.originalMessageIds[0])
      await m.assertVisible({ text: fixture.targetText, timeout: 60000 })
      await m
        .assertVisible({ text: fixture.replyText, timeout: 1000 })
        .catch(async () => {
          await revealMessage(
            fixture.conversationId,
            fixture.originalMessageIds[1]
          )
          await m.assertVisible({ text: fixture.replyText, timeout: 10000 })
        })
    }
    async function messageHistory(
      conversationId: string
    ): Promise<Array<Pick<ChatMessage, 'id' | 'seq' | 'senderUserId'>>> {
      const room = (await api.chatConversations()).find(
        row => row.id === conversationId
      )
      assert(room != null, 'Current message scope must remain accessible')
      const rows: Array<Pick<ChatMessage, 'id' | 'seq' | 'senderUserId'>> = []
      let after = 0
      while (after < room.lastSeq) {
        const page = await api.chatMessages(conversationId, {
          after,
          limit: 100
        })
        if (page.length === 0) break
        for (const { id, seq, senderUserId } of page)
          rows.push({ id, seq, senderUserId })
        after = page[page.length - 1].seq
      }
      return rows
    }
    async function revealMessage(
      conversationId: string,
      messageId: string
    ): Promise<void> {
      const history = await messageHistory(conversationId)
      const sequences = new Map(history.map(row => [row.id, row.seq]))
      const targetSeq = sequences.get(messageId)
      assert(
        targetSeq != null,
        'Supplied message must be present in normal authenticated history metadata'
      )
      let previous = ''
      await until(
        'Exact identified message must reach its real visible pane',
        async () => {
          const nodes = flatten(await m.hierarchy())
          const pane = messageViewport(nodes)
          assert(
            pane != null,
            'Actual current message scroll viewport required'
          )
          const row = nodes.find(
            node => node.id === `chat-message-${messageId}`
          )?.bounds
          if (
            row != null &&
            Math.min(row.y + row.height, pane.y + pane.height) -
              Math.max(row.y, pane.y) >
              40
          )
            return true
          const visible = nodes.filter(
            node =>
              node.id?.startsWith('chat-message-') === true &&
              node.bounds != null &&
              node.bounds.y + node.bounds.height > pane.y &&
              node.bounds.y < pane.y + pane.height
          )
          const seen = visible
            .map(node => sequences.get(node.id!.slice('chat-message-'.length)))
            .filter((seq): seq is number => seq != null)
          assert(
            seen.length > 0,
            'At least one actual visible row must match history metadata'
          )
          const older =
            row != null && row.height > 0
              ? row.y < pane.y
              : targetSeq < Math.min(...seen)
          const key = visible
            .map(node => `${node.id}:${Math.round(node.bounds!.y)}`)
            .join(',')
          if (key === previous && older) {
            const earlier = nodes.find(
              node =>
                (node.text === 'Load earlier messages' ||
                  node.label === 'Load earlier messages') &&
                node.bounds != null
            )
            assert(
              earlier != null,
              'Older target requires a normal earlier-history control at this boundary'
            )
            await tapStableControl(m, 'Load earlier messages')
            previous = ''
            return undefined
          }
          previous = key
          const x = Math.round(pane.x + pane.width * 0.5)
          const from = {
            x,
            y: Math.round(pane.y + pane.height * (older ? 0.25 : 0.75))
          }
          const to = {
            x,
            y: Math.round(pane.y + pane.height * (older ? 0.75 : 0.25))
          }
          results.messageRevealReceipts = [
            ...((results.messageRevealReceipts as object[] | undefined) ?? []),
            {
              messageId,
              targetSeq,
              visibleSeqs: seen,
              pane,
              from,
              to,
              at: Date.now()
            }
          ]
          await m.dragAndDrop({
            from: { point: `${from.x},${from.y}` },
            to: { point: `${to.x},${to.y}` },
            holdDuration: 10,
            duration: 400
          })
          return undefined
        },
        90000
      )
    }
    async function menu(
      label = fixture.conversationLabel,
      conversationId?: string
    ): Promise<void> {
      if (conversationId != null)
        await reveal(m, chatRow(label, conversationId))
      else await reveal(m, chatRow(label), 'DOWN')
      await hold(550, label, conversationId)
      await m.assertVisible({ text: 'Mark unread', timeout: 10000 })
      const text = strings(flatten(await m.hierarchy()))
      assert(
        text.includes('Mark unread') &&
          (text.includes('Mute') || text.includes('Unmute')) &&
          (text.includes('Pin') || text.includes('Unpin')),
        'All three personal conversation actions required'
      )
    }
    async function currentMessageMore(messageId: string): Promise<void> {
      const rowId = `chat-message-${messageId}`
      // The row's own control, found in its subtree: on iOS its frame ends a
      // point outside the row's, which a childOf selector rejects.
      const more = await until(
        'The identified row must expose its own More message actions',
        async () => {
          const row = flatten(await m.hierarchy()).find(
            node => node.id === rowId
          )
          return row == null
            ? undefined
            : flatten(row).find(
                node =>
                  (node.text === 'More message actions' ||
                    node.label === 'More message actions') &&
                  node.bounds != null &&
                  node.bounds.width > 0 &&
                  node.bounds.height > 0
              )?.bounds
        },
        30000
      )
      await m.tapOnPoint({
        point: `${Math.round(more.x + more.width / 2)},${Math.round(more.y + more.height / 2)}`
      })
      results.currentMessageMoreReceipts = [
        ...((results.currentMessageMoreReceipts as object[] | undefined) ?? []),
        { messageId, childOf: rowId, namedNativeControl: true, at: Date.now() }
      ]
    }
    if (mode === 'intact-record' || mode === 'intact-compare') {
      // The retained history on the build the runner installed first (the
      // spec's installs: native-upgrade-baseline's develop app), recorded;
      // for intact-compare, the changed build installed over it with its
      // data kept (ctx.installApp), then the same history after the upgrade
      // and after a restart.
      stage = 'retained-history-application-upgrade'
      const intact = need(scene.intact, 'intact')
      const id = intact.conversationId
      const snapshot = async (label: string): Promise<IntactSnapshot> => {
        await scopedOpen(id, intact.posts[0].body)
        for (const post of intact.posts) {
          await revealMessage(id, post.id)
          await m.assertVisible({ text: post.body, timeout: 30000 })
        }
        await revealMessage(id, intact.attachment.messageId)
        await until(
          'Retained encrypted image must render an actual native image',
          async () =>
            flatten(await m.hierarchy()).some(
              node =>
                node.type?.includes('Image') === true &&
                (node.label === intact.attachment.fileName ||
                  node.text === intact.attachment.fileName) &&
                node.bounds != null &&
                node.bounds.width > 0 &&
                node.bounds.height > 0
            )
              ? true
              : undefined
        )
        await photo(`intact-history-${label}`)
        await m.openLink({ link: `${PHONE_SCHEME}://chat/${id}/members` })
        const safetyLabel = await until(
          'The real member safety action must be available',
          async () => {
            const labels = strings(flatten(await m.hierarchy()))
            if (
              platform === 'ios' &&
              labels.includes('Open in “TeamStation”?')
            ) {
              await tapVisibleControl(m, 'Open')
              return undefined
            }
            return labels.find(label => label.startsWith('Safety words with '))
          }
        )
        await m.tapOn({ text: safetyLabel })
        const words = await until(
          'All sixteen safety words must be rendered',
          async () => {
            const groups = flatten(await m.hierarchy())
              .filter(
                node => node.id?.startsWith('chat-safety-group-') === true
              )
              .sort(
                (a, b) =>
                  Number(a.id!.split('-').at(-1)) -
                  Number(b.id!.split('-').at(-1))
              )
              .map(node => node.text ?? node.label ?? node.value ?? '')
            return groups.length === 16 &&
              groups.every(word => word !== '' && word !== '—')
              ? groups
              : undefined
          }
        )
        await photo(`intact-safety-${label}`)
        return {
          words,
          messages: await api.chatMessages(id),
          epochs: (await api.chatEpochs(id, 0)).epochs
        }
      }
      const before = await snapshot('before')
      assert.equal(before.epochs.length, 1)
      assert.equal(before.epochs[0].chainBreak, false)
      assert.deepEqual(
        intact.posts.map(post =>
          before.messages.some(message => message.id === post.id)
        ),
        intact.posts.map(() => true),
        'Every retained post must be in the recorded history'
      )
      writeFileSync(
        ctx.artifact(`${platform}-intact-record.json`),
        JSON.stringify(
          { platform, conversationId: id, snapshot: before },
          null,
          2
        )
      )
      if (mode === 'intact-record') {
        pass(
          'baseline retained messages, native image and safety words recorded before upgrade'
        )
        return
      }
      const installed = await ctx.installApp('phone', 'teamstation')
      results.intactInstall = installed
      assert.deepEqual(
        await snapshot('upgraded'),
        before,
        'The upgraded app must show the recorded history'
      )
      await m.stopApp({ appId: installed.appId })
      await m.launchApp({ appId: installed.appId })
      await m.assertVisible({ text: 'Chat', timeout: 60000 })
      assert.deepEqual(
        await snapshot('restarted'),
        before,
        'The restarted app must show the recorded history'
      )
      results.intactUpgrade = {
        platform,
        build: installed.build,
        messagesUnchanged: true,
        nativeImageRendered: true,
        safetyWordsUnchanged: true,
        restartReadable: true,
        freshBoundaries: 0
      }
      pass(
        'upgraded retained device and restart preserve exact messages, native image and safety words without a fresh boundary'
      )
      return
    }
    if (mode === 'recovery-permissions') {
      stage = 'native-recovery-permissions'
      results.recoveryPermissions = await nativeRecoveryPermissions({
        input: scene.permissions!,
        link: {
          unlinkedCompositionBlocked: results.unlinkedCompositionBlocked as
            boolean | undefined,
          identityLinked: results.identityLinked as
            { actorUserId: string; historyApproval: boolean } | undefined
        },
        artifact: name => ctx.artifact(name),
        platform,
        actorUserId: fixture.actor.userId,
        conversationId: fixture.conversationId,
        apiUrl: fixture.apiUrl,
        api,
        device: m,
        open,
        openScope: async (id, expected) => {
          await m.openLink({ link: `${PHONE_SCHEME}://chat/${id}` })
          await until('Native permission scope must open', async () => {
            const labels = strings(flatten(await m.hierarchy()))
            if (
              platform === 'ios' &&
              (labels.includes('Open in “TeamStation”?') ||
                labels.includes('Open'))
            ) {
              await tapVisibleControl(m, 'Open')
              return undefined
            }
            return labels.some(label => label.includes(expected))
              ? true
              : undefined
          })
        },
        restart: async () => {
          await m.stopApp({ appId })
          await m.launchApp({
            appId,
            ...(platform === 'ios'
              ? { environment: { TS_DECLARED_AGE_LOWER: '18' } }
              : {})
          })
          await m.assertVisible({ text: 'Chat', timeout: 60000 })
        },
        hold: async (id, body) => {
          await physicalMessageHold(m, `chat-message-${id}`, body, 550)
        }
      })
      pass(
        'native recovery preserves unlinked, read-only, closed and removed gates'
      )
      return
    }
    if (mode === 'recovery-draft' || mode === 'recovery-retry') {
      stage = 'native-history-recovery'
      const input = need(scene.recovery, 'recovery')
      // The phone is now the coach's only chat device making requests.
      await world.away('Hc')
      results.historyRecovery = await nativeHistoryRecovery({
        input,
        faults,
        actor: platform,
        holder: {
          back: async () => {
            // The holder's own device, with the keys it kept: running, it
            // fills the waiting history grants itself.
            const returning = await world.provider(input.holder)
            await until(
              'The returning holder must read the current note',
              async () => {
                await returning.engine.refresh()
                const view = await returning.engine.open(input.conversationId)
                return view.messages.some(
                  message =>
                    message.id === input.current.id &&
                    message.body === input.current.body
                )
                  ? true
                  : undefined
              }
            )
          },
          away: async () => {
            await world.away(input.holder)
          }
        },
        artifact: name => ctx.artifact(name),
        platform,
        actorUserId: fixture.actor.userId,
        conversationId: fixture.conversationId,
        api,
        device: m,
        open,
        reveal: async id => {
          await revealMessage(fixture.conversationId, id)
        },
        composerValue: async () => await composerValue(m),
        stop: async () => {
          await m.stopApp({ appId })
        },
        restart: async () => {
          await m.launchApp({
            appId,
            ...(platform === 'ios'
              ? { environment: { TS_DECLARED_AGE_LOWER: '18' } }
              : {})
          })
          await m.assertVisible({ text: 'Chat', timeout: 60000 })
        }
      })
      pass(
        'native historical recovery preserves current composition and retained messages'
      )
      return
    }
    if (mode === 'list-terminal') {
      stage = 'native-list-terminal-offsets'
      const input = need(scene.listTerminal, 'listTerminal')
      assert.equal(
        input.synthetic,
        true,
        'Private synthetic list fixture required'
      )
      assert.equal(
        input.actorUserId,
        fixture.actor.userId,
        'List fixture must belong to the retained actor'
      )
      assert.equal(
        input.zeroRows.length,
        2,
        'Exact first and following zero-position rows required'
      )
      assert.notEqual(
        input.zeroRows[0],
        input.zeroRows[1],
        'Two distinct zero-position rows required'
      )
      assert(
        rows.some(row => row.id === input.membersConversationId),
        'Members route must be accessible to the retained actor'
      )
      for (const id of input.zeroRows)
        assert(
          rows.some(row => row.id === id),
          'Each terminal anchor must be an accessible current conversation'
        )
      assert(
        input.membersHeading.length > 0,
        'Actual Members screen heading required'
      )
      interface ListSnapshot {
        at: number
        pane: Bounds
        rows: Array<{ id: string; bounds: Bounds }>
      }
      const contains = (outer: Bounds, inner: Bounds): boolean =>
        inner.width > 0 &&
        inner.height > 0 &&
        inner.x >= outer.x &&
        inner.y >= outer.y &&
        inner.x + inner.width <= outer.x + outer.width &&
        inner.y + inner.height <= outer.y + outer.height
      async function listSnapshot(): Promise<ListSnapshot> {
        const nodes = flatten(await m.hierarchy())
        const pane = nodes.find(
          node => node.id === 'chat-conversation-list'
        )?.bounds
        assert(
          pane != null && pane.width > 0 && pane.height > 0,
          'Exact current conversation-list viewport required'
        )
        const held = nodes
          .filter(
            node =>
              node.id?.startsWith('chat-conversation-') === true &&
              node.id !== 'chat-conversation-list' &&
              node.bounds != null &&
              contains(pane, node.bounds)
          )
          .map(node => ({
            id: node.id!.slice('chat-conversation-'.length),
            bounds: node.bounds!
          }))
          .sort((a, b) => a.bounds.y - b.bounds.y)
        assert.equal(
          new Set(held.map(row => row.id)).size,
          held.length,
          'Full native conversation rows must have unique exact IDs'
        )
        assert(
          held.length >= 2,
          'Two complete unclipped native conversation rows required'
        )
        return { at: Date.now(), pane, rows: held }
      }
      const sameRectangle = (
        a: Bounds,
        b: Bounds,
        tolerance: number
      ): boolean =>
        (['x', 'y', 'width', 'height'] as const).every(
          key => Math.abs(a[key] - b[key]) <= tolerance
        )
      async function stableSnapshot(): Promise<ListSnapshot> {
        let previous: ListSnapshot | undefined
        return await until(
          'Two complete native list rows must settle',
          async () => {
            const next = await listSnapshot()
            const prior = previous
            const stable =
              prior != null &&
              sameRectangle(prior.pane, next.pane, 1) &&
              next.rows
                .slice(0, 2)
                .every(
                  (row, index) =>
                    prior.rows[index]?.id === row.id &&
                    sameRectangle(prior.rows[index].bounds, row.bounds, 1)
                )
            previous = next
            return stable ? next : undefined
          },
          15000
        )
      }
      async function physicalListMove(towardTop: boolean): Promise<void> {
        const before = await listSnapshot()
        const x = Math.round(before.pane.x + before.pane.width * 0.5)
        const upper = Math.round(before.pane.y + before.pane.height * 0.25)
        const lower = Math.round(before.pane.y + before.pane.height * 0.75)
        const startedAt = Date.now()
        await m.dragAndDrop({
          from: { point: `${x},${towardTop ? upper : lower}` },
          to: { point: `${x},${towardTop ? lower : upper}` },
          holdDuration: 10,
          duration: 400
        })
        const completedAt = Date.now()
        await new Promise(resolve => setTimeout(resolve, 800))
        const after = await stableSnapshot()
        results.listPhysicalMoves = [
          ...((results.listPhysicalMoves as object[] | undefined) ?? []),
          {
            towardTop,
            startedAt,
            completedAt,
            settleMs: 800,
            requestedDurationMs: 400,
            before,
            after
          }
        ]
      }
      async function physicalTop(): Promise<ListSnapshot> {
        let previous: ListSnapshot | undefined
        for (let attempt = 0; attempt < 20; attempt++) {
          await physicalListMove(true)
          const next = await stableSnapshot()
          const expected =
            next.rows[0].id === input.zeroRows[0] &&
            next.rows[1].id === input.zeroRows[1]
          const prior = previous
          const unchanged =
            prior != null &&
            expected &&
            input.zeroRows.every(id => {
              const a = prior.rows.find(row => row.id === id)?.bounds
              const b = next.rows.find(row => row.id === id)?.bounds
              return a != null && b != null && sameRectangle(a, b, 1)
            })
          previous = next
          if (unchanged) {
            await m.assertVisible({ text: 'New message', timeout: 3000 })
            return next
          }
        }
        assert.fail(
          'Physical top boundary must expose the exact complete first and following rows'
        )
      }
      async function physicalNonzero(top: ListSnapshot): Promise<ListSnapshot> {
        await physicalListMove(false)
        const moved = await stableSnapshot()
        const displacement = top.rows.flatMap(row => {
          const now = moved.rows.find(other => other.id === row.id)
          return now == null ? [] : [Math.abs(now.bounds.y - row.bounds.y)]
        })
        assert(
          displacement.some(value => value > 20) ||
            moved.rows[0].id !== top.rows[0].id,
          'Actual physical list movement away from zero is required'
        )
        return moved
      }
      const proofs: object[] = []
      async function appBack(headerLimit: number): Promise<void> {
        let prior: Bounds | undefined
        const bounds = await until(
          'Actual in-app header Back must settle',
          async () => {
            const matches = flatten(await m.hierarchy()).filter(
              node =>
                (node.text === 'Back' || node.label === 'Back') &&
                node.bounds != null &&
                node.bounds.width > 0 &&
                node.bounds.height > 0 &&
                node.bounds.y + node.bounds.height <= headerLimit
            )
            assert(
              matches.length <= 1,
              'In-app header Back must have one exact visible target'
            )
            const current = matches[0]?.bounds
            if (current == null) return undefined
            const stable = prior != null && sameRectangle(prior, current, 1)
            prior = current
            return stable ? current : undefined
          },
          15000
        )
        results.listAppBackTargets = [
          ...((results.listAppBackTargets as object[] | undefined) ?? []),
          { bounds, headerLimit, at: Date.now(), systemBackExcluded: true }
        ]
        await m.tapOnPoint({
          point: `${Math.round(bounds.x + bounds.width / 2)},${Math.round(bounds.y + bounds.height / 2)}`
        })
      }
      for (const position of ['zero', 'nonzero'] as const) {
        for (const route of ['new-message', 'members'] as const) {
          await list()
          const top = await physicalTop()
          await physicalNonzero(top)
          const before =
            position === 'zero' ? await physicalTop() : await stableSnapshot()
          const anchors = before.rows.slice(0, 2)
          const prefix = `${platform}-list-terminal-${position}-${route}`
          writeFileSync(
            ctx.artifact(`${prefix}-before.json`),
            JSON.stringify(before, null, 2)
          )
          writeFileSync(
            ctx.artifact(`${prefix}-before.png`),
            await m.screenshot()
          )
          const entryAt = Date.now()
          // Public route entry unmounts the workspace without scrolling to an
          // offscreen header button; final list motion remains physical.
          await m.openLink({
            link:
              route === 'new-message'
                ? `${PHONE_SCHEME}://chat/new`
                : `${PHONE_SCHEME}://chat/${encodeURIComponent(input.membersConversationId)}/members`
          })
          const opened = flatten(await m.hierarchy())
          if (strings(opened).includes('Open in “TeamStation”?'))
            await tapVisibleControl(m, 'Open')
          if (route === 'new-message') {
            await m.assertVisible({ text: 'Name', timeout: 30000 })
            await m.assertVisible({
              text: 'Start conversation',
              timeout: 10000
            })
          } else
            await m.assertVisible({
              text: input.membersHeading,
              timeout: 30000
            })
          await m.assertNotVisible({
            id: 'chat-conversation-list',
            timeout: 3000
          })
          await m.assertNotVisible({ id: 'chat-workspace', timeout: 3000 })
          const workspaceAbsentAt = Date.now()
          // The list's pane runs under the header (from y 0): the header
          // ends where the list's first row begins at its top (a scrolled
          // list's first visible row is under the header).
          const headerLimit = Math.max(top.pane.y, top.rows[0].bounds.y)
          await appBack(headerLimit)
          if (route === 'members') {
            await m.assertVisible({ text: 'Members', timeout: 30000 })
            await appBack(headerLimit)
          }
          await m.assertVisible({
            id: 'chat-conversation-list',
            timeout: 30000
          })
          const returnedAt = Date.now()
          await new Promise(resolve => setTimeout(resolve, 800))
          const after = await listSnapshot()
          const proof = {
            position,
            route,
            navigation: 'normal public deep link and in-app Back',
            settleMs: 800,
            tolerance: 10,
            entryAt,
            workspaceAbsentAt,
            returnedAt,
            before,
            after,
            anchorIds: anchors.map(row => row.id)
          }
          proofs.push(proof)
          results.listTerminalProofs = proofs
          writeFileSync(
            ctx.artifact(`${prefix}-after.json`),
            JSON.stringify(after, null, 2)
          )
          writeFileSync(
            ctx.artifact(`${prefix}-after.png`),
            await m.screenshot()
          )
          assert(
            sameRectangle(before.pane, after.pane, 10),
            'List viewport must remain unchanged after workspace return'
          )
          for (const anchor of anchors) {
            const restored = after.rows.find(row => row.id === anchor.id)
            assert(
              restored != null,
              'Complete identified row and following row must remain unclipped after return'
            )
            assert(
              sameRectangle(anchor.bounds, restored.bounds, 10),
              'Complete identified native row must restore within ten pixels'
            )
          }
          pass(
            `physical final ${position} list offset survives ${route} workspace unmount and return`
          )
        }
      }
      return
    }
    async function photo(name: string): Promise<void> {
      writeFileSync(
        ctx.artifact(`${platform}-${name}.png`),
        await m.screenshot()
      )
    }
    async function noMenu(): Promise<void> {
      await m.assertNotVisible({ text: 'Mark unread', timeout: 3000 })
    }
    async function rowCenter(
      label = fixture.conversationLabel,
      conversationId?: string
    ): Promise<{ x: number; y: number }> {
      const selected = (await api.chatConversations()).find(row =>
        conversationId != null
          ? row.id === conversationId
          : label === fixture.conversationLabel
            ? row.id === fixture.conversationId
            : row.title === label
      )
      const rowId =
        selected == null ? undefined : `chat-conversation-${selected.id}`
      const titled = new RegExp(
        chatRowText(label, platform === 'ios' ? 'ios' : 'android')
      )
      if (rowId != null && !legacyRows) await reveal(m, { id: rowId })
      let prior: Bounds | undefined
      let visible: Bounds | undefined
      const row = await until(
        'Conversation row must finish scrolling before a measured hold',
        async () => {
          // The list is the one holding the matched row node, which a
          // legacy row without an id is found by too.
          const found = nativeRowInList(await m.hierarchy(), node =>
            rowId != null && !legacyRows
              ? node.id === rowId
              : titled.test(node.text ?? '') || titled.test(node.label ?? '')
          )
          if (found == null) return undefined
          const { row, viewport } = found
          const bounds = row.bounds
          const left = Math.max(bounds.x, viewport.x) + 6
          const right =
            Math.min(bounds.x + bounds.width, viewport.x + viewport.width) - 6
          const upper = Math.max(bounds.y, viewport.y) + 6
          const lower =
            Math.min(bounds.y + bounds.height, viewport.y + viewport.height) - 6
          if (
            bounds.y < viewport.y + 6 ||
            bounds.y + bounds.height > viewport.y + viewport.height - 6
          ) {
            const x = Math.round(viewport.x + viewport.width * 0.5)
            const down = bounds.y < viewport.y + 6
            await m.dragAndDrop({
              from: {
                point: `${x},${Math.round(viewport.y + viewport.height * (down ? 0.3 : 0.65))}`
              },
              to: {
                point: `${x},${Math.round(viewport.y + viewport.height * (down ? 0.5 : 0.45))}`
              },
              holdDuration: 10,
              duration: 400
            })
            prior = undefined
            return undefined
          }
          assert(
            right > left && lower > upper,
            'Row hold must have a hittable intersection with its current list viewport'
          )
          visible = {
            x: left,
            y: upper,
            width: right - left,
            height: lower - upper
          }
          const stable =
            prior != null &&
            Math.abs(prior.x - bounds.x) < 1 &&
            Math.abs(prior.y - bounds.y) < 1
          prior = bounds
          return stable ? row : undefined
        },
        15000
      )
      assert(
        row?.bounds != null,
        'The supplied conversation row must expose bounds'
      )
      assert(visible != null, 'Actual visible row hold rectangle required')
      results.conversationHoldTarget = {
        rowId,
        row: row.bounds,
        visible,
        capturedAt: Date.now()
      }
      return {
        x: Math.round(visible.x + visible.width / 2),
        y: Math.round(visible.y + visible.height / 2)
      }
    }
    async function hold(
      duration: number,
      label = fixture.conversationLabel,
      conversationId?: string
    ): Promise<void> {
      const point = await rowCenter(label, conversationId)
      results.conversationHoldReceipts = [
        ...((results.conversationHoldReceipts as object[] | undefined) ?? []),
        {
          target: results.conversationHoldTarget,
          point,
          requestedDurationMs: duration,
          stationary: true,
          issuedAt: Date.now()
        }
      ]
      if (platform === 'android') {
        await m.swipe({
          startX: point.x,
          startY: point.y,
          endX: point.x,
          endY: point.y,
          duration
        })
      } else {
        await m.dragAndDrop({
          from: { point: `${point.x},${point.y}` },
          to: { point: `${point.x},${point.y}` },
          holdDuration: duration,
          duration: 10
        })
      }
    }
    if (mode === 'hold-probe') {
      stage = 'stationary-native-message-hold'
      const probe = need(scene.hold, 'hold')
      assert(
        Number.isInteger(probe.holdCount) &&
          probe.holdCount >= 1 &&
          probe.holdCount <= 6,
        'A bounded stationary hold trial count is required'
      )
      await scopedOpen(probe.conversationId, probe.body)
      const rowId = `chat-message-${probe.messageId}`
      await revealMessage(probe.conversationId, probe.messageId)
      await settleAndroidReplyContent(m, rowId, probe.body)
      for (let trial = 0; trial < probe.holdCount; trial++) {
        await photo(`hold-probe-${trial + 1}-before`)
        await physicalMessageHold(m, rowId, probe.body, 550)
        await until(
          'The exact message Reply action must open after the hold',
          async () =>
            flatten(await m.hierarchy()).some(
              node =>
                (node.text === 'Reply' || node.label === 'Reply') &&
                node.bounds != null
            )
              ? true
              : undefined,
          10000
        )
        await photo(`hold-probe-${trial + 1}-menu`)
        results.stationaryHoldTrials = trial + 1
        await dismissMessageSpotlight(m)
      }
      pass(
        'bounded stationary 550 ms holds open message actions on the exact readable body'
      )
      return
    }
    if (mode === 'fault-pending-send') {
      stage = 'native-pending-send-remount-and-newer-draft'
      const pending = need(scene.pending, 'pending')
      assert.notEqual(pending.conversationId, fixture.conversationId)
      const pinnedBefore = (await api.chatConversations()).filter(row =>
        [pending.conversationId, fixture.conversationId].includes(row.id)
      )
      assert.equal(pinnedBefore.length, 2)
      restorePendingPreferences = async () => {
        for (const row of pinnedBefore)
          await api.updateChatPreferences(row.id, {
            pinned: row.preferences.pinned
          })
        results.pendingPreferenceCleanup = {
          normalAuthenticatedApi: true,
          exactPriorPinStatesRestored: true
        }
      }
      for (const row of pinnedBefore)
        if (!row.preferences.pinned)
          await api.updateChatPreferences(row.id, { pinned: true })
      results.pendingPreferencePreparation = {
        normalAuthenticatedApi: true,
        before: pinnedBefore.map(row => ({
          id: row.id,
          pinned: row.preferences.pinned
        })),
        physicalUiClaim: false
      }
      const auditFor = async (gateId: string): Promise<RelayAudit[]> =>
        (await faults.audit()).filter(hit => hit.gateId === gateId)
      await scopedOpen(pending.conversationId, pending.replyBody)
      const startingText = await composerValue(m)
      const other = pinnedBefore.find(row => row.id === fixture.conversationId)!
      const expectedBTitle =
        other.kind === 'dm' || other.scope == null
          ? (other.title ??
            other.people
              .filter(person => person.userId !== fixture.actor.userId)
              .map(person => person.shortName)
              .join(', '))
          : (other.scopeName ?? other.title)
      assert(
        expectedBTitle != null && expectedBTitle !== '',
        'Actual B title must be derived from normal metadata'
      )
      const outcomes = 'success,failure'.split(',')
      assert(
        outcomes.length > 0 &&
          outcomes.every(value => value === 'success' || value === 'failure') &&
          new Set(outcomes).size === outcomes.length,
        'Explicit unique pending outcomes required'
      )
      // Held until the newer draft is verified, then released by the relay's
      // clear: B's round trip and the newer draft take from seconds to most
      // of a minute on a phone driven through Mason, which types key by key
      // on Android.
      const pendingDelay = UNTIL_CLEAR
      results.pendingTestMethod = {
        delayMs: pendingDelay,
        outcomes,
        physicalGestureAndGeometryThresholdsUnchanged: true
      }
      for (const outcome of outcomes) {
        await revealMessage(pending.conversationId, pending.replyId)
        await settleAndroidReplyContent(
          m,
          `chat-message-${pending.replyId}`,
          pending.replyBody
        )
        await physicalMessageHold(
          m,
          `chat-message-${pending.replyId}`,
          pending.replyBody,
          550
        )
        await tapStableControl(m, 'Reply')
        // A line that starts with a capital: Android keyboards capitalize the
        // first word after a typed newline, which would change the exact text.
        const submitted = `${pending.submittedText}\nOutcome ${outcome} ${Date.now()}`
        const newer = `${pending.newerText}\nOutcome ${outcome} ${Date.now()}`
        await m.tapOn({ id: 'chat-composer' })
        await clearNativeComposer(m, await composerValue(m))
        await m.inputText({ text: submitted })
        const center = (bounds: Bounds): { x: number; y: number } => ({
          x: Math.round(bounds.x + bounds.width / 2),
          y: Math.round(bounds.y + bounds.height / 2)
        })
        const backPoint = async (): Promise<{ x: number; y: number }> => {
          const node = flatten(await m.hierarchy())
            .filter(
              node =>
                (node.text === 'Back' || node.label === 'Back') &&
                node.bounds != null &&
                node.bounds.y <
                  (results.deviceInfo as { screenHeight: number })
                    .screenHeight *
                    0.25
            )
            .sort((a, b) => a.bounds!.y - b.bounds!.y)[0]
          assert(
            node?.bounds != null,
            'Actual native Back control required before timed navigation'
          )
          return center(node.bounds)
        }
        const backA = await backPoint()
        await list()
        const listNodes = flatten(await m.hierarchy())
        const listPane = listNodes.find(
          node =>
            node.type?.includes('ScrollView') === true &&
            node.bounds != null &&
            flatten(node).some(
              child =>
                child.id === `chat-conversation-${pending.conversationId}`
            )
        )?.bounds
        assert(
          listPane != null,
          'Both pinned navigation rows require their actual list pane'
        )
        const rowPoint = (id: string): { x: number; y: number } => {
          const row = listNodes.find(
            node => node.id === `chat-conversation-${id}`
          )?.bounds
          assert(
            row != null &&
              row.y >= listPane.y &&
              row.y + row.height <= listPane.y + listPane.height,
            'Timed navigation requires fully visible prevalidated A/B rows'
          )
          return center(row)
        }
        const pointA = rowPoint(pending.conversationId)
        const pointB = rowPoint(fixture.conversationId)
        const stableRows = flatten(await m.hierarchy())
        for (const [id, point] of [
          [pending.conversationId, pointA],
          [fixture.conversationId, pointB]
        ] as const) {
          const currentBounds = stableRows.find(
            node => node.id === `chat-conversation-${id}`
          )?.bounds
          assert(
            currentBounds != null,
            'Prepared navigation row must remain visible'
          )
          const currentPoint = center(currentBounds)
          assert(
            Math.abs(currentPoint.x - point.x) < 1 &&
              Math.abs(currentPoint.y - point.y) < 1,
            'Both prepared navigation rows must settle before the gate is armed'
          )
        }
        // Preparation only, before any gate: Android can drop a row tap that
        // lands while the list's return transition still holds touches.
        const openPreparedRow = async (
          id: string,
          point: { x: number; y: number }
        ): Promise<void> => {
          for (let attempt = 1; ; attempt++) {
            await m.tapOnPoint({ point: `${point.x},${point.y}` })
            try {
              await m.assertVisible({
                id: 'chat-composer',
                timeout: attempt === 1 ? 10000 : 30000
              })
              return
            } catch (error) {
              const listed = flatten(await m.hierarchy()).some(
                node => node.id === `chat-conversation-${id}`
              )
              if (attempt === 2 || !listed) throw error
            }
          }
        }
        await openPreparedRow(fixture.conversationId, pointB)
        await revealMessage(
          fixture.conversationId,
          fixture.originalMessageIds[0]
        )
        const bPrepared = Buffer.from(await m.hierarchyRaw()).toString('utf8')
        assert(
          bPrepared.includes(expectedBTitle),
          'Actual B preparation must show its metadata title'
        )
        assert(
          bPrepared.includes(`chat-message-${fixture.originalMessageIds[0]}`),
          'Actual B preparation must contain its own unique message target'
        )
        const bComposerBefore = composerValueFromRaw(bPrepared)
        const backB = await backPoint()
        await m.tapOnPoint({ point: `${backB.x},${backB.y}` })
        await openPreparedRow(pending.conversationId, pointA)
        const prepared = flatten(await m.hierarchy())
        const preparedSend = prepared.find(
          node =>
            (node.text === 'Send' || node.label === 'Send') &&
            node.bounds != null
        )
        assert(
          preparedSend?.bounds != null,
          'Prepared native Send control required'
        )
        const preparedRaw = Buffer.from(await m.hierarchyRaw()).toString('utf8')
        assert.equal(
          composerValueFromRaw(preparedRaw),
          submitted,
          'Before arming the gate, navigation must preserve the exact submitted draft'
        )
        const sendRaw =
          /<[^>]*(?:name|resource-id|identifier|text|content-desc|label)="Send"[^>]*>/.exec(
            preparedRaw
          )?.[0]
        assert(
          sendRaw != null && !/\benabled="false"/.test(sendRaw),
          'Prepared pending submission must be enabled'
        )
        const sendPoint = center(preparedSend.bounds)
        const preparedComposer = prepared.find(
          node => node.id === 'chat-composer'
        )?.bounds
        assert(
          preparedComposer != null,
          'Actual prepared composer rectangle required'
        )
        const composerPoint = center(preparedComposer)
        results.pendingNavigationPreparation = {
          pointA,
          pointB,
          backA,
          backB,
          sendPoint,
          composerPoint,
          composerBounds: preparedComposer,
          listPane,
          expectedBTitle,
          bMessageId: fixture.originalMessageIds[0],
          bComposerBefore,
          fullyVisibleRows: true,
          at: Date.now()
        }
        const before = (await api.chatConversations()).find(
          row => row.id === pending.conversationId
        )!
        const gateId = `native-${platform}-pending-${outcome}-${Date.now()}`
        await faults.control([
          platform,
          `pending-${outcome}`,
          gateId,
          pendingDelay
        ])
        const milestones: Array<{ action: string; at: number }> = []
        results.pendingMilestones = milestones
        const outcomeMilestones = (results.pendingOutcomeMilestones ??
          {}) as Record<string, unknown>
        outcomeMilestones[outcome] = milestones
        results.pendingOutcomeMilestones = outcomeMilestones
        await m.tapOnPoint({ point: `${sendPoint.x},${sendPoint.y}` })
        milestones.push({ action: 'send returned', at: Date.now() })
        await until(
          'The normal encrypted post must consume the delayed gate',
          async () =>
            (await auditFor(gateId)).some(hit => hit.event == null)
              ? true
              : undefined
        )
        assert(
          await faults.held(gateId),
          'The request must still be pending before timed navigation'
        )
        for (const [action, point] of [
          ['back from A', backA],
          ['open B', pointB],
          ['back from B', backB],
          ['return A', pointA]
        ] as const) {
          await m.tapOnPoint({ point: `${point.x},${point.y}` })
          milestones.push({ action, at: Date.now() })
          await new Promise(resolve => setTimeout(resolve, 150))
          if (action === 'open B') {
            const bRaw = Buffer.from(await m.hierarchyRaw()).toString('utf8')
            assert(
              bRaw.includes(expectedBTitle),
              'Timed navigation must actually open B title'
            )
            assert(
              bRaw.includes(`chat-message-${fixture.originalMessageIds[0]}`),
              'Timed B must contain its unique room message'
            )
            assert.equal(
              composerValueFromRaw(bRaw),
              bComposerBefore,
              'B must retain its separate composer state'
            )
            assert.notEqual(
              composerValueFromRaw(bRaw),
              submitted,
              'B must not show the submitted A draft'
            )
            milestones.push({
              action: 'actual B title/message/composer verified',
              at: Date.now()
            })
            await photo(`pending-${outcome}-B-navigation`)
            milestones.push({
              action: 'B navigation screenshot saved',
              at: Date.now()
            })
          }
        }
        milestones.push({
          action: 'returned composer inspection starts',
          at: Date.now()
        })
        const returnedRaw = Buffer.from(await m.hierarchyRaw()).toString('utf8')
        milestones.push({
          action: 'returned composer inspection completes',
          at: Date.now()
        })
        const pendingSendRaw =
          /<[^>]*(?:name|resource-id|identifier|text|content-desc|label)="Send"[^>]*>/.exec(
            returnedRaw
          )?.[0]
        assert(
          pendingSendRaw != null && /\benabled="false"/.test(pendingSendRaw),
          'Returning pending composer must block another submission'
        )
        assert.equal(
          composerValueFromRaw(returnedRaw),
          submitted,
          'Returned pending pane must retain the submitted draft'
        )
        milestones.push({ action: 'returned value verified', at: Date.now() })
        await m.tapOnPoint({
          point: `${sendPoint.x},${sendPoint.y}`
        })
        await m.tapOnPoint({ point: `${composerPoint.x},${composerPoint.y}` })
        await clearNativeComposer(m, submitted)
        await m.inputText({ text: newer })
        const newerDraftAt = Date.now()
        milestones.push({ action: 'newer draft typed', at: newerDraftAt })
        assert.equal(
          await composerValue(m),
          newer,
          'The exact newer draft must be present while the old request is still pending'
        )
        const newerVerifiedAt = Date.now()
        milestones.push({
          action: 'exact newer draft verified',
          at: newerVerifiedAt
        })
        // Read right after the newer draft is verified: the original request
        // is still held, so both came before it completed.
        assert(
          await faults.held(gateId),
          'Remount and newer draft must occur before the original request completes'
        )
        await photo(`pending-${outcome}-remounted-newer-draft`)
        // Settles the held send by its rule: forwarded for success, failed for
        // failure.
        await faults.control(['clear'])
        const release = await until(
          'Delayed send release must be audited',
          async () =>
            (await auditFor(gateId)).find(hit => hit.event === 'delay-released')
        )
        await until(
          'Pending completion must release the submission guard',
          async () => {
            const raw = Buffer.from(await m.hierarchyRaw()).toString('utf8')
            const node =
              /<[^>]*(?:name|resource-id|identifier|text|content-desc|label)="Send"[^>]*>/.exec(
                raw
              )?.[0]
            return node != null && !/\benabled="false"/.test(node)
              ? true
              : undefined
          }
        )
        assert.equal(
          await composerValue(m),
          newer,
          'Old completion must preserve the newer draft'
        )
        await list()
        await scopedOpen(fixture.conversationId, fixture.targetText)
        await list()
        await scopedOpen(pending.conversationId, pending.replyBody)
        assert.equal(
          await composerValue(m),
          newer,
          'Later navigation must preserve the newer draft'
        )
        const posts = (
          await api.chatMessages(pending.conversationId, {
            after: before.lastSeq,
            limit: 100
          })
        ).filter(row => row.kind === 'post')
        assert.equal(
          posts.length,
          outcome === 'success' ? 1 : 0,
          'A pending remount must not submit a duplicate encrypted post'
        )
        if (outcome === 'success')
          assert.equal(posts[0].senderUserId, fixture.actor.userId)
        const audit = await auditFor(gateId)
        const consumption = audit.filter(hit => hit.event == null)
        assert.equal(consumption.length, 1)
        assert.equal(consumption[0].remaining, 0)
        results.pendingSendCases = [
          ...((results.pendingSendCases as object[] | undefined) ?? []),
          {
            outcome,
            delayMs: pendingDelay,
            gateId,
            consumedStackAt: consumption[0].stackAt,
            releasedStackAt: release.stackAt,
            newerDraftAt,
            newerVerifiedAt,
            heldAfterNewerDraft: true,
            newPosts: posts.length,
            duplicateBlockedOnRemount: true,
            newerDraftPreserved: true
          }
        ]
        writeFileSync(
          ctx.artifact(`${platform}-pending-progress.json`),
          JSON.stringify(
            {
              cases: results.pendingSendCases,
              milestones: results.pendingMilestones
            },
            null,
            2
          ) + '\n'
        )
        writeFileSync(
          ctx.artifact(`${platform}-pending-${outcome}-receipt.json`),
          JSON.stringify(
            {
              case: (results.pendingSendCases as object[]).at(-1),
              milestones,
              navigationPreparation: results.pendingNavigationPreparation
            },
            null,
            2
          ) + '\n'
        )
        pass(
          `native pending ${outcome} blocks a remount duplicate and preserves a newer draft`
        )
        await faults.control(['clear'])
        if (strings(flatten(await m.hierarchy())).includes('Cancel reply'))
          await tapStableControl(m, 'Cancel reply')
      }
      await m.tapOn({ id: 'chat-composer' })
      await clearNativeComposer(m, await composerValue(m))
      if (startingText !== '') await m.inputText({ text: startingText })
      pass(
        `selected native delayed ${outcomes.join('/')} outcomes block remount duplicates and preserve a newer draft`
      )
      return
    }
    if (mode === 'attachment-quote') {
      stage = 'current-native-attachment-quote-and-system-open'
      const deep = need(scene.deep, 'deep') as {
        conversationId: string
        attachmentReplyId: string
        attachmentReplyBody: string
        attachmentId: string
        fileName: string
        fileBytes: string
      }
      await scopedOpen(deep.conversationId, deep.attachmentReplyBody)
      await revealMessage(deep.conversationId, deep.attachmentReplyId)
      const existing = (await api.chatPins(deep.conversationId)).some(
        pin => pin.messageId === deep.attachmentReplyId
      )
      if (!existing) {
        await currentMessageMore(deep.attachmentReplyId)
        await tapStableControl(m, 'Pin')
        await until(
          'Current attachment reply preparation pin must persist',
          async () =>
            (await api.chatPins(deep.conversationId)).some(
              pin => pin.messageId === deep.attachmentReplyId
            )
              ? true
              : undefined
        )
      }
      const quoteFor = async (): Promise<string> => {
        const row = flatten(await m.hierarchy()).find(
          node => node.id === `chat-message-${deep.attachmentReplyId}`
        )
        const quote = strings(row == null ? [] : flatten(row)).find(isQuoteJump)
        assert(
          quote != null,
          'The identified current attachment reply must expose its own short-jump control'
        )
        return quote
      }
      await quoteFor()
      await tapRowQuote(m, `chat-message-${deep.attachmentReplyId}`)
      await m.assertVisible({
        id: `chat-message-${deep.attachmentId}`,
        timeout: 60000
      })
      await m.assertVisible({ text: `Save ${deep.fileName}`, timeout: 30000 })
      await photo('current-attachment-original-after-short-jump')
      const count = (await api.chatPins(deep.conversationId)).length
      await tapStableControl(m, `Pinned messages: ${count}`)
      await tapStableControl(m, deep.attachmentReplyBody)
      await m.assertVisible({
        id: `chat-message-${deep.attachmentReplyId}`,
        timeout: 30000
      })
      const currentQuote = await quoteFor()
      assert(
        currentQuote.includes(`File: ${deep.fileName}`),
        'Decoded current attachment quote must show its safe attachment label'
      )
      await photo('current-attachment-quote-label')
      await currentMessageMore(deep.attachmentReplyId)
      await tapStableControl(m, 'Unpin')
      await until(
        'Only the temporary current attachment reply pin must be removed',
        async () =>
          !(await api.chatPins(deep.conversationId)).some(
            pin => pin.messageId === deep.attachmentReplyId
          )
            ? true
            : undefined
      )
      await m.tapOn({ text: currentQuote })
      await m.assertVisible({ text: `Save ${deep.fileName}`, timeout: 30000 })
      await tapStableControl(m, `Save ${deep.fileName}`)
      const opened = await until(
        'Ordinary short file activation must open the native system viewer',
        async () => {
          const labels = strings(flatten(await m.hierarchy()))
          if (platform === 'android')
            return labels.some(
              label =>
                label.includes(deep.fileBytes.trim()) ||
                label === 'Open with' ||
                label === 'Chrome' ||
                label === 'HTML Viewer'
            )
              ? labels
              : undefined
          return labels.includes('Done') ||
            labels.includes('Copy') ||
            labels.includes('Share')
            ? labels
            : undefined
        },
        30000
      )
      await photo('current-attachment-system-open')
      results.currentAttachmentQuote = {
        normalCurrentReplyPinPreparation: true,
        existingTemporaryPin: existing,
        temporaryPinRemoved: true,
        exactCurrentQuoteLabel: currentQuote,
        attachmentJumpTarget: deep.attachmentId,
        systemViewerLabels: opened
      }
      pass(
        'current attachment quote uses its safe file label, short-jumps to its original and opens the native system viewer'
      )
      return
    }
    if (
      [
        'locked-setup',
        'locked-phase1',
        'locked-phase2',
        'locked-unpin',
        'locked-sync'
      ].includes(mode)
    ) {
      stage = mode
      const locked = need(scene.locked, 'locked')
      assert(
        typeof locked.conversationId === 'string' &&
          typeof locked.originalId === 'string',
        'Exact retained synthetic locked post required'
      )
      const originalId = `chat-message-${locked.originalId}`
      await scopedOpen(locked.conversationId, locked.originalBody)
      await reveal(m, { id: originalId })
      const row = flatten(await m.hierarchy()).find(
        node => node.id === originalId
      )
      assert(row != null, 'Exact old original must remain in history')
      assert(
        strings(flatten(row)).includes('Locked message'),
        'Old original must remain locked'
      )
      assert(
        !strings(flatten(row)).some(label =>
          label.includes(locked.originalBody)
        ),
        'Old plaintext must not appear in locked row'
      )
      if (mode === 'locked-setup') {
        const envelope = (await api.chatMessages(locked.conversationId)).find(
          message => message.id === locked.originalId
        )
        assert(
          envelope != null && envelope.clearedAt == null,
          'Only an accessible retained undeleted locked post may be personally pinned'
        )
        await api.pinChatMessage(locked.conversationId, locked.originalId, true)
        results.lockedPinSetup = {
          conversationId: locked.conversationId,
          messageId: locked.originalId,
          normalAuthenticatedPersonalPinApi: true,
          ciphertextRolesKeysUnchanged: true
        }
      }
      if (mode === 'locked-sync') {
        // The same person unpins it elsewhere while this phone shows it: the
        // legacy run's other client was its locked-unpin phone.
        await api.pinChatMessage(
          locked.conversationId,
          locked.originalId,
          false
        )
      }
      const pins = await api.chatPins(locked.conversationId)
      const hasOriginalPin = pins.some(
        pin => pin.messageId === locked.originalId
      )
      if (mode === 'locked-sync') {
        assert(
          !hasOriginalPin,
          'Other device must observe removal of the same-user old pin'
        )
        const unbadged = await until(
          'Other device must remove the locked pin badge',
          async () => {
            const current = flatten(await m.hierarchy()).find(
              node => node.id === originalId
            )
            return current != null &&
              !strings(flatten(current)).includes('Pinned')
              ? current
              : undefined
          }
        )
        assert(
          !strings(flatten(unbadged)).includes('Pinned'),
          'Other device must remove the locked pin badge'
        )
        await photo('locked-pin-live-removal')
        pass('same-user locked pin removal appears on the other native client')
        return
      }
      assert(
        hasOriginalPin,
        'Keep the old personal pin through both locked phases'
      )
      if (mode === 'locked-phase1') {
        const capabilities = await api.chatEpochs(locked.conversationId, 0)
        const freshEnabled =
          capabilities.historyRecoveryVersion === 1 &&
          capabilities.freshEpochsEnabled === true
        if (freshEnabled) {
          await m.assertVisible({ id: 'chat-composer', timeout: 30000 })
          const previousDraft = await composerValue(m)
          assert.equal(
            previousDraft,
            '',
            'Locked fixture must start with an empty draft'
          )
          await m.tapOn({ id: 'chat-composer' })
          const draft = 'Draft while older messages remain locked'
          await m.inputText({ text: draft })
          assert.equal(await composerValue(m), draft)
          await clearNativeComposer(m, draft)
          await m.hideKeyboard()
          assert.equal(
            (await api.chatEpochs(locked.conversationId, 0)).epochs.length,
            capabilities.epochs.length,
            'Typing alone must not publish an epoch'
          )
        } else {
          await m.assertVisible({
            text: 'Waiting for history to unlock…',
            timeout: 30000
          })
        }
        const raw = Buffer.from(await m.hierarchyRaw()).toString('utf8')
        assert(
          !raw.includes(locked.originalBody),
          'Typing must not expose the locked original'
        )
        writeFileSync(ctx.artifact(`${platform}-locked-composer-raw.xml`), raw)
        await photo('locked-history-and-composer')
        results.lockedFreshEnabled = freshEnabled
        pass(
          freshEnabled
            ? 'native old history remains locked while the composer accepts a draft after reset and link'
            : 'native composer remains blocked under the legacy or disabled fresh-start policy'
        )
      } else if (mode === 'locked-phase2') {
        const currentReply = need(scene.lockedReply, 'lockedReply')
        const replyRowId = `chat-message-${currentReply.replyId}`
        await m.scrollUntilVisible({
          element: { id: replyRowId },
          direction: 'DOWN',
          timeout: 30000
        })
        const replyRow = flatten(await m.hierarchy()).find(
          node => node.id === replyRowId
        )
        assert(replyRow != null, 'Exact new-epoch reply must be readable')
        const replyLabels = strings(flatten(replyRow))
        assert(
          replyLabels.includes(currentReply.replyBody),
          'Current outer reply must decrypt'
        )
        assert(
          replyLabels.some(
            label =>
              label.startsWith('Jump to message from ') &&
              label.includes('Locked message')
          ),
          'Decoded current reply must quote a locked-original placeholder'
        )
        assert(
          !replyLabels.some(label => label.includes(locked.originalBody)),
          'Quote must not reuse the old plaintext snapshot'
        )
        await photo('readable-reply-locked-original-quote')
        await m.scrollUntilVisible({
          element: { id: originalId },
          direction: 'UP',
          timeout: 30000
        })
        pass(
          'new-epoch native reply decrypts while its old original quote suppresses inaccessible plaintext'
        )
      }
      await tapVisibleControl(m, `Pinned messages: ${pins.length}`)
      await m.assertVisible({ text: 'Pinned messages', timeout: 10000 })
      const listLabels = strings(flatten(await m.hierarchy()))
      assert(
        listLabels.includes('Locked message'),
        'Old personal pin list must show its safe locked placeholder'
      )
      assert(
        !listLabels.includes(locked.originalBody),
        'Pin list must suppress old plaintext'
      )
      await photo('locked-pinned-list')
      await m.tapOnPoint({ point: '5%,15%' })
      await physicalMessageHold(m, originalId, 'Locked message', 550)
      await m.assertVisible({ text: 'Unpin', timeout: 10000 })
      const menuLabels = strings(flatten(await m.hierarchy()))
      for (const action of [
        'Reply',
        'Copy',
        'Delete',
        'Edit',
        'More reactions',
        'React 👍'
      ])
        assert(
          !menuLabels.includes(action),
          'Locked original must offer only its existing personal Unpin action'
        )
      await photo('locked-unpin-only-menu')
      if (mode === 'locked-unpin') {
        await tapVisibleControl(m, 'Unpin')
        await until(
          'Normal Unpin must remove only the old personal pin',
          async () =>
            !(await api.chatPins(locked.conversationId)).some(
              pin => pin.messageId === locked.originalId
            )
              ? true
              : undefined
        )
        pass('normal locked-message Unpin removes the old personal pin')
      } else {
        await m.tapOnPoint({ point: '5%,15%' })
        assert(
          (await api.chatPins(locked.conversationId)).some(
            pin => pin.messageId === locked.originalId
          ),
          'Availability proof must preserve the old personal pin'
        )
        pass(
          'actual native locked original and pin list expose only Unpin without removing it'
        )
      }
      return
    }
    if (mode === 'jump-record') {
      stage = 'current-native-older-original-jump-recording'
      const deep = need(scene.deep, 'deep') as {
        conversationId: string
        originalId: string
        replyId: string
        replyBody: string
        navigationPreview?: string
      }
      await scopedOpen(
        deep.conversationId,
        deep.navigationPreview ?? deep.replyBody
      )
      await m.scrollUntilVisible({
        element: { id: `chat-message-${deep.replyId}` },
        direction: 'UP',
        timeout: 30000
      })
      await m.assertVisible({
        id: `chat-message-${deep.replyId}`,
        timeout: 10000
      })
      await settleAndroidReplyContent(
        m,
        `chat-message-${deep.replyId}`,
        deep.replyBody
      )
      const nodes = flatten(await m.hierarchy())
      const row = nodes.find(node => node.id === `chat-message-${deep.replyId}`)
      assert(
        row != null &&
          !nodes.some(node => node.id === `chat-message-${deep.originalId}`),
        'Actual cold >100 original absence required'
      )
      const quote = strings(flatten(row)).find(isQuoteJump)
      assert(quote != null)
      // scrollUntilVisible's last swipe can leave the list coasting, and a
      // jump started while the reader's own scroll still runs is (rightly)
      // given up; the quote is tapped once the row has come to rest.
      let resting: Bounds | undefined
      await until(
        'The reply row must come to rest before its quote is tapped',
        async () => {
          await new Promise(resolve => setTimeout(resolve, 250))
          const now = flatten(await m.hierarchy()).find(
            node => node.id === `chat-message-${deep.replyId}`
          )?.bounds
          const still =
            now != null &&
            resting != null &&
            Math.abs(now.y - resting.y) < 1 &&
            Math.abs(now.height - resting.height) < 1
          resting = now
          return still ? true : undefined
        },
        15000
      )
      await startRecording(`${platform}-current-jump`)
      await photo('current-jump-before')
      await tapRowQuote(m, `chat-message-${deep.replyId}`)
      await m.assertVisible({
        id: `chat-message-${deep.originalId}`,
        timeout: 60000
      })
      const current = flatten(await m.hierarchy())
      const original = current.find(
        node => node.id === `chat-message-${deep.originalId}`
      )?.bounds
      const composer = current.find(node => node.id === 'chat-composer')?.bounds
      assert(
        original != null &&
          composer != null &&
          original.y >= 0 &&
          original.y < composer.y,
        'Current measured native original must be inside viewport'
      )
      await photo('current-jump-after')
      await new Promise(resolve => setTimeout(resolve, 2000))
      await stopRecording()
      results.currentJump = {
        originalAbsentInitially: true,
        insideViewport: true,
        bounds: original
      }
      pass(
        'current native measured >100 older-original quote jump recorded on the fixed binary'
      )
      return
    }
    if (mode === 'captures') {
      await photo('list-after')
      await open()
      await photo('conversation-after')
      await list()
      await menu()
      await photo('conversation-menu-after')
      await m.tapOnPoint({ point: '5%,15%' })
      pass(
        'final native list/conversation/menu frames captured with preserved original fixture'
      )
      return
    }
    if (mode === 'fault-cancel') {
      stage = 'S7-native-paging-user-scroll-cancellation'
      const deep = need(scene.deep, 'deep') as {
        conversationId: string
        originalId: string
        replyId: string
        replyBody: string
        navigationPreview?: string
      }
      await scopedOpen(
        deep.conversationId,
        deep.navigationPreview ?? deep.replyBody
      )
      await m.scrollUntilVisible({
        element: { id: `chat-message-${deep.replyId}` },
        direction: 'UP',
        timeout: 30000
      })
      await m.assertVisible({
        id: `chat-message-${deep.replyId}`,
        timeout: 10000
      })
      await settleAndroidReplyContent(
        m,
        `chat-message-${deep.replyId}`,
        deep.replyBody
      )
      const initial = flatten(await m.hierarchy())
      assert(
        !initial.some(node => node.id === `chat-message-${deep.originalId}`),
        'Cold old original must start outside loaded history'
      )
      const reply = initial.find(
        node => node.id === `chat-message-${deep.replyId}`
      )
      assert(reply?.bounds != null, 'Visible current reply required')
      const quote = strings(flatten(reply)).find(isQuoteJump)
      assert(quote != null)
      const gateId = `native-${platform}-cancel-${Date.now()}`
      // Held through the drag and the anchor read, and released before the
      // app gives the page up as offline: a longer hold ends with the app
      // closing the request, never with the page's release.
      const cancelDelay = REQUEST_DEADLINE_MS - 2000
      await faults.control([platform, 'delay', gateId, String(cancelDelay)])
      await tapRowQuote(m, `chat-message-${deep.replyId}`)
      const centerX = Math.round(reply.bounds.x + reply.bounds.width * 0.6)
      const centerY = Math.round(reply.bounds.y + reply.bounds.height * 0.5)
      await m.dragAndDrop({
        from: { point: `${centerX},${centerY}` },
        to: { point: `${centerX},${centerY + 120}` },
        holdDuration: 10,
        duration: 300
      })
      const dragDoneAt = Date.now()
      const afterScroll = flatten(await m.hierarchy())
      const composer = afterScroll.find(
        node => node.id === 'chat-composer'
      )?.bounds
      assert(composer != null, 'Same native composer state required')
      const anchor = afterScroll.find(
        node =>
          node.id?.startsWith('chat-message-msg_') === true &&
          node.bounds != null &&
          node.bounds.y > composer.y * 0.4 &&
          node.bounds.y + node.bounds.height < composer.y
      )
      assert(
        anchor?.bounds != null,
        'Actual visible user-scrolled anchor required'
      )
      const anchorAt = Date.now()
      // Read after the gesture and the anchor: no settlement for the gate yet
      // means the old page was still pending through both, even when it was
      // claimed after the gesture.
      assert(
        !(await faults.audit()).some(
          row => row.gateId === gateId && row.event != null
        ),
        'Cancellation gesture and visible anchor must occur while the old page is still pending'
      )
      results.pagingCancelRequest = {
        gateId,
        dragDoneAt,
        anchorAt,
        delayMs: cancelDelay,
        anchorId: anchor.id,
        before: anchor.bounds
      }
      const untilResponse = Date.now() + cancelDelay + 1000
      while (Date.now() < untilResponse)
        await new Promise(resolve => setTimeout(resolve, 250))
      const after = flatten(await m.hierarchy())
      const retained = after.find(node => node.id === anchor.id)?.bounds
      assert(retained != null, 'Delayed page must retain user-selected anchor')
      const audit = (await faults.audit()).filter(hit => hit.gateId === gateId)
      const consume = audit.filter(hit => hit.mode != null && hit.event == null)
      const release = audit.find(hit => hit.event === 'delay-released')
      assert.equal(consume.length, 1)
      assert.equal(consume[0].remaining, 0)
      assert(
        release != null,
        'Actual private delayed-page release must be audited'
      )
      results.pagingCancelObservation = {
        gateId,
        dragDoneAt,
        anchorAt,
        afterAt: Date.now(),
        anchorId: anchor.id,
        before: anchor.bounds,
        after: retained,
        delta: retained.y - anchor.bounds.y,
        requestStackAt: consume[0].stackAt,
        releasedStackAt: release.stackAt,
        unsettledAfterAnchor: true
      }
      assert(
        Math.abs(retained.y - anchor.bounds.y) <
          Math.max(24, anchor.bounds.height * 0.25),
        'Late original page must not overwrite user scrolling'
      )
      const old = after.find(
        node => node.id === `chat-message-${deep.originalId}`
      )?.bounds
      assert(
        old == null || old.y + old.height < 0 || old.y >= composer.y,
        'Canceled jump must not display the old original in place of user position'
      )
      const hits = (await faults.audit()).filter(
        hit => hit.gateId === gateId && hit.event == null
      )
      assert.equal(hits.length, 1)
      assert.equal(hits[0].remaining, 0)
      results.pagingCancel = {
        gateId,
        hits: 1,
        remaining: 0,
        anchorId: anchor.id,
        before: anchor.bounds,
        after: retained,
        originalDidNotJump: true
      }
      await photo('paging-user-scroll-cancel')
      pass(
        'native user scrolling cancels delayed old-original jump and preserves the visible anchor'
      )
      return
    }
    if (mode === 'fault-send') {
      stage = 'S4-S7-native-files-reply-retention-failed-send-retry'
      const deep = need(scene.deep, 'deep') as {
        conversationId: string
        replyId: string
        replyBody: string
        navigationPreview?: string
      }
      assert(fixture.photoPath != null, 'Owned small photo required')
      const freshPhoto = ctx.artifact(
        `${platform}-retention-photo-${Date.now()}.png`
      )
      copyFileSync(fixture.photoPath, freshPhoto)
      utimesSync(freshPhoto, new Date(), new Date())
      await m.addMedia({ files: [freshPhoto] })
      await scopedOpen(
        deep.conversationId,
        deep.navigationPreview ?? deep.replyBody
      )
      await reveal(m, { id: `chat-message-${deep.replyId}` })
      await settleAndroidReplyContent(
        m,
        `chat-message-${deep.replyId}`,
        deep.replyBody
      )
      await m.assertVisible({
        id: `chat-message-${deep.replyId}`,
        timeout: 60000
      })
      await physicalMessageHold(
        m,
        `chat-message-${deep.replyId}`,
        deep.replyBody,
        550
      )
      await m.assertVisible({ text: 'Reply', timeout: 10000 })
      await tapVisibleControl(m, 'Reply')
      await m.assertVisible({ text: 'Cancel reply', timeout: 10000 })
      const draft = `${fixture.draft}\nRetry ${platform} ${Date.now()}`
      await m.tapOn({ id: 'chat-composer' })
      await m.inputText({ text: draft })
      await m.tapOn({ text: 'Attach' })
      await m.tapOn({ text: 'Photos' })
      await tapImportedPhoto(m, platform)
      const fileLabel = await until(
        'Prepared file must remain in native draft',
        async () =>
          strings(flatten(await m.hierarchy())).find(
            label => label.startsWith('Remove ') && !label.includes('reaction')
          ),
        30000
      )
      await list()
      await scopedOpen(fixture.conversationId, fixture.targetText)
      await list()
      await scopedOpen(
        deep.conversationId,
        deep.navigationPreview ?? deep.replyBody
      )
      await m.assertVisible({ text: 'Cancel reply', timeout: 15000 })
      await m.assertVisible({ text: fileLabel, timeout: 15000 })
      assert.equal(
        await composerValue(m),
        draft,
        'Back/switch/reopen must retain multiline text, reply and prepared file'
      )
      await photo('draft-reply-file-retained')
      pass(
        'native Back/switch/reopen preserves multiline text, reply context and prepared file'
      )
      if (options.untilFault === true) return
      const before = (await api.chatConversations()).find(
        row => row.id === deep.conversationId
      )!
      const gateId = `native-${platform}-send-${Date.now()}`
      await faults.control([platform, 'send', gateId])
      await tapVisibleControl(m, 'Send')
      await m.assertVisible({
        text: 'That did not send. Try again.',
        timeout: 30000
      })
      assert.equal(
        await composerValue(m),
        draft,
        'Rejected native send must retain the draft'
      )
      await m.assertVisible({ text: 'Cancel reply' })
      await m.assertVisible({ text: fileLabel })
      assert.equal(
        (await api.chatConversations()).find(
          row => row.id === deep.conversationId
        )?.lastSeq,
        before.lastSeq,
        'Rejected post must not enter encrypted history'
      )
      const hits = (await faults.audit()).filter(hit => hit.gateId === gateId)
      assert.equal(hits.length, 1)
      assert.equal(hits[0].remaining, 0)
      await photo('failed-send-retains-draft-reply-file')
      pass(
        'native controlled failed send retains the exact text, reply and file'
      )
      await faults.control(['clear'])
      await tapVisibleControl(m, 'Send')
      const after = await until(
        'Retry must produce exactly one acknowledged encrypted post',
        async () => {
          const row = (await api.chatConversations()).find(
            row => row.id === deep.conversationId
          )
          return row?.lastSeq === before.lastSeq + 1 ? row : undefined
        },
        60000
      )
      await m.scrollUntilVisible({
        element: { id: `chat-message-${after.lastPostId}` },
        direction: 'DOWN',
        timeout: 30000
      })
      await m.assertVisible({ text: draft, timeout: 15000 })
      const message = (
        await api.chatMessages(deep.conversationId, {
          after: before.lastSeq,
          limit: 100
        })
      ).find(row => row.id === after.lastPostId)
      assert(
        message?.kind === 'post' &&
          message.senderUserId === fixture.actor.userId,
        'Successful retry must be one own post'
      )
      await until(
        'Successful native retry clears reply and file context',
        async () => {
          const labels = strings(flatten(await m.hierarchy()))
          return !labels.includes('Cancel reply') && !labels.includes(fileLabel)
            ? true
            : undefined
        }
      )
      assert.equal(
        await composerValue(m),
        '',
        'Successful retry clears submitted multiline draft'
      )
      assert(
        !JSON.stringify(await api.chatMessages(deep.conversationId)).includes(
          draft
        ),
        'Retry plaintext must remain absent from server envelopes'
      )
      need(scene.deep, 'deep').navigationPreview = draft.split('\n')[0]
      results.nativeSendFailure = {
        gateId,
        retainedTextReplyFile: true,
        hits: 1,
        remaining: 0,
        retryPostId: after.lastPostId,
        lastSeqDelta: 1
      }
      pass(
        'native Back/switch/reopen preserves text/reply/file; failed send retains all; one encrypted retry clears all'
      )
      return
    }
    if (['fault-page', 'fault-empty'].includes(mode)) {
      // Hc's chat engine still runs, and a catch-up or an unsynced open of
      // its own reads with `before`, the `history-page` class these rules
      // fault. Nothing posts or alerts while a rule is live here, so it sends
      // none; a body that posts then must call `world.away('Hc')` first.
      const exhausted = mode === 'fault-empty'
      stage = exhausted
        ? 'S7-native-paging-exhaustion'
        : 'S7-native-paging-failure-and-retry'
      const deep = need(scene.deep, 'deep') as {
        conversationId: string
        originalId: string
        replyId: string
        replyBody: string
        navigationPreview?: string
      }
      await scopedOpen(
        deep.conversationId,
        deep.navigationPreview ?? deep.replyBody
      )
      await m.assertVisible({
        id: `chat-message-${deep.replyId}`,
        timeout: 60000
      })
      const nodes = flatten(await m.hierarchy())
      assert(
        !nodes.some(node => node.id === `chat-message-${deep.originalId}`),
        'Cold native original must not be loaded before paging fault'
      )
      const row = nodes.find(node => node.id === `chat-message-${deep.replyId}`)
      assert(row != null, 'Current reply must remain available')
      const anchorBefore = row.bounds
      const composerBefore = await composerValue(m)
      const quote = strings(flatten(row)).find(isQuoteJump)
      assert(quote != null, 'Reply must expose a normal quote action')
      const errorsBefore = nodes.filter(
        node =>
          node.text === 'Message unavailable' ||
          node.label === 'Message unavailable'
      ).length
      const gateId = `native-${platform}-page-${Date.now()}`
      await faults.control([platform, exhausted ? 'empty' : 'page', gateId])
      await tapRowQuote(m, `chat-message-${deep.replyId}`)
      await until(
        'Actual native rejected page must display a new unavailable error',
        async () => {
          const next = flatten(await m.hierarchy())
          return next.filter(
            node =>
              node.text === 'Message unavailable' ||
              node.label === 'Message unavailable'
          ).length > errorsBefore
            ? true
            : undefined
        },
        30000
      )
      const hits = (await faults.audit()).filter(hit => hit.gateId === gateId)
      const retainedAnchor = flatten(await m.hierarchy()).find(
        node => node.id === `chat-message-${deep.replyId}`
      )?.bounds
      assert(
        anchorBefore != null && retainedAnchor != null,
        'Failed page must retain its visible current reply anchor'
      )
      assert.equal(
        await composerValue(m),
        composerBefore,
        'Paging failure must not change native composer state'
      )
      results.pagingPosition = {
        before: anchorBefore,
        after: retainedAnchor,
        verticalDelta: retainedAnchor.y - anchorBefore.y,
        sameComposer: true
      }
      assert.equal(
        hits.length,
        1,
        'Exactly one controlled native page request must be rejected'
      )
      assert.equal(
        hits[0].remaining,
        0,
        'Native page gate must be consumed once'
      )
      await photo('paging-failure-unavailable')
      await faults.control(['clear'])
      const retryRow = flatten(await m.hierarchy()).find(
        node => node.id === `chat-message-${deep.replyId}`
      )
      if (exhausted) {
        assert(
          !flatten(await m.hierarchy()).some(
            node => node.id === `chat-message-${deep.originalId}`
          ),
          'Exhausted native history must not pretend the original was found'
        )
        results.pagingExhaustion = {
          gateId,
          hits: 1,
          remaining: 0,
          unavailableFeedback: true,
          originalAbsent: true
        }
        pass(
          'native controlled empty history page leaves clear unavailable feedback without a false original jump'
        )
        return
      }
      assert(retryRow != null, 'Failed page must retain the current reply')
      const retryQuote = strings(flatten(retryRow)).find(isQuoteJump)
      assert(
        retryQuote != null,
        'Failed quote remains available for normal retry'
      )
      await tapRowQuote(m, `chat-message-${deep.replyId}`)
      await m.assertVisible({
        id: `chat-message-${deep.originalId}`,
        timeout: 60000
      })
      const originalBounds = flatten(await m.hierarchy()).find(
        node => node.id === `chat-message-${deep.originalId}`
      )?.bounds
      const composerBounds = flatten(await m.hierarchy()).find(
        node => node.id === 'chat-composer'
      )?.bounds
      assert(
        originalBounds != null &&
          composerBounds != null &&
          originalBounds.y >= 0 &&
          originalBounds.y < composerBounds.y,
        'Retried original must be inside the actual native message viewport'
      )
      results.retryOriginalBounds = originalBounds
      await photo('paging-failure-normal-retry')
      results.pagingFailure = {
        gateId,
        hits: hits.length,
        remaining: 0,
        errorVisible: true,
        normalRetry: true
      }
      pass(
        'native controlled paging503 shows unavailable feedback and normal quote retry reaches its original'
      )
      return
    }
    if (mode === 'media-bounds') {
      stage = 'S8-native-image-and-file-containment'
      const inputs = need(scene.mediaBounds, 'mediaBounds')
      assert(inputs.entries.length > 0, 'Readable owned media inputs required')
      const measured: Array<Record<string, unknown>> = []
      for (const entry of inputs.entries) {
        const image = entry.contentType.startsWith('image/')
        assert(
          !entry.contentType.startsWith('video/'),
          'Video containment requires its actual playback case'
        )
        assert(
          entry.fileName != null || (image && entry.fileNamePrefix != null),
          'Exact file name or saved image name prefix required'
        )
        const label = image ? entry.fileName : `Save ${entry.fileName}`
        const rowId = `chat-message-${entry.messageId}`
        await scopedOpen(
          inputs.conversationId,
          entry.fileName ?? entry.fileNamePrefix!
        )
        if (!image && inputs.pagingReply != null) {
          const reply = inputs.pagingReply
          const replyId = `chat-message-${reply.messageId}`
          await reveal(m, { text: reply.body })
          await settleAndroidReplyContent(m, replyId, reply.body)
          const identified = flatten(await m.hierarchy()).find(
            node => node.id === replyId
          )
          const quote =
            identified == null
              ? undefined
              : flatten(identified).find(
                  node =>
                    (isQuoteJump(node.text) || isQuoteJump(node.label)) &&
                    node.bounds != null
                )?.bounds
          assert(
            quote != null,
            'Identified current quote rectangle required for older file preparation'
          )
          await m.tapOnPoint({
            point: `${Math.round(quote.x + quote.width / 2)},${Math.round(quote.y + quote.height / 2)}`
          })
          await m.assertVisible({
            id: `chat-message-${reply.originalId}`,
            timeout: 60000
          })
          results.mediaHistoryPreparation = {
            normalShortQuote: true,
            replyId: reply.messageId,
            originalId: reply.originalId
          }
        }
        try {
          await reveal(m, { id: rowId })
        } catch {
          await reveal(m, { text: 'Load earlier messages' }, 'UP')
          await tapStableControl(m, 'Load earlier messages')
          await reveal(m, { id: rowId }, 'UP')
        }
        if (label != null) await reveal(m, { text: label })
        const actual = await until(
          'Exact rendered native media must be fully visible',
          async () => {
            const nodes = flatten(await m.hierarchy())
            const row = nodes.find(node => node.id === rowId)
            const children = row == null ? [] : flatten(row)
            const media = children.find(
              node =>
                ((label != null &&
                  (node.text === label || node.label === label)) ||
                  (entry.fileNamePrefix != null &&
                    (node.text?.startsWith(entry.fileNamePrefix) === true ||
                      node.label?.startsWith(entry.fileNamePrefix) ===
                        true))) &&
                node.bounds != null &&
                (!image ||
                  (node.type?.toLowerCase().includes('image') === true &&
                    node.bounds.width > 20 &&
                    node.bounds.height > 20))
            )
            const bubble = nodes.find(
              node => node.id === `chat-bubble-${entry.messageId}`
            )?.bounds
            const pane = nodes.find(
              node =>
                node.type?.includes('ScrollView') === true &&
                node.bounds != null &&
                flatten(node).some(child => child.id === rowId)
            )?.bounds
            if (media?.bounds == null || bubble == null || pane == null)
              return undefined
            if (
              media.bounds.y < pane.y + 4 ||
              media.bounds.y + media.bounds.height > pane.y + pane.height - 4
            ) {
              const downward = media.bounds.y < pane.y + 4
              const x = Math.round(pane.x + pane.width * 0.5)
              await m.dragAndDrop({
                from: {
                  point: `${x},${Math.round(pane.y + pane.height * (downward ? 0.35 : 0.65))}`
                },
                to: {
                  point: `${x},${Math.round(pane.y + pane.height * (downward ? 0.55 : 0.45))}`
                },
                holdDuration: 10,
                duration: 400
              })
              return undefined
            }
            return {
              media: media.bounds,
              type: media.type,
              actualFileName: media.label ?? media.text,
              bubble,
              pane
            }
          },
          30000
        )
        for (const [name, container] of [
          ['bubble', actual.bubble],
          ['pane', actual.pane]
        ] as const)
          assert(
            actual.media.x >= container.x - 2 &&
              actual.media.y >= container.y - 2 &&
              actual.media.x + actual.media.width <=
                container.x + container.width + 2 &&
              actual.media.y + actual.media.height <=
                container.y + container.height + 2,
            `Rendered native attachment must remain inside its own ${name}`
          )
        measured.push({ ...entry, ...actual, tolerance: 2 })
        results.mediaContainment = measured
        await photo(image ? 'image-bounds-after' : 'file-bounds-after')
      }
      results.mediaContainment = measured
      pass(
        'actual supplied readable attachment rectangles remain inside their message bubble and pane'
      )
      return
    }
    if (mode === 'video-record') {
      stage = 'S6-S8-native-video-thumbnail-hold-and-play'
      const video = need(scene.video, 'video')
      assert(
        video.normalAttachAndSend &&
          video.encryptedPost &&
          video.contentType.startsWith('video/'),
        'Normal owned encrypted video fixture required'
      )
      await scopedOpen(video.conversationId, video.videoCaption)
      const rowId = `chat-message-${video.videoMessageId}`
      const openLabel = `Open ${video.fileName}`
      // The native player is the media rectangle, which carries the file's
      // name. The bubble's file-name caption carries it too, a line of text
      // that a Galaxy draws over 60 px tall, so the player is told by covering
      // the thumbnail it plays in.
      const isPlayer =
        (media: Bounds) =>
        (node: Hierarchy): boolean =>
          (node.text === video.fileName || node.label === video.fileName) &&
          node.bounds != null &&
          node.bounds.width >= media.width * 0.8 &&
          node.bounds.height >= media.height * 0.8
      await revealMessage(video.conversationId, video.videoMessageId)
      await startRecording(`${platform}-video-attachment`)
      const recordingStartConfirmedAt = Date.now()
      const holdTarget = await prepareVideoThumbnail('hold')
      await photo('video-immediate-pre-hold')
      results.videoPreHoldTarget = {
        row: holdTarget.row,
        bubble: holdTarget.bubble,
        thumbnail: holdTarget.thumbnail,
        pane: holdTarget.pane,
        point: holdTarget.point,
        capturedAt: Date.now(),
        fullVisibleThumbnail: true
      }
      if (platform === 'android')
        await m.swipe({
          startX: holdTarget.point.x,
          startY: holdTarget.point.y,
          endX: holdTarget.point.x,
          endY: holdTarget.point.y,
          duration: 550
        })
      else
        await m.dragAndDrop({
          from: { point: `${holdTarget.point.x},${holdTarget.point.y}` },
          to: { point: `${holdTarget.point.x},${holdTarget.point.y}` },
          holdDuration: 550,
          duration: 10
        })
      const videoHoldMenu = await until(
        'The exact video message Reply action must open after a stationary hold',
        async () => {
          const tree = await m.hierarchy()
          return flatten(tree).some(
            node =>
              (node.text === 'Reply' || node.label === 'Reply') &&
              node.bounds != null
          )
            ? tree
            : undefined
        },
        10000
      )
      writeFileSync(
        ctx.artifact(`${platform}-video-hold-menu-hierarchy.json`),
        JSON.stringify(videoHoldMenu, null, 2)
      )
      assert(
        !flatten(videoHoldMenu).some(isPlayer(holdTarget.thumbnail)),
        'Holding the video thumbnail must not start its native player'
      )
      await photo('video-thumbnail-hold-menu')
      await new Promise(resolve => setTimeout(resolve, 1500))
      await m.tapOnPoint({ point: '5%,15%' })
      await m.assertVisible({ text: openLabel, timeout: 10000 })
      pass(
        'physical video thumbnail hold opens message actions without starting its player'
      )
      await photo('video-after-menu-dismissal')
      async function prepareVideoThumbnail(phase: 'hold' | 'short'): Promise<{
        hierarchy: Hierarchy
        thumbnail: Bounds
        row: Bounds
        bubble: Bounds
        pane: Bounds
        point: { x: number; y: number }
      }> {
        let previousThumbnail: Bounds | undefined
        return await until(
          'Exact video thumbnail must settle fully inside its own message pane',
          async () => {
            const hierarchy = await m.hierarchy()
            const nodes = flatten(hierarchy)
            const row = nodes.find(node => node.id === rowId)
            const bubble = nodes.find(
              node => node.id === `chat-bubble-${video.videoMessageId}`
            )?.bounds
            const pane = nodes.find(
              node =>
                node.type?.includes('ScrollView') === true &&
                node.bounds != null &&
                flatten(node).some(child => child.id === rowId)
            )?.bounds
            const thumbnail = (row == null ? [] : flatten(row)).find(
              node =>
                (node.text === openLabel || node.label === openLabel) &&
                node.bounds != null &&
                node.bounds.width > 60 &&
                node.bounds.height > 60
            )?.bounds
            results[
              phase === 'hold' ? 'videoPreHoldAttempt' : 'videoPreShortAttempt'
            ] = {
              row: row?.bounds,
              bubble,
              thumbnail,
              pane,
              observedAt: Date.now()
            }
            writeFileSync(
              ctx.artifact(
                `${platform}-video-${phase === 'hold' ? 'pre-hold' : 'after-menu-dismissal'}-hierarchy.json`
              ),
              JSON.stringify(hierarchy, null, 2)
            )
            if (
              row?.bounds == null ||
              bubble == null ||
              pane == null ||
              thumbnail == null
            ) {
              if (row?.bounds != null && pane != null && thumbnail == null) {
                const down = row.bounds.y <= pane.y + 8
                const x = Math.round(pane.x + pane.width * 0.5)
                await m.dragAndDrop({
                  from: {
                    point: `${x},${Math.round(pane.y + pane.height * (down ? 0.35 : 0.65))}`
                  },
                  to: {
                    point: `${x},${Math.round(pane.y + pane.height * (down ? 0.55 : 0.45))}`
                  },
                  holdDuration: 10,
                  duration: 400
                })
              }
              previousThumbnail = undefined
              return undefined
            }
            if (
              thumbnail.y < pane.y + 6 ||
              thumbnail.y + thumbnail.height > pane.y + pane.height - 6
            ) {
              const down = thumbnail.y < pane.y + 6
              const x = Math.round(pane.x + pane.width * 0.5)
              await m.dragAndDrop({
                from: {
                  point: `${x},${Math.round(pane.y + pane.height * (down ? 0.35 : 0.65))}`
                },
                to: {
                  point: `${x},${Math.round(pane.y + pane.height * (down ? 0.55 : 0.45))}`
                },
                holdDuration: 10,
                duration: 400
              })
              previousThumbnail = undefined
              return undefined
            }
            assert(
              thumbnail.x >= pane.x - 2 &&
                thumbnail.x + thumbnail.width <= pane.x + pane.width + 2,
              'Gesture thumbnail must be fully inside the horizontal message viewport'
            )
            const left =
              Math.max(thumbnail.x, row.bounds.x, bubble.x, pane.x) + 6
            const right =
              Math.min(
                thumbnail.x + thumbnail.width,
                row.bounds.x + row.bounds.width,
                bubble.x + bubble.width,
                pane.x + pane.width
              ) - 6
            const upper =
              Math.max(thumbnail.y, row.bounds.y, bubble.y, pane.y) + 6
            const lower =
              Math.min(
                thumbnail.y + thumbnail.height,
                row.bounds.y + row.bounds.height,
                bubble.y + bubble.height,
                pane.y + pane.height
              ) - 6
            assert(
              right > left && lower > upper,
              'Video gesture requires a hittable rectangle shared by exact row, bubble, thumbnail and pane'
            )
            const stable =
              previousThumbnail != null &&
              (['x', 'y', 'width', 'height'] as const).every(
                dimension =>
                  Math.abs(
                    previousThumbnail![dimension] - thumbnail[dimension]
                  ) < 1
              )
            previousThumbnail = thumbnail
            return stable
              ? {
                  hierarchy,
                  thumbnail,
                  row: row.bounds,
                  bubble,
                  pane,
                  point: {
                    x: Math.round((left + right) / 2),
                    y: Math.round((upper + lower) / 2)
                  }
                }
              : undefined
          },
          30000
        )
      }
      const shortTarget = await prepareVideoThumbnail('short')
      const thumbnail = shortTarget.thumbnail
      const firstFrame = ctx.artifact(`${platform}-video-playing-first.png`)
      const secondFrame = ctx.artifact(`${platform}-video-playing-second.png`)
      const timing: Record<string, number> = {}
      results.videoTiming = timing
      const decodedFraction = (pixels: Buffer): number => {
        let decoded = 0
        for (let index = 0; index < pixels.length; index += 3) {
          const maximum = Math.max(
            pixels[index],
            pixels[index + 1],
            pixels[index + 2]
          )
          const minimum = Math.min(
            pixels[index],
            pixels[index + 1],
            pixels[index + 2]
          )
          if (maximum > 60 && maximum - minimum > 25) decoded++
        }
        return decoded / (pixels.length / 3)
      }
      const currentDecodedFraction = (file: string): number => {
        const screenWidth = (results.deviceInfo as { screenWidth: number })
          .screenWidth
        const scale = pngSize(file).width / screenWidth
        const x = Math.round((thumbnail.x + thumbnail.width * 0.15) * scale)
        const y = Math.round((thumbnail.y + thumbnail.height * 0.15) * scale)
        const width = Math.round(thumbnail.width * 0.7 * scale)
        const height = Math.round(thumbnail.height * 0.45 * scale)
        return decodedFraction(pngCrop(file, { x, y, width, height }))
      }
      writeFileSync(
        ctx.artifact(`${platform}-video-immediate-pre-short-hierarchy.json`),
        JSON.stringify(shortTarget.hierarchy, null, 2)
      )
      await photo('video-immediate-pre-short')
      results.videoPreShortTarget = {
        row: shortTarget.row,
        bubble: shortTarget.bubble,
        thumbnail,
        pane: shortTarget.pane,
        point: shortTarget.point,
        capturedAt: Date.now(),
        fullVisibleThumbnail: true
      }
      await m.tapOnPoint({
        point: `${shortTarget.point.x},${shortTarget.point.y}`
      })
      timing.shortActivationAt = Date.now()
      // Sample decoded playback directly before native source idle waits can
      // consume the short clip. These screenshots do not query the hierarchy.
      await new Promise(resolve => setTimeout(resolve, 500))
      await until(
        'First playback sample must contain decoded test-pattern pixels',
        async () => {
          writeFileSync(firstFrame, await m.screenshot())
          timing.firstFrameAt = Date.now()
          const fraction = currentDecodedFraction(firstFrame)
          results.videoFirstDecodedFraction = fraction
          return fraction > 0.05 ? true : undefined
        },
        5000
      )
      await new Promise(resolve => setTimeout(resolve, 1000))
      writeFileSync(secondFrame, await m.screenshot())
      timing.secondFrameAt = Date.now()
      results.videoSecondDecodedFraction = currentDecodedFraction(secondFrame)
      assert(
        (results.videoSecondDecodedFraction as number) > 0.05,
        'Second playback sample must contain decoded test-pattern pixels'
      )
      if (platform === 'android') {
        await m.tapOnPoint({
          point: `${Math.round(thumbnail.x + thumbnail.width / 2)},${Math.round(thumbnail.y + thumbnail.height / 2)}`
        })
        timing.pauseGestureAt = Date.now()
      }
      await until(
        'Short video thumbnail activation must open native player',
        async () => flatten(await m.hierarchy()).find(isPlayer(thumbnail)),
        30000
      )
      const playerNodes = flatten(await m.hierarchy())
      const bubble = playerNodes.find(
        node => node.id === `chat-bubble-${video.videoMessageId}`
      )?.bounds
      const pane = playerNodes.find(
        node =>
          node.type?.includes('ScrollView') === true &&
          node.bounds != null &&
          flatten(node).some(child => child.id === rowId)
      )?.bounds
      const actualPlayer = playerNodes.find(isPlayer(thumbnail))?.bounds
      assert(
        bubble != null && pane != null && actualPlayer != null,
        'Exact native video bubble, pane and player rectangles required'
      )
      for (const dimension of ['x', 'y', 'width', 'height'] as const)
        assert(
          Math.abs(actualPlayer[dimension] - thumbnail[dimension]) <= 2,
          'Playback samples must use the same measured native media rectangle'
        )
      for (const [label, container] of [
        ['bubble', bubble],
        ['pane', pane]
      ] as const) {
        assert(
          actualPlayer.x >= container.x - 2 &&
            actualPlayer.y >= container.y - 2 &&
            actualPlayer.x + actualPlayer.width <=
              container.x + container.width + 2 &&
            actualPlayer.y + actualPlayer.height <=
              container.y + container.height + 2,
          `Opened native video must remain inside its own ${label}`
        )
      }
      results.videoContainment = {
        player: actualPlayer,
        bubble,
        pane,
        tolerance: 2
      }
      const dimension = { streams: [pngSize(firstFrame)] }
      const info = (await m.platformInfo()) as { screenWidth: number }
      const scale = dimension.streams[0].width / info.screenWidth
      const bounds = actualPlayer
      const crop = {
        x: Math.round((bounds.x + bounds.width * 0.15) * scale),
        y: Math.round((bounds.y + bounds.height * 0.15) * scale),
        width: Math.round(bounds.width * 0.7 * scale),
        height: Math.round(bounds.height * 0.45 * scale)
      }
      const pixels = (file: string): Buffer => pngCrop(file, crop)
      const a = pixels(firstFrame)
      const b = pixels(secondFrame)
      assert.equal(a.length, b.length)
      const decodedFractions = [decodedFraction(a), decodedFraction(b)]
      assert(
        decodedFractions.every(value => value > 0.05),
        'Both moving samples must contain decoded test-pattern content, not a loading transition'
      )
      let changed = 0
      for (let index = 0; index < a.length; index += 3)
        if (
          Math.abs(a[index] - b[index]) +
            Math.abs(a[index + 1] - b[index + 1]) +
            Math.abs(a[index + 2] - b[index + 2]) >
          45
        )
          changed++
      const changedFraction = changed / (a.length / 3)
      assert(
        changedFraction > 0.01,
        'Native video must show actual moving decoded content after short activation'
      )
      copyFileSync(
        secondFrame,
        ctx.artifact(`${platform}-video-short-native-playing.png`)
      )
      await photo(
        platform === 'android'
          ? 'video-player-bounds-paused'
          : 'video-player-bounds-after-sampling'
      )
      await new Promise(resolve => setTimeout(resolve, 3500))
      await new Promise(resolve =>
        setTimeout(
          resolve,
          Math.max(0, 17500 - (Date.now() - recordingStartConfirmedAt))
        )
      )
      results.recordingTiming = {
        startConfirmedAt: recordingStartConfirmedAt,
        stopRequestedAt: Date.now(),
        elapsedMs: Date.now() - recordingStartConfirmedAt,
        minimumElapsedMs: 17500
      }
      await stopRecording()
      results.videoAttachment = {
        messageId: video.videoMessageId,
        normalEncryptedVideo: true,
        holdWithoutPlay: true,
        shortNativePlayer: true,
        playerBounds: bounds,
        movingCrop: crop,
        changedFraction,
        decodedFractions,
        timing,
        firstFrame,
        secondFrame
      }
      pass(
        'ordinary short video activation opens native player and decoded moving video content'
      )
      return
    }
    if (mode === 'nested-record') {
      stage = 'S6-S7-native-nested-hold-short-recording'
      const deep = need(scene.deep, 'deep') as {
        conversationId: string
        originalId: string
        attachmentId: string
        replyId: string
        replyBody: string
        fileName: string
        fileBytes: string
      }
      await scopedOpen(deep.conversationId, deep.replyBody)
      const replyId = `chat-message-${deep.replyId}`
      await reveal(m, { id: replyId })
      const initial = flatten(await m.hierarchy())
      assert(
        !initial.some(node => node.id === `chat-message-${deep.originalId}`),
        'Recorded short quote must start with its older original unloaded'
      )
      const row = initial.find(node => node.id === replyId)
      const quote =
        row == null ? undefined : strings(flatten(row)).find(isQuoteJump)
      assert(quote != null, 'Recorded exact reply must expose its quote')
      await startRecording(`${platform}-nested-holds`)
      await physicalMessageHold(m, replyId, quote, 550)
      await m.assertVisible({ text: 'Copy', timeout: 10000 })
      await photo('recorded-nested-quote-hold')
      await new Promise(resolve => setTimeout(resolve, 1500))
      await m.tapOnPoint({ point: '5%,15%' })
      assert(
        !flatten(await m.hierarchy()).some(
          node => node.id === `chat-message-${deep.originalId}`
        ),
        'Nested quote hold must not perform its ordinary short history jump'
      )
      // As with the file below: a quote tap while the menu fades out opens
      // nothing, so the quote is tapped once the menu has gone.
      await m.assertNotVisible({ text: 'Copy', timeout: 10000 })
      await tapRowQuote(m, replyId)
      await m.assertVisible({
        id: `chat-message-${deep.originalId}`,
        timeout: 60000
      })
      const current = flatten(await m.hierarchy())
      const original = current.find(
        node => node.id === `chat-message-${deep.originalId}`
      )?.bounds
      const composer = current.find(node => node.id === 'chat-composer')?.bounds
      assert(
        original != null &&
          composer != null &&
          original.y >= 0 &&
          original.y < composer.y,
        'Recorded short quote must display its own original inside the viewport'
      )
      await photo('recorded-nested-quote-short-jump')
      await new Promise(resolve => setTimeout(resolve, 1500))
      const fileId = `chat-message-${deep.attachmentId}`
      await reveal(m, { id: fileId }, 'DOWN')
      await physicalMessageHold(m, fileId, `Save ${deep.fileName}`, 550)
      await m.assertVisible({ text: 'Reply', timeout: 10000 })
      await m.assertNotVisible({ text: 'Copy', timeout: 1000 })
      await photo('recorded-nested-file-hold')
      await new Promise(resolve => setTimeout(resolve, 1500))
      // The held file's preview carries the same Save label while the menu
      // fades out; a tap on it then opens nothing. Tap the row's own once
      // the menu has gone. A Galaxy can drop the dismissing tap while the
      // menu is still arriving, so the backdrop is tapped again until the
      // menu has gone.
      const menuEnd = Date.now() + 10000
      let tapped = 0
      await until(
        'Tapping the backdrop must close the held file menu',
        async () => {
          if (!strings(flatten(await m.hierarchy())).includes('Reply'))
            return true
          if (Date.now() >= tapped + 3000) {
            await m.tapOnPoint({ point: '5%,15%' })
            tapped = Date.now()
          }
          return undefined
        },
        Math.max(1, menuEnd - Date.now())
      )
      await tapVisibleControl(m, `Save ${deep.fileName}`)
      await until(
        'Recorded short file must reach its native system opener',
        async () => {
          const labels = strings(flatten(await m.hierarchy()))
          return platform === 'ios'
            ? labels.includes('Text Document') || labels.includes('Quick Look')
              ? true
              : undefined
            : labels.some(
                  label =>
                    label.includes(deep.fileBytes.trim()) ||
                    ['Open with', 'Chrome', 'HTML Viewer'].includes(label)
                )
              ? true
              : undefined
        }
      )
      await photo('recorded-nested-file-short-system-open')
      await new Promise(resolve => setTimeout(resolve, 2000))
      await stopRecording()
      results.nestedRecording = {
        quoteHold: true,
        quoteShortJump: true,
        attachmentHold: true,
        attachmentShortSystemOpen: true,
        originalInitiallyUnloaded: true
      }
      pass(
        'recorded physical quote/file holds and preserved short quote jump/system file activation'
      )
      return
    }
    if (mode === 'attachment-short') {
      stage = 'S6-S8-native-attachment-pin-and-short-open'
      const deep = need(scene.deep, 'deep') as {
        conversationId: string
        originalId: string
        attachmentId: string
        replyId: string
        replyBody: string
        fileName: string
        fileBytes: string
      }
      await scopedOpen(deep.conversationId, deep.replyBody)
      await reveal(m, { id: `chat-message-${deep.replyId}` })
      const reply = flatten(await m.hierarchy()).find(
        node => node.id === `chat-message-${deep.replyId}`
      )
      assert(
        reply != null,
        'Current reply must expose a normal route to older file history'
      )
      const quote = strings(flatten(reply)).find(isQuoteJump)
      assert(quote != null, 'Normal quote jump must be available')
      await tapRowQuote(m, `chat-message-${deep.replyId}`)
      await m.assertVisible({
        id: `chat-message-${deep.originalId}`,
        timeout: 60000
      })
      await m.scrollUntilVisible({
        element: { text: `Save ${deep.fileName}` },
        direction: 'DOWN',
        timeout: 30000
      })
      const fileId = `chat-message-${deep.attachmentId}`
      const initiallyPinned = (await api.chatPins(deep.conversationId)).some(
        pin => pin.messageId === deep.attachmentId
      )
      await physicalMessageHold(m, fileId, `Save ${deep.fileName}`, 550)
      await m.assertVisible({
        text: initiallyPinned ? 'Unpin' : 'Pin',
        timeout: 10000
      })
      if (!initiallyPinned) {
        await tapVisibleControl(m, 'Pin')
        await until('Normal attachment personal pin must persist', async () =>
          (await api.chatPins(deep.conversationId)).some(
            pin => pin.messageId === deep.attachmentId
          )
            ? true
            : undefined
        )
      } else await m.tapOnPoint({ point: '5%,15%' })
      await photo('attachment-personal-pin')
      const count = (await api.chatPins(deep.conversationId)).length
      if (platform === 'ios') {
        // XCUITest sees the summary as one element labelled with the count;
        // its sender and preview are not separate texts there.
        await m.assertVisible({ id: 'chat-pinned-summary', timeout: 10000 })
        await photo('attachment-pinned-list')
        await tapVisibleControl(m, `Pinned messages: ${count}`)
      } else {
        await tapVisibleControl(m, `Pinned messages: ${count}`)
        await m.assertVisible({
          text: `File: ${deep.fileName}`,
          timeout: 10000
        })
        await photo('attachment-pinned-list')
        await tapVisibleControl(m, `File: ${deep.fileName}`)
      }
      await m.assertVisible({ id: fileId, timeout: 15000 })
      if (!initiallyPinned) {
        await physicalMessageHold(m, fileId, `Save ${deep.fileName}`, 550)
        await m.assertVisible({ text: 'Unpin', timeout: 10000 })
        await tapVisibleControl(m, 'Unpin')
        // The closing actions sheet takes a tap meant for the file.
        await until(
          'Unpin must remove the pin and close the message actions',
          async () => {
            const nodes = flatten(await m.hierarchy())
            if (
              strings(nodes).includes('Unpin') ||
              nodes.some(node => node.id === 'chat-message-spotlight')
            )
              return undefined
            return (await api.chatPins(deep.conversationId)).some(
              pin => pin.messageId === deep.attachmentId
            )
              ? undefined
              : true
          }
        )
      }
      await tapVisibleControl(m, `Save ${deep.fileName}`)
      await until(
        'Ordinary file short tap must reach the native system opener',
        async () => {
          const labels = strings(flatten(await m.hierarchy()))
          if (platform === 'ios')
            return labels.includes('Text Document') ||
              labels.includes('Quick Look')
              ? labels
              : undefined
          return labels.some(
            label =>
              label.includes(deep.fileBytes.trim()) ||
              label === 'Open with' ||
              label === 'Chrome' ||
              label === 'HTML Viewer'
          )
            ? labels
            : undefined
        },
        30000
      )
      writeFileSync(
        ctx.artifact(`${platform}-attachment-short-open-hierarchy.json`),
        JSON.stringify(await m.hierarchy(), null, 2)
      )
      await photo('attachment-short-system-open')
      results.attachmentShort = {
        conversationId: deep.conversationId,
        attachmentId: deep.attachmentId,
        personalPinAndJump: true,
        shortSystemOpen: true
      }
      pass(
        'native attachment personal pin/list jump and ordinary short file-open survive nested hold handling'
      )
      return
    }
    if (['deep', 'attachment-probe', 'quote-hold-probe'].includes(mode)) {
      stage = 'S7-native-paged-quote'
      const deep = need(scene.deep, 'deep') as {
        conversationId: string
        originalId: string
        originalBody: string
        attachmentId: string
        attachmentReplyId: string
        attachmentReplyBody: string
        replyId: string
        replyBody: string
        fileName: string
        fillerCount: number
      }
      assert(
        deep.fillerCount > 100 && Array.from(deep.originalBody).length > 200,
        'Normal owned deep fixture must cross both paging and excerpt boundaries'
      )
      assert(
        (await api.chatConversations()).some(
          row => row.id === deep.conversationId
        ),
        'Normal native actor membership required for deep fixture'
      )
      await scopedOpen(deep.conversationId, deep.replyBody)
      const replyId = `chat-message-${deep.replyId}`
      await reveal(m, { id: replyId })
      await m.assertVisible({ id: replyId, timeout: 60000 })
      await m.assertVisible({ text: deep.replyBody, timeout: 60000 })
      const initialNodes = flatten(await m.hierarchy())
      const initialOriginal = initialNodes.find(
        node => node.id === `chat-message-${deep.originalId}`
      )
      results.deepInitialOriginalLoaded = initialOriginal != null
      assert(
        initialOriginal == null,
        'Original older than100 envelopes must be absent before claiming actual native paging'
      )
      const replyRow = initialNodes.find(node => node.id === replyId)
      assert(
        replyRow != null,
        'Deep quote must belong to the identified current reply row'
      )
      const quote = strings(flatten(replyRow)).find(isQuoteJump)
      assert(
        quote != null,
        'Current deep reply exposes an accessible quote jump'
      )
      if (mode === 'quote-hold-probe') {
        await physicalMessageHold(m, replyId, quote, 550)
        await until(
          'Nested quote hold must render its message actions',
          async () => {
            const labels = strings(flatten(await m.hierarchy()))
            return labels.includes('Reply') && labels.includes('Copy')
              ? true
              : undefined
          },
          10000
        )
        const quoteHoldTree = await m.hierarchy()
        const quoteHoldLabels = strings(flatten(quoteHoldTree))
        results.quoteHold = {
          menuOpened:
            quoteHoldLabels.includes('Reply') &&
            quoteHoldLabels.includes('Copy') &&
            (quoteHoldLabels.includes('Pin') ||
              quoteHoldLabels.includes('Unpin')),
          originalVisible: flatten(quoteHoldTree).some(
            node => node.id === `chat-message-${deep.originalId}`
          )
        }
        writeFileSync(
          ctx.artifact(`${platform}-quoted-hold-hierarchy.json`),
          JSON.stringify(quoteHoldTree, null, 2)
        )
        await photo('quoted-hold-observed')
        assert(
          (results.quoteHold as { menuOpened: boolean }).menuOpened,
          'Physical hold on quoted inset must open message actions'
        )
        pass('physical native hold on nested quote opens its message menu')
        return
      }
      const initiallyPinned = (await api.chatPins(deep.conversationId)).some(
        row => row.messageId === deep.replyId
      )
      const attachmentReplyInitiallyPinned = (
        await api.chatPins(deep.conversationId)
      ).some(row => row.messageId === deep.attachmentReplyId)
      await physicalMessageHold(m, replyId, quote, 550)
      await until(
        'Physical quote hold must expose the current reply actions',
        async () => {
          const labels = strings(flatten(await m.hierarchy()))
          return labels.includes('Reply') && labels.includes('Copy')
            ? true
            : undefined
        },
        10000
      )
      await photo('quoted-message-actions')
      await m.tapOnPoint({ point: '5%,15%' })
      pass(
        'physical native quote hold opens actions and does not perform its short jump'
      )
      if (!initiallyPinned) {
        await physicalMessageHold(m, replyId, deep.replyBody, 550)
        await m.assertVisible({ text: 'Pin', timeout: 10000 })
        await tapVisibleControl(m, 'Pin')
        await until('Owned reply personal pin did not persist', async () =>
          (await api.chatPins(deep.conversationId)).some(
            row => row.messageId === deep.replyId
          )
            ? true
            : undefined
        )
      }
      // Keep a normal jump back to both current replies before paging far away.
      if (mode === 'deep') {
        await revealMessage(deep.conversationId, deep.attachmentReplyId)
        if (!attachmentReplyInitiallyPinned) {
          await physicalMessageHold(
            m,
            `chat-message-${deep.attachmentReplyId}`,
            deep.attachmentReplyBody,
            550
          )
          await tapStableControl(m, 'Pin')
          await until(
            'Temporary current attachment reply pin must persist',
            async () =>
              (await api.chatPins(deep.conversationId)).some(
                row => row.messageId === deep.attachmentReplyId
              )
                ? true
                : undefined
          )
        }
        const currentCount = (await api.chatPins(deep.conversationId)).length
        await tapStableControl(m, `Pinned messages: ${currentCount}`)
        await tapStableControl(m, deep.replyBody)
        await m.assertVisible({ id: replyId, timeout: 30000 })
        results.deepCurrentReplyPinSetup = {
          normalUiOnly: true,
          olderOriginalPinned: false,
          longReplyInitiallyPinned: initiallyPinned,
          attachmentReplyInitiallyPinned,
          currentReplyIds: [deep.replyId, deep.attachmentReplyId]
        }
      }
      await photo('deep-quote-before-jump')
      await tapRowQuote(m, replyId)
      await m.assertVisible({
        id: `chat-message-${deep.originalId}`,
        timeout: 60000
      })
      await m.assertVisible({ text: deep.originalBody, timeout: 60000 })
      await photo('deep-original-after-jump')
      pass(
        'native quote pages over100 envelopes and scrolls to its own original'
      )
      await m.scrollUntilVisible({
        element: { id: `chat-message-${deep.attachmentId}` },
        direction: 'DOWN',
        timeout: 30000
      })
      await physicalMessageHold(
        m,
        `chat-message-${deep.attachmentId}`,
        `Save ${deep.fileName}`,
        550
      )
      const attachmentActions = await until(
        'Attachment-only physical hold must render its own message menu',
        async () => {
          const labels = strings(flatten(await m.hierarchy()))
          return labels.includes('Reply') && labels.includes('Pin')
            ? labels
            : undefined
        },
        10000
      )
      assert(
        attachmentActions.includes('Reply') &&
          !attachmentActions.includes('Copy'),
        'Attachment-only physical hold must open its posting menu without Copy'
      )
      await photo('attachment-message-actions')
      await m.tapOnPoint({ point: '5%,15%' })
      pass(
        'physical native hold on nested attachment label opens its message menu'
      )
      if (mode === 'attachment-probe') return
      const count = (await api.chatPins(deep.conversationId)).length
      await m.tapOn({ text: `Pinned messages: ${count}` })
      await tapVisibleControl(m, deep.replyBody)
      await m.assertVisible({ id: replyId, timeout: 30000 })
      const currentReply = flatten(await m.hierarchy()).find(
        node => node.id === replyId
      )
      const excerpt = Array.from(deep.originalBody).slice(0, 200).join('') + '…'
      assert(
        currentReply != null,
        'Identified reply must be visible again after paging'
      )
      assert(
        strings(flatten(currentReply)).some(label => label.includes(excerpt)),
        'Accessible current long quote must clamp at200 code points with ellipsis'
      )
      pass(
        'identified native current long quote clamps at200 code points with ellipsis after actual paging'
      )
      if (!initiallyPinned) {
        await physicalMessageHold(m, replyId, deep.replyBody, 550)
        await tapVisibleControl(m, 'Unpin')
        // The banner's label carries the count, so read it once the removal persists.
        await until('Owned reply personal unpin did not persist', async () =>
          !(await api.chatPins(deep.conversationId)).some(
            row => row.messageId === deep.replyId
          )
            ? true
            : undefined
        )
      }
      const attachmentCount = (await api.chatPins(deep.conversationId)).length
      await tapStableControl(m, `Pinned messages: ${attachmentCount}`)
      await tapStableControl(m, deep.attachmentReplyBody)
      await m.assertVisible({
        id: `chat-message-${deep.attachmentReplyId}`,
        timeout: 30000
      })
      const attachmentReply = flatten(await m.hierarchy()).find(
        node => node.id === `chat-message-${deep.attachmentReplyId}`
      )
      assert(
        attachmentReply != null,
        'Owned attachment reply must load with earlier history'
      )
      const attachmentQuote = strings(flatten(attachmentReply)).find(label =>
        label.startsWith('Jump to message from ')
      )
      assert(
        attachmentQuote?.includes(`File: ${deep.fileName}`) === true,
        'Native attachment quote uses the current safe attachment label'
      )
      await photo('deep-attachment-reply')
      await m.tapOn({ text: attachmentQuote })
      await m.assertVisible({
        id: `chat-message-${deep.attachmentId}`,
        timeout: 30000
      })
      await photo('deep-attachment-original')
      if (!attachmentReplyInitiallyPinned) {
        const remainingCount = (await api.chatPins(deep.conversationId)).length
        await tapStableControl(m, `Pinned messages: ${remainingCount}`)
        await tapStableControl(m, deep.attachmentReplyBody)
        await physicalMessageHold(
          m,
          `chat-message-${deep.attachmentReplyId}`,
          deep.attachmentReplyBody,
          550
        )
        await tapStableControl(m, 'Unpin')
        await until(
          'Temporary attachment reply pin must be restored',
          async () =>
            !(await api.chatPins(deep.conversationId)).some(
              row => row.messageId === deep.attachmentReplyId
            )
              ? true
              : undefined
        )
      }
      const restoredPins = await api.chatPins(deep.conversationId)
      assert.equal(
        restoredPins.some(pin => pin.messageId === deep.replyId),
        initiallyPinned,
        'Temporary current long reply pin must match its initial state'
      )
      assert.equal(
        restoredPins.some(pin => pin.messageId === deep.attachmentReplyId),
        attachmentReplyInitiallyPinned,
        'Temporary current attachment reply pin must match its initial state'
      )
      results.deepCurrentReplyPinCleanup = {
        normalUiOnly: true,
        longReplyRestored: true,
        attachmentReplyRestored: true,
        attachmentQuoteLabel: attachmentQuote,
        attachmentJumpTargetId: deep.attachmentId
      }
      results.deep = {
        conversationId: deep.conversationId,
        originalId: deep.originalId,
        attachmentId: deep.attachmentId,
        replyId: deep.replyId,
        attachmentReplyId: deep.attachmentReplyId,
        fillerCount: deep.fillerCount,
        normalEncryptedHistory: true,
        originalJump: true,
        attachmentJump: true
      }
      pass('native long-current and attachment reply quote labels and jumps')
      return
    }
    if (mode === 'owned-delete-live') {
      stage = 'S7-S8-native-owned-delete-live'
      const owned = need(scene.owned, 'owned')
      assert(
        owned.synthetic &&
          !fixture.originalMessageIds.includes(owned.originalId),
        'Only a new synthetic disposable post may be used for author deletion'
      )
      const protectedDeep = need(scene.deep, 'deep') as {
        originalId: string
        attachmentId: string
        replyId: string
        attachmentReplyId: string
      }
      assert(
        ![
          protectedDeep.originalId,
          protectedDeep.attachmentId,
          protectedDeep.replyId,
          protectedDeep.attachmentReplyId
        ].includes(owned.originalId),
        'Protected deep original and attachment must never be deletion fixtures'
      )
      const listed = (await api.chatConversations()).find(
        item => item.id === owned.conversationId
      )
      assert(listed != null, 'New disposable post scope must be accessible')
      const originalEnvelope = (
        await api.chatMessages(owned.conversationId, {
          after: Math.max(0, listed.lastSeq - 100)
        })
      ).find(message => message.id === owned.originalId)
      assert(
        originalEnvelope?.kind === 'post' &&
          originalEnvelope.clearedAt == null &&
          originalEnvelope.senderUserId === owned.authorUserId,
        'New disposable original must remain an undeleted post of the supplied normal author'
      )
      await scopedOpen(owned.conversationId, owned.selfReplyBody)
      await reveal(m, { id: `chat-message-${owned.originalId}` })
      await m.assertVisible({ text: owned.originalBody, timeout: 30000 })
      await reveal(m, { id: `chat-message-${owned.selfReplyId}` }, 'DOWN')
      const initialReply = flatten(await m.hierarchy()).find(
        node => node.id === `chat-message-${owned.selfReplyId}`
      )
      assert(initialReply != null, 'Exact owned self reply must be accessible')
      assert(
        strings(flatten(initialReply)).some(
          label =>
            label.startsWith('Jump to message from ') &&
            label.includes(owned.originalBody)
        ),
        'Native readable reply must expose its current original snippet'
      )
      if (owned.preparePersonalPin === true) {
        await physicalMessageHold(
          m,
          `chat-message-${owned.originalId}`,
          owned.originalBody,
          550
        )
        const alreadyPinned = (await api.chatPins(owned.conversationId)).some(
          pin => pin.messageId === owned.originalId
        )
        if (alreadyPinned) await m.tapOnPoint({ point: '5%,15%' })
        else await tapVisibleControl(m, 'Pin')
        await until(
          'New received disposable post must be personally pinned through UI',
          async () =>
            (await api.chatPins(owned.conversationId)).some(
              pin => pin.messageId === owned.originalId
            )
              ? true
              : undefined
        )
      }
      const pinCount = (await api.chatPins(owned.conversationId)).length
      assert(
        (await api.chatPins(owned.conversationId)).some(
          pin => pin.messageId === owned.originalId
        ),
        'Same-user prepared pin must reach this installation'
      )
      await photo('owned-self-reply-readable')
      const presentation: string = 'list'
      assert(
        ['list', 'menu'].includes(presentation),
        'Explicit pin list or message menu observation required'
      )
      if (presentation === 'list') {
        await tapVisibleControl(m, `Pinned messages: ${pinCount}`)
        await m.assertVisible({ text: 'Pinned messages', timeout: 10000 })
        await m.assertVisible({ text: owned.originalBody, timeout: 10000 })
        await photo('owned-pin-list-before-delete')
      } else {
        await physicalMessageHold(
          m,
          `chat-message-${owned.originalId}`,
          owned.originalBody,
          550
        )
        await m.assertVisible({ text: 'Unpin', timeout: 10000 })
        await photo('owned-pin-menu-before-delete')
      }
      writeFileSync(
        ctx.artifact(`${platform}-owned-ready.json`),
        JSON.stringify(
          {
            platform,
            conversationId: owned.conversationId,
            originalId: owned.originalId,
            selfReplyId: owned.selfReplyId,
            ready: true,
            presentation,
            pinListOpen: presentation === 'list',
            messageMenuOpen: presentation === 'menu',
            normalReadable: true
          },
          null,
          2
        )
      )
      // The author deletes the original the normal way while the pin shows.
      await owned.deleteOriginal()
      await until(
        'Normal author Delete must purge the same-user personal pin',
        async () =>
          !(await api.chatPins(owned.conversationId)).some(
            pin => pin.messageId === owned.originalId
          )
            ? true
            : undefined,
        300000
      )
      await until(
        'Open native pin list/menu must discard deleted original preview',
        async () => {
          const labels = strings(flatten(await m.hierarchy()))
          return !labels.includes(owned.originalBody) &&
            (presentation === 'list' || !labels.includes('Copy'))
            ? true
            : undefined
        },
        30000
      )
      await photo(`owned-pin-${presentation}-live-purge`)
      await m.tapOnPoint({ point: '5%,15%' })
      await m.assertVisible({
        id: `chat-message-${owned.selfReplyId}`,
        timeout: 15000
      })
      const afterReply = flatten(await m.hierarchy()).find(
        node => node.id === `chat-message-${owned.selfReplyId}`
      )
      assert(
        afterReply != null,
        'Decoded self reply must remain after original deletion'
      )
      const afterLabels = strings(flatten(afterReply))
      assert(
        afterLabels.includes(owned.selfReplyBody),
        'Current reply body must remain readable'
      )
      assert(
        afterLabels.some(
          label =>
            label.startsWith('Jump to message from ') &&
            label.includes('Message deleted')
        ),
        'Decoded quote must render the deleted-original placeholder'
      )
      assert(
        !afterLabels.some(label => label.includes(owned.originalBody)),
        'Decoded reply must suppress its obsolete original snapshot'
      )
      await photo('owned-deleted-original-quote')
      results.ownedDelete = {
        conversationId: owned.conversationId,
        originalId: owned.originalId,
        selfReplyId: owned.selfReplyId,
        pinLivePurged: true,
        decodedReplyRetained: true,
        snapshotSuppressed: true,
        presentation
      }
      pass(
        'normal author Delete purges live native pin preview and replaces decoded self quote without old snapshot content'
      )
      return
    }
    if (mode === 'restricted') {
      stage = 'S8-restricted-native-actions'
      const scoped = need(scene.scoped, 'scoped')
      const expected: string = need(scene.expectedComposer, 'expectedComposer')
      assert(
        expected === 'closed' || expected === 'readOnly',
        'A real closed or read-only fixture required'
      )
      const conversation = (await api.chatConversations()).find(
        row => row.id === scoped.conversationId
      )
      assert(
        conversation?.canPost === false &&
          conversation.closed === (expected === 'closed'),
        'Authenticated current scope must match the real restricted state'
      )
      await scopedOpen(scoped.conversationId, scoped.bodyStub)
      const rowId = `chat-message-${scoped.messageId}`
      await m.assertVisible({ id: rowId, timeout: 60000 })
      await m.assertVisible({ text: scoped.bodyStub, timeout: 60000 })
      await m.assertVisible({
        text:
          expected === 'closed'
            ? 'This chat is closed. You can read it, but not post.'
            : 'Only season staff post here. You can react.'
      })
      assert(
        !strings(flatten(await m.hierarchy())).includes('Send'),
        'Restricted native conversation must not offer sending'
      )
      async function restrictedMenu(): Promise<void> {
        await physicalMessageHold(m, rowId, scoped.bodyStub, 550)
        await m.assertVisible({ text: 'Copy', timeout: 10000 })
      }
      /**
       * Taps a menu action once the menu has settled, and again if the menu
       * is still open with it: a tap during the menu's entrance is lost.
       */
      async function menuAction(label: string): Promise<void> {
        await tapStableControl(m, label)
        let tapped = Date.now()
        await until(
          `The ${label} menu action must close the menu`,
          async () => {
            const texts = strings(flatten(await m.hierarchy()))
            if (!texts.includes('Copy')) return true
            // A menu still open 1.5 s after the tap did not take it.
            if (texts.includes(label) && Date.now() - tapped > 1500) {
              await tapStableControl(m, label)
              tapped = Date.now()
            }
            return undefined
          },
          15000
        )
      }
      const initiallyPinned = (await api.chatPins(scoped.conversationId)).some(
        row => row.messageId === scoped.messageId
      )
      await restrictedMenu()
      const labels = strings(flatten(await m.hierarchy()))
      // Report and Block are safety actions, offered whoever may post.
      for (const blocked of ['Reply', 'Delete', 'Edit'])
        assert(
          !labels.includes(blocked),
          'Restricted native message must exclude unavailable posting actions'
        )
      assert(
        labels.includes('Copy') &&
          labels.includes(initiallyPinned ? 'Unpin' : 'Pin'),
        'Readable restricted content must permit Copy and personal Pin'
      )
      if (expected === 'closed')
        assert(
          !labels.some(label => label.startsWith('React with ')) &&
            !labels.includes('More emoji'),
          'Closed native messages must not offer reaction posting'
        )
      else
        assert.deepEqual(
          [...new Set(labels.filter(label => label.startsWith('React with ')))],
          ['❤️', '👍', '👎', '😂', '😮', '😢'].map(
            emoji => `React with ${emoji}`
          ),
          'Announcements reader retains reaction controls'
        )
      await photo(`${expected}-message-actions`)
      if (expected === 'readOnly') {
        const beforeReaction = (await api.chatMessages(scoped.conversationId))
          .length
        await tapVisibleControl(m, 'React with 👍')
        await m.assertVisible({ text: '👍, 1', timeout: 15000 })
        await tapVisibleControl(m, '👍, 1')
        await until(
          'Reader reaction toggle must restore its visible state',
          async () =>
            !strings(flatten(await m.hierarchy())).includes('👍, 1')
              ? true
              : undefined
        )
        const afterReaction = await api.chatMessages(scoped.conversationId)
        assert.equal(
          afterReaction.length,
          beforeReaction + 2,
          'Reader add/remove reaction must reach encrypted history twice'
        )
        assert.equal(
          (await api.chatConversations()).find(
            row => row.id === scoped.conversationId
          )?.lastPostId,
          conversation.lastPostId,
          'Reader reactions must preserve post recency'
        )
        pass(
          'actual native Announcements reader toggles an encrypted reaction without posting a message'
        )
        await restrictedMenu()
      }
      await menuAction(initiallyPinned ? 'Unpin' : 'Pin')
      await until('Restricted native personal pin did not persist', async () =>
        (await api.chatPins(scoped.conversationId)).some(
          row => row.messageId === scoped.messageId
        ) !== initiallyPinned
          ? true
          : undefined
      )
      await restrictedMenu()
      await menuAction(initiallyPinned ? 'Pin' : 'Unpin')
      await until(
        'Restricted personal pin initial state was not restored',
        async () =>
          (await api.chatPins(scoped.conversationId)).some(
            row => row.messageId === scoped.messageId
          ) === initiallyPinned
            ? true
            : undefined
      )
      await restrictedMenu()
      await m.tapOn({ text: 'Copy' })
      await list()
      const defaultPaste = await current()
      if (defaultPaste.canPost && !defaultPaste.closed && !defaultPaste.locked)
        await open()
      else {
        const pasteScope = (await api.chatConversations()).find(
          row =>
            row.id !== scoped.conversationId &&
            row.canPost &&
            !row.closed &&
            !row.locked &&
            !row.noHolder
        )
        assert(
          pasteScope != null,
          'A normal writable scope is required to observe system Paste'
        )
        await scopedOpen(pasteScope.id, 'No messages yet')
        await m.assertVisible({ id: 'chat-composer', timeout: 15000 })
      }
      await m.tapOn({ id: 'chat-composer' })
      await m.longPressOn({ id: 'chat-composer', duration: 650 })
      const paste = await until(
        'System Paste must be visible',
        async () =>
          flatten(await m.hierarchy()).find(
            node =>
              (node.text === 'Paste' || node.label === 'Paste') &&
              node.bounds != null
          ),
        10000
      )
      const bounds = paste.bounds!
      await m.tapOnPoint({
        point: `${Math.round(bounds.x + bounds.width / 2)},${Math.round(bounds.y + bounds.height / 2)}`
      })
      if (strings(flatten(await m.hierarchy())).includes('Allow Paste'))
        await m.tapOn({ text: 'Allow Paste' })
      assert.equal(
        await composerValue(m),
        scoped.bodyStub,
        'Restricted Copy must paste only the actual readable body'
      )
      await m.eraseText({ characters: 2048 })
      results.restricted = {
        expected,
        conversationId: scoped.conversationId,
        messageId: scoped.messageId,
        bodyReadable: true,
        canPost: conversation.canPost,
        closed: conversation.closed,
        personalPinRestored: true,
        nativeCopyVerified: true
      }
      pass(
        `actual native ${expected} message action restrictions, personal pin and Copy`
      )
      return
    }
    if (mode === 'read-fixture') {
      stage = 'native-scoped-fixture-read'
      const scoped = need(scene.scoped, 'scoped')
      assert(
        typeof scoped.conversationId === 'string' &&
          typeof scoped.messageId === 'string' &&
          typeof scoped.bodyStub === 'string',
        'Private normal-UI fixture metadata required'
      )
      const conversation = (await api.chatConversations()).find(
        row => row.id === scoped.conversationId
      )
      assert(
        conversation != null,
        'Scoped fixture must be a normal accessible conversation for this retained actor'
      )
      await scopedOpen(scoped.conversationId, scoped.bodyStub)
      await m.assertVisible({
        id: `chat-message-${scoped.messageId}`,
        timeout: 60000
      })
      await m.assertVisible({ text: scoped.bodyStub, timeout: 60000 })
      const messages = await api.chatMessages(scoped.conversationId)
      assert(
        messages.some(row => row.id === scoped.messageId),
        'Authenticated observer must see the same scoped post ID'
      )
      assert(
        !JSON.stringify(messages).includes(scoped.bodyStub),
        'Scoped plaintext must remain absent from authenticated encrypted envelopes'
      )
      results.scopedFixtureRead = {
        conversationId: scoped.conversationId,
        messageId: scoped.messageId,
        bodyReadable: true,
        canPost: conversation.canPost,
        closed: conversation.closed,
        memberIds: (await api.chatMembers(scoped.conversationId)).map(
          row => row.userId
        )
      }
      await photo('scoped-fixture-read')
      pass(
        'normal scoped fixture encrypted post is readable by retained native actor'
      )
      return
    }
    if (mode === 'picker-document-large') {
      stage = 'S8-native-document-picker-size-rejection'
      assert(
        fixture.oversizeDocumentName != null &&
          fixture.oversizeDocumentFolder != null,
        'Private owned over-limit document metadata required'
      )
      await open()
      const before = (await api.chatMessages(fixture.conversationId))
        .filter(row => row.kind === 'post')
        .map(row => row.id)
      await m.tapOn({ id: 'chat-composer' })
      await m.eraseText({ characters: 2048 })
      await m.inputText({ text: fixture.draft })
      await m.tapOn({ text: 'Attach' })
      await m.tapOn({ text: 'File' })
      if (platform === 'ios') {
        await m.assertVisible({ text: 'Cancel', timeout: 15000 })
      } else {
        await until(
          'Android system file picker',
          async () => {
            const labels = strings(flatten(await m.hierarchy()))
            return labels.some(
              label =>
                label === 'Show roots' ||
                label === fixture.oversizeDocumentName ||
                label === fixture.oversizeDocumentFolder
            )
              ? true
              : undefined
          },
          15000
        )
      }
      writeFileSync(
        ctx.artifact(`${platform}-document-picker-initial.json`),
        JSON.stringify(await m.hierarchy(), null, 2)
      )
      await photo('document-picker-initial')
      if (platform === 'android') {
        const name = fixture.oversizeDocumentName
        const fileTitle = {
          id: 'android:id/title',
          text: '^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'
        }
        const fileVisible = async (): Promise<boolean> =>
          flatten(await m.hierarchy()).some(
            node =>
              node.id === fileTitle.id &&
              (node.text === name || node.label === name) &&
              node.bounds != null &&
              node.bounds.height > 0
          )
        if (!(await fileVisible())) {
          await m.tapOn({ text: '^Show roots$' })
          await m.tapOn({ text: fixture.oversizeDocumentFolder })
          if (!(await fileVisible())) {
            // A folder's toolbar has a Search button; the device's root has
            // a search bar instead, "Search this device".
            await m.tapOn({ text: '^Search( this device)?$' })
            await m.inputText({ text: name })
            await m.pressKey({ key: 'ENTER' })
          }
        }
        // Search also exposes the exact filename as editable text.
        // Choose the document title so the keyboard cannot receive this tap.
        await m.assertVisible({ ...fileTitle, timeout: 15000 })
        await m.tapOn(fileTitle)
      } else {
        let fileLabels = strings(flatten(await m.hierarchy()))
        // Files can reopen its previous Browse location. Look in Recents for
        // the supplied document before navigating to its configured folder.
        if (
          !fileLabels.includes(fixture.oversizeDocumentName) &&
          fileLabels.includes('Recents')
        ) {
          await tapVisibleControl(m, 'Recents')
          fileLabels = strings(flatten(await m.hierarchy()))
        }
        if (
          !fileLabels.includes(fixture.oversizeDocumentName) &&
          !fileLabels.includes(fixture.oversizeDocumentFolder)
        ) {
          if (fileLabels.includes('Browse')) {
            const browse = flatten(await m.hierarchy())
              .filter(
                node =>
                  (node.text === 'Browse' || node.label === 'Browse') &&
                  node.bounds != null
              )
              .sort((a, b) => b.bounds!.y - a.bounds!.y)[0]
            assert(
              browse?.bounds != null,
              'Native document browser must be reachable'
            )
            await m.tapOnPoint({
              point: `${Math.round(browse.bounds.x + browse.bounds.width / 2)},${Math.round(browse.bounds.y + browse.bounds.height / 2)}`
            })
          }
          await m.assertVisible({ text: 'On My iPhone', timeout: 15000 })
          await tapVisibleControl(m, 'On My iPhone')
        }
        fileLabels = strings(flatten(await m.hierarchy()))
        if (!fileLabels.includes(fixture.oversizeDocumentName))
          await tapVisibleControl(m, fixture.oversizeDocumentFolder)
        await m.assertVisible({
          text: fixture.oversizeDocumentName,
          timeout: 15000
        })
        // Files uses the filename for renaming. Tap the thumbnail in its cell
        // to select the document, as in the normal attachment-panel scenario.
        const name = fixture.oversizeDocumentName
        const cell = flatten(await m.hierarchy()).find(
          node =>
            node.type?.endsWith('Cell') === true &&
            node.id?.startsWith(name + ',') === true
        )
        assert(cell?.id != null, 'Expected the supplied document’s Files cell')
        await m.tapOn({ id: cell.id, point: '50%,24%' })
      }
      if (strings(flatten(await m.hierarchy())).includes('Open'))
        await tapVisibleControl(m, 'Open')
      await until(
        'Native document metadata must reject the over-limit file before copying or reading',
        async () =>
          strings(flatten(await m.hierarchy())).find(label =>
            label.includes('is too large: files can be at most 100 MB.')
          ),
        30000
      )
      assert.equal(
        await composerValue(m),
        fixture.draft,
        'Document picker rejection preserves multiline draft'
      )
      assert.deepEqual(
        (await api.chatMessages(fixture.conversationId))
          .filter(row => row.kind === 'post')
          .map(row => row.id),
        before,
        'Native document size rejection must not send'
      )
      await photo('native-oversize-document-error')
      await m.tapOn({ id: 'chat-composer' })
      await m.eraseText({ characters: 2048 })
      pass(
        'actual native document picker rejects over100 MB and preserves the unsent draft'
      )
      return
    }
    if (mode === 'picker-large') {
      stage = 'S8-native-picker-size-rejection'
      assert(
        fixture.oversizePhotoPath != null,
        'Private over-limit owned photo required'
      )
      await m.addMedia({ files: [fixture.oversizePhotoPath] })
      await open()
      const before = (await api.chatMessages(fixture.conversationId))
        .filter(row => row.kind === 'post')
        .map(row => row.id)
      await m.tapOn({ id: 'chat-composer' })
      await m.eraseText({ characters: 2048 })
      await m.inputText({ text: fixture.draft })
      await m.tapOn({ text: 'Attach' })
      await m.tapOn({ text: 'Photos' })
      await tapImportedPhoto(m, platform)
      await until(
        'Native metadata size guard must reject the over-limit photo',
        async () =>
          strings(flatten(await m.hierarchy())).find(label =>
            label.includes('is too large: files can be at most 100 MB.')
          ),
        30000
      )
      assert.equal(
        await composerValue(m),
        fixture.draft,
        'Oversize picker rejection preserves multiline draft'
      )
      assert(
        !strings(flatten(await m.hierarchy())).some(
          label => label.startsWith('Remove ') && !label.includes('reaction')
        ),
        'Oversize selection must not produce an attachment chip'
      )
      assert.deepEqual(
        (await api.chatMessages(fixture.conversationId))
          .filter(row => row.kind === 'post')
          .map(row => row.id),
        before,
        'Native size rejection must not send'
      )
      await photo('native-oversize-photo-error')
      await m.tapOn({ id: 'chat-composer' })
      await m.eraseText({ characters: 2048 })
      pass(
        'actual native picker rejects a photo over100 MB without sending or discarding the draft'
      )
      return
    }
    if (mode === 'picker') {
      stage = 'S8-native-picker-and-keyboard'
      assert(fixture.photoPath != null, 'Private owned photo required')
      await m.addMedia({ files: [fixture.photoPath] })
      await open()
      const initialSeq = (await current()).lastSeq
      const newPosts = async (): Promise<string[]> =>
        (
          await api.chatMessages(fixture.conversationId, {
            after: initialSeq,
            limit: 100
          })
        )
          .filter(row => row.kind === 'post')
          .map(row => row.id)
      await m.tapOn({ id: 'chat-composer' })
      await m.eraseText({ characters: 2048 })
      await m.inputText({ text: fixture.draft })
      assert.equal(
        await composerValue(m),
        fixture.draft,
        'Native Enter must retain the multiline draft'
      )
      assert.deepEqual(await newPosts(), [], 'Native newline must not send')
      await m.tapOn({ text: 'Attach' })
      await m.tapOn({ text: 'File' })
      if (platform === 'android') await backOutOfPicker(m, 'The file picker')
      else {
        await m.assertVisible({ text: 'Cancel', timeout: 15000 })
        await tapVisibleControl(m, 'Cancel')
      }
      await m.assertVisible({ id: 'chat-composer', timeout: 15000 })
      assert.equal(
        await composerValue(m),
        fixture.draft,
        'File picker cancellation preserves the draft'
      )
      await m.tapOn({ text: 'Attach' })
      await m.tapOn({ text: 'Photos' })
      if (platform === 'android') {
        await until('Photo picker must expose owned media cells', async () =>
          recentPickerPhoto(await m.hierarchy(), platform)
        )
        await backOutOfPicker(m, 'The photo picker')
      } else {
        const cancel = { text: '^(Cancel|Close)$', traits: 'button' }
        await m.assertVisible({ ...cancel, timeout: 15000 })
        // A selector-relative center can land over the grid on a system sheet.
        // Use the screen coordinates of its actual dismissal button.
        await tapVisibleControl(
          m,
          node =>
            node.type === 'Button' &&
            [node.id, node.label, node.text].some(
              name => name === 'Cancel' || name === 'Close'
            )
        )
        await m.assertNotVisible({ ...cancel, timeout: 15000 })
      }
      await m.assertVisible({ id: 'chat-composer', timeout: 15000 })
      assert.equal(
        await composerValue(m),
        fixture.draft,
        'Photo picker cancellation preserves the draft'
      )
      await m.tapOn({ text: 'Attach' })
      await m.tapOn({ text: 'Photos' })
      await tapImportedPhoto(m, platform)
      const removeLabel = await until(
        'Native picker must read the selected photo and expose a removable draft attachment',
        async () =>
          strings(flatten(await m.hierarchy())).find(
            label => label.startsWith('Remove ') && !label.includes('reaction')
          ),
        30000
      )
      assert.equal(
        await composerValue(m),
        fixture.draft,
        'Reading an attachment preserves native multiline draft'
      )
      await photo('native-photo-picked')
      await tapVisibleControl(m, removeLabel)
      await until(
        'Removing a picked photo must clear its draft chip',
        async () =>
          !strings(flatten(await m.hierarchy())).includes(removeLabel)
            ? true
            : undefined
      )
      assert.equal(
        await composerValue(m),
        fixture.draft,
        'Removing a picked attachment preserves the native draft'
      )
      assert.deepEqual(
        await newPosts(),
        [],
        'Picker and native newline must not send automatically'
      )
      await photo('native-picker-cancel-and-multiline')
      if (fixture.oversizePhotoPath != null) {
        await m.addMedia({ files: [fixture.oversizePhotoPath] })
        await m.tapOn({ text: 'Attach' })
        await m.tapOn({ text: 'Photos' })
        await tapImportedPhoto(m, platform)
        await until(
          'Native metadata size guard must reject the over-limit photo',
          async () =>
            strings(flatten(await m.hierarchy())).find(label =>
              label.includes('is too large: files can be at most 100 MB.')
            ),
          30000
        )
        assert.equal(
          await composerValue(m),
          fixture.draft,
          'Oversize picker rejection preserves multiline draft'
        )
        assert(
          !strings(flatten(await m.hierarchy())).some(
            label => label.startsWith('Remove ') && !label.includes('reaction')
          ),
          'Oversize selection must not produce an attachment chip'
        )
        assert.deepEqual(
          await newPosts(),
          [],
          'Native size rejection must not send'
        )
        await photo('native-oversize-photo-error')
        pass(
          'actual native picker rejects a photo over100 MB without sending or discarding the draft'
        )
      }
      await m.tapOn({ id: 'chat-composer' })
      await m.eraseText({ characters: 2048 })
      pass(
        'native multiline Enter, file/photo cancellation, actual photo read and remove preserve draft without sending'
      )
      return
    }
    if (mode === 'picker-inspect') {
      stage = 'native-picker-inspection'
      assert(fixture.photoPath != null, 'Private synthetic photo path required')
      await m.addMedia({ files: [fixture.photoPath] })
      await open()
      await m.tapOn({ id: 'chat-composer' })
      await m.inputText({ text: fixture.draft })
      await m.tapOn({ text: 'Attach' })
      await m.tapOn({ text: 'Photos' })
      await m.assertVisible({ text: 'Photos', timeout: 30000 })
      writeFileSync(
        ctx.artifact(`${platform}-native-picker-hierarchy.json`),
        JSON.stringify(await m.hierarchy(), null, 2)
      )
      writeFileSync(
        ctx.artifact(`${platform}-native-picker.xml`),
        await m.hierarchyRaw()
      )
      writeFileSync(
        ctx.artifact(`${platform}-native-picker.png`),
        await m.screenshot()
      )
      console.log(
        JSON.stringify({
          platform,
          pickerLabels: strings(flatten(await m.hierarchy()))
        })
      )
      return
    }
    if (['reply-probe', 'reply-capture'].includes(mode)) {
      stage = 'S7-exact-row-reply'
      await open()
      const draftBefore = await composerValue(m)
      const rowId = `chat-message-${fixture.originalMessageIds[0]}`
      await physicalMessageHold(m, rowId, fixture.targetText, 550)
      await m.assertVisible({ text: 'Reply', timeout: 10000 })
      await tapStableControl(m, 'Reply')
      const context = await until(
        'Replying to the exact original message row must open composer context',
        async () =>
          strings(flatten(await m.hierarchy())).find(label =>
            label.startsWith('Replying to ')
          ),
        15000
      )
      writeFileSync(
        ctx.artifact(`${platform}-m4-reply-probe-hierarchy.json`),
        JSON.stringify(await m.hierarchy(), null, 2)
      )
      await m.assertVisible({ text: 'Cancel reply', timeout: 10000 })
      await photo(mode === 'reply-capture' ? 'replies-after' : 'reply-probe')
      assert(
        context != null,
        'Replying to the exact original message row must open composer context'
      )
      await tapVisibleControl(m, 'Cancel reply')
      assert.equal(
        await composerValue(m),
        draftBefore,
        'Cancel must preserve the current draft exactly'
      )
      pass(
        'exact original native row Reply opens composer preview/Cancel and Cancel preserves the draft'
      )
      return
    }
    if (mode === 'return-key') {
      stage = 'native-explicit-return-key'
      await scopedOpen(fixture.conversationId, fixture.targetText)
      const prior = await composerValue(m)
      const before = await current()
      assert(
        before.canPost && !before.locked && !before.closed,
        'Explicit Return test requires a normal writable retained conversation'
      )
      const marker = `Native key ${Date.now()}`
      await m.tapOn({ id: 'chat-composer' })
      if (prior.length > 0) await clearNativeComposer(m, prior)
      await m.inputText({ text: marker })
      const keyPressedAt = Date.now()
      await m.pressKey({ key: 'ENTER' })
      await m.inputText({ text: 'Next line' })
      const expected = marker + '\nNext line'
      assert.equal(
        await composerValue(m),
        expected,
        'A documented native Enter key must insert a newline without sending'
      )
      const posts = (
        await api.chatMessages(fixture.conversationId, {
          after: before.lastSeq,
          limit: 100
        })
      ).filter(row => row.kind === 'post')
      assert.equal(
        posts.length,
        0,
        'The native Enter key must create no encrypted post'
      )
      await photo('explicit-native-return-newline')
      if (platform === 'android') {
        // The optimized accessibility Clear command can leave a controlled
        // native input unchanged; real Delete keys retain normal edit events.
        let deleteKeys = expected.length
        while (deleteKeys-- > 0) await m.pressKey({ key: 'BACKSPACE' })
      } else await m.eraseText({ characters: expected.length })
      if (prior !== '') await m.inputText({ text: prior })
      assert.equal(
        await composerValue(m),
        prior,
        'Explicit Return test must restore its prior unsent draft'
      )
      results.explicitReturn = {
        documentedMaestroKey: 'ENTER',
        keyPressedAt,
        newlineInserted: true,
        newPostCount: 0,
        priorDraftRestored: true,
        conversationId: fixture.conversationId,
        actorUserId: fixture.actor.userId
      }
      pass(
        'documented native Enter inserts a newline, creates no encrypted post and restores the prior draft'
      )
      return
    }
    if (mode === 'reply-send') {
      stage = 'native-current-reply-send-and-own-permissions'
      assert(fixture.nativeReplyText != null, 'Private reply text is required')
      await open()
      const originalId = fixture.originalMessageIds[0]
      await physicalMessageHold(
        m,
        `chat-message-${originalId}`,
        fixture.targetText,
        550
      )
      await tapStableControl(m, 'Reply')
      await m.assertVisible({ text: 'Cancel reply', timeout: 10000 })
      const body = `${fixture.nativeReplyText} ${Date.now()}`
      await m.tapOn({ id: 'chat-composer' })
      await m.eraseText({ characters: 8192 })
      await m.inputText({ text: body })
      const before = await current()
      await tapStableControl(m, 'Send')
      await m.assertVisible({ text: body, timeout: 60000 })
      const acknowledged = await until(
        'The unique own native reply must be acknowledged',
        async () => {
          const next = await current()
          return next.lastPostId !== before.lastPostId &&
            next.lastSeq > before.lastSeq
            ? next
            : undefined
        }
      )
      const added = await api.chatMessages(fixture.conversationId, {
        after: before.lastSeq,
        limit: 100
      })
      const posts = added.filter(row => row.kind === 'post')
      assert.equal(
        posts.length,
        1,
        'One native reply press must create exactly one new encrypted post'
      )
      assert.equal(posts[0].senderUserId, fixture.actor.userId)
      assert.equal(posts[0].id, acknowledged.lastPostId)
      assert.equal(
        await composerValue(m),
        '',
        'Successful native reply must clear only its submitted text'
      )
      await m.assertNotVisible({ text: 'Cancel reply', timeout: 1000 })
      assert(
        !JSON.stringify(added).includes(body),
        'Native reply plaintext must be absent from authenticated envelopes'
      )
      await revealMessage(fixture.conversationId, posts[0].id)
      await physicalMessageHold(m, `chat-message-${posts[0].id}`, body, 550)
      // The keyboard stays up after the send, and the menu fits above it:
      // on a Galaxy its last actions are scrolled into view.
      for (const action of ['Reply', 'Edit', 'Copy', 'Delete']) {
        await revealMenuAction(action)
        await m.assertVisible({ text: action, timeout: 10000 })
      }
      await photo('own-message-actions-after')
      await m.tapOnPoint({ point: '5%,15%' })
      results.replySend = {
        beforeSeq: before.lastSeq,
        afterSeq: acknowledged.lastSeq,
        newPostId: posts[0].id,
        newPostCount: posts.length,
        senderMatches: true,
        submittedTextAndContextCleared: true,
        ownDeleteAvailable: true,
        ownEditAvailable: true,
        protectedPostsNotDeleted: true
      }
      pass(
        'one unique encrypted native reply clears its submitted draft and exposes the allowed own-message actions'
      )
      return
    }
    if (mode === 'messages') {
      stage = 'S6-message-actions'
      console.log(
        '$ S6 native message holds, quick reactions, Copy and blur; S7 reply inset/jump; S8 personal pin result'
      )
      await open()
      const originalMessages = await messageHistory(fixture.conversationId)
      const original = originalMessages.find(
        row => row.id === fixture.originalMessageIds[0]
      )
      assert(
        original != null,
        'Original selected fixture post must remain present'
      )
      const originalId = original.id
      const sender =
        (await api.chatMembers(fixture.conversationId)).find(
          row => row.userId === original.senderUserId
        )?.shortName ?? 'Former member'
      const pinsBefore = await api.chatPins(fixture.conversationId)
      const wasPinned = pinsBefore.some(row => row.messageId === original.id)
      async function messageHold(duration: number): Promise<void> {
        await revealMessage(fixture.conversationId, originalId)
        await physicalMessageHold(
          m,
          `chat-message-${originalId}`,
          fixture.targetText,
          duration
        )
      }
      async function messageMenu(): Promise<void> {
        await messageHold(550)
        await m.assertVisible({ text: 'Copy', timeout: 10000 })
      }
      try {
        await startRecording(`${platform}-chat-actions`)
      } catch (error) {
        assert(
          platform === 'ios' &&
            error instanceof Error &&
            error.message.includes('not supported'),
          'Recording failures must be an observed supported-platform limitation'
        )
        results.recording = {
          supported: false,
          reason: 'installed WDA driver rejects startRecording'
        }
        console.log(
          'INFO installed iOS WDA recording command unsupported; UI proof continues'
        )
      }
      await messageHold(250)
      assert(
        !strings(flatten(await m.hierarchy())).includes('Copy'),
        'Early native release must not recognize actions'
      )
      const movingNodes = flatten(await m.hierarchy())
      const movingRowId = `chat-message-${originalId}`
      const movingRow = movingNodes.find(node => node.id === movingRowId)
      assert(
        movingRow != null,
        'Actual selected row required for scroll cancellation'
      )
      const movingBody = flatten(movingRow).find(
        node =>
          node.text === fixture.targetText || node.label === fixture.targetText
      )?.bounds
      const movingViewport = messageViewport(movingNodes, movingRowId)
      assert(
        movingBody != null && movingViewport != null,
        'Actual message and viewport required'
      )
      const start = visibleBodyPoint(movingBody, movingViewport)
      assert(
        start != null,
        'The cancellation swipe must start on visible message text'
      )
      const endY =
        start.y - 80 >= movingViewport.y + 8
          ? start.y - 80
          : Math.min(start.y + 80, movingViewport.y + movingViewport.height - 8)
      await m.dragAndDrop({
        from: { point: `${start.x},${start.y}` },
        to: { point: `${start.x},${endY}` },
        holdDuration: 10,
        duration: 550
      })
      assert(
        !strings(flatten(await m.hierarchy())).includes('Copy'),
        'A moving native press must cancel message actions'
      )
      await m.assertNotVisible({ text: 'Copy', timeout: 1000 })
      await messageMenu()
      if (platform === 'android') {
        await m.back()
        await until(
          'Android Back must dismiss native message actions',
          async () =>
            !strings(flatten(await m.hierarchy())).includes('Copy')
              ? true
              : undefined
        )
        await messageMenu()
      }
      const quick = strings(flatten(await m.hierarchy())).filter(text =>
        text.startsWith('React with ')
      )
      assert.deepEqual(
        [...new Set(quick)],
        ['❤️', '👍', '👎', '😂', '😮', '😢'].map(
          emoji => `React with ${emoji}`
        ),
        'Exact six quick reactions in the approved order'
      )
      for (const label of [
        'Reply',
        'Copy',
        wasPinned ? 'Unpin' : 'Pin',
        'More emoji'
      ])
        await m.assertVisible({ text: label })
      await m.assertNotVisible({ text: 'Delete for everyone', timeout: 1000 })
      const ownMessage = original.senderUserId === fixture.actor.userId
      const edit = { text: '^Edit$', timeout: 3000 }
      if (ownMessage) await m.assertVisible(edit)
      else await m.assertNotVisible(edit)
      for (const label of ['Report', 'Block', 'Report and Block']) {
        const control = { text: '^' + label + '$', timeout: 3000 }
        if (ownMessage) await m.assertNotVisible(control)
        else await m.assertVisible(control)
      }
      if (!ownMessage && !target.canModerate)
        await m.assertNotVisible({ text: 'Delete', timeout: 1000 })
      else {
        await revealMenuAction('Delete')
        await m.assertVisible({ text: 'Delete', timeout: 10000 })
      }
      await photo('message-actions-after')
      await dismissMessageSpotlight(m)
      await m.assertNotVisible({ text: 'Copy', timeout: 1000 })
      pass(
        'recognized native message menu, exact reactions and permission-filtered actions over blur'
      )
      stage = 'S6-copy'
      await messageMenu()
      await tapStableControl(m, 'Copy')
      await until('Copy must close the selected message menu', async () =>
        flatten(await m.hierarchy()).some(
          node => node.id === 'chat-message-spotlight'
        )
          ? undefined
          : true
      )
      await m.tapOn({ id: 'chat-composer' })
      await m.longPressOn({ id: 'chat-composer', duration: 650 })
      const paste = await until(
        'Native Paste popup did not appear',
        async () =>
          flatten(await m.hierarchy()).find(
            node =>
              (node.text === 'Paste' || node.label === 'Paste') &&
              node.bounds != null
          ),
        10000
      )
      assert(
        paste?.bounds != null,
        'The actual native Paste control must expose visible bounds'
      )
      await m.tapOnPoint({
        point: `${Math.round(paste.bounds.x + paste.bounds.width / 2)},${Math.round(paste.bounds.y + paste.bounds.height / 2)}`
      })
      const pasteLabels = strings(flatten(await m.hierarchy()))
      if (pasteLabels.includes('Allow Paste'))
        await m.tapOn({ text: 'Allow Paste' })
      assert.equal(
        await composerValue(m),
        fixture.targetText,
        'Native Copy must paste only the readable body without quoted context or metadata'
      )
      await m.eraseText({ characters: fixture.targetText.length })
      const remaining = await composerValue(m)
      if (remaining.length > 0) await clearNativeComposer(m, remaining)
      if (platform === 'android') await m.hideKeyboard()
      await tapVisibleControl(m, 'Back')
      await open()
      pass('native Copy round trip equals only the selected message body')
      stage = 'S8-pin-result'
      if (wasPinned) {
        await messageMenu()
        await tapStableControl(m, 'Unpin')
        await until('Native prior pin did not remove', async () =>
          !(await api.chatPins(fixture.conversationId)).some(
            row => row.messageId === originalId
          )
            ? true
            : undefined
        )
      }
      await messageMenu()
      await tapStableControl(m, 'Pin')
      await until('Personal native message pin did not persist', async () =>
        (await api.chatPins(fixture.conversationId)).some(
          row => row.messageId === original.id
        )
          ? true
          : undefined
      )
      await m.assertVisible({ text: 'Pinned message', timeout: 10000 })
      const count = (await api.chatPins(fixture.conversationId)).length
      await m.assertVisible({
        text: `Pinned messages: ${count}`,
        timeout: 10000
      })
      await photo('message-pins-after')
      await m.tapOn({ text: `Pinned messages: ${count}` })
      await m.assertVisible({ text: 'Pinned messages' })
      await m.assertVisible({ text: fixture.targetText })
      await photo('pinned-messages-after')
      await m.tapOn({ text: fixture.targetText })
      await m.assertVisible({ text: fixture.targetText })
      assert(
        !strings(flatten(await m.hierarchy())).includes('Pinned messages'),
        'Pinned-message modal must dismiss after activating its jump entry'
      )
      pass(
        'personal native pin badge/header/count and readable compact list jump'
      )
      stage = 'S7-original-reply'
      await reveal(
        m,
        { id: `chat-message-${fixture.originalMessageIds[1]}` },
        'DOWN'
      )
      await m.assertVisible({ text: fixture.replyText })
      await physicalMessageHold(
        m,
        `chat-message-${originalId}`,
        fixture.targetText,
        550
      )
      await tapVisibleControl(m, 'Reply')
      await m.assertVisible({ text: 'Cancel reply', timeout: 10000 })
      await photo('replies-after')
      await tapVisibleControl(m, 'Cancel reply')
      const quote = strings(flatten(await m.hierarchy())).find(
        text =>
          text.startsWith('Jump to message from ') &&
          text.includes(fixture.targetText)
      )
      assert(
        quote != null,
        'Original reply quote must expose sender, excerpt and jump action'
      )
      await m.tapOn({ text: quote })
      await m.assertVisible({ text: fixture.targetText })
      pass('original encrypted reply inset and native quote jump')
      if (recording) {
        await stopRecording()
        results.recording = { method: 'maestro-d startRecording/stopRecording' }
      }
      stage = 'S6-reaction-toggles'
      const rowId = `chat-message-${originalId}`
      async function waitForReaction(
        emoji: string,
        present: boolean
      ): Promise<void> {
        const label = `${emoji}, 1`
        await until(
          `Expected ${label} to be ${present ? 'visible on' : 'removed from'} the original message`,
          async () => {
            const nodes = flatten(await m.hierarchy())
            const row = nodes.find(node => node.id === rowId)
            const viewport = messageViewport(nodes, rowId)
            if (row?.bounds == null || viewport == null) return
            if (visibleBodyPoint(row.bounds, viewport) == null) return
            const chip = flatten(row).find(node =>
              strings([node]).includes(label)
            )
            if (!present) return chip == null ? true : undefined
            return chip?.bounds != null &&
              visibleBodyPoint(chip.bounds, viewport) != null
              ? true
              : undefined
          },
          platform === 'ios' ? 60000 : 30000
        )
      }
      for (const emoji of ['❤️', '👍', '👎', '😂', '😮', '😢']) {
        const before = (await api.chatConversations()).find(
          row => row.id === fixture.conversationId
        )!
        await messageMenu()
        await tapStableControl(m, `React with ${emoji}`)
        await waitForReaction(emoji, true)
        if (emoji === '❤️') {
          await physicalMessageHold(
            m,
            `chat-message-${originalId}`,
            `${emoji}, 1`,
            550
          )
          await until(
            'Nested reaction hold must select its message',
            async () => {
              const labels = strings(flatten(await m.hierarchy()))
              return labels.includes('Copy') && labels.includes('Reply')
                ? true
                : undefined
            },
            10000
          )
          await photo('reaction-chip-hold-actions')
          await dismissMessageSpotlight(m)
          await waitForReaction(emoji, true)
          pass(
            'physical nested reaction hold selects the message without toggling its reaction'
          )
        }
        await m.tapOn({
          text: `^${emoji}, 1$`,
          childOf: { id: `chat-message-${originalId}` }
        })
        await waitForReaction(emoji, false)
        const after = (await api.chatConversations()).find(
          row => row.id === fixture.conversationId
        )!
        assert.equal(
          after.lastPostId,
          before.lastPostId,
          'Reaction toggle must not replace post recency'
        )
        assert.equal(
          after.lastPostAt,
          before.lastPostAt,
          'Reaction toggle must not change post time'
        )
      }
      // Cancel reply restores the focused composer. Finish that keyboard
      // transition before opening the independent reaction picker.
      if (platform === 'android') await m.hideKeyboard()
      await messageMenu()
      await m.tapOn({ text: '^More emoji$' })
      await m.assertVisible({ text: 'More emoji', timeout: 10000 })
      await m.tapOn({ text: 'Cancel' })
      pass('all six native quick reaction toggles and More emoji picker')
      stage = 'S7-reply-composer'
      await messageMenu()
      const replyControl = flatten(await m.hierarchy()).find(
        node =>
          (node.text === 'Reply' || node.label === 'Reply') &&
          node.bounds != null
      )
      assert(
        replyControl?.bounds != null,
        'Actual visible native Reply control bounds required'
      )
      await m.tapOnPoint({
        point: `${Math.round(replyControl.bounds.x + replyControl.bounds.width / 2)},${Math.round(replyControl.bounds.y + replyControl.bounds.height / 2)}`
      })
      // The reply context names the actor's own post "You", as its quotes do.
      await m.assertVisible({
        text: `Replying to ${original.senderUserId === fixture.actor.userId ? 'You' : sender}`
      })
      await m.tapOn({ id: 'chat-composer' })
      await m.inputText({ text: fixture.draft })
      await m.tapOn({ text: 'Cancel reply' })
      assert(
        (await composerValue(m)).includes(fixture.draft),
        'Cancel reply must preserve unsent typed text'
      )
      await m.tapOn({ id: 'chat-composer' })
      await clearNativeComposer(m, await composerValue(m))
      assert(
        fixture.nativeReplyText != null,
        'Private synthetic outgoing reply text required'
      )
      await messageMenu()
      await tapVisibleControl(m, 'Reply')
      await m.tapOn({ id: 'chat-composer' })
      await m.inputText({ text: fixture.nativeReplyText })
      assert.equal(await composerValue(m), fixture.nativeReplyText)
      const beforeReply = await current()
      const previous = beforeReply.lastPostId
      const previousOwnPosts = new Set(
        (await api.chatMessages(fixture.conversationId))
          .filter(
            row =>
              row.kind === 'post' && row.senderUserId === fixture.actor.userId
          )
          .map(row => row.id)
      )
      await m.tapOn({ text: 'Send' })
      if (platform === 'android') await m.hideKeyboard()
      await m.assertVisible({ text: fixture.nativeReplyText, timeout: 60000 })
      await until('Native outgoing reply not observed', async () =>
        (await current()).lastPostId !== previous ? true : undefined
      )
      await m.assertNotVisible({ text: 'Cancel reply', timeout: 1000 })
      assert.equal(
        await composerValue(m),
        '',
        'Successful reply send clears the submitted text'
      )
      const envelopes = await api.chatMessages(fixture.conversationId, {
        after: beforeReply.lastSeq,
        limit: 100
      })
      assert.equal(
        envelopes.filter(
          row =>
            row.kind === 'post' &&
            row.senderUserId === fixture.actor.userId &&
            !previousOwnPosts.has(row.id)
        ).length,
        1,
        'A native reply button press must create exactly one own encrypted post'
      )
      assert(
        fixture.originalMessageIds.every(id =>
          originalMessages.some(row => row.id === id)
        ),
        'Original post and reply IDs preserved by native actions'
      )
      assert(
        !JSON.stringify(envelopes).includes(fixture.nativeReplyText),
        'Reply plaintext must be absent from authenticated API envelopes'
      )
      results.nativeReplyPostId = (await current()).lastPostId
      const ownReplyId = results.nativeReplyPostId as string
      await revealMessage(fixture.conversationId, ownReplyId)
      await physicalMessageHold(
        m,
        `chat-message-${ownReplyId}`,
        fixture.nativeReplyText,
        550
      )
      for (const action of ['Reply', 'Edit', 'Copy', 'Delete'])
        await m.assertVisible({ text: action, timeout: 10000 })
      results.messagePermissionMatrix = {
        receivedDeleteAvailable: target.canModerate,
        ownDeleteAvailable: true,
        ownEditAvailable: true,
        protectedMessagesNotDeleted: true
      }
      await photo('own-message-actions-after')
      await dismissMessageSpotlight(m)
      pass(
        'native reply Cancel keeps draft; successful encrypted reply send clears context exactly once'
      )
      if (!(fixture.initialMessagePinned ?? wasPinned)) {
        await messageMenu()
        await tapStableControl(m, 'Unpin')
        await until('Personal pin cleanup did not persist', async () =>
          !(await api.chatPins(fixture.conversationId)).some(
            row => row.messageId === original.id
          )
            ? true
            : undefined
        )
      }
      results.finalMessageIds = envelopes
        .filter(row => row.kind === 'post')
        .map(row => row.id)
      return
    }
    if (['retention', 'top-retention'].includes(mode)) {
      stage = 'S4-scroll-fixture'
      // The legacy runner could replay a recorded reading position; every
      // scenario here makes its own.
      const reading = undefined as
        | {
            conversationId: string
            firstMessageId: string
            firstBody: string
            followingMessageId: string
            followingBody: string
            expectedFirstRowHeight?: number
          }
        | undefined
      const readingAppend: boolean = false
      const readingWarm: boolean = false
      const diagnosticCheckpoint: boolean = false
      async function dismissKeyboard(): Promise<void> {
        if (platform === 'ios') {
          let raw = Buffer.from(await m.hierarchyRaw()).toString('utf8')
          if (raw.includes('<XCUIElementTypeKeyboard ')) {
            // WDA hideKeyboard inserts Return in multiline inputs. Normal
            // Back/reopen blurs the composer before measuring reading position.
            await tapVisibleControl(m, 'Back')
            await scopedOpen(dm!.id, candidate!.shortName)
            await m.assertVisible({ id: 'chat-composer', timeout: 60000 })
            raw = Buffer.from(await m.hierarchyRaw()).toString('utf8')
          }
          assert(
            !raw.includes('<XCUIElementTypeKeyboard '),
            'Native keyboard must be hidden before comparing reading positions'
          )
        } else await m.hideKeyboard()
      }
      const peer = fixture.peers?.[0]
      assert(peer != null, 'A supplied synthetic DM peer is required')
      const candidate = (await api.dmCandidates()).find(
        row => row.userId === peer.userId
      )
      assert(
        candidate != null,
        'Supplied peer must remain a normal permitted candidate'
      )
      let dm: ChatConversation | undefined
      for (const row of await api.chatConversations()) {
        if (
          (reading == null || row.id === reading.conversationId) &&
          row.kind === 'dm' &&
          row.memberCount === 2 &&
          (await api.chatMembers(row.id)).some(
            member => member.userId === peer.userId
          )
        )
          dm = row
      }
      assert(
        dm != null,
        'The earlier normal UI-created DM must remain available'
      )
      await scopedOpen(dm.id, candidate.shortName)
      await m.assertVisible({ id: 'chat-composer', timeout: 60000 })
      const longPost = `Native retention ${Date.now()}\n${Array.from(
        { length: 24 },
        (_, index) => `${fixture.probePost} ${index + 1}`
      ).join('\n')}`
      const top = mode === 'top-retention'
      /**
       * Taps Send until the DM's latest post moves past `previousId`. A tap
       * as Send first appears can be lost on a physical iPhone: the draft
       * stays, Send stays enabled, and no failure notice shows. Send is
       * disabled while a post is in flight and gone once it lands, so a
       * repeat tap never posts twice.
       */
      const sendUntilPosted = async (
        description: string,
        previousId: string | null | undefined
      ): Promise<ChatConversation> => {
        let taps = 0
        let tappedAt = 0
        return await until(
          description,
          async () => {
            const row = (await api.chatConversations()).find(
              item => item.id === dm.id
            )
            if (row?.lastPostId != null && row.lastPostId !== previousId)
              return row
            if (taps < 3 && Date.now() - tappedAt > 8000) {
              const raw = Buffer.from(await m.hierarchyRaw()).toString('utf8')
              const control =
                /<[^>]*(?:name|resource-id|identifier)="[^"]*chat-send"[^>]*>/.exec(
                  raw
                )?.[0]
              if (control != null && !/\benabled="false"/.test(control)) {
                await tapStableControl(m, 'Send')
                taps += 1
                tappedAt = Date.now()
              }
            }
            return undefined
          },
          45000
        )
      }
      let anchorId: string
      let spacerId: string | undefined
      const spacerBody = `Reading spacer ${Date.now()}\n${Array.from({ length: 6 }, (_, index) => `Spacer line ${index + 1}`).join('\n')}`
      if (!top) {
        const previousPostId = dm.lastPostId
        await m.tapOn({ id: 'chat-composer' })
        await typeLines(m, longPost)
        await m.tapOn({ text: 'Send' })
        const acknowledged = await until(
          'Native scroll fixture post was not delivered',
          async () => {
            const row = (await api.chatConversations()).find(
              item => item.id === dm.id
            )
            return row?.lastPostId != null && row.lastPostId !== previousPostId
              ? row
              : undefined
          }
        )
        anchorId = acknowledged.lastPostId!
        await reveal(m, { id: `chat-message-${anchorId}` }, 'DOWN')
        await m.assertVisible({ text: longPost, timeout: 10000 })
      } else {
        let first = (await api.chatMessages(dm.id)).find(
          message => message.kind === 'post' && message.clearedAt == null
        )
        if (first == null) {
          const marker = `Zero reading marker ${Date.now()}`
          await m.tapOn({ id: 'chat-composer' })
          await m.inputText({ text: marker })
          const posted = await sendUntilPosted(
            'Normal owned zero marker must be delivered',
            undefined
          )
          first = (await api.chatMessages(dm.id)).find(
            message => message.id === posted.lastPostId
          )
        }
        assert(
          first != null,
          'Existing readable first post required for explicit-zero proof'
        )
        anchorId = first.id
        if (reading != null)
          assert.equal(
            anchorId,
            reading.firstMessageId,
            'Exact existing first post required for zero-position reproduction'
          )
        await dismissKeyboard()
        const previousId = (await api.chatConversations()).find(
          item => item.id === dm.id
        )?.lastPostId
        if (reading == null || readingAppend) {
          const padding = `Zero reading padding ${Date.now()}\n${Array.from({ length: 36 }, (_, index) => `Owned padding line ${index + 1}`).join('\n')}`
          await m.tapOn({ id: 'chat-composer' })
          await typeLines(m, padding)
          await sendUntilPosted(
            'Normal zero fixture must have enough content to distinguish top from newest',
            previousId
          )
        }
      }
      await dismissKeyboard()
      if (!top && platform === 'android') {
        await m.tapOn({ id: 'chat-composer' })
        await m.inputText({ text: spacerBody })
        await tapVisibleControl(m, 'Send')
        const spacer = await until(
          'Normal owned spacer post must be acknowledged',
          async () => {
            const row = (await api.chatConversations()).find(
              item => item.id === dm.id
            )
            return row?.lastPostId != null && row.lastPostId !== anchorId
              ? row
              : undefined
          }
        )
        spacerId = spacer.lastPostId!
        await dismissKeyboard()
      }
      results.retentionFixture = {
        conversationId: dm.id,
        anchorId,
        spacerId,
        top
      }
      await m.tapOn({ id: 'chat-composer' })
      await m.inputText({ text: fixture.draft })
      await dismissKeyboard()
      if (top) {
        if (reading != null) {
          await until(
            'Exact first body must reach explicit zero through the message pane',
            async () => {
              const nodes = flatten(await m.hierarchy())
              const pane = nodes.find(
                node =>
                  node.type?.includes('ScrollView') === true &&
                  node.bounds != null &&
                  flatten(node).some(
                    child => child.id?.startsWith('chat-message-') === true
                  )
              )?.bounds
              assert(
                pane != null,
                'Actual message pane required for explicit-zero preparation'
              )
              const row = nodes.find(
                node => node.id === `chat-message-${anchorId}`
              )
              const body =
                row == null
                  ? undefined
                  : flatten(row).find(
                      node =>
                        node.text === reading.firstBody ||
                        node.label === reading.firstBody
                    )?.bounds
              if (
                body != null &&
                body.height > 0 &&
                body.y >= pane.y &&
                row?.bounds != null &&
                row.bounds.y >= pane.y &&
                (reading.expectedFirstRowHeight == null ||
                  row.bounds.height >= reading.expectedFirstRowHeight - 2) &&
                row.bounds.y - pane.y < 40
              )
                return true
              const x = Math.round(pane.x + pane.width * 0.5)
              await m.dragAndDrop({
                from: {
                  point: `${x},${Math.round(pane.y + pane.height * 0.25)}`
                },
                to: { point: `${x},${Math.round(pane.y + pane.height * 0.8)}` },
                holdDuration: 10,
                duration: 400
              })
              return undefined
            },
            90000
          )
        } else {
          await reveal(m, { id: `chat-message-${anchorId}` })
          // On iOS a swipe's duration is a hold before the drag: under the
          // bubble's 500 ms long press, so no message spotlight opens.
          for (let index = 0; index < 3; index += 1)
            await m.swipe({ direction: 'DOWN', duration: 200 })
        }
      } else if (spacerId != null) {
        await reveal(m, { id: `chat-message-${spacerId}` }, 'DOWN')
        const nodes = flatten(await m.hierarchy())
        const viewport = nodes.find(
          node =>
            node.type?.includes('ScrollView') === true &&
            node.bounds != null &&
            flatten(node).some(child => child.id === `chat-message-${spacerId}`)
        )?.bounds
        assert(
          viewport != null,
          'Actual message pane required for spacer reading preparation'
        )
        const x = Math.round(viewport.x + viewport.width * 0.5)
        await m.dragAndDrop({
          from: {
            point: `${x},${Math.round(viewport.y + viewport.height * 0.3)}`
          },
          to: {
            point: `${x},${Math.round(viewport.y + viewport.height * 0.47)}`
          },
          holdDuration: 10,
          duration: 400
        })
      } else {
        // A direction swipe on iOS is WDA's press(forDuration:thenDragTo:),
        // which holds the whole duration first: 600 ms on the long post is a
        // long press (500 ms) and opens the message spotlight. Drag after a
        // short hold, a short way, so the reader stays inside the long post.
        const viewport = flatten(await m.hierarchy()).find(
          node =>
            node.type?.includes('ScrollView') === true &&
            node.bounds != null &&
            flatten(node).some(child => child.id === `chat-message-${anchorId}`)
        )?.bounds
        assert(
          viewport != null,
          'Actual message pane required for reading preparation'
        )
        const x = Math.round(viewport.x + viewport.width * 0.5)
        await m.dragAndDrop({
          from: {
            point: `${x},${Math.round(viewport.y + viewport.height * 0.3)}`
          },
          to: {
            point: `${x},${Math.round(viewport.y + viewport.height * 0.47)}`
          },
          holdDuration: 10,
          duration: 400
        })
      }
      if (top && reading != null) {
        const paneNow = async (): Promise<Bounds> =>
          await until(
            'Same actual message pane required',
            async () =>
              flatten(await m.hierarchy()).find(
                node =>
                  node.type?.includes('ScrollView') === true &&
                  node.bounds != null &&
                  flatten(node).some(
                    child => child.id?.startsWith('chat-message-') === true
                  )
              )?.bounds
          )
        const pullToBoundary = async (): Promise<void> => {
          const pane = await paneNow()
          const x = Math.round(pane.x + pane.width * 0.5)
          await m.dragAndDrop({
            from: { point: `${x},${Math.round(pane.y + pane.height * 0.25)}` },
            to: { point: `${x},${Math.round(pane.y + pane.height * 0.8)}` },
            holdDuration: 10,
            duration: 400
          })
        }
        await pullToBoundary()
        await pullToBoundary()
        if (readingWarm) {
          const pane = await paneNow()
          const x = Math.round(pane.x + pane.width * 0.5)
          const from = { x, y: Math.round(pane.y + pane.height * 0.65) }
          const to = { x, y: Math.round(pane.y + pane.height * 0.54) }
          await m.dragAndDrop({
            from: { point: `${from.x},${from.y}` },
            to: { point: `${to.x},${to.y}` },
            holdDuration: 10,
            duration: 400
          })
          await new Promise(resolve => setTimeout(resolve, 800))
          results.zeroWarmPreparation = {
            pane,
            from,
            to,
            at: Date.now(),
            rows: flatten(await m.hierarchy())
              .filter(
                node =>
                  node.id === `chat-message-${reading.firstMessageId}` ||
                  node.id === `chat-message-${reading.followingMessageId}`
              )
              .map(node => ({ id: node.id, bounds: node.bounds }))
          }
          await tapVisibleControl(m, 'Back')
          await scopedOpen(fixture.conversationId, fixture.targetText)
          await tapVisibleControl(m, 'Back')
          await scopedOpen(dm.id, candidate.shortName)
          await dismissKeyboard()
          // Under the bubble's 500 ms long press on iOS (see above).
          for (let index = 0; index < 3; index++)
            await m.swipe({ direction: 'DOWN', duration: 200 })
        }
      }
      await new Promise(resolve => setTimeout(resolve, 800))
      const beforeNodes = flatten(await m.hierarchy())
      const anchorRow = beforeNodes.find(
        node => node.id === `chat-message-${anchorId}`
      )
      const anchor = top
        ? anchorRow
        : anchorRow == null
          ? undefined
          : flatten(anchorRow).find(
              node => node.text === longPost || node.label === longPost
            )
      assert(
        anchor?.bounds != null,
        'Scroll fixture message must expose native bounds'
      )
      const beforeY = anchor.bounds.y
      const firstBodyBefore =
        reading == null || anchorRow == null
          ? undefined
          : flatten(anchorRow).find(
              node =>
                node.text === reading.firstBody ||
                node.label === reading.firstBody
            )?.bounds
      const followingBefore =
        reading == null
          ? undefined
          : beforeNodes.find(
              node => node.id === `chat-message-${reading.followingMessageId}`
            )?.bounds
      const messageViewport = beforeNodes.find(
        node =>
          node.type?.includes('ScrollView') === true &&
          node.bounds != null &&
          flatten(node).some(child => child.id === `chat-message-${anchorId}`)
      )?.bounds
      assert(messageViewport != null, 'Actual native message viewport required')
      if (reading != null) {
        assert(
          firstBodyBefore != null && followingBefore != null,
          'Exact first body and following row must be visible before zero-position switch'
        )
        assert(
          firstBodyBefore.y >= messageViewport.y &&
            firstBodyBefore.y + firstBodyBefore.height <=
              messageViewport.y + messageViewport.height,
          'Zero-position proof requires the complete first body inside the pane'
        )
        results.zeroReadingGeometry = { firstBodyBefore, followingBefore }
      }
      const spacer =
        spacerId == null
          ? undefined
          : beforeNodes.find(node => node.id === `chat-message-${spacerId}`)
      const spacerText =
        spacer == null
          ? undefined
          : flatten(spacer).find(
              node => node.text === spacerBody || node.label === spacerBody
            )?.bounds
      assert(
        !beforeNodes.some(node => node.id === 'chat-message-spotlight'),
        'Reading preparation must not open the message spotlight'
      )
      // The pane runs under the conversation header: its visible top is the
      // header's foot, and at zero no other post starts above the first.
      const headerBack = beforeNodes.find(
        node =>
          (node.text === 'Back' || node.label === 'Back') &&
          node.bounds != null &&
          node.bounds.y < messageViewport.y + messageViewport.height / 4
      )?.bounds
      const visibleTop = Math.max(
        messageViewport.y,
        headerBack == null ? 0 : headerBack.y + headerBack.height
      )
      const postsAbove = beforeNodes.filter(
        node =>
          node.id?.startsWith('chat-message-msg_') === true &&
          node.id !== `chat-message-${anchorId}` &&
          node.bounds != null &&
          node.bounds.y < beforeY &&
          node.bounds.y + node.bounds.height > visibleTop
      ).length
      assert(
        top
          ? beforeY >= visibleTop - 2 &&
              beforeY - visibleTop < 80 &&
              postsAbove === 0
          : spacerId != null
            ? beforeY <= messageViewport.y + 2 &&
              spacerText != null &&
              spacerText.y > messageViewport.y + 40 &&
              spacerText.y < messageViewport.y + messageViewport.height - 40
            : beforeY < messageViewport.y,
        top
          ? `Explicit zero must show the first post at the top of its message viewport (post ${beforeY}, visible top ${visibleTop}, pane ${messageViewport.y}, posts above ${postsAbove})`
          : 'Positive reading proof must start partway through the unique long post'
      )
      results.messageOffsetAnchor = {
        messageId: anchorId,
        beforeY,
        messageHeight: anchor.bounds.height,
        beforeComposer: beforeNodes.find(node => node.id === 'chat-composer')
          ?.bounds,
        settledMs: 800,
        explicitZero: top,
        messageViewport,
        spacerId,
        spacerBefore: spacerText
      }
      await photo(`${top ? 'top-' : ''}scroll-retention-before-switch`)
      if (diagnosticCheckpoint) {
        writeFileSync(
          ctx.artifact(`${platform}-immediate-before-back.png`),
          await m.screenshot()
        )
        const snapshotStartedAt = Date.now()
        const nodes = flatten(await m.hierarchy())
        const row = nodes.find(node => node.id === `chat-message-${anchorId}`)
        const body = top
          ? row
          : row == null
            ? undefined
            : flatten(row).find(
                node => node.text === longPost || node.label === longPost
              )
        const back = nodes.find(
          node =>
            (node.text === 'Back' || node.label === 'Back') &&
            node.bounds != null
        )?.bounds
        assert(
          back != null && body?.bounds != null,
          'Immediate real Back/anchor bounds required for diagnostic'
        )
        results.immediateBeforeBack = {
          snapshotStartedAt,
          snapshotCompletedAt: Date.now(),
          messageId: anchorId,
          body: body.bounds,
          row: row?.bounds,
          composer: nodes.find(node => node.id === 'chat-composer')?.bounds,
          back
        }
        await m.tapOnPoint({
          point: `${Math.round(back.x + back.width / 2)},${Math.round(back.y + back.height / 2)}`
        })
        results.actualBackCompletedAt = Date.now()
      } else await tapVisibleControl(m, 'Back')
      await scopedOpen(fixture.conversationId, fixture.targetText)
      assert(
        !(await composerValue(m)).includes(fixture.draft),
        'A different conversation must not inherit the DM draft'
      )
      await tapVisibleControl(m, 'Back')
      await scopedOpen(dm.id, candidate.shortName)
      await m.assertVisible({ id: 'chat-composer', timeout: 60000 })
      await dismissKeyboard()
      assert(
        (await composerValue(m)).includes(fixture.draft),
        'The DM must restore its own unsent draft after switching'
      )
      await new Promise(resolve => setTimeout(resolve, 800))
      const afterNodes = flatten(await m.hierarchy())
      const afterRow = afterNodes.find(
        node => node.id === `chat-message-${anchorId}`
      )
      const afterAnchor = top
        ? afterRow
        : afterRow == null
          ? undefined
          : flatten(afterRow).find(
              node => node.text === longPost || node.label === longPost
            )
      assert(
        afterAnchor?.bounds != null,
        'Restored scroll fixture anchor must remain available'
      )
      results.messageOffsetAnchor = {
        ...(results.messageOffsetAnchor as object),
        afterY: afterAnchor.bounds.y,
        afterComposer: afterNodes.find(node => node.id === 'chat-composer')
          ?.bounds,
        delta: afterAnchor.bounds.y - beforeY
      }
      if (reading != null) {
        const firstBodyAfter =
          afterRow == null
            ? undefined
            : flatten(afterRow).find(
                node =>
                  node.text === reading.firstBody ||
                  node.label === reading.firstBody
              )?.bounds
        const followingAfter = afterNodes.find(
          node => node.id === `chat-message-${reading.followingMessageId}`
        )?.bounds
        results.zeroReadingGeometry = {
          ...(results.zeroReadingGeometry as object),
          firstBodyAfter,
          followingAfter
        }
        assert(
          firstBodyAfter != null &&
            followingAfter != null &&
            firstBodyBefore != null &&
            followingBefore != null,
          'The complete first body and same following row must remain after reopening zero position'
        )
        assert(
          Math.abs(firstBodyAfter.y - firstBodyBefore.y) <= 10 &&
            Math.abs(firstBodyAfter.height - firstBodyBefore.height) <= 2,
          'Zero restoration must preserve full first-body bounds rather than a clipped row anchor'
        )
        assert(
          Math.abs(followingAfter.y - followingBefore.y) <= 10,
          'Zero restoration must preserve the same following-bubble boundary'
        )
      }
      assert(
        Math.abs(afterAnchor.bounds.y - beforeY) <= 10,
        'Conversation switch must restore the same message position'
      )
      if (spacerId != null) {
        const afterSpacer = afterNodes.find(
          node => node.id === `chat-message-${spacerId}`
        )
        const afterSpacerText =
          afterSpacer == null
            ? undefined
            : flatten(afterSpacer).find(
                node => node.text === spacerBody || node.label === spacerBody
              )?.bounds
        assert(
          afterSpacerText != null && spacerText != null,
          'Same visible spacer must remain after restoring the unique clipped target'
        )
        results.messageOffsetAnchor = {
          ...(results.messageOffsetAnchor as object),
          afterHeight: afterAnchor.bounds.height,
          spacerAfter: afterSpacerText
        }
        assert(
          Math.abs(afterSpacerText.y - spacerText.y) <= 10 &&
            Math.abs(afterAnchor.bounds.height - anchor.bounds.height) <= 10,
          'Clipped native target and its visible spacer boundary must retain the exact reading position'
        )
      }
      await photo(`${top ? 'top-' : ''}scroll-retention-after-switch`)
      await m.tapOn({ id: 'chat-composer' })
      await m.eraseText({ characters: 2048 })
      await tapVisibleControl(m, 'Back')
      pass(
        'native message position and independent draft restored after Back and conversation switch'
      )
      return
    }
    if (mode === 'bands') {
      stage = 'S2-fixture-dms'
      console.log(
        '$ S2 create supplied synthetic adult DMs through UI; preserve original group messages'
      )
      assert(
        (fixture.peers?.length ?? 0) >= 2,
        'Two supplied synthetic adult peers required'
      )
      const candidates = await api.dmCandidates()
      const dms: Array<{ id: string; label: string }> = []
      for (const peer of fixture.peers!.slice(0, 2)) {
        const candidate = candidates.find(item => item.userId === peer.userId)
        assert(
          candidate != null,
          'Supplied peer must be an ordinary permitted DM candidate'
        )
        const existing = (await api.chatConversations()).filter(
          row => row.kind === 'dm'
        )
        await list()
        await reveal(m, { text: 'New message' })
        await m.tapOn({ text: 'New message' })
        await m.tapOn({ text: 'Name' })
        await typeFixtureText(m, candidate.shortName)
        await m.tapOn({ text: `Pick ${candidate.shortName}` })
        await m.tapOn({ text: 'Start conversation' })
        await m.assertVisible({ id: 'chat-composer', timeout: 60000 })
        await dismissNotificationAskOn(m)
        let created: string | undefined
        const afterCreate = await api.chatConversations()
        for (const row of [...afterCreate].sort(
          (a, b) =>
            Number(existing.some(item => item.id === a.id)) -
            Number(existing.some(item => item.id === b.id))
        )) {
          if (row.kind !== 'dm' || row.memberCount !== 2) continue
          if (
            (await api.chatMembers(row.id)).some(
              member => member.userId === peer.userId
            )
          ) {
            created = row.id
            break
          }
        }
        assert(
          created != null,
          'Normal UI-created DM must be visible to its authenticated participant'
        )
        dms.push({ id: created, label: candidate.shortName })
      }
      dms.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      const probe = dms[1]
      const empty = dms[0]
      await list()
      async function positions(
        entries: Array<{ id: string; label: string }>
      ): Promise<string[]> {
        if (!legacyRows) {
          const visibleRows = async (): Promise<{
            ids: string[]
            viewport: Bounds
          }> => {
            const tree = await m.hierarchy()
            const nodes = flatten(tree)
            const viewport = nodes.find(
              node =>
                node.type?.includes('ScrollView') === true &&
                node.bounds != null &&
                flatten(node).some(
                  child => child.id?.startsWith('chat-conversation-') === true
                )
            )?.bounds
            assert(viewport != null, 'Native list scroll viewport required')
            const ids = nodes
              .filter(
                node =>
                  node.id?.startsWith('chat-conversation-') === true &&
                  node.bounds != null &&
                  node.bounds.y + node.bounds.height > viewport.y &&
                  node.bounds.y < viewport.y + viewport.height
              )
              .sort((a, b) => a.bounds!.y - b.bounds!.y)
              .map(node => node.id!.slice('chat-conversation-'.length))
            return { ids, viewport }
          }
          const move = async (
            viewport: Bounds,
            down: boolean
          ): Promise<void> => {
            const x = Math.round(viewport.x + viewport.width * 0.5)
            const upper = Math.round(viewport.y + viewport.height * 0.25)
            const lower = Math.round(viewport.y + viewport.height * 0.75)
            await m.dragAndDrop({
              from: { point: `${x},${down ? upper : lower}` },
              to: { point: `${x},${down ? lower : upper}` },
              holdDuration: 10,
              duration: 400
            })
          }
          let prior = ''
          for (let count = 0; count < 15; count++) {
            const snapshot = await visibleRows()
            const key = snapshot.ids.join(',')
            if (key === prior) break
            prior = key
            await move(snapshot.viewport, true)
          }
          const seen: string[] = []
          prior = ''
          for (let count = 0; count < 20; count++) {
            const snapshot = await visibleRows()
            for (const id of snapshot.ids) if (!seen.includes(id)) seen.push(id)
            if (entries.every(entry => seen.includes(entry.id))) break
            const key = snapshot.ids.join(',')
            assert(
              key !== prior,
              'Native list ended before every required ordering row was observed'
            )
            prior = key
            await move(snapshot.viewport, false)
          }
          assert(
            entries.every(entry => seen.includes(entry.id)),
            'Every required row must be observed in the native list'
          )
          const wanted = seen.filter(id =>
            entries.some(entry => entry.id === id)
          )
          results.orderingScans = [
            ...((results.orderingScans as object[] | undefined) ?? []),
            {
              entries: entries.map(entry => entry.id),
              actualOrder: wanted,
              visibleStream: seen
            }
          ]
          return wanted
        }
        const nodes = flatten(await m.hierarchy())
        const rows = entries.map(entry => {
          const found = nodes.find(
            node =>
              (node.id === `chat-conversation-${entry.id}` ||
                node.text === entry.label ||
                node.label === entry.label) &&
              node.bounds != null
          )
          assert(
            found?.bounds != null,
            'All supplied ordering rows must be visible together'
          )
          return { id: entry.id, y: found.bounds.y }
        })
        return rows.sort((a, b) => a.y - b.y).map(row => row.id)
      }
      const initialDms = await api.chatConversations()
      const dmRows = dms.map(entry =>
        initialDms.find(row => row.id === entry.id)!
      )
      const expectedInitial = [...dms].sort((a, b) => {
        const aTime = Date.parse(
          dmRows.find(row => row.id === a.id)!.lastPostAt ?? ''
        )
        const bTime = Date.parse(
          dmRows.find(row => row.id === b.id)!.lastPostAt ?? ''
        )
        const difference =
          (Number.isFinite(bTime) ? bTime : 0) -
          (Number.isFinite(aTime) ? aTime : 0)
        return difference !== 0
          ? difference
          : a.id < b.id
            ? -1
            : a.id > b.id
              ? 1
              : 0
      })
      assert.deepEqual(
        await positions(dms),
        expectedInitial.map(row => row.id),
        'Initial DM order must follow post time and stable identifiers'
      )
      results.emptyTieChecked = dmRows.every(row => row.lastPostAt == null)
      pass(
        results.emptyTieChecked === true
          ? 'empty DM stable identifier tie order'
          : 'existing DM post order'
      )
      stage = 'S2-post-recency'
      console.log(
        '$ S2 send unique encrypted probe in new DM; react only to that probe; observe post-only recency'
      )
      await scopedOpen(probe.id, probe.label)
      const previousProbe = (await api.chatConversations()).find(
        row => row.id === probe.id
      )!
      const probeBody = `${fixture.probePost} ${Date.now()}`
      await m.tapOn({ id: 'chat-composer' })
      await m.inputText({ text: probeBody })
      await m.tapOn({ text: 'Send' })
      await m.assertVisible({ text: probeBody, timeout: 60000 })
      const posted = await until(
        'The new encrypted probe must be acknowledged as the latest post',
        async () => {
          const row = (await api.chatConversations()).find(
            row => row.id === probe.id
          )
          return row != null &&
            row.lastPostId !== previousProbe.lastPostId &&
            row.lastSeq > previousProbe.lastSeq
            ? row
            : undefined
        }
      )
      const postId = posted.lastPostId
      assert(
        postId != null && posted.lastPostAt != null,
        'New post must own post recency metadata'
      )
      await list()
      assert.deepEqual(
        await positions(dms),
        [probe.id, empty.id],
        'A new post must move its row inside the DM subgroup'
      )
      await scopedOpen(probe.id, probe.label)
      await physicalMessageHold(m, `chat-message-${postId}`, probeBody, 550)
      // A tap while the spotlight is still entering can be lost: tap again
      // only while the reaction is still offered and no chip has appeared.
      let reactTaps = 0
      await until(
        'Thumbs-up reaction chip must appear',
        async () => {
          const labels = strings(flatten(await m.hierarchy()))
          if (labels.includes('👍, 1')) return true
          if (reactTaps < 3 && labels.includes('React with 👍')) {
            await tapVisibleControl(m, 'React with 👍')
            reactTaps += 1
            await new Promise(resolve => setTimeout(resolve, 1500))
          }
          return undefined
        },
        20000
      )
      const next = (await api.chatConversations()).find(
        row => row.id === probe.id
      )!
      assert.equal(
        next.lastPostId,
        postId,
        'Reaction must not become the latest post'
      )
      assert.equal(
        next.lastPostAt,
        posted.lastPostAt,
        'Reaction must not change post time'
      )
      await m.tapOn({ text: '👍, 1' })
      await list()
      assert.deepEqual(
        await positions(dms),
        [probe.id, empty.id],
        'Reaction must leave ordering unchanged'
      )
      const otherGroup = (await api.chatConversations()).find(
        row => row.kind !== 'dm' && row.id !== fixture.conversationId
      )
      assert(
        otherGroup?.title != null,
        'A second scoped group required for the pinned-group band'
      )
      const changed = [
        { id: probe.id, label: probe.label, pinned: true },
        { id: otherGroup.id, label: otherGroup.title, pinned: true },
        {
          id: fixture.conversationId,
          label: fixture.conversationLabel,
          pinned: false
        }
      ]
      const before = await api.chatConversations()
      for (const row of changed) {
        const currentRow = before.find(item => item.id === row.id)!
        if (currentRow.preferences.pinned === row.pinned) continue
        await api.updateChatPreferences(row.id, { pinned: row.pinned })
        await until('Synthetic band pin did not persist', async () =>
          (await api.chatConversations()).find(item => item.id === row.id)
            ?.preferences.pinned === row.pinned
            ? true
            : undefined
        )
      }
      await api.updateChatPreferences(fixture.conversationId, {
        manualUnread: true
      })
      await until('Newer scoped group must remain marked unread', async () =>
        (await current()).preferences.manualUnread ? true : undefined
      )
      results.bandSetup = {
        normalAuthenticatedPersonalPreferences: true,
        physicalMenuCoveredSeparately: true,
        changed: changed.map(row => ({ id: row.id, pinned: row.pinned }))
      }
      await m.stopApp({ appId })
      await m.launchApp({
        appId,
        permissions: { all: 'unset' },
        ...(platform === 'ios'
          ? { environment: { TS_DECLARED_AGE_LOWER: '18' } }
          : {})
      })
      await list()
      const four = [
        probe,
        { id: otherGroup.id, label: otherGroup.title },
        empty,
        { id: fixture.conversationId, label: fixture.conversationLabel }
      ]
      assert.deepEqual(
        await positions(four),
        four.map(row => row.id),
        'Pinned DM, pinned group, unpinned DM, unpinned group must form four bands'
      )
      assert(
        (await current()).preferences.manualUnread,
        'Unread must not override the kind priority'
      )
      await photo('four-bands-after')
      pass(
        'four ordering bands observed in native UI and normal post/reaction preserve post recency'
      )
      for (const row of changed) {
        const old = before.find(item => item.id === row.id)!
        const now = (await api.chatConversations()).find(
          item => item.id === row.id
        )!
        if (old.preferences.pinned === now.preferences.pinned) continue
        await api.updateChatPreferences(row.id, {
          pinned: old.preferences.pinned
        })
      }
      await list()
      await open()
      const originals = await api.chatMessages(fixture.conversationId)
      assert(
        fixture.originalMessageIds.every(id =>
          originals.some(row => row.id === id)
        ),
        'Original group message IDs must remain unchanged'
      )
      results.fixtureDmIds = dms.map(row => row.id)
      results.probePostId = postId
      return
    }
    // The core path: each of its checks is a scenario of its own, which
    // starts from the list; with none named, all of them in order.
    const step = options.core
    const runs = (name: CoreStep): boolean => step == null || step === name
    if (runs('messages-readable')) {
      stage = 'S2-list'
      console.log(
        '$ S2 verify personal headings, supplied row and local readable history'
      )
      await reveal(m, { text: 'Chats' })
      await photo('list-after')
      await open()
      const messages = await api.chatMessages(fixture.conversationId)
      assert(
        fixture.originalMessageIds.every(id =>
          messages.some(row => row.id === id)
        ),
        'Original message identifiers must be preserved'
      )
      await photo('conversation-after')
      pass('original messages and reply remain readable with preserved IDs')
    }
    stage = 'S3-menu'
    await list()
    console.log(
      '$ S3 short hold, scrolling cancellation, recognized hold and outside/back dismissal'
    )
    if (runs('short-hold')) {
      stage = 'S3-short-hold'
      await hold(250)
      await noMenu()
      pass('short hold did not open the menu')
    }
    if (runs('moving-hold')) {
      await list()
      stage = 'S3-movement-cancel'
      const moving = await rowCenter()
      const listViewport = flatten(await m.hierarchy()).find(
        node =>
          node.type?.includes('ScrollView') === true &&
          node.bounds != null &&
          flatten(node).some(
            child => child.id === `chat-conversation-${fixture.conversationId}`
          )
      )?.bounds
      assert(
        listViewport != null,
        'Actual list viewport required for movement cancellation'
      )
      const endY =
        moving.y - 150 >= listViewport.y + 8 ? moving.y - 150 : moving.y + 150
      assert(
        endY > listViewport.y + 8 &&
          endY < listViewport.y + listViewport.height - 8,
        'The full physical cancellation movement must remain inside the list pane'
      )
      results.conversationMovementGesture = {
        from: moving,
        to: { x: moving.x, y: endY },
        viewport: listViewport,
        requestedHoldMs: 200,
        requestedMovementMs: 500,
        physicalDistance: Math.abs(endY - moving.y),
        issuedAt: Date.now()
      }
      await m.dragAndDrop({
        from: { point: `${moving.x},${moving.y}` },
        to: { point: `${moving.x},${endY}` },
        holdDuration: 200,
        duration: 500
      })
      await noMenu()
      pass('moving hold did not open the menu')
    }
    if (runs('outside-dismiss')) {
      await list()
      stage = 'S3-outside-dismiss'
      await menu()
      await photo('conversation-menu-after')
      await m.tapOnPoint({ point: '5%,15%' })
      await noMenu()
      pass('outside dismissal')
    }
    if (runs('back-dismiss')) {
      await list()
      stage = 'S3-back-dismiss'
      await menu()
      if (platform === 'android') await m.back()
      else await m.tapOnPoint({ point: '5%,15%' })
      await noMenu()
      pass('conversation menu gesture and dismissal')
    }
    if (runs('preferences')) {
      await list()
      stage = 'S3-preferences'
      console.log(
        '$ S3 personal pin and mute persist in authenticated observation and retained-app reload'
      )
      await menu()
      await m.tapOn({ text: target.preferences.pinned ? 'Unpin' : 'Pin' })
      await until('Pin preference did not persist', async () => {
        const next = await current()
        return next.preferences.pinned !== target.preferences.pinned
          ? next
          : undefined
      })
      await menu()
      await m.tapOn({ text: target.preferences.muted ? 'Unmute' : 'Mute' })
      await until('Mute preference did not persist', async () => {
        const next = await current()
        return next.preferences.muted !== target.preferences.muted
          ? next
          : undefined
      })
      const reads = await api.chatReads(fixture.conversationId)
      await menu()
      await m.tapOn({ text: 'Mark unread' })
      const unread = await until('Manual unread did not persist', async () => {
        const next = await current()
        return next.preferences.manualUnread ? next : undefined
      })
      await new Promise(resolve => setTimeout(resolve, 3500))
      assert(
        (await current()).preferences.manualUnread,
        'Automatic list activity must preserve manual unread'
      )
      const laterReads = await api.chatReads(fixture.conversationId)
      assert(
        laterReads.every(
          row =>
            row.seq >=
            (reads.find(before => before.userId === row.userId)?.seq ?? 0)
        ),
        'Public read cursors must never decrease'
      )
      assert.equal(
        (await current()).lastPostAt,
        target.lastPostAt,
        'Preferences must not change post recency'
      )
      results.manualUnreadRevision = unread.preferences.manualUnreadRevision
      await photo('preferences-after')
      await m.stopApp({ appId })
      await m.launchApp({
        appId,
        permissions: { all: 'unset' },
        ...(platform === 'ios'
          ? { environment: { TS_DECLARED_AGE_LOWER: '18' } }
          : {})
      })
      await list()
      assert(
        (await current()).preferences.manualUnread,
        'Reload must retain manual unread'
      )
      await open()
      await until('Deliberate open must acknowledge manual unread', async () =>
        !(await current()).preferences.manualUnread ? true : undefined
      )
      pass('personal preferences, unread and monotonic receipts')
    }
    if (runs('draft')) {
      // After the preferences check the conversation is already open.
      if (step === 'draft') await open()
      stage = 'S4-draft'
      console.log(
        '$ S4 unsent multiline draft survives back, reopen and safe orientation round trip'
      )
      await m.tapOn({ id: 'chat-composer' })
      await m.inputText({ text: fixture.draft })
      await m.hideKeyboard().catch(() => undefined)
      await tapVisibleControl(m, 'Back')
      await reveal(m, chatRow(fixture.conversationLabel))
      await open()
      assert(
        (await composerValue(m)).includes(fixture.draft),
        'Unsent multiline draft must survive back/reopen'
      )
      stage = 'S4-orientation'
      if (fixture.orientationPolicy === 'rotate') {
        await m.setOrientation({ orientation: 'LANDSCAPE' })
        await m.setOrientation({ orientation: 'PORTRAIT' })
        assert(
          (await composerValue(m)).includes(fixture.draft),
          'Orientation must preserve the draft'
        )
        results.orientation = { applicable: true, draftRetained: true }
      } else {
        assert.equal(
          fixture.orientationPolicy,
          'portrait-only',
          'Private fixture must identify the supported build orientation'
        )
        results.orientation = {
          applicable: false,
          reason: 'existing portrait-only native build policy'
        }
        console.log(
          'INFO native rotation unavailable under existing portrait-only build policy'
        )
      }
      await photo('draft-after')
      assert(
        !JSON.stringify(await api.chatConversations()).includes(fixture.draft),
        'Unsent private draft must not enter server listing metadata'
      )
      await m.tapOn({ id: 'chat-composer' })
      await m.eraseText({ characters: 2048 })
      await m.hideKeyboard().catch(() => undefined)
      await list()
      // Put back what the preferences check changed; alone, nothing changed.
      if (step == null) {
        await menu()
        await m.tapOn({ text: target.preferences.muted ? 'Mute' : 'Unmute' })
        await menu()
        await m.tapOn({ text: target.preferences.pinned ? 'Pin' : 'Unpin' })
      }
      await until(
        'Initial pin/mute preferences were not restored',
        async () => {
          const next = await current()
          return next.preferences.pinned === target.preferences.pinned &&
            next.preferences.muted === target.preferences.muted
            ? true
            : undefined
        }
      )
      pass('draft retention and cleanup')
    }
    results.finalMessageIds = (
      await api.chatMessages(fixture.conversationId)
    ).map(row => row.id)
  } catch (error) {
    bodyFailed = true
    const failurePrefix = `${platform}-m4-${mode}-failure`
    results.failure = { stage, proofPrefix: failurePrefix }
    let hierarchyAvailable = false
    const inspectionFailures: string[] = []
    try {
      writeFileSync(
        ctx.artifact(`${failurePrefix}-hierarchy.json`),
        JSON.stringify(await device.hierarchy(), null, 2)
      )
      hierarchyAvailable = true
    } catch {
      inspectionFailures.push('native hierarchy unavailable')
    }
    if (hierarchyAvailable) {
      try {
        writeFileSync(
          ctx.artifact(`${failurePrefix}.xml`),
          await device.hierarchyRaw()
        )
      } catch {
        inspectionFailures.push('raw native hierarchy unavailable')
      }
    }
    try {
      writeFileSync(
        ctx.artifact(`${failurePrefix}.png`),
        await device.screenshot()
      )
    } catch {
      inspectionFailures.push('native screenshot unavailable')
    }
    results.failureInspection = { hierarchyAvailable, inspectionFailures }
    if (error instanceof Error) {
      for (const value of hidden)
        if (value !== '')
          error.message = error.message.split(value).join('[private input]')
    }
    throw error
  } finally {
    // Settles whatever a failed body left held; a clear after the body's own
    // sends nothing.
    const relayClear: { failure?: { error: unknown } } = {}
    if (relay != null)
      await relay.control(['clear']).catch((error: unknown) => {
        relayClear.failure = { error }
        results.relayClearFailure =
          error instanceof Error ? error.message : String(error)
      })
    if (restorePendingPreferences != null) await restorePendingPreferences()
    if (recording) await stopRecording().catch(() => undefined)
    writeFileSync(
      ctx.artifact(`${platform}-m4-${mode}-results.json`),
      JSON.stringify(results, null, 2)
    )
    await world.stop()
    // A body that passed (or returned early) fails on rules it could not
    // clear, which would stay live on the stack; a body's own error is the
    // one that propagates.
    if (relayClear.failure != null && !bodyFailed)
      // eslint-disable-next-line no-unsafe-finally
      throw relayClear.failure.error
  }
}

/**
 * How the checks a mode passed differ from the legacy runner's `PASS`
 * lines for it, in order; a pattern stands for a line the run chooses
 * between. Empty when they agree.
 */
export function uncheckedLines(
  passed: string[],
  expected: Array<string | RegExp>
): string[] {
  const problems: string[] = []
  for (const [index, line] of expected.entries()) {
    const actual = passed[index]
    const matched =
      actual != null &&
      (typeof line === 'string' ? actual === line : line.test(actual))
    if (!matched)
      problems.push(`expected ${String(line)}, passed ${actual ?? 'nothing'}`)
  }
  for (const extra of passed.slice(expected.length))
    problems.push(`passed unexpectedly: ${extra}`)
  return problems
}
