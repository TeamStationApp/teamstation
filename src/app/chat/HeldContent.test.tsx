/* eslint-disable @typescript-eslint/unbound-method -- Kept to put them back. */
import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Text, View } from 'react-native'

import { HttpError } from '../../common/errors'
import { useRevealAtRest } from '../components/Reveal'
import { lstrings, sprintf } from '../locales/strings'
import { chatHold, type HoldDoubt, holdShows } from './chatHold'
import {
  all,
  type Chat,
  conversation,
  find,
  get,
  labelled,
  layOut,
  motionPage,
  open,
  platform,
  press,
  put,
  render,
  sizes,
  step,
  VIEWPORT,
  watch,
  watchUntil
} from './chatMotion.test.helpers'
import { chat, message, PHONE_ROOM } from './chatViews.test.helpers'
import type { ConversationScreenProps } from './ConversationScreen'
import type { MessageView } from './engine/apply'
import type { MemberView } from './engine/engine'
import {
  type Asked,
  BLAIR,
  CASEY,
  DREW,
  type Held,
  type HeldChat,
  heldChat,
  ME
} from './engine/heldChat.test.helpers'
import {
  HeldContent,
  HeldRow,
  HeldRowsProvider,
  useHeldRows,
  useHeldShown
} from './HeldContent'
import { HistoryBubble } from './HistoryBubble'

const CHAT = 'cnv_1'
const NOBODY: MemberView[] = []
/** Everything of Casey's that a screen could show. */
const CASEYS = ['Casey', 'casey-photo']

interface Fiber {
  memoizedProps: object | null
  return: Fiber | null
}

const opacityOf = (node: Element): number => {
  let shown = 1
  for (let at: Element | null = node; at != null; at = at.parentElement) {
    const { opacity } = getComputedStyle(at)
    if (opacity !== '') shown *= Number(opacity)
  }
  return shown
}
const unheard = (node: Element): boolean =>
  node.closest('[aria-hidden="true"]') != null

/** What the page draws, or says to a screen reader, that holds these words. */
function shownOf(words: string[]): string[] {
  const holds = (text: string | null | undefined): boolean =>
    text != null && words.some(word => text.includes(word))
  const found: string[] = []
  for (const node of document.body.querySelectorAll<HTMLElement>('*')) {
    const own = [...node.childNodes]
      .filter(child => child.nodeType === 3)
      .map(child => child.textContent)
      .join('')
    if ((holds(own) || holds(node.getAttribute('src'))) && opacityOf(node) > 0)
      found.push(`drawn: ${own}${node.getAttribute('src') ?? ''}`)
    for (const name of ['aria-label', 'aria-description', 'alt', 'title'])
      if (holds(node.getAttribute(name)) && !unheard(node))
        found.push(`said: ${node.getAttribute(name)}`)
    if (holds(own) && !unheard(node)) found.push(`read: ${own}`)
  }
  return found
}
const says = (text: string): boolean => shownOf([text]).length > 0

interface Stage {
  f: HeldChat
  page: Chat
  ids: Record<string, string>
  /** Watches every commit from now on for a word of Casey's. */
  guard: (words?: string[]) => () => string[]
  /** Holds the block list back, as a server slow to answer. */
  slow: (name?: Asked) => Held
  /** Lets the engine finish, and the screen with it. */
  end: (list?: Held) => Promise<void>
  /** Casey is blocked in another session. */
  blockCasey: () => Promise<void>
  saved: string[]
}

let undo: Array<() => void> = []

describe('what a hold keeps out of sight', () => {
  motionPage()
  afterEach(() => {
    for (const each of undo.reverse()) each()
    undo = []
  })

  /** A finger, whose menu lifts the message. */
  const touch = (): void => {
    put(globalThis, 'matchMedia', {
      value: (query: string) => ({
        matches: false,
        media: query,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {}
      })
    })
  }
  /**
   * A chat with a line of each person's, a photo of Casey's and a reply of
   * Blair's to it, and the reader at the newest message.
   */
  async function stage(
    more: {
      before?: (f: HeldChat, ids: Record<string, string>) => void
      props?: Partial<ConversationScreenProps>
      pins?: string[]
      still?: boolean
      pageSize?: number
    } = {}
  ): Promise<Stage> {
    const f = heldChat({ chats: [CHAT, 'cnv_2'], pageSize: more.pageSize })
    const ids: Record<string, string> = {}
    const photo = f.file(new Uint8Array([1, 2, 3]), 'image/png', {
      width: 40,
      height: 40,
      fileName: 'casey-photo.png'
    })
    ids.mine = f.say(CHAT, ME, 'Mine to keep').id
    ids.blair = f.say(CHAT, BLAIR, 'Words of Blair').id
    ids.casey = f.say(CHAT, CASEY, 'Casey says bring water', {
      attachments: [photo]
    }).id
    ids.quote = f.say(CHAT, BLAIR, 'An answer', { quote: ids.casey }).id
    more.before?.(f, ids)
    f.pin(CHAT, ...(more.pins ?? []).map(name => ids[name]))
    let drawn: MessageView[] = []
    const view = f.engine.view.bind(f.engine)
    f.engine.view = id => {
      const now = view(id)
      if (id === CHAT && now != null && now.rereading !== true)
        drawn = now.messages
      return now
    }
    const saved: string[] = []
    await f.engine.refresh()
    const page = conversation({}, { engine: f.engine, drawn: () => drawn })
    page.props = {
      userId: ME,
      files: {
        PICK_SOURCES: ['files'],
        pickFiles: async () => [],
        bytesUri: async (_bytes, _type, name) => `blob:${name}`,
        releaseUri: async () => {},
        saveFile: async (_bytes, _type, name) => {
          saved.push(name)
        }
      },
      ...more.props
    }
    undo.push(() => {
      f.engine.stop()
    })
    await open(page)
    // Laid out again now that the chat has answered.
    await layOut(page.history(), VIEWPORT)
    await layOut(page.history().firstElementChild as HTMLElement, 5000)
    if (more.still !== true) await watch(() => undefined, 200)
    f.log.length = 0
    const guard = (words = CASEYS): (() => string[]) => {
      const seen: string[] = []
      const look = (): void => {
        for (const leak of shownOf(words))
          if (!seen.includes(leak)) seen.push(leak)
      }
      look()
      const observer = new window.MutationObserver(look)
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true
      })
      undo.push(() => {
        observer.disconnect()
      })
      return () => {
        look()
        return seen
      }
    }
    const slow = (name: Asked = 'blocks'): Held => f.hold(name)
    const end = async (list?: Held): Promise<void> => {
      await act(async () => {
        list?.release()
        await f.engine.idle()
      })
      await watch(() => undefined, 350)
    }
    const blockCasey = async (): Promise<void> => {
      await act(async () => {
        f.blockElsewhere(CASEY)
        f.blocksHint()
      })
    }
    return { f, page, ids, guard, slow, end, blockCasey, saved }
  }
  const row = (id: string): HTMLElement | undefined =>
    find(`chat-message-row-${id}`)
  const rowsHidden = (): boolean =>
    all('chat-message-history')
      .flatMap(list => [
        ...list.querySelectorAll('[data-testid^="chat-message-row-"]')
      ])
      .every(node => opacityOf(node) === 0 && unheard(node))
  /** What holds the words of an open menu. */
  const menuActions = (): HTMLElement =>
    [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
      node => node.textContent === lstrings.chat_report_and_block
    )!.parentElement!
  const tops = (page: Chat, ids: string[]): number[] =>
    ids.map(id => page.place(id))

  describe('the conversation', () => {
    for (const how of ['resync', 'blocks', 'here'] as const)
      it(`goes out of sight in its place and comes back once: ${how}`, async () => {
        const { f, page, ids, slow, end } = await stage({
          pins: ['mine', 'blair']
        })
        await act(async () => {
          f.typing(CHAT, BLAIR)
        })
        await watch(() => undefined, 250)
        const list = slow(how === 'here' ? 'list' : 'blocks')
        const nodes = Object.values(ids).map(row)
        const places = tops(page, Object.values(ids))
        const padding = (page.history().firstElementChild as HTMLElement).style
          .paddingTop
        const band = get('chat-pinned-content')
        const header = get('chat-history-header').textContent
        let settled: Promise<void> | undefined
        await act(async () => {
          if (how === 'resync') f.resync()
          else if (how === 'blocks') f.blocksHint()
          else {
            settled = f.engine.setBlocked(DREW, true)
            await list.asked
          }
        })
        const checks = (): void => {
          expect(rowsHidden(), 'the rows').equals(true)
          for (const words of ['Mine to keep', 'Words of Blair', 'is typing'])
            expect(shownOf([words]), words).deep.equals([])
          expect(opacityOf(get('chat-pinned-summary'))).equals(0)
          expect(get('chat-pinned-content')).equals(band)
          expect(opacityOf(band), 'the band’s glass').equals(1)
          expect(Object.values(ids).map(row)).deep.equals(nodes)
          expect(tops(page, Object.values(ids))).deep.equals(places)
          expect(
            (page.history().firstElementChild as HTMLElement).style.paddingTop
          ).equals(padding)
          expect(get('chat-history-header').textContent).equals(header)
          expect(document.body.textContent).not.contains(
            lstrings.chat_no_messages
          )
          expect(getComputedStyle(row(ids.mine)!.parentElement!)).property(
            'pointer-events',
            'none'
          )
        }
        // Read before the checks: they can take a slow machine the second after
        // which it does say so.
        expect(says(lstrings.common_loading)).equals(false)
        checks()
        await step(60)
        checks()
        await end(list)
        await act(async () => {
          await settled
        })
        expect(Object.values(ids).map(row)).deep.equals(nodes)
        expect(tops(page, Object.values(ids))).deep.equals(places)
        for (const words of ['Mine to keep', 'Casey says', 'is typing'])
          expect(says(words), words).equals(true)
        expect(rowsHidden()).equals(false)
      })

    it('brings what was missed, and says so when it takes over a second', async () => {
      const { f, ids, slow, end } = await stage()
      const list = slow()
      f.say(CHAT, BLAIR, 'Missed it')
      await act(async () => {
        f.resync()
      })
      await watch(() => undefined, 700)
      expect(find('chat-history-reading')).equals(undefined)
      await watch(() => undefined, 500)
      expect(find('chat-history-reading')?.textContent).equals(
        lstrings.common_loading
      )
      await end(list)
      expect(find('chat-history-reading')).equals(undefined)
      expect(says('Missed it')).equals(true)
      expect(row(ids.mine)).not.equals(undefined)
      expect(find('chat-arriving-row'), 'it comes with the rest').equals(
        undefined
      )
      // One read after that arrives.
      await act(async () => {
        const { seq } = f.say(CHAT, BLAIR, 'Afterwards')
        f.hint({
          type: 'chat',
          conversationId: CHAT,
          kind: 'message',
          seq,
          at: ''
        })
      })
      await end()
      expect(find('chat-arriving-row')).not.equals(undefined)
    })

    it('marks nothing read until the rows are back, and then once', async () => {
      const { f, page, slow, end } = await stage()
      await watch(() => undefined, 200)
      f.log.length = 0
      const read = (): number =>
        f.log.filter(line => line === `markRead ${CHAT}`).length
      const calls: boolean[] = []
      const markRead = f.engine.markRead.bind(f.engine)
      f.engine.markRead = async (...args) => {
        // The list draws its rows again in the next task.
        setTimeout(() => {
          calls.push(rowsHidden())
        }, 0)
        return await markRead(...args)
      }
      const list = slow()
      f.say(CHAT, BLAIR, 'Missed it')
      await act(async () => {
        f.resync()
      })
      const field = document.querySelector('textarea')!
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(
          window.HTMLTextAreaElement.prototype,
          'value'
        )!.set!
        setter.call(field, 'A')
        field.dispatchEvent(new window.Event('input', { bubbles: true }))
        field.focus()
      })
      await watch(() => undefined, 100)
      expect(read()).equals(0)
      expect(calls).deep.equals([])
      // The chat is chosen again in its list.
      await page.show({ readingSession: 2 })
      await watch(() => undefined, 100)
      expect(calls).deep.equals([])
      await end(list)
      expect(calls).deep.equals([false])
      expect(read()).equals(1)
      expect(field.value).equals('A')
      await page.show({ readingSession: 3 })
      expect(calls, 'on show, it marks it').has.length(2)
    })

    it('keeps the banner of locked history and the typing line in their places', async () => {
      const page = conversation({
        messages: [
          message({ id: 'msg_1', seq: 1, status: 'locked', body: '' }),
          message({ id: 'msg_2', seq: 2 })
        ],
        historyLocked: true,
        historyRecovery: 'waitingForHolder',
        typing: [{ userId: BLAIR, name: 'Blair B' }],
        safetyChanges: [
          {
            userId: CASEY,
            name: 'Casey C',
            seq: 9,
            at: Date.parse('2030-01-01')
          }
        ],
        doubt: 1
      })
      let doubt: number | undefined = 1
      page.engine.doubtOf = () => doubt
      await open(page)
      const header = get('chat-history-header')
      const words = header.textContent
      expect(words).not.equals('')
      const takes = (): string =>
        getComputedStyle(header).getPropertyValue('pointer-events')
      expect(takes()).not.equals('none')
      // The notice under the last message, which names somebody.
      const notice = sprintf(lstrings.chat_safety_changed, 'Casey C')
      expect(says(notice)).equals(true)
      const line = [...document.querySelectorAll<HTMLElement>('*')].find(
        node =>
          node.childElementCount === 0 && node.textContent!.includes('typing')
      )!
      doubt = undefined
      await page.update({
        rereading: true,
        messages: [],
        typing: [],
        historyLocked: false,
        historyRecovery: 'none'
      })
      expect(says(notice)).equals(false)
      expect(takes()).equals('none')
      await watch(() => undefined, 200)
      expect(get('chat-history-header')).equals(header)
      expect(header.textContent).equals(words)
      expect(opacityOf(header)).equals(1)
      expect(line.isConnected).equals(true)
      expect(opacityOf(line)).equals(0)
      expect(row('msg_2')).not.equals(undefined)
    })

    it('shows no row of a half view, though its number is the engine’s by now', async () => {
      const page = conversation({
        messages: [message({ id: 'msg_1', seq: 1, body: 'Half of it' })],
        rereading: true,
        doubt: 5
      })
      page.engine.doubtOf = () => 5
      await open(page)
      expect(row('msg_1')).not.equals(undefined)
      expect(says('Half of it')).equals(false)
      await page.update({ rereading: undefined })
      await watch(() => undefined, 200)
      expect(says('Half of it')).equals(true)
    })

    it('begins attention once a chat opened after a change is whole, with no line of waiting', async () => {
      const f = heldChat({ chats: [CHAT, 'cnv_2'] })
      undo.push(() => {
        f.engine.stop()
      })
      f.say(CHAT, CASEY, 'Casey says bring water')
      f.say(CHAT, BLAIR, 'Words of Blair')
      await f.engine.refresh()
      f.blockElsewhere(CASEY)
      f.blocksHint()
      await f.engine.idle()
      expect(f.engine.doubtOf(CHAT)).equals(undefined)
      f.log.length = 0
      const page = conversation(
        {},
        { engine: f.engine, drawn: () => f.engine.view(CHAT)?.messages ?? [] }
      )
      page.props = { userId: ME }
      let waited = false
      const observer = new window.MutationObserver(() => {
        waited ||= find('chat-history-reading') != null
      })
      observer.observe(document.body, { subtree: true, childList: true })
      await open(page)
      await watch(() => undefined, 300)
      observer.disconnect()
      expect(says('Words of Blair')).equals(true)
      expect(waited).equals(false)
      expect(f.log.filter(line => line === `markRead ${CHAT}`)).has.length(1)
    })

    it('starts a search of the history again at the end, with no Retry', async () => {
      const f = heldChat({ chats: [CHAT], pageSize: 10 })
      undo.push(() => {
        f.engine.stop()
      })
      for (let i = 0; i < 45; i += 1) f.say(CHAT, DREW, `Post ${i}`)
      await f.engine.refresh()
      const page = conversation(
        {},
        { engine: f.engine, drawn: () => f.engine.view(CHAT)?.messages ?? [] }
      )
      page.props = { userId: ME }
      // The first page above the one the chat opened with waits.
      const messages = f.client.chatMessages.bind(f.client)
      let release = (): void => {}
      const older = new Promise<void>(resolve => {
        release = resolve
      })
      let asked = 0
      f.client.chatMessages = async (id, query = {}) => {
        const answer = await messages(id, query)
        if (query.before != null && query.before < 40) {
          asked += 1
          if (asked === 1) await older
        }
        return answer
      }
      await open(page)
      await watchUntil(
        () => undefined,
        () => asked > 0
      )
      const list = f.hold('blocks')
      await act(async () => {
        f.resync()
        release()
      })
      let retried = false
      const look = (): void => {
        retried ||= find('chat-attention-retry') != null
      }
      await watch(look, 150)
      // The search the hold cut off asks for nothing more in it.
      expect(asked).equals(1)
      await act(async () => {
        list.release()
      })
      await watchUntil(look, () => f.engine.view(CHAT)?.hasEarlier === false)
      await watchUntil(look, () => find('chat-attention-loading') == null)
      expect(retried).equals(false)
    })

    it('says nothing of an empty chat that was never read whole, and keeps an empty one’s line', async () => {
      const f = heldChat()
      undo.push(() => {
        f.engine.stop()
      })
      await f.engine.refresh()
      const page = conversation({}, { engine: f.engine, drawn: () => [] })
      page.props = { userId: ME }
      await open(page)
      expect(says(lstrings.chat_no_messages)).equals(true)
      const list = f.hold('blocks')
      await act(async () => {
        f.resync()
      })
      await step(60)
      expect(says(lstrings.chat_no_messages)).equals(true)
      await act(async () => {
        list.release()
        await f.engine.idle()
      })
      await step(60)
      expect(says(lstrings.chat_no_messages)).equals(true)
    })
  })

  describe('with the blocked person as the author', () => {
    it('their row, its photo, and the reply that quotes them', async () => {
      const { f, ids, guard, slow, end, blockCasey } = await stage()
      /** What the history gives its list to draw. */
      const drawnList = (): {
        data: MessageView[]
        renderItem: (
          message: MessageView,
          index: number
        ) => React.ReactElement<{
          children: React.ReactElement<{ from: number | undefined }>
        }>
      } => {
        const node = get('chat-message-history')
        const key = Object.keys(node).find(name =>
          name.startsWith('__reactFiber')
        )!
        let fiber = Reflect.get(node, key) as Fiber | null
        while (fiber != null && !('renderItem' in (fiber.memoizedProps ?? {})))
          fiber = fiber.return
        // The outermost: the screen's own.
        for (let at = fiber; at != null; at = at.return)
          if ('extraData' in (at.memoizedProps ?? {})) fiber = at
        return fiber!.memoizedProps as never
      }
      const numberOfRow = (message: MessageView): number | undefined =>
        drawnList().renderItem(message, 0).props.children.props.from
      const isTheirs = (message: MessageView): boolean =>
        message.id === ids.casey
      expect(shownOf(CASEYS).length).greaterThan(2)
      const list = slow()
      await blockCasey()
      const seen = guard()
      const quoting = row(ids.quote)!
      await watch(() => undefined, 120)
      const theirs = drawnList().data.find(isTheirs)!
      const old = numberOfRow(theirs)
      await end(list)
      expect(seen()).deep.equals([])
      // A list may ask for a row of the last view once more after this one has
      // been drawn: it keeps the number it came with.
      expect(f.engine.doubtOf(CHAT)).not.equals(old)
      expect(numberOfRow(theirs)).equals(old)
      expect(numberOfRow(drawnList().data[0])).equals(f.engine.doubtOf(CHAT))
      expect(row(ids.casey)).equals(undefined)
      expect(row(ids.quote)).equals(quoting)
      expect(says('An answer')).equals(true)
      expect(quoting.textContent).contains(lstrings.chat_quote_earlier)
    })

    it('the tiles of their photo and video and the row of their document', async () => {
      const names = ['theirs.png', 'theirs.mp4', 'theirs.pdf']
      const types = ['image/png', 'video/mp4', 'application/pdf']
      const { f, ids, guard, slow, end, blockCasey, saved } = await stage({
        before: (f, ids) => {
          ids.files = f.say(CHAT, CASEY, 'Casey says look', {
            attachments: names.map((fileName, at) =>
              f.file(new Uint8Array([at + 1]), types[at], { fileName })
            )
          }).id
        }
      })
      const theirs = row(ids.files)!
      const tiles = (): string =>
        `${theirs.textContent} ${[...theirs.querySelectorAll('[aria-label]')]
          .map(node => node.getAttribute('aria-label'))
          .join(' ')}`
      for (const name of names) expect(tiles()).contains(name)
      expect(theirs.querySelector('img')?.src).equals('blob:theirs.png')
      expect(shownOf(names).length).greaterThan(2)
      const clip = labelled(sprintf(lstrings.chat_open_attachment, names[1]))
      const plan = labelled(sprintf(lstrings.chat_save_file, names[2]))
      const list = slow()
      f.log.length = 0
      await blockCasey()
      const seen = guard([...CASEYS, ...names])
      expect(clip.closest('[inert]')).not.equals(null)
      // As a key can on Android, where nothing is inert.
      await press(clip)
      await press(plan)
      await step(50)
      expect(f.log).not.includes('bytes')
      expect(theirs.querySelector('video')).equals(null)
      await watch(() => undefined, 120)
      await end(list)
      expect(seen()).deep.equals([])
      expect(row(ids.files)).equals(undefined)
      expect(saved).deep.equals([])
      expect(shownOf(names)).deep.equals([])
    })

    it('the only pin: the band goes empty, and an open list slides away empty', async () => {
      for (const listOpen of [false, true]) {
        const { guard, slow, end, blockCasey } = await stage({
          pins: listOpen ? ['casey', 'mine'] : ['casey'],
          before: (f, ids) => {
            if (listOpen) ids.mine = f.say(CHAT, CASEY, 'Casey again').id
          }
        })
        if (listOpen) await press(get('chat-pinned-summary'))
        if (listOpen) await watch(() => undefined, 300)
        const list = slow()
        await blockCasey()
        const seen = guard()
        await watch(() => undefined, 100)
        expect(find('chat-pinned-content')).not.equals(undefined)
        if (listOpen)
          expect(labelled(lstrings.chat_cancel)).not.equals(undefined)
        await end(list)
        await watchUntil(
          () => undefined,
          () => find('chat-pinned-band') == null
        )
        expect(seen()).deep.equals([])
        expect(document.querySelector('[data-testid^="chat-pin-"]')).equals(
          null
        )
        for (const each of undo.reverse()) each()
        undo = []
        await render(<></>)
      }
    })

    it('the newer of two pins: the words change unseen, and its row in the list shrinks out empty', async () => {
      const { ids, guard, slow, end, blockCasey } = await stage({
        pins: ['casey', 'mine']
      })
      await press(get('chat-pinned-summary'))
      await watch(() => undefined, 300)
      expect(find(`chat-pin-${ids.casey}`)).not.equals(undefined)
      const list = slow()
      await blockCasey()
      const seen = guard()
      await watch(() => undefined, 100)
      expect(find(`chat-pin-${ids.casey}`)).not.equals(undefined)
      await end(list)
      await watchUntil(
        () => undefined,
        () => find(`chat-pin-${ids.casey}`) == null
      )
      expect(seen()).deep.equals([])
      expect(opacityOf(get(`chat-pin-${ids.mine}`))).equals(1)
      expect(get('chat-pinned-summary').textContent).contains('Mine to keep')
      expect(find('chat-pinned-count')).equals(undefined)
    })

    for (const others of [false, true])
      it(`the one typing${others ? ', beside another' : ''}`, async () => {
        const { f, guard, slow, end, blockCasey } = await stage()
        await act(async () => {
          f.typing(CHAT, CASEY)
          if (others) f.typing(CHAT, BLAIR)
        })
        await watch(() => undefined, 300)
        expect(says('typing')).equals(true)
        const list = slow()
        await blockCasey()
        const seen = guard()
        await watch(() => undefined, 100)
        await end(list)
        expect(seen()).deep.equals([])
        expect(says(sprintf(lstrings.chat_typing_one, 'Blair B'))).equals(
          others
        )
      })

    it('the message being replied to: the chip stays, and its Cancel and target', async () => {
      touch()
      const { page, ids, guard, slow, end, blockCasey } = await stage({
        props: { swipe: false }
      })
      let draft: Parameters<
        NonNullable<ConversationScreenProps['onDraftChange']>
      >[0]
      await page.show({
        onDraftChange: next => {
          draft = next
        }
      })
      await press(
        row(ids.casey)!.querySelector<HTMLElement>(
          `[aria-label="${lstrings.chat_more_message_actions}"]`
        )!
      )
      await watch(() => undefined, 300)
      await press(labelled(lstrings.chat_reply))
      await watch(() => undefined, 500)
      const title = sprintf(lstrings.chat_replying_to, 'Casey C')
      expect(says(title)).equals(true)
      const cancel = labelled(lstrings.chat_cancel_reply)
      const list = slow()
      await blockCasey()
      const seen = guard()
      await watch(() => undefined, 100)
      expect(labelled(lstrings.chat_cancel_reply)).equals(cancel)
      expect(opacityOf(cancel)).equals(1)
      await end(list)
      expect(seen()).deep.equals([])
      expect(labelled(lstrings.chat_cancel_reply)).equals(cancel)
      expect(says(lstrings.chat_message_unavailable)).equals(true)
      expect(draft!.replyTo?.id).equals(ids.casey)
    })

    it('the message under an open menu, which goes with it and does not come back', async () => {
      touch()
      // A window with room for the lifted message.
      sizes['chat-message-spotlight'] = VIEWPORT
      const { f, ids, guard, slow, end, blockCasey } = await stage()
      await press(
        row(ids.casey)!.querySelector<HTMLElement>(
          `[aria-label="${lstrings.chat_more_message_actions}"]`
        )!
      )
      await watch(() => undefined, 350)
      expect(
        get('chat-message-spotlight-controls').getAttribute('aria-label')
      ).contains('Casey')
      const lifted = get('chat-message-spotlight-preview')
      const words = [...lifted.querySelectorAll('*')].find(
        node => node.textContent === 'Casey says bring water'
      )!
      expect(opacityOf(words)).equals(1)
      const list = slow()
      await blockCasey()
      const seen = guard()
      await watch(() => undefined, 100)
      expect(opacityOf(words)).equals(0)
      expect(
        get('chat-message-spotlight-controls').getAttribute('aria-label')
      ).equals(lstrings.common_loading)
      // The actions stay, and take no press.
      await press(labelled(lstrings.chat_reply))
      await step(50)
      expect(find('chat-message-spotlight')).not.equals(undefined)
      // The view around them, whatever of the menu they give way to.
      const actions = menuActions().parentElement!
      expect(opacityOf(actions)).equals(1)
      // All it says was hidden in the commit its message went in, and the empty
      // menu then went by its own exit (which here ends as it begins).
      await end(list)
      expect(actions.isConnected).equals(false)
      expect(actions.hasAttribute('inert')).equals(true)
      expect(actions.getAttribute('aria-hidden')).equals('true')
      expect(find('chat-message-spotlight')).equals(undefined)
      expect(seen()).deep.equals([])
      const read = f.log.filter(line => line === `markRead ${CHAT}`).length
      f.say(CHAT, BLAIR, 'Later')
      await act(async () => {
        f.resync()
      })
      await end()
      expect(
        f.log.filter(line => line === `markRead ${CHAT}`).length
      ).greaterThan(read)
      await act(async () => {
        f.blockElsewhere(CASEY, false)
        f.blocksHint()
      })
      await end()
      expect(row(ids.casey)).not.equals(undefined)
      expect(find('chat-message-spotlight')).equals(undefined)
    })

    it('the message whose menu stands beside it under a pointer', async () => {
      const { f, ids, guard, slow, blockCasey } = await stage()
      await press(
        row(ids.casey)!.querySelector<HTMLElement>(
          `[aria-label="${lstrings.chat_more_message_actions}"]`
        )!
      )
      const actions = menuActions()
      const panel = actions.parentElement!
      const { top, left } = panel.style
      const list = slow()
      await blockCasey()
      const seen = guard()
      await watch(() => undefined, 100)
      expect(opacityOf(actions)).equals(1)
      await act(async () => {
        list.release()
        await f.engine.idle()
      })
      const faded = await watchUntil(
        () => {
          if (!panel.isConnected) return 0
          expect(opacityOf(actions)).equals(0)
          expect(panel.style).includes({ top, left })
          return opacityOf(panel)
        },
        () => !panel.isConnected
      )
      // Each time it is seen after that it is emptied, and goes; however few of
      // its steps a slow machine draws, none is a step back.
      expect(faded).deep.equals([...faded].sort((one, two) => two - one))
      expect(seen()).deep.equals([])
    })

    it('the message under an open menu that its author deletes meanwhile', async () => {
      touch()
      const { f, ids, end } = await stage()
      await press(
        row(ids.blair)!.querySelector<HTMLElement>(
          `[aria-label="${lstrings.chat_more_message_actions}"]`
        )!
      )
      await watch(() => undefined, 350)
      expect(find('chat-message-spotlight')).not.equals(undefined)
      await act(async () => {
        f.change(CHAT, f.messageOf(ids.blair))
        f.resync()
      })
      await end()
      expect(find('chat-message-spotlight')).equals(undefined)
      f.log.length = 0
      await act(async () => {
        const { seq } = f.say(CHAT, BLAIR, 'Later')
        f.hint({
          type: 'chat',
          conversationId: CHAT,
          kind: 'message',
          seq,
          at: ''
        })
      })
      await end()
      expect(f.log).includes(`markRead ${CHAT}`)
    })

    it('a typing line that was already going as the hold began', async () => {
      const { f, guard, slow, end } = await stage()
      await act(async () => {
        f.typing(CHAT, CASEY)
      })
      await watch(() => undefined, 300)
      await act(async () => {
        f.memory.state(CHAT)!.typing.clear()
        f.memory.emit({ type: 'conversation', conversationId: CHAT })
      })
      await step(30)
      const list = slow()
      await act(async () => {
        f.blockElsewhere(CASEY)
        f.blocksHint()
      })
      const seen = guard()
      await watch(() => undefined, 200)
      await end(list)
      expect(seen()).deep.equals([])
    })

    it('a document of theirs on its way to another app', async () => {
      const { f, ids, guard, slow, end, blockCasey, saved } = await stage({
        before: (f, ids) => {
          ids.file = f.say(CHAT, CASEY, '', {
            attachments: [
              f.file(new Uint8Array([4]), 'application/pdf', {
                fileName: 'casey-photo.pdf'
              })
            ]
          }).id
        }
      })
      const bytes = f.hold('bytes')
      await press(labelled(sprintf(lstrings.chat_save_file, 'casey-photo.pdf')))
      const list = slow()
      await blockCasey()
      const seen = guard()
      await act(async () => {
        bytes.release()
      })
      await step(50)
      expect(saved).deep.equals([])
      await end(list)
      expect(saved).deep.equals([])
      expect(seen()).deep.equals([])
      expect(row(ids.file)).equals(undefined)
    })

    it('hands no file over during a hold that changes nothing, and does on a second tap', async () => {
      const { f, slow, end, saved } = await stage({
        before: (f, ids) => {
          ids.file = f.say(CHAT, BLAIR, '', {
            attachments: [
              f.file(new Uint8Array([4]), 'application/pdf', {
                fileName: 'plan.pdf'
              })
            ]
          }).id
        }
      })
      const label = sprintf(lstrings.chat_save_file, 'plan.pdf')
      const bytes = f.hold('bytes')
      await press(labelled(label))
      const list = slow()
      const pins = f.hold('pins', CHAT)
      await act(async () => {
        f.resync()
        bytes.release()
      })
      await act(async () => {
        list.release()
        await pins.asked
      })
      await step(50)
      expect(saved).deep.equals([])
      await end(pins)
      expect(saved).deep.equals([])
      expect(says(lstrings.chat_attachment_failed)).equals(false)
      await press(labelled(label))
      await step(50)
      expect(saved).deep.equals(['plan.pdf'])
    })

    it('says nothing of a file that failed out of sight', async () => {
      const { f, slow, end } = await stage({
        before: (f, ids) => {
          ids.file = f.say(CHAT, BLAIR, '', {
            attachments: [
              f.file(new Uint8Array([4]), 'application/pdf', {
                fileName: 'plan.pdf'
              })
            ]
          }).id
        }
      })
      const label = sprintf(lstrings.chat_save_file, 'plan.pdf')
      const bytes = f.hold('bytes')
      await press(labelled(label))
      const list = slow()
      await act(async () => {
        f.resync()
      })
      await act(async () => {
        bytes.fail()
      })
      await step(50)
      await end(list)
      expect(says('plan.pdf')).equals(true)
      expect(says(lstrings.chat_attachment_failed)).equals(false)
      // In sight, it says so.
      f.failNext('bytes')
      await press(labelled(label))
      await watch(() => undefined, 200)
      expect(says(lstrings.chat_attachment_failed)).equals(true)
    })

    for (const saved of [true, false])
      it(`says that a block is not known yet, and then what came of it: ${saved ? 'saved' : 'not saved'}`, async () => {
        const { f, ids, slow, end } = await stage()
        await press(
          row(ids.casey)!.querySelector<HTMLElement>(
            `[aria-label="${lstrings.chat_more_message_actions}"]`
          )!
        )
        await watch(() => undefined, 350)
        await press(labelled(lstrings.chat_block))
        await watch(() => undefined, 500)
        const write = saved ? slow('setBlock') : undefined
        if (!saved) f.failNext('setBlock')
        const list = slow()
        await press(get('chat-safety-confirm'))
        await act(async () => {
          await write?.asked
          write?.fail(new HttpError('offline', 'No answer in time'))
          await list.asked
        })
        await watch(() => undefined, 250)
        const title = sprintf(lstrings.chat_block_title, 'Casey C')
        expect(says(lstrings.chat_block_unknown)).equals(true)
        expect(says(lstrings.chat_block_failed)).equals(false)
        expect(says(title)).equals(true)
        expect(rowsHidden()).equals(true)
        await end(list)
        await watch(() => undefined, 300)
        expect(says(title), 'it closes once it is saved').equals(!saved)
        expect(says(lstrings.chat_block_failed)).equals(!saved)
        expect(says(lstrings.chat_block_unknown)).equals(false)
        expect(row(ids.casey) == null).equals(saved)
      })

    it('leaves a confirmation as it was', async () => {
      const { f, ids, slow, end } = await stage()
      await press(
        row(ids.blair)!.querySelector<HTMLElement>(
          `[aria-label="${lstrings.chat_more_message_actions}"]`
        )!
      )
      await watch(() => undefined, 350)
      await press(labelled(lstrings.chat_block))
      await watch(() => undefined, 500)
      const title = sprintf(lstrings.chat_block_title, 'Blair B')
      expect(says(title)).equals(true)
      const list = slow()
      await act(async () => {
        f.resync()
        await list.asked
      })
      expect(rowsHidden()).equals(true)
      expect(says(title)).equals(true)
      await end(list)
      expect(says(title)).equals(true)
    })

    it('hides again a chat whose second hold begins as it fades in', async () => {
      const { f, slow, blockCasey, guard, end } = await stage()
      const first = slow()
      await act(async () => {
        f.resync()
      })
      await act(async () => {
        first.release()
        await f.engine.idle()
      })
      await step(20)
      expect(rowsHidden()).equals(false)
      const second = slow()
      await blockCasey()
      const seen = guard()
      expect(rowsHidden()).equals(true)
      await end(second)
      expect(seen()).deep.equals([])
    })
  })

  describe('whatever the screen has heard', () => {
    for (const how of ['blocks', 'resync'] as const)
      for (const over of [false, true])
        it(`covered: ${how}, the hold ${over ? 'over' : 'still on'} at the return`, async () => {
          const { f, page, ids, guard, slow, end } = await stage()
          await page.show({ active: false })
          await step(50)
          const list = slow()
          await act(async () => {
            f.blockElsewhere(CASEY)
            if (how === 'blocks') f.blocksHint()
            else f.resync()
          })
          const seen = guard()
          expect(rowsHidden()).equals(true)
          expect(
            getComputedStyle(row(ids.mine)!.parentElement!).getPropertyValue(
              'transition-duration'
            )
          ).equals('0s')
          if (over) await end(list)
          expect(rowsHidden(), 'a drag back uncovers no row').equals(true)
          await page.show({ active: true })
          if (!over) {
            await step(50)
            expect(rowsHidden()).equals(true)
          }
          await end(over ? undefined : list)
          expect(seen()).deep.equals([])
          expect(says('Mine to keep')).equals(true)
          expect(row(ids.casey)).equals(undefined)
        })

    it('covered by the safety words, and blocked there', async () => {
      const { f, page, ids, guard } = await stage()
      await page.show({ active: false })
      await step(50)
      const list = f.hold('blocks')
      let done: Promise<void> | undefined
      await act(async () => {
        done = f.engine.setBlocked(CASEY, true)
        await list.asked
      })
      const seen = guard()
      expect(rowsHidden()).equals(true)
      await page.show({ active: true })
      await act(async () => {
        list.release()
        await done
        await f.engine.idle()
      })
      await watch(() => undefined, 300)
      expect(seen()).deep.equals([])
      expect(row(ids.casey)).equals(undefined)
      expect(says('Mine to keep')).equals(true)
    })

    it('an unchanged list while covered: the rows are back before the chat answers', async () => {
      const { f, page, end } = await stage()
      await page.show({ active: false })
      await act(async () => {
        f.resync()
      })
      await end()
      const members = f.hold('members', CHAT)
      await page.show({ active: true })
      await step(20)
      expect(says('Mine to keep')).equals(true)
      expect(says('Casey says')).equals(true)
      await end(members)
    })

    for (const last of ['open', 'hold'] as const)
      it(`while opening, from memory, the ${last} answering last`, async () => {
        const f0 = await stage()
        const { f, page, slow, end } = f0
        await page.show({ active: false })
        await step(50)
        const pins = f.hold('pins', CHAT)
        await page.show({ active: true })
        expect(says('Mine to keep')).equals(true)
        const list = slow()
        await act(async () => {
          f.resync()
          await list.asked
        })
        expect(rowsHidden()).equals(true)
        const first = last === 'open' ? list : pins
        const second = last === 'open' ? pins : list
        await act(async () => {
          first.release()
        })
        await step(50)
        await end(second)
        expect(says('Mine to keep')).equals(true)
        const { messages } = f.engine.view(CHAT)!
        expect(messages).has.length(4)
      })

    it('comes back at the end of a hold, before the chat has answered its opening', async () => {
      const { f, page, slow, end } = await stage()
      await page.show({ active: false })
      const list = slow()
      await act(async () => {
        f.resync()
      })
      const members = f.hold('members', CHAT)
      await page.show({ active: true })
      await step(50)
      expect(rowsHidden()).equals(true)
      await act(async () => {
        list.release()
        await members.asked
      })
      await step(20)
      expect(says('Mine to keep')).equals(true)
      await end(members)
      expect(says('Mine to keep')).equals(true)
    })

    it('hides what is of an older view with nothing sent at all', async () => {
      let doubt: HoldDoubt = 4
      const hold = chatHold(
        { doubtOf: () => doubt ?? undefined, subscribe: () => () => {} },
        CHAT,
        () => true
      )
      const piece = (from: number | undefined): React.ReactElement => (
        <HeldContent hold={hold} from={from} testID="piece">
          <Text>Of a view</Text>
        </HeldContent>
      )
      await render(piece(3))
      expect(opacityOf(get('piece'))).equals(0)
      expect(unheard(get('piece'))).equals(true)
      await render(piece(4))
      expect(opacityOf(get('piece'))).equals(1)
      doubt = 5
      await render(piece(4))
      expect(opacityOf(get('piece'))).equals(0)
      expect(holdShows(undefined, undefined)).equals(false)
      expect(holdShows(null, undefined)).equals(true)
    })

    it('fades only before someone who is looking', async () => {
      const { f, ids, slow, end } = await stage()
      const fades = (): string =>
        getComputedStyle(row(ids.mine)!.parentElement!).getPropertyValue(
          'transition-duration'
        )
      put(document, 'visibilityState', { get: () => 'hidden' })
      const list = slow()
      await act(async () => {
        f.resync()
      })
      expect(rowsHidden()).equals(true)
      expect(fades()).equals('0s')
      await end(list)
      put(document, 'visibilityState', { get: () => 'visible' })
      const again = slow()
      await act(async () => {
        f.resync()
      })
      expect(rowsHidden()).equals(true)
      expect(fades()).equals('75ms')
      await end(again)
    })

    it('hears the engine once, however many rows and pieces it has', async () => {
      let listening = 0
      const f = heldChat()
      undo.push(() => {
        f.engine.stop()
      })
      for (let i = 0; i < 100; i += 1) f.say(CHAT, BLAIR, `Post ${i}`)
      await f.engine.refresh()
      const hear = f.engine.subscribe.bind(f.engine)
      f.engine.subscribe = listener => {
        listening += 1
        const stop = hear(listener)
        return () => {
          listening -= 1
          stop()
        }
      }
      const page = conversation(
        {},
        { engine: f.engine, drawn: () => f.engine.view(CHAT)?.messages ?? [] }
      )
      page.props = { userId: ME }
      await open(page)
      // The screen's own, for its views, and the hold's.
      expect(listening).equals(2)
    })
  })

  describe('what a person has under way', () => {
    const field = (): HTMLTextAreaElement =>
      document.querySelector<HTMLTextAreaElement>(
        `textarea[aria-label="${lstrings.chat_composer}"]`
      ) ?? document.querySelector('textarea')!
    const type = async (text: string): Promise<void> => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          window.HTMLTextAreaElement.prototype,
          'value'
        )!.set!.call(field(), text)
        field().dispatchEvent(new window.Event('input', { bubbles: true }))
      })
      await step()
    }
    const choose = async (id: string, action: string): Promise<void> => {
      await press(
        row(id)!.querySelector<HTMLElement>(
          `[aria-label="${lstrings.chat_more_message_actions}"]`
        )!
      )
      await watch(() => undefined, 350)
      await press(labelled(action))
      await watch(() => undefined, 500)
    }
    const failed = (): boolean =>
      says(lstrings.chat_message_unavailable) &&
      find('chat-history-jump-retry') != null
    /** Posts of the chat as the server has them, by their words. */
    const posted = (f: HeldChat): string[] =>
      f.engine.view(CHAT)!.messages.map(message => message.body)

    for (const changed of [false, true]) {
      const list = changed ? 'changed' : 'unchanged'
      it(`keeps a draft and its files, and the words typed meanwhile: ${list}`, async () => {
        const picked = [1, 2].map(n => ({
          stagedId: `s${n}`,
          bytes: new Uint8Array([n]),
          contentType: 'application/pdf',
          fileName: `plan-${n}.pdf`
        }))
        const { f, slow, end, blockCasey } = await stage({
          props: {
            draft: {
              text: 'Half a line',
              picked: picked,
              scrollOffset: 0
            }
          }
        })
        const waits = slow()
        if (changed) await blockCasey()
        else
          await act(async () => {
            f.resync()
          })
        const kept = (): void => {
          expect(says('plan-1.pdf') && says('plan-2.pdf')).equals(true)
        }
        expect(field().value).equals('Half a line')
        kept()
        await type('Half a line more')
        await step(60)
        expect(field().value).equals('Half a line more')
        await end(waits)
        expect(field().value).equals('Half a line more')
        kept()
      })

      it(`keeps an edit and its badge: ${list}`, async () => {
        touch()
        const { f, page, ids, slow, end, blockCasey } = await stage({
          before: (f, ids) => {
            for (let i = 0; i < 30; i += 1)
              ids[`p${i}`] = f.say(CHAT, DREW, `Post ${i}`).id
          }
        })
        await page.scrollTo(0)
        await act(async () => {
          const { seq } = f.say(CHAT, BLAIR, 'For you', { mentions: [ME] })
          f.hint({
            type: 'chat',
            conversationId: CHAT,
            kind: 'message',
            seq,
            at: ''
          })
        })
        await end()
        const badge = get('chat-attention-count')
        expect(badge.textContent).equals('1')
        await choose(ids.mine, lstrings.chat_edit)
        expect(field().value).equals('Mine to keep')
        await type('Mine to keep, edited')
        const waits = slow()
        if (changed) await blockCasey()
        else
          await act(async () => {
            f.resync()
          })
        const stands = (): void => {
          expect(says(lstrings.chat_editing)).equals(true)
          expect(field().value).equals('Mine to keep, edited')
          expect(find('chat-attention-count')).equals(badge)
          expect(find('chat-attention-retry')).equals(undefined)
          expect(find('chat-attention-loading')).equals(undefined)
        }
        stands()
        expect(says('For you')).equals(false)
        expect(badge.getAttribute('aria-label')).equals(lstrings.common_loading)
        const digit = [...badge.querySelectorAll('*')].find(
          node => node.childElementCount === 0
        )!
        expect(opacityOf(digit)).equals(0)
        await step(60)
        stands()
        await end(waits)
        stands()
        expect(badge.textContent).equals('1')
        expect(badge.getAttribute('aria-label')).equals(
          sprintf(lstrings.chat_attention_count, 1)
        )
      })
    }

    it('cancels an edit whose message went meanwhile, at the end and not before', async () => {
      touch()
      const { f, ids, slow, end } = await stage()
      await choose(ids.mine, lstrings.chat_edit)
      const waits = slow()
      await act(async () => {
        f.change(CHAT, f.messageOf(ids.mine))
        f.resync()
      })
      await step(60)
      expect(says(lstrings.chat_editing)).equals(true)
      await end(waits)
      expect(says(lstrings.chat_editing)).equals(false)
    })

    it('counts on the badge only the mentions still there', async () => {
      const { f, page, guard, slow, end, blockCasey } = await stage({
        before: (f, ids) => {
          for (let i = 0; i < 30; i += 1)
            ids[`p${i}`] = f.say(CHAT, DREW, `Post ${i}`).id
        }
      })
      await page.scrollTo(0)
      await act(async () => {
        f.say(CHAT, CASEY, 'Casey for you', { mentions: [ME] })
        const { seq } = f.say(CHAT, BLAIR, 'For you', { mentions: [ME] })
        f.hint({
          type: 'chat',
          conversationId: CHAT,
          kind: 'message',
          seq,
          at: ''
        })
      })
      await end()
      expect(get('chat-attention-count').textContent).equals('2')
      const waits = slow()
      await blockCasey()
      const seen = guard()
      // Every number the badge shows, from the first commit that ends the hold.
      const counted = new Set<string>()
      const observer = new window.MutationObserver(() => {
        for (const badge of all('chat-attention-count'))
          for (const node of badge.querySelectorAll('*'))
            if (node.childElementCount === 0 && opacityOf(node) > 0)
              counted.add(node.textContent ?? '')
      })
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true
      })
      await end(waits)
      observer.disconnect()
      expect([...counted]).deep.equals(['1'])
      expect(all('chat-attention-count')).has.length(1)
      expect(seen()).deep.equals([])
      const again = slow()
      await act(async () => {
        f.blockElsewhere(BLAIR)
        f.blocksHint()
      })
      await end(again)
      expect(find('chat-attention-count')).equals(undefined)
    })

    it('takes no mention for seen that was scrolled past out of sight', async () => {
      const { f, page, slow, end } = await stage({
        before: (f, ids) => {
          for (let i = 0; i < 30; i += 1)
            ids[`p${i}`] = f.say(CHAT, DREW, `Post ${i}`).id
        }
      })
      await page.scrollTo(0)
      await act(async () => {
        const { seq } = f.say(CHAT, BLAIR, 'For you', { mentions: [ME] })
        f.hint({
          type: 'chat',
          conversationId: CHAT,
          kind: 'message',
          seq,
          at: ''
        })
      })
      await end()
      expect(get('chat-attention-count').textContent).equals('1')
      const waits = slow()
      await act(async () => {
        f.resync()
      })
      await page.scrollTo(5000)
      await watch(() => undefined, 200)
      await page.scrollTo(0)
      await watch(() => undefined, 200)
      await end(waits)
      await watch(() => undefined, 200)
      expect(find('chat-attention-count')?.textContent).equals('1')
    })

    it('sends a plain message at once from a chat opened during the hold', async () => {
      const f = heldChat({ chats: [CHAT] })
      undo.push(() => {
        f.engine.stop()
      })
      f.say(CHAT, CASEY, 'Casey says bring water')
      await f.engine.refresh()
      const list = f.hold('blocks')
      f.resync()
      const page = conversation(
        {},
        { engine: f.engine, drawn: () => f.engine.view(CHAT)?.messages ?? [] }
      )
      page.props = { userId: ME }
      await open(page)
      expect(field()).not.equals(null)
      expect(says(lstrings.chat_no_messages)).equals(false)
      await type('On my way')
      await press(labelled(lstrings.chat_send))
      await watch(() => undefined, 100)
      expect(f.log.filter(line => line === `post ${CHAT}`)).has.length(1)
      expect(says(lstrings.chat_cannot_load)).equals(false)
      await act(async () => {
        list.release()
        await f.engine.idle()
      })
      await watch(() => undefined, 300)
      expect(posted(f)).deep.equals(['Casey says bring water', 'On my way'])
      expect(says('On my way')).equals(true)
      expect(field().value).equals('')
    })

    it('saves an edit made during the hold once, after its end', async () => {
      touch()
      const { f, ids, slow, end } = await stage()
      await choose(ids.mine, lstrings.chat_edit)
      const waits = slow()
      await act(async () => {
        f.resync()
      })
      await type('Mine, edited')
      await press(labelled(lstrings.chat_send))
      await step(60)
      const posts = (): number =>
        f.log.filter(line => line === `post ${CHAT}`).length
      expect(posts()).equals(0)
      expect(says(lstrings.chat_editing)).equals(true)
      await end(waits)
      await end()
      expect(posts()).equals(1)
      expect(posted(f)).includes('Mine, edited')
      expect(says(lstrings.chat_editing)).equals(false)
    })

    it('sends a reply made during the hold once, after its end', async () => {
      touch()
      const { f, ids, slow, end, saved } = await stage()
      expect(saved).deep.equals([])
      await choose(ids.blair, lstrings.chat_reply)
      const waits = slow()
      await act(async () => {
        f.resync()
      })
      await type('An answer of mine')
      await press(labelled(lstrings.chat_send))
      await step(60)
      expect(f.log).not.includes(`post ${CHAT}`)
      await end(waits)
      await end()
      const sent = f.engine.view(CHAT)!.messages.at(-1)!
      expect(sent.body).equals('An answer of mine')
      expect(sent.quote?.id).equals(ids.blair)
      expect(posted(f).filter(body => body === sent.body)).has.length(1)
    })

    it('sends a reply with its file once, when the hold begins as the file goes up', async () => {
      touch()
      const { f, ids, slow, end } = await stage({
        props: {
          draft: {
            text: '',
            picked: [
              {
                stagedId: 's1',
                bytes: new Uint8Array([1]),
                contentType: 'application/pdf',
                fileName: 'plan.pdf'
              }
            ] as never,
            scrollOffset: 0
          }
        }
      })
      await choose(ids.blair, lstrings.chat_reply)
      const part = f.hold('upload')
      await press(labelled(lstrings.chat_send))
      await act(async () => {
        await part.asked
      })
      const waits = slow()
      await act(async () => {
        f.resync()
        part.release()
      })
      await step(60)
      expect(f.log).not.includes(`post ${CHAT}`)
      expect(says('plan.pdf')).equals(true)
      await end(waits)
      await end()
      expect(f.log.filter(line => line === `post ${CHAT}`)).has.length(1)
      const sent = f.engine.view(CHAT)!.messages.at(-1)!
      expect(sent.quote?.id).equals(ids.blair)
      expect(sent.attachments[0].fileName).equals('plan.pdf')
    })

    it('fails a reply after ten seconds with its words and chip kept', async () => {
      touch()
      const { f, ids, slow, end } = await stage()
      await choose(ids.blair, lstrings.chat_reply)
      const real = globalThis.setTimeout
      put(globalThis, 'setTimeout', {
        value: (run: () => void, ms?: number, ...rest: unknown[]) =>
          real(run, ms === 10_000 ? 200 : ms, ...rest)
      })
      const waits = slow()
      await act(async () => {
        f.resync()
      })
      await type('An answer of mine')
      await press(labelled(lstrings.chat_send))
      await watch(() => undefined, 400)
      expect(field().value).equals('An answer of mine')
      expect(labelled(lstrings.chat_cancel_reply)).not.equals(undefined)
      expect(says(lstrings.chat_send_failed)).equals(true)
      expect(f.log).not.includes(`post ${CHAT}`)
      await end(waits)
      expect(field().value).equals('An answer of mine')
    })

    /** Forty posts, ten to a page, the reader at the end; a pin to the first. */
    async function far(): Promise<Stage> {
      const made = await stage({
        pageSize: 10,
        pins: ['mine'],
        before: (f, ids) => {
          for (let i = 0; i < 40; i += 1)
            ids[`p${i}`] = f.say(CHAT, DREW, `Post ${i}`).id
          f.readAll(CHAT)
        }
      })
      // Where a browser measures a row in the history's content.
      const { page } = made
      const proto = window.HTMLElement.prototype
      put(proto, 'offsetWidth', { get: () => 360 })
      put(proto, 'offsetTop', {
        get(this: HTMLElement) {
          const id = /^chat-message-row-(.+)$/.exec(
            this.dataset?.testid ?? ''
          )?.[1]
          return id == null ? 0 : page.place(id) + page.history().scrollTop
        }
      })
      return made
    }
    const landed = (id: string): boolean => find(`chat-highlight-${id}`) != null

    for (const when of ['search', 'retry'] as const)
      it(`lands a jump caught by a hold, or begun in one: ${when}`, async () => {
        const { f, page, ids, slow, end } = await far()
        if (when === 'retry') {
          f.failNext('messages', 1)
          await press(get('chat-pinned-summary'))
          await watchUntil(() => undefined, failed)
        }
        const asked = f.hold('messages', CHAT)
        if (when === 'search') {
          await press(get('chat-pinned-summary'))
          await act(async () => {
            await asked.asked
          })
        }
        const waits = slow()
        await act(async () => {
          f.resync()
        })
        if (when === 'retry') await press(get('chat-history-jump-retry'))
        await act(async () => {
          asked.release()
        })
        // What the last jump said fades out first.
        await watch(() => undefined, 300)
        expect(find('chat-history-jump-cancel')).not.equals(undefined)
        expect(failed()).equals(false)
        await act(async () => {
          waits.release()
        })
        // A browser tells of each page as it is laid out.
        for (let height = 5001; !landed(ids.mine); height += 1) {
          expect(height, 'it never landed').lessThan(5200)
          await layOut(page.history().firstElementChild as HTMLElement, height)
          await step(20)
        }
        expect(failed()).equals(false)
        await end()
      })

    it('offers Retry for a jump the hold keeps for ten seconds', async () => {
      const { f, slow, end } = await far()
      const real = globalThis.setTimeout
      put(globalThis, 'setTimeout', {
        value: (run: () => void, ms?: number, ...rest: unknown[]) =>
          real(run, ms === 10_000 ? 200 : ms, ...rest)
      })
      const page = f.hold('messages', CHAT)
      await press(get('chat-pinned-summary'))
      await act(async () => {
        await page.asked
      })
      const waits = slow()
      await act(async () => {
        f.resync()
        page.release()
      })
      await watchUntil(() => undefined, failed)
      await end(waits)
    })

    it('loads earlier messages after the hold, the rows staying where they were', async () => {
      const { f, page, ids, slow, end } = await far()
      await page.scrollTo(0)
      const page2 = f.hold('messages', CHAT)
      await press(labelled(lstrings.chat_load_earlier))
      await act(async () => {
        await page2.asked
      })
      const waits = slow()
      await act(async () => {
        f.resync()
      })
      await act(async () => {
        page2.release()
      })
      await step(60)
      expect(rowsHidden()).equals(true)
      await end(waits)
      await watch(() => undefined, 300)
      expect(f.engine.view(CHAT)!.messages.length).greaterThan(10)
      expect(says(lstrings.chat_send_failed)).equals(false)
      expect(ids.p30).not.equals(undefined)
    })
  })

  describe('hidden from more than the eye', () => {
    /** What the keyboard can still reach in a hidden part of the page. */
    const reachable = (node: Element): string[] =>
      node.closest('[inert]') != null ||
      getComputedStyle(node).visibility === 'hidden'
        ? []
        : [
            ...node.querySelectorAll<HTMLElement>(
              'a[href],button,[tabindex="0"]'
            )
          ]
            .filter(
              each =>
                each.closest('[inert]') == null &&
                each.getAttribute('aria-disabled') !== 'true'
            )
            .map(each => each.getAttribute('aria-label') ?? each.textContent!)

    // jsdom gives `inert` no behaviour: what it can say is that it is there. In
    // a browser it takes the focus, readers, Copy and Find past what has it.
    it('leaves nothing hidden within reach of the keyboard', async () => {
      const { ids, slow, blockCasey, end } = await stage({
        pins: ['link', 'casey'],
        before: (f, ids) => {
          ids.link = f.say(
            CHAT,
            CASEY,
            'Casey link https://casey.example/secret now'
          ).id
        }
      })
      const list = slow()
      await blockCasey()
      await watch(() => undefined, 150)
      const found = {
        link: reachable(row(ids.link)!),
        words: reachable(row(ids.casey)!),
        band: reachable(get('chat-pinned-content'))
      }
      await end(list)
      expect(found).deep.equals({ link: [], words: [], band: [] })
    })

    it('opens no link of theirs from the keyboard during a hold', async () => {
      const opened: string[] = []
      const { ids, slow, blockCasey, end } = await stage({
        props: {
          onOpenLink: async address => {
            opened.push(address)
          }
        },
        before: (f, ids) => {
          ids.link = f.say(
            CHAT,
            CASEY,
            'Casey link https://casey.example/secret now'
          ).id
        }
      })
      const link = row(ids.link)!.querySelector<HTMLElement>('a[href]')!
      await act(async () => {
        link.focus()
      })
      const list = slow()
      await blockCasey()
      await watch(() => undefined, 150)
      const focused = document.activeElement === link
      // Enter on a focused link is a click, whatever `pointer-events` says. A
      // browser moves the focus out of what turns inert, so this asks for that.
      if (focused && link.closest('[inert]') == null)
        await act(async () => {
          link.dispatchEvent(
            new window.MouseEvent('click', { bubbles: true, cancelable: true })
          )
        })
      await end(list)
      expect(opened).deep.equals([])
    })

    it('rests the focus on the conversation, and gives it back', async () => {
      const { f, ids, slow, end, blockCasey } = await stage()
      const more = (id: string): HTMLElement =>
        row(id)!.querySelector<HTMLElement>(
          `[aria-label="${lstrings.chat_more_message_actions}"]`
        )!
      const mine = more(ids.mine)
      const take = async (node: HTMLElement): Promise<void> => {
        await act(async () => {
          node.focus()
        })
        expect(document.activeElement).equals(node)
      }
      await take(mine)
      const list = slow()
      await act(async () => {
        f.resync()
      })
      expect(document.activeElement).equals(get('chat-viewport'))
      await end(list)
      expect(document.activeElement).equals(mine)
      // Moved on meanwhile, it stays where the person took it.
      const again = slow()
      await act(async () => {
        f.resync()
      })
      const field = document.querySelector('textarea')!
      await take(field)
      await end(again)
      expect(document.activeElement).equals(field)
      // What had it is gone.
      await take(more(ids.casey))
      const last = slow()
      await blockCasey()
      await end(last)
      expect(document.activeElement).equals(get('chat-viewport'))
    })

    it('leaves the person’s own field its focus and its selection', async () => {
      const { slow, end, blockCasey } = await stage({
        props: { draft: { text: 'Half a line', picked: [], scrollOffset: 0 } }
      })
      const field = document.querySelector('textarea')!
      await act(async () => {
        field.focus()
        field.setSelectionRange(2, 7)
      })
      const kept = (): void => {
        expect(document.activeElement).equals(field)
        expect([field.selectionStart, field.selectionEnd]).deep.equals([2, 7])
        expect(field.closest('[inert]')).equals(null)
      }
      const list = slow()
      await blockCasey()
      kept()
      await watch(() => undefined, 150)
      kept()
      await end(list)
      kept()
    })

    it('keeps the focus in an open list of pins, whose hidden rows a key passes by', async () => {
      const { ids, slow, end, blockCasey } = await stage({
        pins: ['casey', 'mine']
      })
      await press(get('chat-pinned-summary'))
      await watch(() => undefined, 300)
      const theirs = get(`chat-pin-${ids.casey}`)
      const panel = document.querySelector<HTMLElement>(
        `[aria-label="${lstrings.chat_pinned_messages}"]`
      )!
      await act(async () => {
        theirs.focus()
      })
      expect(panel.contains(document.activeElement)).equals(true)
      const list = slow()
      await blockCasey()
      expect(document.activeElement).equals(panel)
      const tab = async (): Promise<void> => {
        await act(async () => {
          document.dispatchEvent(
            new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true })
          )
        })
      }
      await tab()
      expect(document.activeElement!.closest('[inert]')).equals(null)
      await end(list)
      await tab()
      expect(document.activeElement).equals(get(`chat-pin-${ids.mine}`))
    })

    it('leaves no selected words of theirs to copy', async () => {
      const { ids, slow, blockCasey, end } = await stage()
      const words = [...row(ids.casey)!.querySelectorAll('*')].find(
        node =>
          node.childElementCount === 0 &&
          node.textContent === 'Casey says bring water'
      )!
      const range = document.createRange()
      range.selectNodeContents(words)
      window.getSelection()!.removeAllRanges()
      window.getSelection()!.addRange(range)
      const list = slow()
      await blockCasey()
      await watch(() => undefined, 150)
      const copied =
        words.closest('[inert]') == null
          ? window.getSelection()!.toString()
          : ''
      await end(list)
      expect(copied).equals('')
      // Not put back with the rows.
      expect(window.getSelection()!.toString()).equals('')
    })

    it('hands over nothing a key asks for out of sight, as one can on Android', async () => {
      const opened: string[] = []
      const { f, ids, slow, end, saved } = await stage({
        props: {
          onOpenLink: async address => {
            opened.push(address)
          }
        },
        before: (f, ids) => {
          ids.link = f.say(CHAT, BLAIR, 'See https://blair.example/a now').id
          ids.file = f.say(CHAT, BLAIR, '', {
            attachments: [
              f.file(new Uint8Array([4]), 'application/pdf', {
                fileName: 'plan.pdf'
              })
            ]
          }).id
        }
      })
      const link = row(ids.link)!.querySelector<HTMLElement>('a[href]')!
      const file = labelled(sprintf(lstrings.chat_save_file, 'plan.pdf'))
      const tap = async (): Promise<void> => {
        await act(async () => {
          link.dispatchEvent(
            new window.MouseEvent('click', { bubbles: true, cancelable: true })
          )
        })
        await press(file)
        await step(50)
      }
      const list = slow()
      await act(async () => {
        f.resync()
      })
      f.log.length = 0
      await tap()
      expect(f.log).not.includes('bytes')
      await end(list)
      expect({ opened, saved }).deep.equals({ opened: [], saved: [] })
      await tap()
      expect(opened).has.length(1)
      expect(saved).deep.equals(['plan.pdf'])
    })

    it('hands no file over from a chat that has been left', async () => {
      const { f, saved } = await stage({
        before: (f, ids) => {
          ids.file = f.say(CHAT, CASEY, '', {
            attachments: [
              f.file(new Uint8Array([4]), 'application/pdf', {
                fileName: 'casey-photo.pdf'
              })
            ]
          }).id
        }
      })
      const bytes = f.hold('bytes')
      await press(labelled(sprintf(lstrings.chat_save_file, 'casey-photo.pdf')))
      await render(<></>)
      await act(async () => {
        bytes.release()
        await f.engine.idle()
      })
      await step(50)
      expect(saved).deep.equals([])
    })

    // The stand-in does as the phones' own: it writes the file, asks, and then
    // presents it.
    it('presents no file whose writing a doubt overtook', async () => {
      const presented: string[] = []
      const { slow, end, blockCasey } = await stage({
        before: (f, ids) => {
          ids.file = f.say(CHAT, CASEY, '', {
            attachments: [
              f.file(new Uint8Array([4]), 'application/pdf', {
                fileName: 'casey-photo.pdf'
              })
            ]
          }).id
        },
        props: {
          files: {
            PICK_SOURCES: ['files'],
            pickFiles: async () => [],
            bytesUri: async (_bytes, _type, name) => `blob:${name}`,
            releaseUri: async () => {},
            saveFile: async (
              _bytes: Uint8Array,
              _type: string,
              name: string,
              may: () => boolean = () => true
            ) => {
              await new Promise(resolve => setTimeout(resolve, 120))
              if (!may()) return
              presented.push(`${name}, rows hidden: ${rowsHidden()}`)
            }
          }
        }
      })
      await press(labelled(sprintf(lstrings.chat_save_file, 'casey-photo.pdf')))
      await step(20)
      const list = slow()
      await blockCasey()
      await watch(() => undefined, 200)
      await end(list)
      expect(presented).deep.equals([])
    })

    it('shows a chat again that was gone and is back, and after a block too', async () => {
      const { f, end, blockCasey } = await stage()
      const pins = f.client.chatPins.bind(f.client)
      let gone = true
      f.client.chatPins = async id => {
        if (!gone || id !== CHAT) return await pins(id)
        gone = false
        throw new HttpError('notFound', 'No such chat')
      }
      await act(async () => {
        f.resync()
      })
      await end()
      expect(says(lstrings.chat_cannot_load)).equals(true)
      await act(async () => {
        f.resync()
      })
      await end()
      const back = says('Mine to keep')
      const none = says(lstrings.chat_no_messages)
      await blockCasey()
      await end()
      await watch(() => undefined, 1500)
      const after = says('Mine to keep')
      const reading = find('chat-history-reading') != null
      expect({ back, none, after, reading }).deep.equals({
        back: true,
        none: false,
        after: true,
        reading: false
      })
    })

    it('clears a draft whose message arrives after its send gave up', async () => {
      const { f, slow, end } = await stage()
      const field = document.querySelector('textarea')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          window.HTMLTextAreaElement.prototype,
          'value'
        )!.set!.call(field, 'On my way')
        field.dispatchEvent(new window.Event('input', { bubbles: true }))
      })
      const post = slow('post')
      await press(labelled(lstrings.chat_send))
      await act(async () => {
        await post.asked
        // The server has stored it; its answer never came.
        post.fail(new HttpError('offline', 'No answer in time'))
      })
      await watch(() => undefined, 100)
      expect(says(lstrings.chat_send_failed)).equals(true)
      await act(async () => {
        f.resync()
      })
      await end()
      const posted = f.engine
        .view(CHAT)!
        .messages.filter(each => each.body === 'On my way')
      expect(posted).has.length(1)
      expect({
        draft: document.querySelector('textarea')!.value,
        failed: says(lstrings.chat_send_failed)
      }).deep.equals({ draft: '', failed: false })
    })
  })

  describe('a post that nobody heard the end of', () => {
    const field = (): HTMLTextAreaElement => document.querySelector('textarea')!
    const type = async (text: string): Promise<void> => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          window.HTMLTextAreaElement.prototype,
          'value'
        )!.set!.call(field(), text)
        field().dispatchEvent(new window.Event('input', { bubbles: true }))
      })
      await step()
    }
    /** Sends words whose answer is lost, the server having them or not. */
    async function lost(
      stored: boolean,
      files?: ConversationScreenProps['files'],
      first?: () => Promise<void>
    ): Promise<Stage> {
      touch()
      const made = await stage(files == null ? {} : { props: { files } })
      const { f, slow } = made
      await first?.()
      await type('On my way')
      const post = stored ? slow('post') : undefined
      if (!stored) f.failNext('post')
      await press(labelled(lstrings.chat_send))
      await act(async () => {
        await post?.asked
        post?.fail(new HttpError('offline', 'No answer in time'))
      })
      await watch(() => undefined, 100)
      expect(says(lstrings.chat_send_failed)).equals(true)
      return made
    }
    const mine = (f: HeldChat): string[] =>
      f.engine
        .view(CHAT)!
        .messages.filter(each => each.mine)
        .map(each => each.body)
        .slice(1)

    const plan = {
      fileName: 'plan.pdf',
      contentType: 'application/pdf',
      bytes: new Uint8Array([1])
    }
    const picks: ConversationScreenProps['files'] = {
      PICK_SOURCES: ['files'],
      pickFiles: async () => [plan],
      bytesUri: async () => 'blob:plan',
      releaseUri: async () => {},
      saveFile: async () => {}
    }
    const addFile = async (): Promise<void> => {
      await press(labelled(lstrings.chat_attach))
      await press(labelled(lstrings.chat_file))
      await step(40)
    }

    for (const stored of [true, false])
      it(`posts changed words once: ${stored ? 'stored' : 'not stored'}`, async () => {
        const { f, end } = await lost(stored)
        await type('On my way now')
        await press(labelled(lstrings.chat_send))
        await end()
        await end()
        expect(mine(f)).deep.equals(['On my way now'])
        expect(field().value).equals('')
        expect(says(lstrings.chat_editing)).equals(false)
        expect(says(lstrings.chat_send_failed)).equals(false)
      })

    for (const other of ['reply', 'file'] as const)
      it(`posts a draft with another ${other} beside it, by one press`, async () => {
        const { f, ids, end } = await lost(true, picks)
        if (other === 'reply') {
          await press(
            row(ids.blair)!.querySelector<HTMLElement>(
              `[aria-label="${lstrings.chat_more_message_actions}"]`
            )!
          )
          await watch(() => undefined, 350)
          await press(labelled(lstrings.chat_reply))
          await watch(() => undefined, 500)
        } else await addFile()
        await press(labelled(lstrings.chat_send))
        await end()
        await end()
        expect(mine(f)).deep.equals(['On my way', 'On my way'])
        const sent = f.engine.view(CHAT)!.messages.at(-1)!
        expect([sent.quote?.id, sent.attachments[0]?.fileName]).deep.equals(
          other === 'reply' ? [ids.blair, undefined] : [undefined, 'plan.pdf']
        )
        expect(says(lstrings.chat_send_failed)).equals(false)
        expect(field().value).equals('')
        expect(find('chat-attachment-tray')).equals(undefined)
      })

    it('takes the caption off a file by one press, and posts no second file', async () => {
      const { f, end } = await lost(true, picks, addFile)
      await type('')
      await press(labelled(lstrings.chat_send))
      await end()
      await end()
      const sent = f.engine
        .view(CHAT)!
        .messages.filter(each => each.attachments[0]?.fileName === 'plan.pdf')
      expect(sent.map(each => each.body)).deep.equals([''])
      expect(mine(f)).deep.equals([''])
      expect(says(lstrings.chat_send_failed)).equals(false)
      expect(says(lstrings.chat_editing)).equals(false)
      expect(find('chat-attachment-tray')).equals(undefined)
    })

    /** Send meets the post while the chat is read again; then the hold ends. */
    async function metInHold(
      change: () => Promise<void>,
      meanwhile?: () => Promise<void>
    ): Promise<Stage> {
      const made = await lost(true, picks)
      await change()
      const list = made.slow()
      await act(async () => {
        made.f.resync()
        await list.asked
      })
      await press(labelled(lstrings.chat_send))
      await watch(() => undefined, 200)
      expect(made.f.log.filter(line => line === `post ${CHAT}`)).has.length(2)
      expect(says(lstrings.chat_send_failed)).equals(true)
      await meanwhile?.()
      await made.end(list)
      await made.end()
      return made
    }

    for (const other of ['file', 'words'] as const)
      it(`sends a draft with other ${other} once after the hold in which Send met the post`, async () => {
        const { f } = await metInHold(
          other === 'file'
            ? addFile
            : async () => {
                await type('On my way now')
              }
        )
        expect(mine(f)).deep.equals(
          other === 'file' ? ['On my way', 'On my way'] : ['On my way now']
        )
        expect(f.log.filter(line => line === `post ${CHAT}`)).has.length(3)
        expect(says(lstrings.chat_send_failed)).equals(false)
        expect(says(lstrings.chat_editing)).equals(false)
        expect(field().value).equals('')
        expect(find('chat-attachment-tray')).equals(undefined)
      })

    it('does not send after the hold a draft changed since, and says it was not sent', async () => {
      const { f } = await metInHold(addFile, async () => {
        await type('On my way, and then')
      })
      expect(mine(f)).deep.equals(['On my way'])
      expect(field().value).equals('On my way, and then')
      expect(says(lstrings.chat_send_failed)).equals(true)
      await press(labelled(lstrings.chat_send))
      await watch(() => undefined, 300)
      expect(mine(f)).deep.equals(['On my way', 'On my way, and then'])
      expect(says(lstrings.chat_send_failed)).equals(false)
    })

    it('sends nothing after a hold in which nobody pressed Send', async () => {
      const { f, slow, end } = await lost(true, picks)
      await addFile()
      const list = slow()
      await act(async () => {
        f.resync()
        await list.asked
      })
      await watch(() => undefined, 200)
      await end(list)
      await end()
      expect(mine(f)).deep.equals(['On my way'])
      expect(find('chat-attachment-tray')).not.equals(undefined)
      expect(says(lstrings.chat_send_failed)).equals(false)
    })

    it('does not send a draft that is being changed as it learns of the post', async () => {
      const { f, ids, slow, end } = await lost(true)
      await press(
        row(ids.blair)!.querySelector<HTMLElement>(
          `[aria-label="${lstrings.chat_more_message_actions}"]`
        )!
      )
      await watch(() => undefined, 350)
      await press(labelled(lstrings.chat_reply))
      await watch(() => undefined, 500)
      const post = slow('post')
      await press(labelled(lstrings.chat_send))
      await act(async () => {
        await post.asked
      })
      await type('On my way, and then')
      await end(post)
      await end()
      expect(mine(f)).deep.equals(['On my way'])
      expect(field().value).equals('On my way, and then')
      // It is a message of its own by the next press.
      await press(labelled(lstrings.chat_send))
      await end()
      expect(mine(f)).deep.equals(['On my way', 'On my way, and then'])
    })

    it('makes words changed before it arrived an edit of it, in the open', async () => {
      const { f, end } = await lost(true)
      await type('On my way now')
      await act(async () => {
        f.resync()
      })
      await end()
      expect(says(lstrings.chat_editing)).equals(true)
      expect(says(lstrings.chat_send_failed)).equals(false)
      expect(field().value).equals('On my way now')
      expect(mine(f)).deep.equals(['On my way'])
      await press(labelled(lstrings.chat_send))
      await end()
      expect(mine(f)).deep.equals(['On my way now'])
      expect(field().value).equals('')
      expect(says(lstrings.chat_editing)).equals(false)
    })
  })

  describe('on a phone', () => {
    it('fades the rows by one value, and hides at once what is not looked at', async () => {
      platform('ios')
      const { f, page, ids, slow, end } = await stage()
      const list = slow()
      await act(async () => {
        f.resync()
      })
      const seen = await watch(() => opacityOf(row(ids.mine)!), 200)
      expect(unheard(row(ids.mine)!)).equals(true)
      expect(
        seen.some(at => at > 0 && at < 1),
        'part way'
      ).equals(true)
      expect(seen.at(-1)).equals(0)
      await end(list)
      expect(opacityOf(row(ids.mine)!)).equals(1)
      await page.show({ active: false })
      const again = slow()
      await act(async () => {
        f.resync()
      })
      expect(opacityOf(row(ids.mine)!)).equals(0)
      await end(again)
      await page.show({ active: true })
      await end()
      expect(opacityOf(row(ids.mine)!)).equals(1)
    })

    it('draws a row out of sight from its first frame, and no other way for having been', async () => {
      platform('ios')
      let doubt: number | undefined
      const hold = chatHold(
        { doubtOf: () => doubt, subscribe: () => () => {} },
        CHAT,
        () => true
      )
      const said = message({ id: 'msg_1', body: 'Words of Casey' })
      function Rows(): React.ReactElement {
        const rows = useHeldRows(hold, doubt, 1)
        return (
          <HeldRowsProvider value={rows}>
            <HeldRow from={1} style={undefined}>
              {hides => (
                <View testID="row" style={hides}>
                  <HistoryBubble
                    message={said}
                    conversation={chat()}
                    members={NOBODY}
                    engine={{ openAttachment: async () => new Uint8Array() }}
                    files={{
                      bytesUri: async () => '',
                      releaseUri: async () => {},
                      saveFile: async () => {}
                    }}
                    maxWidth={273}
                    media={PHONE_ROOM}
                    swipe={false}
                    onLongPress={() => {}}
                    onReply={() => {}}
                    onToggleReaction={() => {}}
                  />
                </View>
              )}
            </HeldRow>
          </HeldRowsProvider>
        )
      }
      const eases = (): boolean =>
        [...get('chat-bubble-msg_1').querySelectorAll<HTMLElement>('*')].some(
          node => node.style.opacity !== '' || node.style.height !== ''
        )
      const first: string[][] = []
      const observer = new window.MutationObserver(() => {
        first.push(shownOf(['Casey']))
      })
      observer.observe(document.body, { subtree: true, childList: true })
      undo.push(() => {
        observer.disconnect()
      })
      await render(<Rows />)
      expect(first.length).greaterThan(0)
      expect(first.flat()).deep.equals([])
      expect(opacityOf(get('row'))).equals(0)
      expect(unheard(get('row'))).equals(true)
      expect(eases(), 'plain views').equals(false)
      doubt = 1
      await render(<Rows />)
      await watch(() => undefined, 200)
      expect(opacityOf(get('row'))).equals(1)
      doubt = undefined
      await render(<Rows />)
      await watch(() => undefined, 150)
      expect(opacityOf(get('row'))).equals(0)
      doubt = 1
      await render(<Rows />)
      await watch(() => undefined, 200)
      expect(opacityOf(get('row'))).equals(1)
      expect(eases(), 'still plain').equals(false)
    })

    it('hides a piece the same way', async () => {
      platform('android')
      let doubt: number | undefined = 1
      let hear = (): void => {}
      let front = true
      const hold = chatHold(
        {
          doubtOf: () => doubt,
          subscribe: listener => {
            hear = () => {
              listener({ type: 'conversations' })
            }
            return () => {}
          }
        },
        CHAT,
        () => front
      )
      const inside: Array<[boolean, boolean]> = []
      function Inside(): React.ReactElement {
        inside.push([useHeldShown(), useRevealAtRest()])
        return <Text>Words</Text>
      }
      const piece = (from: number): React.ReactElement => (
        <HeldContent hold={hold} from={from} testID="piece">
          <Inside />
        </HeldContent>
      )
      const set = async (next: number | undefined): Promise<void> => {
        await act(async () => {
          doubt = next
          hear()
        })
      }
      await render(piece(1))
      expect(inside.at(-1)).deep.equals([true, false])
      await set(undefined)
      expect(inside.at(-1)).deep.equals([false, true])
      const out = await watch(() => opacityOf(get('piece')), 150)
      expect(out[0]).greaterThan(0)
      expect(out.at(-1)).equals(0)
      await set(1)
      await watch(() => undefined, 150)
      expect(opacityOf(get('piece'))).equals(1)
      expect(inside.at(-1)).deep.equals([true, false])
      front = false
      await set(undefined)
      expect(opacityOf(get('piece'))).equals(0)
      // A newer view's turn: what is of the old one stays out.
      await set(3)
      expect(opacityOf(get('piece'))).equals(0)
      await render(piece(3))
      await watch(() => undefined, 150)
      expect(opacityOf(get('piece'))).equals(1)
      // Its fade out has only begun as the newer view's turn comes.
      front = true
      await set(undefined)
      await step(1)
      expect(opacityOf(get('piece')), 'on its way').greaterThan(0)
      await set(4)
      expect(opacityOf(get('piece'))).equals(0)
    })
  })
})
