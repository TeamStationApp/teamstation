/* eslint-disable @typescript-eslint/unbound-method -- Kept to put them back. */
import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  AccessibilityInfo,
  BackHandler,
  Platform,
  Text,
  View
} from 'react-native'

import type { ChatBlock, ChatPin } from '../../common/api'
import type { AttachmentRef } from '../../common/chatContent'
import type { ChatLinkPreview } from '../../common/chatLinkPreview'
import type { ChatSocketListener } from '../../common/gameSocket'
import { userIdOfGumbo } from '../../common/userId'
import { fakeWindowSize } from '../../test/windowSize'
import { HeaderSlotProvider } from '../components/headerSlot'
import { useMotionPreference } from '../components/useMotionPreference'
import { lstrings } from '../locales/strings'
import { ThemeProvider } from '../theme/ThemeContext'
import { BlockedPeople } from './BlockedPeople'
import { ChatAttentionControl } from './ChatAttentionControl'
import { ChatBlockConfirmation } from './ChatBlockConfirmation'
import { ChatCrossfade } from './ChatCrossfade'
import { ChatDropTarget } from './ChatDropTarget'
import type { StagedFile } from './chatFileTypes'
import { ChatLinkPreviewCard } from './ChatLinkPreviewCard'
import { ChatOverlayHost } from './ChatOverlayHost'
import { ChatRow } from './ChatRow'
import { ChatSlide } from './ChatSlide'
import {
  endModalSlide,
  message,
  untilGone,
  view
} from './chatViews.test.helpers'
import {
  ChatDraftOwner,
  emptyChatDraft,
  newChatWorkspaceState,
  nextPreparation,
  stageFiles
} from './chatWorkspaceModel'
import type { ComposerProps } from './Composer'
import { TestComposer } from './composer.test.helpers'
import {
  ConversationScreen,
  type ConversationScreenProps
} from './ConversationScreen'
import type { MessageView } from './engine/apply'
import type { ConversationView } from './engine/engine'
import type { ChatEngineListener } from './engine/store'
import { PinnedMessages } from './PinnedMessages'
import type { ChatScreenEngine } from './screenEngine'

const query = AccessibilityInfo.isReduceMotionEnabled
const subscribe = AccessibilityInfo.addEventListener

let root: Root | undefined
let host: HTMLElement | undefined
let restores: Array<() => void> = []

const VIEWPORT = 844
const HEADER = 48
/** Between two rows' tops. */
const STEP = 100
/** What a page lays an element out at, where its words do not say. */
let sizes: Record<string, number> = {}

type Laid = HTMLElement & {
  __reactLayoutHandler?: (event: unknown) => void
}
/** Reanimated's copy of a view playing its exit. */
type Leaving = HTMLElement & {
  isDummy?: boolean
  seen?: number
  onanimationend?: (() => void) | null
}

/**
 * A step of the page: time passes, and each exit Reanimated plays ends once
 * its 120 ms are over, as a browser's would; jsdom plays no animation.
 */
async function step(ms = 10): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
    for (const node of document.body.querySelectorAll<Leaving>('*')) {
      if (node.isDummy !== true) continue
      node.seen ??= Date.now()
      if (Date.now() - node.seen > 120) node.onanimationend?.()
    }
  })
}
async function watch<T>(read: () => T, ms = 450): Promise<T[]> {
  const seen: T[] = []
  const end = Date.now() + ms
  while (Date.now() < end) {
    seen.push(read())
    await step()
  }
  seen.push(read())
  return seen
}
/** The same until something holds, however long the machine takes over it. */
async function watchUntil<T>(read: () => T, done: () => boolean): Promise<T[]> {
  const seen: T[] = []
  const end = Date.now() + 20000
  while (!done()) {
    expect(Date.now(), 'it never came to rest').lessThan(end)
    seen.push(read())
    await step()
  }
  seen.push(read())
  return seen
}

const all = (id: string): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)
]
const find = (id: string): HTMLElement | undefined => all(id)[0]
const get = (id: string): HTMLElement => {
  const node = find(id)
  expect(node, id).not.equals(undefined)
  return node!
}
const labelled = (label: string): HTMLElement => {
  const node = [
    ...document.querySelectorAll<HTMLElement>('[role="button"],button')
  ].find(
    button =>
      button.closest('[aria-hidden="true"]') == null &&
      (button.getAttribute('aria-label') === label ||
        button.textContent?.trim() === label)
  )
  expect(node, label).not.equals(undefined)
  return node!
}
async function press(node: HTMLElement): Promise<void> {
  await act(async () => {
    node.click()
  })
  await step()
}
async function layOut(node: HTMLElement, height: number): Promise<void> {
  await act(async () => {
    ;(node as Laid).__reactLayoutHandler!({
      nativeEvent: { layout: { x: 0, y: 0, width: 360, height } }
    })
  })
}

/** The box of the `Reveal` that holds a view: what grows and shrinks. */
function reveal(node: Element): HTMLElement {
  let box: HTMLElement | null = node as HTMLElement
  while (box != null && !(box.style.height !== '' && box.style.opacity !== ''))
    box = box.parentElement
  expect(box, 'a Reveal around it').not.equals(null)
  return box!
}
/** The heights a box is drawn at that are neither none nor its own. */
const partWay = (heights: string[]): number[] =>
  heights.filter(height => height.endsWith('px')).map(parseFloat)

/** No glass is made under a parent at opacity 0: iOS would never draw it. */
function glassStandsClear(id: string): void {
  let node: HTMLElement | null = get(id)
  while (node != null) {
    expect(node.style.opacity, id).not.equals('0')
    node = node.parentElement
  }
}

function put(
  target: object,
  key: string,
  descriptor: PropertyDescriptor
): void {
  const before = Object.getOwnPropertyDescriptor(target, key)
  Object.defineProperty(target, key, { configurable: true, ...descriptor })
  restores.push(() => {
    if (before == null) Reflect.deleteProperty(target, key)
    else Object.defineProperty(target, key, before)
  })
}
const platform = (os: 'ios' | 'android'): void => {
  put(Platform, 'OS', { value: os })
}

/** Lays every view out in the commit that draws it, as a page does. */
function layPage(): void {
  const proto = window.HTMLElement.prototype
  put(proto, 'offsetParent', {
    get(this: HTMLElement) {
      return this.parentElement
    }
  })
  put(proto, 'offsetHeight', {
    get(this: HTMLElement) {
      const named = [this, ...this.querySelectorAll<HTMLElement>('*')]
        .map(node => sizes[node.dataset?.testid ?? ''])
        .find(size => size != null)
      return (
        named ??
        20 * Math.max(1, Math.ceil((this.textContent ?? '').length / 30))
      )
    }
  })
}

function Settle(): null {
  useMotionPreference(true)
  return null
}
async function render(element: React.ReactElement): Promise<void> {
  if (root == null) {
    restores.push(fakeWindowSize({ width: 390, height: VIEWPORT }))
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <HeaderSlotProvider headerHeight={HEADER} onHandoff={() => {}}>
          <ChatOverlayHost>{element}</ChatOverlayHost>
        </HeaderSlotProvider>
      </ThemeProvider>
    )
  })
  await step()
}
/** Answers Reduce Motion as asked, and lets every view hear it. */
let settles = 0
async function prefer(reduced: boolean): Promise<void> {
  AccessibilityInfo.isReduceMotionEnabled = async () => reduced
  AccessibilityInfo.addEventListener = () => ({ remove: () => undefined })
  await render(<Settle key={settles++} />)
  await step()
}

function Slid(props: {
  at: number
  vertical?: boolean
  standing?: boolean
}): React.ReactElement {
  const container = React.useRef<React.ComponentRef<typeof View>>(null)
  const { at, ...how } = props
  return (
    <View ref={container} testID="slide-in">
      <ChatSlide container={container} {...how}>
        <Text testID="slid">{at}</Text>
      </ChatSlide>
      <ChatSlide container={container} {...how}>
        <Text testID="below">{at}</Text>
      </ChatSlide>
    </View>
  )
}

describe('chat attachment motion', () => {
  beforeEach(async () => {
    sizes = {}
    await prefer(false)
    layPage()
  })
  /**
   * Before the shared hook empties the page: a `Modal` still up takes its own
   * place in the page away as it unmounts.
   */
  async function unmount(): Promise<void> {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
  }
  afterEach(async () => {
    await unmount()
    host?.remove()
    host = undefined
    for (const restore of restores.reverse()) restore()
    restores = []
    document.body.replaceChildren()
    AccessibilityInfo.isReduceMotionEnabled = query
    AccessibilityInfo.addEventListener = subscribe
  })

  const staged = (fileName: string, stagedId = fileName): StagedFile => ({
    stagedId,
    fileName,
    contentType: fileName.endsWith('.png') ? 'image/png' : 'application/pdf',
    bytes: new Uint8Array([1])
  })
  const composer = (over: Partial<ComposerProps> = {}): React.ReactElement => (
    <TestComposer
      text=""
      onText={() => {}}
      enabled
      sending={false}
      context={undefined}
      onCancelContext={() => {}}
      attachments={[]}
      onRemoveAttachment={() => {}}
      sources={['photos', 'files']}
      onAttach={() => {}}
      onSend={() => {}}
      files={{
        bytesUri: async () => 'blob:photo',
        releaseUri: async () => {}
      }}
      {...over}
    />
  )
  const replying = (name: string, snippet = 'Bring water') =>
    ({ kind: 'reply', name, snippet }) as const

  describe('the composer’s own motion', () => {
    it('draws a restored draft at rest', async () => {
      await render(
        composer({
          text: 'Hello',
          attachments: [staged('one.pdf'), staged('two.pdf')],
          context: replying('Mookie Betts')
        })
      )
      expect(
        [...document.body.querySelectorAll<HTMLElement>('*')].some(
          node =>
            node.style.animationName !== '' && node.style.animationName != null
        )
      ).equals(false)
      expect(reveal(get('chat-attachment-chip')).style.height).equals('auto')
      expect(get('chat-send-slot').style.width).equals('48px')
    })

    it('grows the chip row in and shrinks it out drawn as it last was, moving nothing by a jump', async () => {
      await render(composer())
      await render(composer({ attachments: [staged('one.pdf')] }))
      const box = reveal(get('chat-attachment-chip'))
      const coming = partWay(await watch(() => box.style.height))
      expect(coming.length).greaterThan(1)
      expect(coming).deep.equals([...coming].sort((a, b) => a - b))
      expect(box.style.height).equals('auto')
      await render(composer())
      const going = await watch(() => ({
        chip: find('chat-attachment-chip')?.textContent,
        height: box.style.height,
        touches: box.style.pointerEvents
      }))
      const drawn = going.filter(at => at.chip != null)
      expect(drawn.length).greaterThan(1)
      expect(drawn.every(at => at.chip!.includes('one.pdf'))).equals(true)
      expect(drawn.every(at => at.touches === 'none')).equals(true)
      const heights = partWay(drawn.map(at => at.height))
      expect(heights).deep.equals([...heights].sort((a, b) => b - a))
      expect(find('chat-attachment-chip')).equals(undefined)
    })

    it('fades a chip in and out of a row that stands, and keeps the others mounted', async () => {
      const one = staged('same.pdf', '4:0')
      const two = staged('same.pdf', '4:1')
      const three = staged('three.pdf', '5:0')
      await render(composer({ attachments: [one, two] }))
      const [, second] = all('chat-attachment-chip')
      await render(composer({ attachments: [one, two, three] }))
      await step(30)
      expect(
        all('chat-attachment-chip')[2].closest('[style*="FadeIn"]')
      ).not.equals(null)
      await render(composer({ attachments: [two, three] }))
      const chips = all('chat-attachment-chip')
      expect(chips, 'one of them fading out').has.length(3)
      expect(chips.includes(second), 'the same node').equals(true)
      await watch(() => undefined, 200)
      expect(all('chat-attachment-chip')).has.length(2)
    })

    it('eases the row’s height on a phone when a chip wraps it onto a second line', async () => {
      platform('ios')
      sizes['chat-attachment-chip'] = 30
      const proto = window.HTMLElement.prototype
      put(proto, 'getBoundingClientRect', {
        value(this: HTMLElement) {
          return new window.DOMRect(0, 0, 300, this.offsetHeight)
        }
      })
      await render(composer({ attachments: [staged('one.pdf')] }))
      const box = reveal(get('chat-attachment-chip'))
      expect(box.style.height).equals('30px')
      sizes['chat-attachment-chip'] = 60
      await render(
        composer({ attachments: [staged('one.pdf'), staged('two.pdf')] })
      )
      const heights = partWay(await watch(() => box.style.height))
      expect(heights.some(at => at > 31 && at < 59)).equals(true)
      expect(heights.at(-1)).closeTo(60, 0.5)
    })

    it('crossfades a reply into another and into an edit as the chip’s height eases', async () => {
      sizes['chat-context-lines'] = 40
      await render(composer({ context: replying('Mookie Betts') }))
      const box = reveal(labelled(lstrings.chat_cancel_reply))
      await render(composer({ context: { kind: 'edit' } }))
      const seen = await watch(() => document.body.textContent ?? '')
      expect(seen[0], 'both, one leaving').contains('Mookie Betts')
      expect(seen[0]).contains(lstrings.chat_editing)
      expect(seen.at(-1)).not.contains('Mookie Betts')
      expect(box.isConnected).equals(true)
      await render(composer({ context: replying('Aaron Judge') }))
      await watch(() => undefined, 200)
      await render(composer({ context: undefined }))
      const going = await watch(() => document.body.textContent ?? '')
      expect(going[0]).contains('Aaron Judge')
      expect(going.at(-1)).not.contains('Aaron Judge')
    })

    it('opens and closes Send’s slot beside the field', async () => {
      await render(composer())
      expect(find('chat-send')).equals(undefined)
      await render(composer({ text: 'Hi' }))
      const slot = get('chat-send-slot')
      const width = (): number => parseFloat(slot.style.width)
      const coming = await watch(width)
      expect(coming.some(at => at > 1 && at < 47)).equals(true)
      expect(coming.at(-1)).equals(48)
      await render(composer())
      expect(slot.getAttribute('aria-hidden')).equals('true')
      expect(slot.style.pointerEvents).equals('none')
      const going = await watch(width)
      expect(going.some(at => at > 1 && at < 47)).equals(true)
      expect(find('chat-send')).equals(undefined)
      // On again while it closes, it opens from where it is.
      await render(composer({ text: 'Hi' }))
      await watch(() => undefined, 250)
      await render(composer())
      await step(60)
      await render(composer({ text: 'Hi' }))
      await watch(() => undefined, 300)
      expect(parseFloat(get('chat-send-slot').style.width)).equals(48)
    })

    it('scales the web menu from Attach’s corner, both ways', async () => {
      await render(composer())
      await press(get('chat-attachment-toggle'))
      const menu = get('chat-attachment-panel')
      const scale = (): number =>
        Number(/scale\(([\d.]+)\)/.exec(menu.style.transform)?.[1] ?? 1)
      const coming = await watch(() => ({
        scale: scale(),
        at: menu.style.opacity
      }))
      expect(coming[0].scale).at.least(0.95)
      expect(coming.some(at => at.scale < 1 && Number(at.at) < 1)).equals(true)
      expect(scale()).equals(1)
      await press(labelled(lstrings.chat_close_attachments))
      expect(find('chat-attachment-panel'), 'no open panel').equals(undefined)
      expect(menu.isConnected).equals(true)
      expect(menu.getAttribute('aria-hidden')).equals('true')
      await untilGone(() => menu.isConnected, 'The menu')
    })

    it('eases the colours, and crossfades the empty field’s words as history unlocks', async () => {
      await render(composer({ enabled: false }))
      const field = get('chat-composer-field')
      const input = get('chat-composer') as HTMLTextAreaElement
      const before = field.style.backgroundColor
      await render(composer())
      expect(input.placeholder, 'at once').equals(lstrings.chat_composer)
      expect(get('chat-composer-former-words').textContent).equals(
        lstrings.chat_composer_locked
      )
      expect(input.style.getPropertyValue('--placeholderTextColor')).not.equals(
        ''
      )
      const fills = await watch(() => field.style.backgroundColor)
      expect(new Set(fills).size).greaterThan(1)
      expect(fills.at(-1)).not.equals(before)
      expect(find('chat-composer-former-words')).equals(undefined)
      // With words in the field nothing shows, then or after.
      await render(composer({ text: 'Hi', enabled: false }))
      expect(find('chat-composer-former-words')).equals(undefined)
      await render(composer({ text: '', enabled: false }))
      expect(find('chat-composer-former-words')).equals(undefined)
    })

    it('keeps a photo chip’s size as its picture comes', async () => {
      let answer: ((uri: string) => void) | undefined
      const files = {
        bytesUri: async () =>
          await new Promise<string>(resolve => {
            answer = resolve
          }),
        releaseUri: async () => {}
      }
      await render(composer({ files, attachments: [staged('field.png')] }))
      const box = get('chat-attachment-chip').firstElementChild as HTMLElement
      const size = getComputedStyle(box).width
      expect(parseFloat(size)).equals(48)
      await act(async () => {
        answer!('blob:photo')
      })
      await step(30)
      expect(box.contains(get('chat-draft-photo'))).equals(true)
      expect(getComputedStyle(box).width).equals(size)
    })

    it('grows the emoji picker in under the row, and shrinks it out drawn as it was', async () => {
      await render(composer())
      await press(labelled(lstrings.chat_emoji))
      const picker = document.querySelector<HTMLElement>(
        'input[placeholder="Search emoji"]'
      )!
      const box = reveal(picker)
      expect(partWay(await watch(() => box.style.height)).length).greaterThan(1)
      await press(labelled(lstrings.chat_emoji))
      expect(picker.isConnected).equals(true)
      expect(box.style.pointerEvents).equals('none')
      await untilGone(() => picker.isConnected || undefined, 'The picker')
      await watch(() => undefined, 50)
    })

    it('asleep, keeps what is open and its colours, and takes nothing', async () => {
      const picked: string[] = []
      const props = { onAttach: (source: string) => picked.push(source) }
      await render(composer(props))
      await press(get('chat-attachment-toggle'))
      await watch(() => undefined, 200)
      const glyph = get('chat-attachment-toggle').innerHTML
      await render(composer({ ...props, asleep: true }))
      expect(get('chat-attachment-toggle').innerHTML).equals(glyph)
      const source = [
        ...get('chat-attachment-panel').querySelectorAll<HTMLElement>(
          '[role="button"],button'
        )
      ][0]
      await press(source)
      document.dispatchEvent(
        new window.KeyboardEvent('keydown', { key: 'Escape' })
      )
      await press(document.body)
      expect(picked).deep.equals([])
      expect(find('chat-attachment-panel')).not.equals(undefined)
      await render(composer(props))
      await press(get('chat-attachment-toggle'))
      await untilGone(() => find('chat-attachment-panel'), 'The panel')
    })

    it('asleep on Android, leaves hardware Back alone with its panel open', async () => {
      platform('android')
      const backs = new Set<() => unknown>()
      put(BackHandler, 'addEventListener', {
        value: (_event: string, handler: () => unknown) => {
          backs.add(handler)
          return { remove: () => backs.delete(handler) }
        }
      })
      await render(composer())
      await press(get('chat-attachment-toggle'))
      const awake = backs.size
      expect(awake).greaterThan(0)
      await render(composer({ asleep: true }))
      expect(backs.size).lessThan(awake)
      expect(find('chat-attachment-panel')).not.equals(undefined)
    })

    it('with Reduce Motion on, fades in place', async () => {
      await prefer(true)
      await render(composer())
      await render(
        composer({
          text: 'Hi',
          attachments: [staged('one.pdf')],
          context: replying('Mookie Betts')
        })
      )
      const slot = get('chat-send-slot')
      const coming = await watch(() => ({
        width: slot.style.width,
        opacity: Number(slot.style.opacity)
      }))
      expect(coming.every(at => at.width === '48px')).equals(true)
      expect(coming.some(at => at.opacity > 0 && at.opacity < 1)).equals(true)
      await render(composer())
      const going = await watch(() => ({
        width: slot.isConnected ? slot.style.width : '48px'
      }))
      expect(going.every(at => at.width === '48px')).equals(true)
      expect(find('chat-send')).equals(undefined)
      await press(get('chat-attachment-toggle'))
      expect(get('chat-attachment-panel').style.transform).equals('scale(1)')
      await press(labelled(lstrings.chat_close_attachments))
      await watch(() => undefined, 200)
    })
  })

  describe('a piece that slides within its container', () => {
    it('eases from its old place there, and only by what it moved there', async () => {
      let moved = { container: 0, piece: 40 }
      const proto = window.HTMLElement.prototype
      put(proto, 'getBoundingClientRect', {
        value(this: HTMLElement) {
          if (this.dataset.testid === 'slide-in')
            return new window.DOMRect(moved.container, moved.container, 300, 40)
          const shift = /translateX\((-?[\d.]+)px\)/.exec(this.style.transform)
          const x = Number(shift?.[1] ?? 0)
          return new window.DOMRect(
            moved.container + moved.piece + x,
            0,
            20,
            20
          )
        }
      })
      const x = (): number =>
        Number(
          /translateX\((-?[\d.]+)px\)/.exec(
            get('slid').parentElement!.style.transform
          )?.[1] ?? 0
        )
      await render(<Slid at={1} />)
      expect(x()).equals(0)
      moved = { container: 60, piece: 40 }
      await render(<Slid at={2} />)
      expect(x(), 'its container moved, not it').equals(0)
      moved = { container: 60, piece: 0 }
      await render(<Slid at={3} />)
      const places = await watch(x, 300)
      expect(places[0]).at.most(40).and.greaterThan(5)
      expect(places).deep.equals([...places].sort((a, b) => b - a))
      expect(places.at(-1)).equals(0)
      moved = { container: 60, piece: 40 }
      await render(<Slid at={4} vertical />)
      expect(x(), 'sideways, one kept to its line stays').equals(0)
      // With Reduce Motion on it fades out where it was and in where it goes.
      await prefer(true)
      await render(<Slid at={5} />)
      moved = { container: 60, piece: 0 }
      await render(<Slid at={6} />)
      const box = get('slid').parentElement!
      const faded = await watch(
        () => ({ x: x(), opacity: Number(box.style.opacity) }),
        300
      )
      expect(faded[0].x).equals(40)
      expect(faded.every(at => at.x === 40 || at.x === 0)).equals(true)
      expect(faded.some(at => at.opacity < 1)).equals(true)
      expect(faded.at(-1)).deep.equals({ x: 0, opacity: 1 })
    })
  })

  describe('what grows within its container', () => {
    let height = 20
    let growth = 0
    const moveOf = (id: string): number =>
      Number(
        /translateY\((-?[\d.]+)px\)/.exec(
          get(id).parentElement!.style.transform
        )?.[1] ?? 0
      )
    /** What shows of it, in the page: its top and its foot. */
    const drawn = (): { foot: number; below: number; opacity: number } => {
      const box = get('slid').parentElement!
      const clip = (box.style as unknown as { clipPath?: string }).clipPath
      const cut = Number(
        /^inset\(0px 0px ([\d.]+)px/.exec(clip ?? '')?.[1] ?? 0
      )
      const top = 100 - growth
      return {
        foot: top + moveOf('slid') + height - cut,
        below: top + height + moveOf('below'),
        opacity: Number(box.style.opacity)
      }
    }
    function lay(): void {
      height = 20
      growth = 0
      put(window.HTMLElement.prototype, 'getBoundingClientRect', {
        value(this: HTMLElement) {
          const top = 100 - growth
          if (this.dataset.testid === 'slide-in')
            return new window.DOMRect(0, top, 300, 60 + growth)
          const id = (this.firstElementChild as HTMLElement | null)?.dataset
            .testid
          if (id === 'slid')
            return new window.DOMRect(0, top + moveOf('slid'), 300, height)
          return new window.DOMRect(0, top + height + moveOf('below'), 300, 20)
        }
      })
    }
    it('shows its new line only as what is below slides away from it', async () => {
      lay()
      await render(<Slid at={1} />)
      height = 37
      await render(<Slid at={2} />)
      const seen = await watch(drawn, 350)
      expect(seen[0].foot, 'not all of it at once').lessThan(137)
      for (const at of seen) expect(at.foot).at.most(at.below + 0.5)
      expect(seen.at(-1)).deep.equals({ foot: 137, below: 137, opacity: 1 })
    })
    it('with Reduce Motion on, fades to where a container that stands on its foot carries it', async () => {
      await prefer(true)
      lay()
      await render(<Slid at={1} standing />)
      height = 37
      growth = 34
      await render(<Slid at={2} standing />)
      const seen = await watch(() => ({ ...drawn(), y: moveOf('slid') }), 300)
      expect(seen[0].y, 'still where it was').equals(34)
      for (const at of seen) {
        expect([34, 0]).contains(at.y)
        expect(at.foot).at.most(at.below + 0.5)
      }
      expect(seen.some(at => at.opacity < 1)).equals(true)
      expect(seen.at(-1)).deep.equals({
        foot: 103,
        below: 103,
        opacity: 1,
        y: 0
      })
    })
  })

  describe('with Reduce Motion on, in a list or card that cuts off what is beyond it', () => {
    it('keeps a row’s room until it has faded out', async () => {
      await prefer(true)
      let gone = 0
      const row = (shown: boolean): React.ReactElement => (
        <ChatRow
          shown={shown}
          onGone={() => {
            gone += 1
          }}
        >
          <Text testID="row">{shown ? 'Post' : 'Changed'}</Text>
        </ChatRow>
      )
      await render(row(true))
      const box = get('row').parentElement!
      await render(row(false))
      const seen = await watch(() => ({
        drawn: box.isConnected,
        words: box.textContent,
        opacity: Number(box.style.opacity)
      }))
      expect(
        seen.some(at => at.drawn && at.opacity > 0 && at.opacity < 1)
      ).equals(true)
      expect(
        seen.filter(at => at.drawn).every(at => at.words === 'Post')
      ).equals(true)
      expect(gone).equals(1)
      await render(row(true))
      expect(get('row').parentElement!.style.opacity).equals('1')
    })
    it('brings the new in once the old has faded out', async () => {
      await prefer(true)
      const card = (id: string | undefined): React.ReactElement => (
        <ChatCrossfade inTurn id={id}>
          <Text testID="card">{id}</Text>
        </ChatCrossfade>
      )
      await render(card('one'))
      await render(card('two'))
      const seen = await watch(() => all('card').map(node => node.textContent))
      expect(seen[0]).deep.equals(['one'])
      expect(seen.every(at => at.length === 1)).equals(true)
      expect(seen.at(-1)).deep.equals(['two'])
      // The first one again fades in as any other does.
      await render(card('one'))
      const opacity = (): number =>
        Number(get('card').parentElement!.parentElement!.style.opacity)
      const back = await watchUntil(
        () => ({ words: find('card')?.textContent, opacity: opacity() }),
        () => find('card')?.textContent === 'one' && opacity() === 1
      )
      const one = back.filter(at => at.words === 'one')
      expect(one[0].opacity, 'it comes from nothing').lessThan(0.9)
      await render(card(undefined))
      await watch(() => undefined, 200)
      expect(find('card')).equals(undefined)
    })
  })

  describe('staged ids', () => {
    it('gives two files of one name, and two picks around a switch, ids of their own', () => {
      const first = stageFiles(nextPreparation(), [
        staged('same.pdf'),
        staged('same.pdf')
      ])
      const later = stageFiles(nextPreparation(), [staged('same.pdf')])
      expect(
        new Set([...first, ...later].map(file => file.stagedId)).size
      ).equals(3)
    })
    it('keeps them through a send that fails and a restored draft', () => {
      const owner = new ChatDraftOwner(newChatWorkspaceState())
      const picked = [staged('one.pdf', '9:0')]
      owner.write('cnv_1', { ...emptyChatDraft(), text: 'Hi', picked })
      const sent = owner.begin('cnv_1')!
      owner.finish('cnv_1', sent, false, new Error('offline'))
      expect(owner.draft('cnv_1').picked[0].stagedId).equals('9:0')
    })
  })

  describe('the link preview card’s picture', () => {
    const preview: ChatLinkPreview = {
      url: 'https://example.test/a',
      siteName: 'Example',
      title: 'Field map',
      description: 'Where to park'
    }
    const thumbnail: AttachmentRef = {
      id: 'att_1',
      key: 'key',
      digest: 'digest',
      size: 1,
      contentType: 'image/jpeg',
      fileName: 'field.jpg'
    }
    const other: AttachmentRef = { ...thumbnail, id: 'att_2' }
    const card = (
      next: ChatLinkPreview,
      bytes = new Uint8Array([1])
    ): React.ReactElement => (
      <ChatLinkPreviewCard
        preview={next}
        onDismiss={() => {}}
        loadThumbnail={async ref =>
          ref === other ? new Uint8Array([2]) : bytes
        }
      />
    )
    const width = (): number => parseFloat(get('chat-preview-slot').style.width)

    it('opens its slot after the words, which wrap once, and closes it again', async () => {
      await render(card(preview))
      await layOut(get('chat-link-preview'), 60)
      expect(width()).equals(0)
      await render(card({ ...preview, thumbnail }))
      const words = [...document.querySelectorAll<HTMLElement>('*')].find(
        node => node.style.maxWidth !== ''
      )!
      const held = words.style.maxWidth
      const opening = await watch(() => ({
        at: width(),
        held: words.style.maxWidth
      }))
      expect(opening.some(at => at.at > 2 && at.at < 70)).equals(true)
      expect(opening.every(at => at.held === held)).equals(true)
      expect(width()).equals(72)
      expect(all('chat-draft-preview-thumbnail')).has.length(1)
      // Another picture for the same words comes over the one shown.
      await render(card({ ...preview, thumbnail: other }))
      await step(30)
      expect(all('chat-draft-preview-thumbnail')).has.length(2)
      await render(card(preview))
      const closing = await watch(width)
      expect(closing.some(at => at > 2 && at < 70)).equals(true)
      expect(width()).equals(0)
      expect(all('chat-draft-preview-thumbnail')).has.length(0)
    })

    it('fades a picture in once it has loaded, and drops the one it covers', async () => {
      const images: Array<{ onload?: () => void }> = []
      put(window, 'Image', {
        value: class {
          onload?: () => void
          src = ''
          constructor() {
            images.push(this)
          }

          decode = async (): Promise<void> => {}
        }
      })
      const loaded = async (): Promise<void> => {
        await act(async () => {
          for (const image of images.splice(0)) image.onload?.()
        })
      }
      await render(card({ ...preview, thumbnail }))
      await step(30)
      const picture = get('chat-draft-preview-thumbnail').parentElement!
      expect(picture.style.opacity).equals('0')
      await loaded()
      const seen = await watch(() => Number(picture.style.opacity), 300)
      expect(seen.some(at => at > 0 && at < 1)).equals(true)
      expect(seen.at(-1)).equals(1)
      await render(card({ ...preview, thumbnail: other }))
      await step(30)
      await loaded()
      await watch(() => undefined, 300)
      expect(all('chat-draft-preview-thumbnail')).has.length(1)
      expect(picture.isConnected).equals(false)
    })

    it('has the slot open from its first frame when it comes with its picture', async () => {
      await render(card({ ...preview, thumbnail }))
      expect(width()).equals(72)
    })
  })

  describe('Go to latest, the strips and the badge', () => {
    const control = (
      over: Partial<React.ComponentProps<typeof ChatAttentionControl>> = {}
    ): React.ReactElement => (
      <ChatAttentionControl
        latest={false}
        count={0}
        loading={false}
        failed={false}
        disabled={false}
        bottom={100}
        right={16}
        onLatest={() => {}}
        onNext={() => {}}
        onRetry={() => {}}
        {...over}
      />
    )
    it('comes and goes as a glass button whose glass never starts clear', async () => {
      await render(control())
      await render(control({ latest: true }))
      glassStandsClear('chat-latest-surface')
      const button = get('chat-latest-surface').parentElement!
      const scale = (): number =>
        Number(/scale\(([\d.]+)\)/.exec(button.style.transform)?.[1] ?? 1)
      const coming = await watch(scale, 250)
      expect(coming.some(at => at > 0.05 && at < 0.95)).equals(true)
      expect(coming.at(-1)).equals(1)
      await render(control())
      const going = await watch(() => Number(button.style.opacity), 200)
      expect(going.some(at => at > 0 && at < 1)).equals(true)
      expect(find('chat-latest-surface')).equals(undefined)
    })
    it('crossfades one strip into another, into the badge, and its digits', async () => {
      await render(control({ loading: true }))
      await render(control({ failed: true }))
      expect(find('chat-attention-loading'), 'leaving').not.equals(undefined)
      expect(find('chat-attention-retry')).not.equals(undefined)
      await watch(() => undefined, 200)
      expect(find('chat-attention-loading')).equals(undefined)
      await render(control({ count: 1 }))
      await watch(() => undefined, 200)
      await render(control({ count: 2 }))
      expect(get('chat-attention-count').textContent)
        .contains('1')
        .and.contains('2')
      await watch(() => undefined, 200)
      expect(get('chat-attention-count').textContent).equals('2')
    })
  })

  describe('the drop overlay', () => {
    it('fades in on a file drag, and out on leave, drop and Escape', async () => {
      await render(
        <ChatDropTarget onPrepare={() => {}} onReject={() => {}}>
          <Text>History</Text>
        </ChatDropTarget>
      )
      const drag = async (type: string): Promise<void> => {
        const event = new window.Event(type, {
          bubbles: true,
          cancelable: true
        })
        Object.assign(event, {
          clientX: 999,
          clientY: 999,
          dataTransfer: { types: ['Files'], items: [], files: [] }
        })
        await act(async () => {
          get('chat-drop-target').dispatchEvent(event)
        })
      }
      const live = (): HTMLElement | undefined =>
        all('chat-drop-overlay').find(
          node => (node as Leaving).isDummy !== true
        )
      for (const end of ['dragleave', 'drop', 'Escape']) {
        await drag('dragenter')
        await step(30)
        expect(live()?.style.animationName, end).contains('FadeIn')
        if (end === 'Escape')
          await act(async () => {
            window.dispatchEvent(
              new window.KeyboardEvent('keydown', { key: 'Escape' })
            )
          })
        else await drag(end)
        expect(live(), end).equals(undefined)
        expect(find('chat-drop-overlay'), 'fading out').not.equals(undefined)
        await watch(() => undefined, 200)
        expect(find('chat-drop-overlay')).equals(undefined)
      }
    })
  })

  const place = (): number =>
    Number(
      /translateY\(([\d.]+)px\)/.exec(
        find('chat-action-overlay')?.style.transform ?? ''
      )?.[1] ?? 0
    )

  describe('the pin list', () => {
    const pins: ChatPin[] = ['a', 'b', 'c'].map((id, index) => ({
      messageId: `msg_${id}`,
      pinnedAt: `2027-04-0${3 - index}T17:00:00Z`
    }))
    const messages = pins.map((pin, index) =>
      message({
        id: pin.messageId,
        seq: index + 1,
        body: `Words ${pin.messageId}`
      })
    )
    const list = (
      over: Partial<React.ComponentProps<typeof PinnedMessages>> = {}
    ): React.ReactElement => (
      <PinnedMessages
        pins={pins.slice(0, 2)}
        messages={messages}
        onJump={() => {}}
        onClose={() => {}}
        onClosed={() => {}}
        {...over}
      />
    )
    it('slides up and back, staying until its exit has played, and takes no touch while it goes', async () => {
      let closed = 0
      const onClosed = (): void => {
        closed += 1
      }
      await render(list({ onClosed }))
      const coming = await watch(place)
      expect(coming[0]).greaterThan(100)
      expect(coming).deep.equals([...coming].sort((a, b) => b - a))
      expect(coming.at(-1)).equals(0)
      glassStandsClear('chat-action-overlay')
      await render(list({ onClosed, closing: true }))
      expect(closed).equals(0)
      expect(get('chat-action-overlay').getAttribute('aria-hidden')).equals(
        'true'
      )
      const going = await watch(place)
      expect(going.some(at => at > 0 && at < VIEWPORT)).equals(true)
      expect(closed).equals(1)
    })
    it('grows a new pin’s row in, shrinks a removed one’s out, and crossfades changed words', async () => {
      await render(list())
      await watch(() => undefined, 250)
      await render(list({ pins }))
      const added = reveal(get('chat-pin-msg_c'))
      expect(partWay(await watch(() => added.style.height)).length).greaterThan(
        3
      )
      await render(list({ pins: pins.slice(1) }))
      const removed = reveal(get('chat-pin-msg_a'))
      expect(removed.textContent).contains('Words msg_a')
      expect(
        partWay(await watch(() => removed.style.height)).length
      ).greaterThan(1)
      expect(find('chat-pin-msg_a')).equals(undefined)
      await render(
        list({
          pins: pins.slice(1),
          messages: messages.map(item => ({
            ...item,
            body: 'Much longer words than there were before, on two lines'
          }))
        })
      )
      const row = get('chat-pin-msg_b')
      expect(row.textContent)
        .contains('Words msg_b')
        .and.contains('Much longer')
      expect(
        partWay(await watch(() => reveal(row).style.height)).length
      ).greaterThan(1)
      expect(row.textContent).not.contains('Words msg_b')
      // Its last pin gone, it goes drawing the pins it had.
      await render(list({ pins: [], closing: true }))
      expect(find('chat-pin-msg_b')).not.equals(undefined)
    })
    it('with Reduce Motion on, stands at once and fades its panel', async () => {
      await prefer(true)
      let closed = false
      const onClosed = (): void => {
        closed = true
      }
      await render(list({ onClosed }))
      const panel = get('chat-action-overlay').lastElementChild as HTMLElement
      expect(place()).equals(0)
      const coming = await watch(() => Number(panel.style.opacity), 250)
      expect(coming.some(at => at > 0 && at < 1)).equals(true)
      await render(list({ onClosed, closing: true }))
      await watch(() => undefined, 200)
      expect(closed).equals(true)
      expect(place()).equals(0)
    })
  })

  describe('the block confirmation', () => {
    it('plays its whole exit once however it closes, and eases its failure line', async () => {
      let closes = 0
      let fails = true
      let writes = 0
      const confirmation = (withdrawn = false): React.ReactElement => (
        <ChatBlockConfirmation
          name="Hank C"
          action="block"
          withdrawn={withdrawn}
          onConfirm={async () => {
            writes += 1
            if (fails) throw new Error('offline')
          }}
          onClose={() => {
            closes += 1
          }}
        />
      )
      await render(confirmation())
      await watch(() => undefined, 250)
      await press(get('chat-safety-confirm'))
      const line = [...document.querySelectorAll('*')].find(
        node =>
          node.childElementCount === 0 &&
          node.textContent === lstrings.chat_block_failed
      )!
      expect(
        partWay(await watch(() => reveal(line).style.height)).length
      ).greaterThan(1)
      fails = false
      await press(get('chat-safety-confirm'))
      expect(line.isConnected, 'shrinking out').equals(true)
      expect(closes, 'part way out').equals(0)
      const confirm = get('chat-safety-confirm')
      await act(async () => {
        confirm.click()
        get('chat-safety-cancel').click()
      })
      await watch(() => undefined, 250)
      expect([writes, closes]).deep.equals([2, 1])
      // What it asks about goes: it leaves the same way.
      await render(
        <React.Fragment key="again">{confirmation()}</React.Fragment>
      )
      await watch(() => undefined, 250)
      await render(
        <React.Fragment key="again">{confirmation(true)}</React.Fragment>
      )
      expect(closes).equals(1)
      await watch(() => undefined, 250)
      expect(closes).equals(2)
    })
  })

  describe('Blocked people', () => {
    const person = (id: number, shortName: string): ChatBlock => ({
      userId: userIdOfGumbo(id),
      userIds: [userIdOfGumbo(id)],
      shortName,
      avatarUrl: null,
      createdAt: '2027-01-01T00:00:00Z'
    })
    const names = (): string => document.body.textContent ?? ''
    function people(first: () => Promise<ChatBlock[]>): {
      element: React.ReactElement
      read: { next: () => Promise<ChatBlock[]> }
      hint: () => Promise<void>
      closes: () => number
    } {
      const read = { next: first }
      let closes = 0
      let listener: ChatSocketListener | undefined
      const client = {
        chatBlocks: async () => await read.next(),
        setChatBlock: async () => []
      }
      const socket = {
        onChat: (next: ChatSocketListener) => {
          listener = next
          return () => {}
        }
      }
      return {
        read,
        closes: () => closes,
        hint: async () => {
          await act(async () => {
            listener?.({ type: 'chatUser', kind: 'blocks' })
          })
        },
        element: (
          <BlockedPeople
            client={client}
            socket={socket}
            onClose={() => {
              closes += 1
            }}
          />
        )
      }
    }
    it('eases between loading, failure, the list and the empty line, and its rows', async () => {
      let answer: ((rows: ChatBlock[]) => void) | undefined
      let fail: ((error: Error) => void) | undefined
      const held = async (): Promise<ChatBlock[]> =>
        await new Promise((resolve, reject) => {
          answer = resolve
          fail = reject
        })
      const screen = people(held)
      await render(screen.element)
      expect(names()).contains(lstrings.common_loading)
      await act(async () => {
        fail!(new Error('offline'))
      })
      expect(names(), 'both part way')
        .contains(lstrings.common_loading)
        .and.contains(lstrings.chat_cannot_load)
      await watch(() => undefined, 300)
      expect(names()).not.contains(lstrings.common_loading)
      await press(labelled(lstrings.common_retry))
      expect(names()).contains(lstrings.common_loading)
      await act(async () => {
        answer!([person(2, 'Hank C'), person(3, 'Mookie B')])
      })
      await watch(() => undefined, 300)
      expect(names())
        .contains('Hank C')
        .and.not.contains(lstrings.common_loading)
      // One more blocked elsewhere grows in; one fewer shrinks out.
      screen.read.next = async () => [
        person(2, 'Hank Cee'),
        person(4, 'Aaron J')
      ]
      await screen.hint()
      expect(names(), 'leaving, coming and crossfading')
        .contains('Mookie B')
        .and.contains('Aaron J')
        .and.contains('Hank Cee')
      await watch(() => undefined, 350)
      expect(names()).not.contains('Mookie B')
      // The last ones go with their card.
      screen.read.next = async () => []
      await screen.hint()
      expect(names())
        .contains('Aaron J')
        .and.contains(lstrings.chat_blocked_people_empty)
      await watch(() => undefined, 300)
      expect(names()).not.contains('Aaron J')
      await unmount()
    })
    it('with Reduce Motion on, fades the rows below one that goes, and moves them unseen', async () => {
      await prefer(true)
      const screen = people(async () => [
        person(2, 'Hank C'),
        person(3, 'Mookie B')
      ])
      await render(screen.element)
      await watchUntil(
        () => undefined,
        () => names().includes('Mookie B')
      )
      const rowOf = (name: string): HTMLElement | undefined =>
        all('relationship-action-row').find(
          row => row.textContent?.includes(name) === true
        )
      const seenAt = (name: string): number => {
        let shown = 1
        let node: HTMLElement | null = rowOf(name) ?? null
        for (; node != null; node = node.parentElement)
          if (node.style.opacity !== '') shown *= Number(node.style.opacity)
        return shown
      }
      screen.read.next = async () => [person(3, 'Mookie B')]
      await screen.hint()
      const seen: Array<{ room: boolean; stays: number }> = []
      await watchUntil(
        () => {
          seen.push({
            room:
              rowOf('Hank C') != null &&
              rowOf('Hank C')!.closest('[style*="absolute"]') == null,
            stays: seenAt('Mookie B')
          })
        },
        () => rowOf('Hank C') == null && seenAt('Mookie B') === 1
      )
      expect(seen[0].room, 'its room is kept as it fades').equals(true)
      const moved = seen.find(at => !at.room)!
      expect(moved.stays, 'moved unseen').lessThan(0.3)
      await unmount()
    })
    it('slides away before its caller drops it, and on Android leaves at once', async () => {
      const screen = people(async () => [])
      await render(screen.element)
      await press(labelled(lstrings.common_done))
      expect(screen.closes()).equals(0)
      await endModalSlide()
      expect(screen.closes()).equals(1)
      platform('android')
      const phone = people(async () => [])
      await render(<React.Fragment key="phone">{phone.element}</React.Fragment>)
      const done = labelled(lstrings.common_done)
      await press(done)
      await act(async () => {
        done.click()
      })
      expect(phone.closes()).equals(1)
      await unmount()
    })
  })

  /** A conversation laid out as a browser would: every row a step below the last. */
  const pin = (id: string, day = 1): ChatPin => ({
    messageId: id,
    pinnedAt: `2027-04-0${day}T17:00:00Z`
  })
  const posts = (count: number, from = 1): MessageView[] =>
    Array.from({ length: count }, (_, index) =>
      message({
        id: `msg_${from + index}`,
        seq: from + index,
        body: `Post ${from + index}`
      })
    )
  interface Chat {
    engine: ChatScreenEngine
    update: (next: Partial<ConversationView>) => Promise<void>
    props: Partial<ConversationScreenProps>
    show: (next?: Partial<ConversationScreenProps>) => Promise<void>
    place: (id: string) => number
    history: () => HTMLElement
    scrollTo: (top: number) => Promise<void>
    extent: { more: number }
  }
  function conversation(initial: Partial<ConversationView>): Chat {
    let shown = view({
      ...initial,
      conversation: {
        ...view().conversation,
        lastSeq: initial.messages?.at(-1)?.seq ?? 0
      },
      ownReadSeq: initial.messages?.at(-1)?.seq ?? 0
    })
    const listeners = new Set<ChatEngineListener>()
    const engine: ChatScreenEngine = {
      start: async () => 'ready',
      refresh: async () => [shown.conversation],
      conversations: () => [shown.conversation],
      subscribe: listener => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
      open: async () => shown,
      close: () => {},
      view: () => shown,
      loadEarlier: async () => shown,
      sendText: async () => undefined,
      attach: async () => undefined,
      react: async () => {},
      edit: async () => {},
      deleteMessage: async () => {},
      moderatorDelete: async () => {},
      report: async () => ({ id: 'crp_test', verified: true }),
      markRead: async () => {},
      typing: () => true,
      openAttachment: async () => new Uint8Array(),
      approvals: () => [],
      approve: async () => {},
      fillGrants: async () => 0,
      safetyNumber: async () => undefined
    }
    const extent = { more: 0 }
    const history = (): HTMLElement => get('chat-message-history')
    /** The list's own padding at one edge; none before it is drawn. */
    const padding = (edge: 'paddingTop' | 'paddingBottom'): number => {
      const inner = find('chat-message-history')?.firstElementChild
      const size = parseFloat((inner as HTMLElement | null)?.style[edge] ?? '')
      return Number.isFinite(size) ? size : 0
    }
    const top = (): number => padding('paddingTop')
    const bottom = (): number => padding('paddingBottom')
    const content = (): number =>
      top() + shown.messages.length * STEP + extent.more + bottom()
    const shift = (): number =>
      Number(
        /translateY\((-?[\d.]+)px\)/.exec(
          find('chat-history-frame')?.style.transform ?? ''
        )?.[1] ?? 0
      )
    const rowTop = (id: string): number =>
      top() + shown.messages.findIndex(item => item.id === id) * STEP
    const proto = window.HTMLElement.prototype
    const box = (y: number, height: number): DOMRect =>
      new window.DOMRect(0, y, 360, height)
    put(proto, 'getBoundingClientRect', {
      value(this: HTMLElement) {
        const scroller = find('chat-message-history')
        const at = scroller?.scrollTop ?? 0
        if (this === scroller) return box(shift(), VIEWPORT)
        if (this === scroller?.firstElementChild)
          return box(shift() - at, content())
        const id = this.dataset?.testid ?? ''
        if (id === 'chat-viewport') return box(0, VIEWPORT)
        const contained =
          /^chat-(?:message-row|message-body|bubble)-(.+)$/.exec(id)
        const held = /^chat-message-row-(.+)$/.exec(
          (this.firstElementChild as HTMLElement | null)?.dataset?.testid ?? ''
        )
        const row = contained?.[1] ?? held?.[1]
        if (row != null) return box(shift() + rowTop(row) - at, STEP)
        return box(0, this.offsetHeight)
      }
    })
    for (const [key, read] of [
      ['clientHeight', () => VIEWPORT],
      ['scrollHeight', () => Math.max(VIEWPORT, content())],
      ['clientWidth', () => 360]
    ] as const)
      put(window.Element.prototype, key, {
        get(this: HTMLElement) {
          if (this === document.documentElement)
            return key === 'clientWidth' ? 390 : VIEWPORT
          return this.dataset?.testid === 'chat-message-history' ? read() : 0
        }
      })
    put(window.Element.prototype, 'scroll', {
      value(this: HTMLElement, options: ScrollToOptions) {
        this.scrollTop = Math.min(
          Math.max(0, options.top ?? 0),
          Math.max(0, content() - VIEWPORT)
        )
      }
    })
    const chat: Chat = {
      engine,
      extent,
      history,
      props: {},
      place: id => shift() + rowTop(id) - history().scrollTop,
      update: async next => {
        await act(async () => {
          shown = { ...shown, ...next }
          for (const listener of listeners)
            listener({ type: 'conversation', conversationId: 'cnv_1' })
        })
      },
      show: async (next = {}) => {
        chat.props = { ...chat.props, ...next }
        await render(
          <ConversationScreen
            engine={engine}
            userId={userIdOfGumbo(1)}
            conversationId="cnv_1"
            onMembers={() => {}}
            swipe={false}
            files={{
              PICK_SOURCES: ['files'],
              pickFiles: async () => [],
              bytesUri: async () => 'blob:photo',
              releaseUri: async () => {},
              saveFile: async () => {}
            }}
            {...chat.props}
          />
        )
      },
      scrollTo: async at => {
        await act(async () => {
          history().dispatchEvent(
            new window.WheelEvent('wheel', { bubbles: true, deltaY: -1 })
          )
          history().scrollTop = at
          history().dispatchEvent(new window.Event('scroll', { bubbles: true }))
        })
        await step(20)
      }
    }
    return chat
  }
  /** The page and its band measured, and the reader at a first position. */
  async function open(chat: Chat): Promise<void> {
    await chat.show()
    // A browser keeps the offset within the content.
    let offset = chat.history().scrollTop
    Object.defineProperty(chat.history(), 'scrollTop', {
      configurable: true,
      get(this: HTMLElement) {
        offset = Math.min(offset, Math.max(0, this.scrollHeight - VIEWPORT))
        return offset
      },
      set(this: HTMLElement, next: number) {
        offset = Math.min(
          Math.max(0, next),
          Math.max(0, this.scrollHeight - VIEWPORT)
        )
      }
    })
    await layOut(chat.history(), VIEWPORT)
    await layOut(chat.history().firstElementChild as HTMLElement, 5000)
    if (find('chat-pinned-content') != null)
      await layOut(get('chat-pinned-content'), 56)
    await watch(() => undefined, 350)
  }

  describe('the conversation’s pinned band', () => {
    it('grows in with the first pin and shrinks out with the last, holding a reader clear of it at every step', async () => {
      const chat = conversation({ messages: posts(40) })
      await open(chat)
      await chat.scrollTo(1500 + HEADER)
      const reading = 'msg_17'
      const from = chat.place(reading)
      expect(find('chat-pinned-band')).equals(undefined)
      const clear = parseFloat(
        (chat.history().firstElementChild as HTMLElement).style.paddingTop
      )
      await chat.update({ pins: [pin('msg_30')] })
      glassStandsClear('chat-pinned-band')
      const band = reveal(get('chat-pinned-content'))
      // How many steps of its growth a slow machine shows says nothing: each
      // one it does show is on the way up.
      await layOut(get('chat-pinned-content'), 56)
      // What the band's outer view reports as it grows says nothing.
      const pads = new Set<string>()
      const coming = await watchUntil(
        () => {
          pads.add(
            (chat.history().firstElementChild as HTMLElement).style.paddingTop
          )
          return { at: chat.place(reading), height: band.style.height }
        },
        () => band.style.height === 'auto'
      )
      const heights = partWay(coming.map(at => at.height))
      expect(heights).deep.equals([...heights].sort((a, b) => a - b))
      for (const { at } of coming) expect(at).closeTo(from, 1)
      expect([...pads]).deep.equals([`${clear + 64}px`])
      // Two pins, then one: the count and the words crossfade in place.
      await chat.update({ pins: [pin('msg_30'), pin('msg_31', 2)] })
      expect(get('chat-pinned-summary').textContent)
        .contains('Post 30')
        .and.contains('Post 31')
      await watch(() => undefined, 200)
      expect(get('chat-pinned-count').textContent).equals('2')
      await chat.update({ pins: [] })
      const going = await watchUntil(
        () => ({
          at: chat.place(reading),
          words: find('chat-pinned-summary')?.textContent
        }),
        () => find('chat-pinned-band') == null
      )
      for (const { at } of going) expect(at).closeTo(from, 1)
      for (const { words } of going)
        if (words != null) expect(words, 'as it last was').contains('Post 31')
      expect(find('chat-pinned-band')).equals(undefined)
      expect(
        (chat.history().firstElementChild as HTMLElement).style.paddingTop
      ).equals(`${clear}px`)
    })

    for (const menu of [false, true])
      it(`holds Android’s reader at the end when its list cuts the scroll short${menu ? ', a message’s menu open' : ''}`, async () => {
        const chat = conversation({ messages: posts(40) })
        await open(chat)
        await chat.scrollTo(chat.history().scrollHeight)
        const from = chat.place('msg_40')
        const end = chat.history().scrollTop
        if (menu) await press(labelled('More message actions'))
        platform('android')
        // The scroll view has not taken the new padding yet as it is asked.
        const scroll = Object.getOwnPropertyDescriptor(
          window.Element.prototype,
          'scroll'
        )!
        Object.defineProperty(window.Element.prototype, 'scroll', {
          ...scroll,
          value(this: HTMLElement, options: ScrollToOptions) {
            this.scrollTop = Math.min(options.top ?? 0, end)
          }
        })
        await chat.update({ pins: [pin('msg_40')] })
        await layOut(get('chat-pinned-content'), 56)
        Object.defineProperty(window.Element.prototype, 'scroll', scroll)
        if (menu) await press(labelled(lstrings.chat_cancel))
        await watchUntil(
          () => undefined,
          () => Math.abs(chat.place('msg_40') - from) <= 1
        )
      })

    it('eases a message it newly covers clear of it, one way, until a drag stops it', async () => {
      const chat = conversation({ messages: posts(40) })
      await open(chat)
      // Its top is where the band will be.
      await chat.scrollTo(
        1500 +
          parseFloat(
            (chat.history().firstElementChild as HTMLElement).style.paddingTop
          ) -
          70
      )
      expect(chat.place('msg_16')).equals(70)
      await chat.update({ pins: [pin('msg_30')] })
      await layOut(get('chat-pinned-content'), 56)
      const places = await watch(() => chat.place('msg_16'))
      expect(places).deep.equals([...places].sort((a, b) => a - b))
      expect(places.some(at => at > 71 && at < 119)).equals(true)
      expect(places.at(-1)).closeTo(HEADER + 64 + 8, 1)
      await chat.update({ pins: [] })
      await watch(() => undefined, 300)
      expect(chat.place('msg_16')).closeTo(HEADER + 64 + 8, 1)
      // Again, with a drag part way.
      await chat.scrollTo(
        1500 +
          parseFloat(
            (chat.history().firstElementChild as HTMLElement).style.paddingTop
          ) -
          70
      )
      await chat.update({ pins: [pin('msg_30')] })
      await layOut(get('chat-pinned-content'), 56)
      await step(40)
      const at = chat.history().scrollTop - 5
      await chat.scrollTo(at)
      await watch(() => undefined, 300)
      expect(chat.history().scrollTop).equals(at)
    })

    it('eases clear the row the band covers though another stands behind the header', async () => {
      const chat = conversation({ messages: posts(40) })
      await open(chat)
      const top = parseFloat(
        (chat.history().firstElementChild as HTMLElement).style.paddingTop
      )
      // One row is behind the header, and the next where the band comes.
      await chat.scrollTo(1500 + top - 10)
      expect([chat.place('msg_16'), chat.place('msg_17')]).deep.equals([
        10, 110
      ])
      await chat.scrollTo(1500 + top + 20)
      expect([chat.place('msg_16'), chat.place('msg_17')]).deep.equals([
        -20, 80
      ])
      await chat.scrollTo(1500 + top - 1)
      expect([chat.place('msg_16'), chat.place('msg_17')]).deep.equals([1, 101])
      await chat.update({ pins: [pin('msg_30')] })
      await layOut(get('chat-pinned-content'), 56)
      const places = await watch(() => chat.place('msg_17'))
      expect(places).deep.equals([...places].sort((a, b) => a - b))
      expect(places.at(-1)).closeTo(HEADER + 64 + 8, 1)
    })

    it('keeps a follower at the end, and eases a history too short to be held', async () => {
      const chat = conversation({ messages: posts(40) })
      await open(chat)
      const last = chat.place('msg_40')
      await chat.update({ pins: [pin('msg_30')] })
      await layOut(get('chat-pinned-content'), 56)
      for (const at of await watch(() => chat.place('msg_40')))
        expect(at).closeTo(last, 1)
      expect(find('chat-jump-latest')).equals(undefined)
    })

    it('moves a short history once, over the same time', async () => {
      const chat = conversation({ messages: posts(2) })
      await open(chat)
      const from = chat.place('msg_1')
      await chat.update({ pins: [pin('msg_1')] })
      await layOut(get('chat-pinned-content'), 56)
      const down = await watch(() => chat.place('msg_1'))
      expect(down[0]).lessThan(from + 60)
      expect(down).deep.equals([...down].sort((a, b) => a - b))
      expect(down.at(-1)).closeTo(from + 64, 1)
      await chat.update({ pins: [] })
      const up = await watch(() => chat.place('msg_1'))
      expect(up).deep.equals([...up].sort((a, b) => b - a))
      expect(up.at(-1)).closeTo(from, 1)
    })

    it('turns a short history back from where it is when the pin goes again at once', async () => {
      const chat = conversation({ messages: posts(2) })
      await open(chat)
      const from = chat.place('msg_1')
      await chat.update({ pins: [pin('msg_1')] })
      await layOut(get('chat-pinned-content'), 56)
      await watchUntil(
        () => undefined,
        () => chat.place('msg_1') > from + 30
      )
      const at = chat.place('msg_1')
      await chat.update({ pins: [] })
      const back = await watch(() => chat.place('msg_1'))
      // It goes on up from there, by its ease alone.
      expect(back).deep.equals([...back].sort((a, b) => b - a))
      expect(back[0], 'not from its end').at.most(at + 1)
      expect(back.at(-1)).closeTo(from, 1)
    })

    it('leaves iOS’s list to hold its own reader', async () => {
      const chat = conversation({ messages: posts(40) })
      await open(chat)
      await chat.scrollTo(1500 + HEADER)
      const at = chat.history().scrollTop
      platform('ios')
      await chat.update({ pins: [pin('msg_30')] })
      await layOut(get('chat-pinned-content'), 56)
      await watch(() => undefined, 100)
      expect(chat.history().scrollTop, 'no correction of its own').equals(at)
    })

    it('stands at rest when the chat opens with pins', async () => {
      const chat = conversation({ messages: posts(40), pins: [pin('msg_30')] })
      await chat.show()
      expect(reveal(get('chat-pinned-content')).style.height).equals('auto')
    })

    it('with Reduce Motion on, sets the clearance once and fades the history only when its rows move', async () => {
      await prefer(true)
      const chat = conversation({ messages: posts(40) })
      await open(chat)
      const fade = (): number => Number(get('chat-history-frame').style.opacity)
      await chat.scrollTo(1500 + HEADER)
      await chat.update({ pins: [pin('msg_30')] })
      await layOut(get('chat-pinned-content'), 56)
      expect((await watch(fade)).every(at => at === 1)).equals(true)
      await chat.update({ pins: [] })
      await watch(() => undefined, 200)
      await chat.scrollTo(
        1500 +
          parseFloat(
            (chat.history().firstElementChild as HTMLElement).style.paddingTop
          ) -
          70
      )
      await chat.update({ pins: [pin('msg_30')] })
      await layOut(get('chat-pinned-content'), 56)
      const seen = await watch(() => ({
        fade: fade(),
        at: chat.place('msg_16')
      }))
      expect(seen.some(at => at.fade < 1)).equals(true)
      expect(seen.at(-1)!.fade).equals(1)
      expect(new Set(seen.map(at => Math.round(at.at))).size).at.most(2)
      expect(seen.at(-1)!.at).closeTo(HEADER + 64 + 8, 1)
    })
  })

  describe('the composer band over the history', () => {
    it('eases typing and the banner, the composer at rest never pinned or cut', async () => {
      const chat = conversation({ messages: posts(40) })
      await open(chat)
      const field = get('chat-composer')
      let held: HTMLElement = field
      while (held.parentElement?.dataset.testid !== 'chat-composer-band')
        held = held.parentElement!
      const box = (): HTMLElement => held
      expect(box().style.height).equals('')
      expect(box().style.overflow).equals('')
      await chat.update({ typing: [userIdOfGumbo(2)] as never })
      const words = (): string => get('chat-composer-band').textContent ?? ''
      await watch(() => undefined, 250)
      const typed = words()
      await chat.update({ typing: [] })
      expect(words(), 'going, drawn as it was').equals(typed)
      await watch(() => undefined, 250)
      expect(words()).not.equals(typed)
      await chat.update({ composer: 'readOnly' })
      expect(words()).contains(lstrings.chat_read_only)
      expect(field.isConnected).equals(true)
      expect(box().style.pointerEvents).equals('none')
      const heights = partWay(await watch(() => box().style.height, 180))
      expect(heights.length).greaterThan(1)
      await watch(() => undefined, 150)
      expect(field.isConnected).equals(false)
      await chat.update({ composer: 'closed' })
      expect(words())
        .contains(lstrings.chat_read_only)
        .and.contains(lstrings.chat_closed_notice)
      await watch(() => undefined, 200)
      await chat.update({ composer: 'enabled' })
      expect(words()).contains(lstrings.chat_closed_notice)
      await watch(() => undefined, 450)
      const back = get('chat-composer')
      let still: HTMLElement = back
      while (still.parentElement?.dataset.testid !== 'chat-composer-band')
        still = still.parentElement!
      expect(['', 'auto']).contains(still.style.height)
      expect(still.style.overflow).not.equals('hidden')
    })

    it('holds a follower at the end at each step of the band, moves Go to latest with it, and renders no row again', async () => {
      let renders = 0
      const chat = conversation({ messages: posts(40) })
      // Every bubble reads its message's reactions as it renders.
      const [first] = chat.engine.view('cnv_1')!.messages.slice(-1)
      Object.defineProperty(first, 'reactions', {
        get: () => {
          renders += 1
          return []
        }
      })
      await open(chat)
      const controls = (): number =>
        parseFloat(get('chat-attention-controls').style.bottom)
      await layOut(get('chat-composer-band'), 60)
      await step(50)
      const before = { renders, bottom: controls() }
      for (let height = 66; height <= 120; height += 6) {
        await layOut(get('chat-composer-band'), height)
        expect(chat.history().scrollTop).equals(
          chat.history().scrollHeight - VIEWPORT
        )
        expect(controls()).equals(before.bottom + height - 60)
      }
      expect(renders).equals(before.renders)
      await layOut(get('chat-history-notice-glass'), 40)
      expect(controls()).equals(before.bottom + 100)
      expect(find('chat-jump-latest')).equals(undefined)
    })

    it('lets a follower down with a band that shrinks, by no more than it does', async () => {
      const chat = conversation({ messages: posts(40) })
      await open(chat)
      await layOut(get('chat-composer-band'), 90)
      await chat.scrollTo(chat.history().scrollHeight)
      await watch(() => undefined, 350)
      const from = chat.place('msg_40')
      await layOut(get('chat-composer-band'), 60)
      for (const at of await watch(() => chat.place('msg_40')))
        expect(at).closeTo(from + 30, 1)
    })

    it('eases a follower who reads a little short of the end there', async () => {
      const chat = conversation({ messages: posts(40) })
      await open(chat)
      await layOut(get('chat-composer-band'), 60)
      await watch(() => undefined, 350)
      await chat.scrollTo(chat.history().scrollTop - 30)
      await watch(() => undefined, 350)
      const from = chat.place('msg_40')
      await layOut(get('chat-composer-band'), 62)
      const places = await watch(() => chat.place('msg_40'))
      expect(places[0]).greaterThan(from - 20)
      expect(places).deep.equals([...places].sort((a, b) => b - a))
      expect(places.at(-1)).closeTo(from - 32, 1)
    })

    it('keeps a phone’s follower at the end while the history grows faster than it reports its scroll, until a drag', async () => {
      const chat = conversation({ messages: posts(40) })
      await open(chat)
      platform('ios')
      const content = chat.history().firstElementChild as HTMLElement
      const grow = async (by: number): Promise<void> => {
        chat.extent.more += by
        await layOut(content, chat.history().scrollHeight)
      }
      for (let grown = 0; grown < 300; grown += 30) {
        await grow(30)
        expect(chat.history().scrollTop).equals(
          chat.history().scrollHeight - VIEWPORT
        )
        expect(find('chat-jump-latest')).equals(undefined)
      }
      // A message's menu, or a drag, ends it at once.
      await chat.scrollTo(chat.history().scrollTop - 400)
      const at = chat.history().scrollTop
      await grow(30)
      await grow(30)
      expect(chat.history().scrollTop).equals(at)
      expect(find('chat-jump-latest')).not.equals(undefined)
    })
  })

  describe('a conversation that slides away or is covered', () => {
    it('stays drawn as it was, takes no touches, and starts a jump it cut off again', async () => {
      let load: ((next: ConversationView) => void) | undefined
      let loads = 0
      const chat = conversation({
        messages: posts(40, 100),
        pins: [pin('msg_1')],
        hasEarlier: true
      })
      chat.engine.loadEarlier = async () => {
        loads += 1
        return await new Promise<ConversationView>(resolve => {
          load = resolve
        })
      }
      await open(chat)
      await press(get('chat-pinned-summary'))
      await watch(() => undefined, 300)
      const notice = get('chat-history-notice')
      expect(notice.textContent).contains(lstrings.common_loading)
      expect(loads).equals(1)
      const padding = (): string =>
        (chat.history().firstElementChild as HTMLElement).style.paddingTop
      const before = padding()
      await chat.show({ active: false })
      expect(
        get('chat-pinned-band').style.pointerEvents === 'none' ||
          getComputedStyle(get('chat-pinned-band')).pointerEvents === 'none'
      ).equals(true)
      expect(padding()).equals(before)
      expect(notice.isConnected).equals(true)
      expect(notice.textContent).contains(lstrings.common_loading)
      await act(async () => {
        load!(chat.engine.view('cnv_1')!)
      })
      await watch(() => undefined, 100)
      expect(notice.isConnected).equals(true)
      await chat.show({ active: true })
      // The rows are measured again before a page is asked for.
      const again = (): boolean => loads > 1
      for (let tick = 0; tick < 150 && !again(); tick += 1) await step(20)
      expect(loads, 'started again').greaterThan(1)
      // Cancelled, the notice shrinks away drawn as it was.
      await press(get('chat-history-jump-cancel'))
      expect(find('chat-history-notice')).not.equals(undefined)
      await watch(() => undefined, 300)
      expect(find('chat-history-notice')).equals(undefined)
    })

    it('closes the pin list, which does not come back', async () => {
      const chat = conversation({
        messages: posts(40),
        pins: [pin('msg_30'), pin('msg_31', 2)]
      })
      await open(chat)
      await press(get('chat-pinned-summary'))
      expect(find('chat-action-overlay')).not.equals(undefined)
      await chat.show({ active: false })
      expect(find('chat-action-overlay')).equals(undefined)
      await chat.show({ active: true })
      await watch(() => undefined, 200)
      expect(find('chat-action-overlay')).equals(undefined)
      // Open again, it closes with its last pin, still drawing it.
      await press(get('chat-pinned-summary'))
      await watch(() => undefined, 250)
      await chat.update({ pins: [] })
      expect(get('chat-action-overlay').textContent).contains('Post 31')
      await watch(() => undefined, 250)
      expect(find('chat-action-overlay')).equals(undefined)
    })

    it('adds the files it was preparing to the draft', async () => {
      let pick: ((files: StagedFile[]) => void) | undefined
      const owner = new ChatDraftOwner(newChatWorkspaceState())
      const chat = conversation({ messages: posts(5) })
      await chat.show({
        draftOwner: owner,
        files: {
          PICK_SOURCES: ['files'],
          pickFiles: async () =>
            await new Promise(resolve => {
              pick = resolve
            }),
          bytesUri: async () => 'blob:photo',
          releaseUri: async () => {},
          saveFile: async () => {}
        }
      })
      await press(get('chat-attachment-toggle'))
      await press(labelled(lstrings.chat_file))
      await chat.show({ active: false })
      await act(async () => {
        pick!([staged('late.pdf')])
      })
      await step(30)
      expect(
        owner.draft('cnv_1').picked.map(file => file.fileName)
      ).deep.equals(['late.pdf'])
    })
  })
})
