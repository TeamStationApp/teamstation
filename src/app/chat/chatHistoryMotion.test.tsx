import { expect } from 'chai'
import { describe, it } from 'mocha'
import React, { act } from 'react'
import { AccessibilityInfo, Text, View } from 'react-native'

import type { AttachmentRef } from '../../common/chatContent'
import { userIdOfGumbo } from '../../common/userId'
import {
  framesUntil,
  installFrameClock,
  runFrames
} from '../../test/frameClock'
import { steadily } from '../../test/steadyClock'
import { Reveal, RevealAtRest, RevealLife } from '../components/Reveal'
import { useMotionPreference } from '../components/useMotionPreference'
import { lstrings, sprintf } from '../locales/strings'
import { AttachmentView } from './AttachmentView'
import { ChatAside } from './ChatAside'
import {
  closesTiles,
  type HistoryChange,
  historyChange
} from './chatHistoryChange'
import {
  all,
  type Chat,
  conversation,
  find,
  get,
  HEADER,
  labelled,
  layOut,
  motionPage,
  open,
  partWay,
  pin,
  platform,
  posts,
  prefer,
  press,
  put,
  render,
  reveal,
  sizes,
  STEP,
  step,
  VIEWPORT,
  watch,
  watchUntil
} from './chatMotion.test.helpers'
import { ChatSlide } from './ChatSlide'
import {
  chat,
  member,
  message,
  PHONE_ROOM,
  view
} from './chatViews.test.helpers'
import type { MessageView } from './engine/apply'
import { HistoryBubble } from './HistoryBubble'
import { MessageActions } from './MessageActions'
import { MessageBubble, type MessageBubbleProps } from './MessageBubble'
import { SwipeToReply } from './SwipeToReply'

const words = (): string => document.body.textContent ?? ''
const settle = async (ms = 450): Promise<void> => {
  await watch(() => undefined, ms)
}
/** The innermost view that says these words. */
const saying = (text: string): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>('*')].filter(
    node => node.childElementCount === 0 && node.textContent === text
  )
/** How much of a view shows, its own fade and those around it. */
const seen = (node: HTMLElement | undefined): number => {
  let shown = node == null ? 0 : 1
  for (let at = node ?? null; at != null; at = at.parentElement)
    if (at.style.opacity !== '') shown *= Number(at.style.opacity)
  return shown
}
const plays = (node: HTMLElement | undefined, name: string): boolean =>
  node?.closest(`[style*="${name}"]`) != null
const rises = (steps: number[]): void => {
  expect(steps.length, 'steps on the way').greaterThan(1)
  expect(steps).deep.equals([...steps].sort((a, b) => a - b))
}
const falls = (steps: number[]): void => {
  rises([...steps].reverse())
}
const row = (id: string): HTMLElement | undefined =>
  find(`chat-message-row-${id}`)
/** The box a row grows in, when it arrived. */
const grows = (id: string): HTMLElement | null => {
  expect(row(id), id).not.equals(undefined)
  return row(id)!.closest<HTMLElement>('[data-testid="chat-arriving-row"]')
}
const fade = (): number => Number(get('chat-history-frame').style.opacity)

/** Each view's width: what it was given, or its longest line at 8 a letter. */
function layWidths(): void {
  const px = (length: string): number =>
    length.endsWith('px') ? parseFloat(length) : 0
  const wide = (node: HTMLElement): number => {
    const own = parseFloat(node.style.width)
    if (node.style.width.endsWith('px') && Number.isFinite(own)) return own
    if (node.childElementCount === 0) return 8 * (node.textContent ?? '').length
    const inner = [...node.children].map(child => {
      const at = child as HTMLElement
      if (at.style.position === 'absolute') return 0
      return Math.max(
        0,
        wide(at) + px(at.style.marginRight) + px(at.style.marginLeft)
      )
    })
    return (
      Math.max(...inner) +
      px(node.style.paddingLeft) +
      px(node.style.paddingRight)
    )
  }
  put(window.HTMLElement.prototype, 'getBoundingClientRect', {
    value(this: HTMLElement) {
      return new window.DOMRect(0, 0, wide(this), this.offsetHeight)
    }
  })
}

const bubble = (
  over: Partial<MessageBubbleProps['message']> = {},
  props: Partial<MessageBubbleProps> = {}
): React.ReactElement => (
  <MessageBubble
    message={message({ body: 'Bring water', ...over })}
    conversation={chat()}
    members={[
      member(userIdOfGumbo(1), 'Blair B'),
      member(userIdOfGumbo(2), 'Hank C'),
      member(userIdOfGumbo(3), 'Mookie B')
    ]}
    engine={{ openAttachment: async () => new Uint8Array([1]) }}
    files={{
      bytesUri: async () => 'blob:photo',
      releaseUri: async () => {},
      saveFile: async () => {}
    }}
    maxWidth={273}
    media={PHONE_ROOM}
    swipe={false}
    onLongPress={() => {}}
    onReply={() => {}}
    onToggleReaction={() => {}}
    {...props}
  />
)
const frame = (): HTMLElement =>
  get('chat-bubble-msg_1').firstElementChild as HTMLElement

describe('how a new list of messages takes the place of the one on show', () => {
  const post = (seq: number): { id: string; seq: number } => ({
    id: `m${seq}`,
    seq
  })
  const from = (first: number, last: number): Array<ReturnType<typeof post>> =>
    Array.from({ length: last - first + 1 }, (_, i) => post(first + i))
  const change = (
    over: Partial<Parameters<typeof historyChange>[0]>,
    drawn = from(5, 9)
  ): HistoryChange =>
    historyChange({
      drawn: {
        ids: new Set(drawn.map(one => one.id)),
        newest: drawn.at(-1)?.seq ?? 0
      },
      next: [],
      saysNone: false,
      answered: true,
      settled: true,
      follows: true,
      short: false,
      ...over
    })
  it('lets up to ten arrive for a follower, and crossfades more', () => {
    expect(change({ next: from(5, 11) })).deep.equals({
      how: 'arrive',
      ids: ['m10', 'm11']
    })
    expect(change({ next: from(5, 19) }).how).equals('arrive')
    expect(change({ next: from(5, 20) }).how).equals('crossfade')
    expect(change({ next: from(5, 20), follows: false }).how).equals('rest')
  })
  it('makes at rest what the opening draws, an older page, and what was drawn before', () => {
    expect(change({ next: from(5, 11), settled: false }).how).equals('rest')
    expect(change({ next: from(1, 9) }).how).equals('rest')
    expect(change({ next: from(1, 9), short: true }).how).equals('crossfade')
    expect(change({ next: from(5, 9), saysNone: true }).how).equals('rest')
    expect(change({ next: from(1, 3) }, []).how).equals('rest')
  })
  it('crossfades what would close under a follower in steps the rows are late for', () => {
    expect(change({ next: from(5, 9), closes: true }).how).equals('crossfade')
    expect(
      change({ next: from(5, 9), closes: true, follows: false }).how
    ).equals('rest')
    const file = (contentType: string): AttachmentRef =>
      ({ id: 'cat_1', contentType, fileName: 'a' }) as unknown as AttachmentRef
    const photo = message({ id: 'm1', attachments: [file('image/png')] })
    const plan = message({ id: 'm2', attachments: [file('application/pdf')] })
    const gone = (one: MessageView): MessageView => ({
      ...one,
      status: 'removed',
      attachments: []
    })
    const shows = (): boolean => true
    expect(closesTiles([photo, plan], [gone(photo), plan], shows)).equals(true)
    expect(closesTiles([photo, plan], [photo, gone(plan)], shows)).equals(false)
    expect(
      closesTiles([photo], [gone(photo)], () => false),
      'out of sight'
    ).equals(false)
    expect(closesTiles([photo], [], shows), 'a block’s own rules').equals(false)
  })
  it('gives “No messages yet” over to a loaded history, or to its first message', () => {
    const none = { saysNone: true, settled: false }
    expect(change({ ...none, answered: false }, []).how).equals('rest')
    expect(
      change({ ...none, answered: false, next: from(1, 3) }, []).how
    ).equals('crossfade')
    expect(change({ ...none, next: from(1, 1) }, [])).deep.equals({
      how: 'arrive',
      ids: ['m1']
    })
    expect(change({ ...none, next: from(1, 11) }, []).how).equals('crossfade')
  })
})

describe('chat history motion', () => {
  motionPage()

  /** A conversation a follower reads at its newest message. */
  async function following(count = 5): Promise<Chat> {
    const page = conversation({ messages: posts(count) })
    await open(page)
    return page
  }

  describe('a message arrives', () => {
    it('is there whole below the end, which a follower rides to, on to a later one, never back', async () => {
      const short = await following()
      await short.update({ messages: posts(6) })
      // Its fade begins with the next frame.
      await step(20)
      expect(plays(grows('msg_6')!, 'FadeIn'), 'fades in').equals(true)
      expect(partWay([grows('msg_6')!.style.height])).deep.equals([])
      const page = await following(20)
      // Its opening is over.
      await settle(550)
      const from = page.place('msg_20')
      const come = async (count: number): Promise<void> => {
        await page.update({ messages: posts(count) })
        await layOut(
          page.history().firstElementChild as HTMLElement,
          page.history().scrollHeight
        )
      }
      await come(21)
      const first = page.place('msg_20')
      expect(first, 'its coming alone moves nothing').within(from - 45, from)
      const places = await watch(() => page.place('msg_20'), 100)
      await come(23)
      places.push(...(await watch(() => page.place('msg_20'))))
      falls(places)
      expect(new Set(places).size, 'a step a frame').above(5)
      expect(places.at(-1)).equals(from - 3 * STEP)
      expect(page.history().scrollTop).equals(
        page.history().scrollHeight - VIEWPORT
      )
    })

    it('plays nothing for what an opening draws, an older page, or a reader further up', async () => {
      const page = conversation({ messages: posts(20, 11), hasEarlier: true })
      await open(page)
      expect(find('chat-arriving-row')).equals(undefined)
      await page.scrollTo(300)
      const at = page.history().scrollTop
      await page.update({ messages: posts(21, 11) })
      await step()
      expect(page.history().scrollTop).equals(at)
      expect(find('chat-arriving-row')).equals(undefined)
      expect(fade()).equals(1)
      await page.update({ messages: posts(31) })
      expect(fade()).equals(1)
    })

    it('eases an iPhone’s follower to an end told of all at once, on to each later one', async () => {
      const page = await following(20)
      platform('ios')
      await page.show({ active: true })
      const told = async (): Promise<void> => {
        await layOut(
          page.history().firstElementChild as HTMLElement,
          page.history().scrollHeight
        )
      }
      const at = (): number => page.history().scrollTop
      const end = (): number => page.history().scrollHeight - VIEWPORT
      // A phone's list hears where every scroll took it.
      const rest = async (): Promise<void> => {
        await settle()
        await act(async () => {
          page.history().dispatchEvent(new window.Event('scroll'))
        })
        await settle(150)
      }
      await settle(200)
      await told()
      await rest()
      expect(at()).equals(end())
      // Every place it is put at, however late the page is read.
      const put: number[] = []
      const placed = Object.getOwnPropertyDescriptor(
        page.history(),
        'scrollTop'
      )!
      Object.defineProperty(page.history(), 'scrollTop', {
        configurable: true,
        get: () => placed.get!.call(page.history()) as number,
        set(this: HTMLElement, next: number) {
          placed.set!.call(this, next)
          put.push(this.scrollTop)
        }
      })
      for (const count of [21, 22]) {
        await page.update({ messages: posts(count) })
        await told()
        await settle(60)
      }
      await settle()
      expect(put).deep.equals([...put].sort((a, b) => a - b))
      expect(new Set(put).size, 'a step a frame').above(5)
      expect(at()).equals(end())
      // Taken over by the reader on the way: left where they put it.
      await page.update({ messages: posts(23) })
      await told()
      await page.scrollTo(300)
      await settle()
      expect(at()).equals(300)
      // More than a screen: there at once.
      await page.scrollTo(end())
      await rest()
      await page.update({ messages: posts(33) })
      await told()
      expect(at()).equals(end())
    })

    it('puts an iPhone’s follower at the end at once as the chat comes back from a hold', async () => {
      let doubt: number | undefined = 1
      const page = conversation({ messages: posts(20), doubt })
      page.engine.doubtOf = () => doubt
      await open(page)
      await page.scrollTo(page.history().scrollHeight)
      await settle()
      platform('ios')
      await page.show({ active: true })
      await settle(550)
      const told = async (): Promise<void> => {
        await layOut(
          page.history().firstElementChild as HTMLElement,
          page.history().scrollHeight
        )
      }
      await told()
      await settle()
      await act(async () => {
        page.history().dispatchEvent(new window.Event('scroll'))
      })
      await settle(150)
      doubt = undefined
      await page.update({ rereading: true })
      await settle(150)
      doubt = 2
      // However long a busy machine takes over it, the end is told of at once.
      const now = Date.now()
      put(Date, 'now', { value: () => now })
      await page.update({ rereading: undefined, doubt, messages: posts(21) })
      await told()
      const end = page.history().scrollHeight - VIEWPORT
      expect(page.history().scrollTop).equals(end)
    })

    for (const os of ['ios', 'android'] as const)
      it(`takes a follower to the end at once on ${os} with Reduce Motion on`, async () => {
        await prefer(true)
        const page = await following(20)
        platform(os)
        await page.show({ active: true })
        await settle(200)
        for (const count of [20, 21]) {
          await page.update({ messages: posts(count) })
          await settle(400)
          const { scrollHeight } = page.history()
          await layOut(
            page.history().firstElementChild as HTMLElement,
            scrollHeight
          )
          expect(page.history().scrollTop).equals(scrollHeight - VIEWPORT)
        }
      })

    /** A follower whose draft, `tall` high, clears with its message. */
    const sendTall = async (): Promise<{
      page: ReturnType<typeof conversation>
      send: () => Promise<void>
      /** The server has it, and the draft clears. */
      clear: () => Promise<void>
    }> => {
      let answer: () => void = () => {}
      const page = conversation({ messages: posts(20) })
      page.engine.sendText = async () => {
        await new Promise<void>(resolve => {
          answer = resolve
        })
        return undefined
      }
      await page.show({
        draft: { text: 'Bring the green bases', picked: [], scrollOffset: 0 }
      })
      await open(page)
      // The composer alone is in the band: with nothing written, 60.
      sizes['chat-composer'] = 200
      await layOut(get('chat-composer-band'), 200)
      await page.scrollTo(page.history().scrollHeight)
      await settle()
      const clear = async (): Promise<void> => {
        await act(async () => {
          answer()
        })
      }
      return {
        page,
        clear,
        send: async () => {
          await press(labelled(lstrings.chat_send))
          await clear()
        }
      }
    }
    /** What a composer with nothing written in it takes, and a tall one's rest. */
    const LEAST = 52
    const CLOSES = 200 - LEAST
    for (const [os, before] of [
      ['web', false],
      ['web', true],
      ['android', false]
    ] as const)
      it(`takes the rows from their draft’s room to the message’s own, on ${os}, by one way alone${before ? ', the message coming first' : ''}`, async () => {
        const { page, send, clear } = await sendTall()
        if (os !== 'web') platform(os)
        const from = page.place('msg_20')
        // Its band closes in steps of its own, later than the message comes.
        const close = async (): Promise<number[]> => {
          const places: number[] = []
          for (const height of [140, 90, LEAST]) {
            sizes['chat-composer'] = height
            await layOut(get('chat-composer-band'), height)
            places.push(...(await watch(() => page.place('msg_20'), 30)))
          }
          return places
        }
        const messages = posts(21)
        messages[20] = { ...messages[20], mine: true }
        page.heights.msg_21 = CLOSES + 120
        const come = async (): Promise<void> => {
          await page.update({ messages })
          if (os !== 'web')
            await layOut(
              page.history().firstElementChild as HTMLElement,
              page.history().scrollHeight
            )
        }
        if (before) {
          await press(labelled(lstrings.chat_send))
          await come()
          await clear()
        } else {
          await send()
          await come()
        }
        const places = [page.place('msg_20'), ...(await close())]
        places.push(...(await watch(() => page.place('msg_20'), 700)))
        expect(places[0], 'where it was').closeTo(from, 45)
        falls(places)
        expect(places.at(-1)).closeTo(from - 120, 1)
      })

    it('eases the rows down into the room of a draft whose message does not come', async () => {
      const { page, send } = await sendTall()
      const from = page.place('msg_20')
      await send()
      await layOut(get('chat-composer-band'), LEAST)
      const places = await watch(() => page.place('msg_20'), 1200)
      expect(places[0], 'it waits for the message').equals(from)
      rises(places)
      expect(new Set(places).size, 'a step a frame').above(3)
      expect(places.at(-1)).closeTo(from + CLOSES, 1)
      // No draft of its own closing: down with the band at once.
      await layOut(get('chat-composer-band'), 200)
      await settle(600)
      const before = page.place('msg_20')
      await layOut(get('chat-composer-band'), LEAST)
      for (const at of await watch(() => page.place('msg_20'), 200))
        expect(at).closeTo(before + CLOSES, 1)
    })

    it('with Reduce Motion on, keeps its draft’s room until the rows have faded out', async () => {
      await prefer(true)
      const { page, send } = await sendTall()
      const from = page.place('msg_20')
      await send()
      await layOut(get('chat-composer-band'), LEAST)
      expect(page.place('msg_20')).closeTo(from, 1)
      await page.update({ messages: posts(21) })
      let faded = false
      const seenAt = await watchUntil(
        () => {
          faded ||= fade() < 0.1
          return { opacity: fade(), at: page.place('msg_20') }
        },
        () => faded && fade() === 1
      )
      for (const { opacity, at } of seenAt)
        if (opacity > 0.02 && opacity < 0.98)
          expect(
            [from, seenAt.at(-1)!.at].some(y => Math.abs(y - at) < 1)
          ).equals(true)
      expect(seenAt.some(({ opacity }) => opacity < 0.1)).equals(true)
      expect(fade()).equals(1)
      expect(seenAt.at(-1)!.at).closeTo(from + CLOSES - STEP, 1)
    })

    it('with Reduce Motion on, gives its draft’s room up unseen as a hold ends', async () => {
      await prefer(true)
      const { page, send } = await sendTall()
      let doubt: number | undefined = 1
      page.engine.doubtOf = () => doubt
      await page.update({ doubt })
      const from = page.place('msg_20')
      await send()
      await layOut(get('chat-composer-band'), LEAST)
      expect(page.place('msg_20')).closeTo(from, 1)
      doubt = undefined
      await page.update({ rereading: true })
      doubt = 2
      await page.update({ rereading: undefined, doubt, messages: posts(21) })
      const places = await watch(
        () => ({ at: page.place('msg_20'), opacity: fade() }),
        700
      )
      for (const { at, opacity } of places) {
        expect(at).closeTo(from + CLOSES - STEP, 1)
        expect(opacity, 'no crossfade of its own after it').equals(1)
      }
    })

    it('comes at rest while a menu is open', async () => {
      const page = await following()
      await press(labelled(lstrings.chat_more_message_actions))
      await settle(300)
      await page.update({ messages: posts(6) })
      expect(find('chat-arriving-row')).equals(undefined)
    })

    it('crossfades the history for more than ten, taking the newest view with it', async () => {
      const page = await following()
      await page.update({ messages: posts(20) })
      expect(row('msg_6'), 'not before it has faded out').equals(undefined)
      await page.update({ messages: posts(21) })
      const seenAt: Array<{ fade: number; there: boolean }> = []
      await watchUntil(
        () => {
          seenAt.push({ fade: fade(), there: row('msg_6') != null })
        },
        () => row('msg_6') != null && fade() === 1
      )
      expect(seenAt.find(one => one.there)!.fade).lessThan(0.1)
      expect(grows('msg_6')).equals(null)
    })

    it('with Reduce Motion on, fades in whole as the rows move unseen', async () => {
      await prefer(true)
      const page = await following()
      await page.update({ messages: posts(6) })
      expect(row('msg_6')).equals(undefined)
      const at: number[] = []
      await watchUntil(
        () => {
          if (row('msg_6') != null) at.push(fade())
        },
        () => row('msg_6') != null && fade() === 1
      )
      expect(at[0]).lessThan(0.1)
    })

    it('crossfades for a follower on Android as a photo is deleted, whose room would shut under them', async () => {
      const files = [
        {
          id: 'cat_1',
          contentType: 'image/png',
          fileName: 'field.png',
          size: 2
        } as unknown as AttachmentRef
      ]
      const whole = posts(5)
      whole[3] = { ...whole[3], attachments: files }
      const deleted = posts(5)
      deleted[3] = { ...deleted[3], status: 'removed', body: '' }
      for (const os of ['android', 'ios'] as const) {
        const page = conversation({ messages: whole })
        await open(page)
        platform(os)
        await page.update({ messages: deleted })
        const seen = await watch(
          () => Number(get('chat-history-frame').style.opacity),
          600
        )
        expect(seen.some(at => at < 1)).equals(os === 'android')
        expect(seen.at(-1)).equals(1)
        expect(document.body.textContent).contains(lstrings.chat_removed_author)
        platform('web' as never)
        await render(<></>)
      }
    })

    it('gives “No messages yet” over: to a loaded history by a crossfade, to a first message by growth', async () => {
      const page = conversation({ messages: [] })
      let answer: (() => void) | undefined
      const opened = page.engine.open
      page.engine.open = async (...args) => {
        await new Promise<void>(resolve => {
          answer = resolve
        })
        return await opened(...args)
      }
      await page.show()
      await layOut(page.history(), 844)
      expect(words()).contains(lstrings.chat_no_messages)
      await act(async () => {
        answer!()
      })
      await settle(100)
      expect(words()).contains(lstrings.chat_no_messages)
      const clock = installFrameClock(performance.now())
      try {
        await page.update({ messages: posts(1) })
        expect(words(), 'shrinking as it grows').contains(
          lstrings.chat_no_messages
        )
        expect(grows('msg_1')).not.equals(null)
        await framesUntil(
          clock,
          () => !words().includes(lstrings.chat_no_messages)
        )
      } finally {
        clock.restore()
      }
      expect(words()).not.contains(lstrings.chat_no_messages)
    })

    it('crossfades from “No messages yet” to what the opening loads', async () => {
      const page = conversation({ messages: [] })
      let loads!: () => void
      page.engine.open = async () =>
        await new Promise(resolve => {
          loads = () => {
            resolve(view({ messages: posts(5) }))
          }
        })
      await page.show()
      expect(words()).contains(lstrings.chat_no_messages)
      await act(async () => {
        loads()
      })
      await watchUntil(
        () => undefined,
        () => row('msg_5') != null && fade() === 1
      )
      expect(words()).not.contains(lstrings.chat_no_messages)
      expect(grows('msg_5')).equals(null)
    })

    it('arrives when it was sent while the chat was covered', async () => {
      const page = await following()
      await page.show({ active: false })
      await page.update({ messages: posts(6) })
      await page.show({ active: true })
      await step()
      expect(grows('msg_6')).not.equals(null)
      expect(grows('msg_5')).equals(null)
    })
  })

  describe('the history’s header and notices', () => {
    it('grows each piece in and shrinks it out, its words crossfading', async () => {
      const page = conversation({ messages: posts(2) })
      await open(page)
      await page.update({
        historyLocked: true,
        historyRecovery: 'retryableError'
      })
      const retry = labelled(lstrings.common_retry)
      const box = reveal(
        retry.closest('[data-testid="chat-history-header"] > *')!
      )
      rises(partWay(await watch(() => box.style.height)))
      await page.update({ historyRecovery: undefined })
      expect(words()).contains(lstrings.chat_history_locked)
      expect(retry.isConnected, 'fading out').equals(true)
      await settle(250)
      expect(retry.isConnected).equals(false)
      await page.update({ historyLocked: false })
      expect(words()).contains(lstrings.chat_history_locked)
      falls(partWay(await watch(() => box.style.height, 180)))
      await settle(300)
      expect(words()).not.contains(lstrings.chat_history_locked)
      await page.update({ unverified: true })
      await settle(100)
      await page.update({ unverified: false })
      expect(words(), 'drawn as it was').contains(lstrings.chat_unverified)
    })

    it('changes at once out of sight', async () => {
      const page = await following(40)
      await page.scrollTo(1000)
      await page.update({ unverified: true })
      const box = saying(lstrings.chat_unverified)[0]
      expect(box.closest('[style*="opacity: 0"]')).equals(null)
      await page.update({ unverified: false })
      expect(words()).not.contains(lstrings.chat_unverified)
    })

    it('builds no view anew, and draws no screen for the notice, at a step of what eases under the rows', async () => {
      const page = conversation({ messages: posts(5) })
      let screens = 0
      const given = {
        pickFiles: async () => [],
        bytesUri: async () => 'blob:photo',
        releaseUri: async () => {},
        saveFile: async () => {}
      } as unknown as NonNullable<Chat['props']['files']>
      Object.defineProperty(given, 'PICK_SOURCES', {
        get: () => {
          screens += 1
          return ['files']
        }
      })
      page.props = { files: given }
      let built = 0
      const { view: build } = page.engine
      page.engine.view = id => {
        built += 1
        return build(id)
      }
      await open(page)
      await settle()
      const steps = async (id: string, from: number): Promise<void> => {
        for (let i = 0; i < 5; i++) await layOut(get(id), from + 8 * i)
        await settle(50)
      }
      built = 0
      await steps('chat-composer-band', 60)
      expect(built, 'the composer band').equals(0)
      screens = 0
      const controls = (): number =>
        parseFloat(get('chat-attention-controls').style.bottom)
      const before = controls()
      await steps('chat-history-notice-glass', 8)
      expect(controls() - before).equals(40)
      expect([screens, built], 'the notice').deep.equals([0, 0])
      // An event’s view is built as it is published, and once more by the
      // search for mentions further up.
      await page.update({ typing: [] })
      await settle(50)
      expect(built, 'one event').equals(2)
    })

    it('builds one view at most at such a step, however many mentions wait below', async () => {
      const page = conversation({ messages: posts(21) })
      await open(page)
      await page.scrollTo(1200)
      await page.update({
        messages: [
          ...posts(21),
          ...posts(3, 22).map(one => ({ ...one, mentions: [userIdOfGumbo(1)] }))
        ]
      })
      await settle()
      for (const id of ['msg_22', 'msg_23'])
        expect(row(id), `${id}, mounted below the pane`).not.equals(undefined)
      const count = (): string | null => get('chat-attention-count').textContent
      expect(count()).equals('3')
      let built = 0
      const { view: build } = page.engine
      page.engine.view = id => {
        built += 1
        return build(id)
      }
      for (let i = 1; i <= 5; i++) {
        built = 0
        await layOut(get('chat-composer-band'), 60 + 8 * i)
        await settle(50)
        expect(built, `step ${i}`).equals(1)
      }
      expect(count()).equals('3')
    })

    it('eases a notice in among the messages', async () => {
      const page = await following(3)
      await page.update({
        safetyChanges: [
          { seq: 1, at: Date.parse('2030-01-01'), name: 'Hank C' }
        ] as never
      })
      const line = saying(sprintf(lstrings.chat_safety_changed, 'Hank C'))[0]
      rises(partWay(await watch(() => reveal(line).style.height)))
    })

    it('takes a row out of sight for changed by who read it only where that is drawn', async () => {
      const page = conversation({ messages: posts(40) })
      let screens = 0
      const given = {
        pickFiles: async () => [],
        bytesUri: async () => 'blob:photo',
        releaseUri: async () => {},
        saveFile: async () => {}
      } as unknown as NonNullable<Chat['props']['files']>
      Object.defineProperty(given, 'PICK_SOURCES', {
        get: () => {
          screens += 1
          return ['files']
        }
      })
      page.props = { files: given }
      await open(page)
      await page.scrollTo(1200)
      expect(row('msg_23'), 'mounted, below the pane').not.equals(undefined)
      await settle(300)
      /** The screen's renders for a message 23 like this. */
      const renders = async (over: Partial<MessageView>): Promise<number> => {
        screens = 0
        await page.update({
          messages: posts(40).map((one, i) =>
            i === 22 ? { ...one, ...over } : one
          )
        })
        await settle(300)
        return screens
      }
      const none = await renders({})
      expect(await renders({ readBy: [userIdOfGumbo(3)] })).equals(none)
      await renders({ mine: true })
      expect(
        await renders({ mine: true, readBy: [userIdOfGumbo(3)] })
      ).greaterThan(none)
    })

    it('changes a row out of sight in one render', async () => {
      const locked = posts(40).map((one, i) =>
        i === 22 ? { ...one, status: 'locked' as const, body: '' } : one
      )
      const page = conversation({ messages: locked })
      await open(page)
      await page.scrollTo(1200)
      const shown = row('msg_23')!
      expect(shown, 'mounted, below the pane').not.equals(undefined)
      await page.update({ messages: posts(40) })
      expect(shown.textContent).not.contains(lstrings.chat_locked_message)
      expect(
        partWay(
          await watch(() => {
            // Nothing around it is part way to its height.
            const text = saying('Post 23')[0]
            return (
              text.closest<HTMLElement>('[style*="opacity: 0."]')?.style
                .height ?? ''
            )
          })
        )
      ).deep.equals([])
    })

    it(
      'unlocks what starts above the reader at once, and eases what they read',
      steadily(async () => {
        const locked = posts(40).map((one, i) =>
          i > 10 && i < 24
            ? { ...one, status: 'locked' as const, body: '' }
            : one
        )
        const page = conversation({ messages: locked })
        await open(page)
        // Row 13 starts behind the header, and row 14 is read.
        await page.scrollTo(1200 + HEADER - 10)
        expect(page.place('msg_13')).lessThan(HEADER)
        expect(page.place('msg_14')).within(HEADER, 200)
        await page.update({ messages: posts(40) })
        const says = (id: string): string => row(id)?.textContent ?? ''
        expect(says('msg_13')).not.contains(lstrings.chat_locked_message)
        expect(says('msg_14'), 'on its way out').contains(
          lstrings.chat_locked_message
        )
        await settle()
      })
    )

    /** The list hears of its own header's height, as from the browser. */
    const sizeHeader = async (
      page: Chat,
      height: number,
      painted: () => void = () => {}
    ): Promise<void> => {
      page.extent.header = height
      const header = page.history().firstElementChild!
        .firstElementChild as HTMLElement & {
        __reactLayoutHandler?: (event: unknown) => void
      }
      header.__reactLayoutHandler ??= () => {}
      await layOut(header, height)
      painted()
    }
    it('keeps the reader where they read as the rows behind the header unlock, in every frame', async () => {
      const locked = posts(40).map((one, i) =>
        i > 8 && i < 24 ? { ...one, status: 'locked' as const, body: '' } : one
      )
      const page = conversation({ messages: locked })
      await open(page)
      await sizeHeader(page, 46)
      // The list's own view starts behind the header, at row 12.
      await page.scrollTo(1100 + 46 + 20)
      const reads = page.place('msg_13')
      expect(page.place('msg_12')).lessThan(HEADER)
      expect(reads).within(HEADER, 200)
      await page.update({ messages: posts(40) })
      page.extent.header = 0
      const places: number[] = []
      for (const id of ['msg_12', 'msg_11', 'msg_10', 'msg_13']) {
        page.heights[id] = 270
        await layOut(row(id)!, 262)
        places.push(page.place('msg_13'))
      }
      expect(places).deep.equals([reads, reads, reads, reads])
      // The line that told of the recovery went in the same render: the list
      // hears of it after its rows, and takes it off the offset once more.
      await act(async () => {
        page
          .history()
          .dispatchEvent(new window.Event('scroll', { bubbles: true }))
      })
      await sizeHeader(page, 0, () => {
        expect(page.place('msg_13'), 'as its header goes').equals(reads)
      })
      await settle()
      expect(page.place('msg_13')).equals(reads)
      // Theirs again from their first own scroll on.
      await page.scrollTo(page.history().scrollTop - 30)
      const own = page.place('msg_13')
      page.heights.msg_14 = 180
      await layOut(row('msg_14')!, 172)
      expect(page.place('msg_13')).equals(own)
    })
  })

  describe('a conversation that comes or is lost', () => {
    it('stands whole as its loading line fades out over it, and fades out under the line that says it is lost', async () => {
      const page = conversation({ messages: posts(3) })
      const known = page.engine.view
      page.engine.view = () => undefined
      let answer: (() => void) | undefined
      const opened = page.engine.open
      page.engine.open = async (...args) => {
        await new Promise<void>(resolve => {
          answer = resolve
        })
        page.engine.view = known
        return await opened(...args)
      }
      await page.show()
      expect(words()).equals(lstrings.common_loading)
      // By frames of its own: a busy machine skips no part of the fade.
      const clock = installFrameClock(performance.now())
      try {
        await act(async () => {
          answer!()
        })
        const line = saying(lstrings.common_loading)[0]
        expect(line, 'fading out').not.equals(undefined)
        expect(seen(get('chat-composer-band')), 'at full opacity').equals(1)
        const out: number[] = []
        await framesUntil(clock, () => {
          out.push(line.isConnected ? seen(line) : 0)
          return !line.isConnected
        })
        expect(out.some(at => at > 0 && at < 1)).equals(true)
        expect(line.isConnected).equals(false)
      } finally {
        clock.restore()
      }
      page.engine.view = () => undefined
      await page.update({})
      expect(words()).contains(lstrings.chat_cannot_load)
      expect(find('chat-composer-band'), 'under it').not.equals(undefined)
      await settle(250)
      expect(find('chat-composer-band')).equals(undefined)
    })
  })

  describe('a bubble', () => {
    const wide = (): number => parseFloat(frame().style.width)
    it('plays nothing as it is first drawn', async () => {
      await render(
        bubble({ edited: true }, { pinned: true, highlighted: true })
      )
      expect(
        [...document.body.querySelectorAll<HTMLElement>('*')].some(
          node => (node.style.animationName ?? '') !== ''
        )
      ).equals(false)
      expect(frame().style.width).equals('auto')
    })

    it('eases its width and height to an edit, whose words crossfade', async () => {
      layWidths()
      await render(bubble({ mine: true }))
      const text = saying('Bring water')[0]
      const box = reveal(text)
      const long = 'Bring water and the green bases, please'
      await render(bubble({ mine: true, body: long, edited: true }))
      expect(saying('Bring water'), 'leaving').has.length(1)
      expect(saying(long)).has.length(1)
      expect(plays(saying(long)[0], 'FadeIn')).equals(true)
      expect(plays(saying(lstrings.chat_edited)[0], 'FadeIn')).equals(true)
      const widths: number[] = []
      const heights: string[] = []
      await watchUntil(
        () => {
          widths.push(wide())
          heights.push(box.style.height)
        },
        () => frame().style.width === '' || frame().style.width === 'auto'
      )
      rises(widths.filter(Number.isFinite))
      rises(partWay(heights))
      await settle(100)
      await render(bubble({ mine: true, body: 'Ok', edited: true }))
      falls((await watch(wide, 180)).filter(Number.isFinite))
      await settle()
      expect(frame().style.overflow).not.equals('hidden')
    })

    for (const os of ['ios', 'android'] as const)
      it(`stands on ${os} at its width in pixels, from which it eases`, async () => {
        platform(os)
        layWidths()
        const long = 'Bring water and the green bases'
        const to = 8 * long.length + 24
        // At rest, and changed before the rows have come to rest.
        for (const rests of [true, false]) {
          await render(
            <React.Fragment key={String(rests)}>
              {bubble({ mine: true })}
            </React.Fragment>
          )
          await layOut(frame(), 60)
          expect(frame().style.width, 'one layout as it is drawn').equals('')
          if (rests) {
            await settle()
            expect(frame().style.width).equals('360px')
          }
          expect(frame().style.overflowY).not.equals('hidden')
          await render(
            <React.Fragment key={String(rests)}>
              {bubble({ mine: true, body: long })}
            </React.Fragment>
          )
          expect(frame().style.overflowY, 'cut only as it eases').equals(
            'hidden'
          )
          const steps = await watchUntil(
            wide,
            () => Math.abs(wide() - to) < 0.5
          )
          falls(steps.filter(at => at < 360))
          await settle(100)
          expect(frame().style.overflowY).not.equals('hidden')
        }
      })

    it('on a phone takes the width its words turn out to need, and is laid out afresh in a window of another width', async () => {
      platform('ios')
      layWidths()
      await render(bubble({ mine: true }))
      await layOut(frame(), 60)
      await settle()
      expect(wide()).equals(360)
      await render(bubble({ mine: true, body: 'Bring water, and shade' }))
      await settle()
      const eased = wide()
      expect(eased).below(360)
      // The words are laid out wider than they were measured in the render.
      type Told = HTMLElement & {
        __reactLayoutHandler?: (event: unknown) => void
      }
      let lane = saying('Bring water, and shade')[0] as Told
      const tell = async (width: number): Promise<void> => {
        for (
          let node: Told | null = lane;
          node != null && node !== frame();
          node = node.parentElement
        )
          await act(async () => {
            node.__reactLayoutHandler?.({
              nativeEvent: { layout: { x: 0, y: 0, width, height: 20 } }
            })
          })
      }
      await tell(10)
      expect(wide(), 'none narrower').closeTo(eased, 0.5)
      await tell(eased + 20)
      expect(wide()).greaterThan(eased + 19)
      await render(
        bubble(
          { mine: true, body: 'Bring water, and shade' },
          { maxWidth: 200 }
        )
      )
      await settle(50)
      expect(frame().style.width).equals('auto')
      await layOut(frame(), 60)
      expect(wide(), 'as it is laid out').equals(360)
      lane = saying('Bring water, and shade')[0]
      await prefer(true)
      await render(bubble({ mine: true, body: 'Ok then' }, { maxWidth: 200 }))
      await settle(20)
      expect(saying('Ok then').length).greaterThan(0)
    })

    it('is drawn in a phone’s history by plain views until it changes, which eases as any', async () => {
      platform('ios')
      layWidths()
      const drawn = (
        over: Parameters<typeof bubble>[0] = {},
        props: Parameters<typeof bubble>[1] = {}
      ): React.ReactElement => (
        <HistoryBubble
          {...(bubble({ mine: true, ...over }, props)
            .props as MessageBubbleProps)}
        />
      )
      const plain = (): boolean =>
        [frame(), ...frame().querySelectorAll<HTMLElement>('*')].every(
          node => node.style.opacity === '' && node.style.height === ''
        )
      await render(drawn())
      expect(plain()).equals(true)
      // What it says is the same: drawn again as it is.
      await render(drawn({}, { userId: userIdOfGumbo(2) }))
      await render(drawn({}, { highlighted: true }))
      await settle(100)
      expect(plain()).equals(true)
      const long = 'Bring water and the green bases'
      await render(drawn({ body: long, edited: true }))
      const seenAt = await watch(
        () => ({
          wide: wide(),
          old: saying('Bring water').length,
          next: saying(long).length
        }),
        500
      )
      expect(plain()).equals(false)
      // Never neither, and both for as long as they crossfade.
      expect(seenAt.every(at => at.old + at.next > 0)).equals(true)
      expect(seenAt.some(at => at.old > 0 && at.next > 0)).equals(true)
      const to = 8 * long.length + 24
      rises(seenAt.map(at => at.wide).filter(at => at > 0 && at <= to))
      expect(seenAt.at(-1)).deep.include({ wide: to, old: 0, next: 1 })
      // Out of sight, it changes at once and stays as it was.
      await render(
        <RevealAtRest.Provider value>
          {React.cloneElement(drawn(), { key: 'rest' })}
        </RevealAtRest.Provider>
      )
      await render(
        <RevealAtRest.Provider value>
          {React.cloneElement(drawn({ body: long }), { key: 'rest' })}
        </RevealAtRest.Provider>
      )
      expect(saying(long)).has.length(1)
      expect(saying('Bring water')).deep.equals([])
      expect(plain()).equals(true)
    })

    it('is not drawn again for who read another person’s message, nor for a member it does not name', async () => {
      platform('ios')
      layWidths()
      const people = [
        member(userIdOfGumbo(1), 'Blair B'),
        member(userIdOfGumbo(2), 'Hank C'),
        member(userIdOfGumbo(3), 'Mookie B')
      ]
      const named = (at: number, shortName: string): typeof people =>
        people.map((one, i) => (i === at ? { ...one, shortName } : one))
      const still = bubble().props as MessageBubbleProps
      let draws = 0
      const drawn = (
        over: Parameters<typeof bubble>[0],
        members = people,
        conversation = chat()
      ): React.ReactElement => {
        const props = {
          ...(bubble(over, { members, conversation })
            .props as MessageBubbleProps),
          engine: still.engine,
          files: still.files
        }
        const said = { ...props.message }
        // Read by each render of the bubble, not as its words are compared.
        Object.defineProperty(said, 'body', {
          enumerable: false,
          get: () => {
            draws += 1
            return props.message.body
          }
        })
        return <HistoryBubble {...props} message={said} />
      }
      await render(drawn({ readBy: [] }))
      const first = frame()
      const before = draws
      await render(drawn({ readBy: [userIdOfGumbo(3)] }))
      await render(drawn({ readBy: [userIdOfGumbo(3), userIdOfGumbo(1)] }))
      await render(drawn({ readBy: [] }, named(2, 'Mookie Betts')))
      // Nor for how many the chat has.
      await render(drawn({ readBy: [] }, people, chat({ memberCount: 21 })))
      await settle(100)
      expect(draws).equals(before)
      expect(frame()).equals(first)
      // Its sender’s name is drawn, and so are the readers of one’s own.
      await render(drawn({ readBy: [] }, named(1, 'Hank Aaron')))
      await settle(100)
      expect(draws).greaterThan(before)
      for (const [readBy, tick] of [
        [[], `✓ ${lstrings.chat_sent}`],
        [
          [userIdOfGumbo(3)],
          `✓✓ ${sprintf(lstrings.chat_read_by, 'Mookie B')}`
        ],
        [[userIdOfGumbo(2)], `✓✓ ${sprintf(lstrings.chat_read_by, 'Hank C')}`]
      ] as Array<[string[], string]>) {
        await render(
          React.cloneElement(drawn({ mine: true, readBy }), { key: 'mine' })
        )
        await settle()
        expect(saying(tick), tick).has.length(1)
      }
      // One's own counts its readers once the chat has passed twenty members.
      const own = (memberCount: number): React.ReactElement =>
        React.cloneElement(
          drawn(
            { mine: true, readBy: [userIdOfGumbo(3)] },
            people,
            chat({ memberCount })
          ),
          { key: 'own' }
        )
      const names = `✓✓ ${sprintf(lstrings.chat_read_by, 'Mookie B')}`
      await render(own(20))
      await settle()
      expect(saying(names)).has.length(1)
      await render(own(21))
      await settle()
      expect(saying(names)).deep.equals([])
      await render(own(20))
      await settle()
      expect(saying(names)).has.length(1)
    })

    it('keeps no old words for its first change once it is out of sight', async () => {
      platform('ios')
      layWidths()
      const drawn = (rest: boolean, body: string): React.ReactElement => (
        <RevealAtRest.Provider value={rest}>
          <HistoryBubble {...(bubble({ body }).props as MessageBubbleProps)} />
        </RevealAtRest.Provider>
      )
      await render(drawn(false, 'Casey says so'))
      const frames: FrameRequestCallback[] = []
      const { requestAnimationFrame: ask } = globalThis
      // The two frames it waits for have not come when the hold does.
      globalThis.requestAnimationFrame = frame => frames.push(frame)
      try {
        await render(drawn(false, 'Edited since'))
        expect(saying('Casey says so')).has.length(1)
        await render(drawn(true, 'Edited since'))
        await render(drawn(true, 'Blocked since'))
        expect(words()).contains('Blocked since')
        expect(words()).not.contains('Casey')
        await render(drawn(false, 'Blocked since'))
        expect(words()).not.contains('Casey')
      } finally {
        globalThis.requestAnimationFrame = ask
      }
      await act(async () => {
        for (const frame of frames) frame(performance.now())
      })
      expect(words()).contains('Blocked since')
    })

    it('draws what stands beside it on a phone with no motion until that changes', async () => {
      platform('ios')
      layWidths()
      // What slides on the web is a plain view there.
      await render(
        <ChatSlide container={{ current: null }}>
          <Text testID="slid">Bring water</Text>
        </ChatSlide>
      )
      expect(get('slid').closest('[style*="transform"]')).equals(null)
      const beside = (shown: boolean): React.ReactElement => (
        <ChatAside shown={shown} gap={4} side="left">
          <Text testID="more">•••</Text>
        </ChatAside>
      )
      await render(beside(true))
      expect(get('more').closest('[style*="opacity"]')).equals(null)
      await render(beside(false))
      const leaving = get('more')
      falls((await watch(() => seen(leaving), 160)).filter(at => at < 1))
      await settle()
      expect(find('more')).equals(undefined)
      await render(beside(true))
      rises((await watch(() => seen(find('more')), 200)).filter(at => at > 0))
    })

    it('turns muted as its content shrinks away for its status, and back', async () => {
      layWidths()
      const shown = (): string => getComputedStyle(frame()).backgroundColor
      await render(bubble())
      const own = shown()
      await render(bubble({ status: 'removed', removedBy: 'author', body: '' }))
      expect(words())
        .contains('Bring water')
        .and.contains(lstrings.chat_removed_author)
      const going = saying('Bring water')[0]
      const colours = await watch(shown)
      expect(new Set(colours).size, 'on the way').greaterThan(2)
      expect(going.isConnected).equals(false)
      expect(shown()).not.equals(own)
      await render(bubble())
      expect(words()).contains(lstrings.chat_removed_author)
      await settle()
      expect(words()).not.contains(lstrings.chat_removed_author)
      expect(shown()).equals(own)
    })

    it('grows a link card in over the words of its edit, crossfades another, and shrinks it out as it was', async () => {
      const url = 'https://example.com/plans'
      const preview = {
        url,
        title: 'Practice plans',
        description: 'Fields and times',
        siteName: 'Plans'
      }
      await render(bubble({ body: `See ${url}` }))
      await render(bubble({ body: `See ${url}`, preview }))
      const card = get('chat-link-preview')
      rises(partWay(await watch(() => reveal(card).style.height)))
      await render(
        bubble({ body: `See ${url}`, preview: { ...preview, title: 'New' } })
      )
      expect(words()).contains('Practice plans').and.contains('New')
      await settle(250)
      expect(words()).not.contains('Practice plans')
      await render(bubble({ body: 'See you' }))
      expect(words(), 'drawn as it was').contains('Fields and times')
      await settle()
      expect(find('chat-link-preview')).equals(undefined)
    })

    it('crossfades its footer’s marks, and its avatar', async () => {
      const readBy = [userIdOfGumbo(2)]
      await render(bubble({ mine: true }))
      await render(bubble({ mine: true, readBy }, { pinned: true }))
      const sent = `✓ ${lstrings.chat_sent}`
      expect(words(), 'both').contains(sent).and.contains('✓✓')
      const mark = document.querySelector<HTMLElement>(
        `[aria-label="${lstrings.chat_message_pinned}"]`
      )!
      expect(plays(mark, 'FadeIn')).equals(true)
      await settle(250)
      expect(saying(sent)).deep.equals([])
      await render(bubble({ mine: true, readBy }))
      expect(mark.isConnected, 'fading out').equals(true)
      await settle(250)
      expect(mark.isConnected).equals(false)
      await render(bubble())
      const lane = get('chat-avatar-lane-msg_1')
      expect(lane.childElementCount).greaterThan(0)
      await render(bubble({}, { showSenderAvatar: false }))
      expect(lane.textContent).not.equals('')
      await settle(250)
      expect(lane.textContent).equals('')
      await render(bubble())
      await step(30)
      expect(
        get('chat-avatar-lane-msg_1').querySelector('[style*="FadeIn"]')
      ).not.equals(null)
    })

    it('slides its pinned mark over as what it stands beside comes', async () => {
      let at = 100
      put(window.HTMLElement.prototype, 'getBoundingClientRect', {
        value(this: HTMLElement) {
          const mark = this.textContent === `⌖ ${lstrings.chat_pinned}`
          const shift = /translateX\((-?[\d.]+)px\)/.exec(this.style.transform)
          return new window.DOMRect(
            mark ? at + Number(shift?.[1] ?? 0) : 0,
            0,
            40,
            20
          )
        }
      })
      await render(bubble({ mine: true }, { pinned: true }))
      const mark = saying(`⌖ ${lstrings.chat_pinned}`)[0]
      const x = (): number =>
        Number(
          /translateX\((-?[\d.]+)px\)/.exec(
            mark.closest<HTMLElement>('[style*="translateX"]')?.style
              .transform ?? ''
          )?.[1] ?? 0
        )
      expect(x()).equals(0)
      at = 60
      await render(bubble({ mine: true, edited: true }, { pinned: true }))
      const ways = await watch(x, 300)
      expect(ways[0], 'from where it stood').within(5, 40)
      falls(ways.filter(way => way > 0))
      expect(ways.at(-1)).equals(0)
    })

    it('crossfades its sender’s name and its quote’s words, and the quote goes with a deletion', async () => {
      const quote = {
        id: 'msg_0',
        authorId: userIdOfGumbo(3),
        authorName: 'Mookie B',
        snippet: 'First words',
        status: 'ok' as const
      }
      await render(bubble({ quote }))
      await render(
        bubble({
          senderName: 'Hank Cee',
          quote: {
            ...quote,
            snippet: 'Second words, a good deal longer than the first'
          }
        })
      )
      expect(words())
        .contains('Hank Cee')
        .and.contains('First words')
        .and.contains('Second words')
      await settle(250)
      expect(words()).not.contains('First words')
      await render(bubble({ status: 'removed', body: '', quote: undefined }))
      const box = saying('Mookie B')[0].closest<HTMLElement>(
        '[aria-hidden="true"]'
      )!
      falls(partWay(await watch(() => box.style.height, 180)))
      await settle(300)
      expect(words()).not.contains('Mookie B')
    })

    it('grows the safety line in under its footer', async () => {
      await render(bubble({ mine: true }))
      await render(bubble({ mine: true, sentBeforeSafetyNumberChange: true }))
      const line = saying(lstrings.chat_sent_before_your_change)[0]
      rises(partWay(await watch(() => reveal(line).style.height)))
    })

    it('highlights on a layer of its own that fades both ways', async () => {
      await render(bubble())
      await render(bubble({}, { highlighted: true }))
      const layer = get('chat-highlight-msg_1')
      const coming = await watch(() => Number(layer.style.opacity), 200)
      expect(coming.some(at => at > 0 && at < 1)).equals(true)
      await render(bubble())
      expect(layer.isConnected).equals(true)
      await settle(200)
      expect(layer.isConnected).equals(false)
    })

    it('fades the actions beside it out before it gives up their room', async () => {
      layWidths()
      await render(bubble({}, { actions: ['reply', 'copy'] }))
      const more = labelled(lstrings.chat_more_message_actions)
      await render(bubble({}, { actions: [] }))
      expect(more.isConnected).equals(true)
      await settle()
      expect(more.isConnected).equals(false)
      await render(bubble({}, { actions: ['reply'] }))
      expect(labelled(lstrings.chat_more_message_actions)).not.equals(more)
      await settle()
    })

    it('under a render out of sight, takes everything at once', async () => {
      layWidths()
      const at = (node: React.ReactElement): React.ReactElement => (
        <RevealAtRest.Provider value>{node}</RevealAtRest.Provider>
      )
      await render(at(bubble()))
      await render(
        at(
          bubble(
            { status: 'removed', removedBy: 'author', body: '' },
            { actions: [] }
          )
        )
      )
      expect(words()).not.contains('Bring water')
      expect(wide()).satisfies(Number.isNaN)
      await render(at(bubble()))
      expect(words()).not.contains(lstrings.chat_removed_author)
    })

    it('with Reduce Motion on, takes its size at once and crossfades', async () => {
      layWidths()
      await prefer(true)
      await render(bubble())
      await render(bubble({ body: 'A good deal longer than it was before' }))
      expect(saying('Bring water')).has.length(1)
      expect(wide()).satisfies(Number.isNaN)
      await settle(250)
      expect(saying('Bring water')).deep.equals([])
    })
  })

  describe('around the bubble', () => {
    const actions = (
      over: Partial<React.ComponentProps<typeof MessageActions>> = {}
    ): React.ReactElement => (
      <MessageActions
        visible={false}
        reply
        react
        onReply={() => {}}
        onReact={() => {}}
        onMore={() => {}}
        {...over}
      />
    )
    it('fades the hover actions both ways, which still take a press', async () => {
      let replies = 0
      const onReply = (): void => {
        replies += 1
      }
      await render(actions({ onReply }))
      const buttons = get('chat-hover-actions')
      // The browser eases it, which jsdom does not.
      const shown = (): string[] => {
        const { opacity, transitionProperty, transitionDuration } =
          getComputedStyle(buttons)
        return [opacity, transitionProperty, transitionDuration]
      }
      expect(shown()).deep.equals(['0', 'opacity', '120ms'])
      await render(actions({ onReply, visible: true }))
      expect(shown()).deep.equals(['1', 'opacity', '160ms'])
      await render(actions({ onReply }))
      expect(shown()).deep.equals(['0', 'opacity', '120ms'])
      expect(get('chat-hover-actions'), 'the same view').equals(buttons)
      await press(labelled(lstrings.chat_reply))
      expect(replies).equals(1)
      await render(actions({ onReply, reply: false }))
      await settle()
      expect(
        document.querySelector(`[aria-label="${lstrings.chat_reply}"]`)
      ).equals(null)
    })

    it('shows them under the pointer and the focus without drawing the message again', async () => {
      put(globalThis, 'matchMedia', { value: () => ({ matches: true }) })
      let draws = 0
      const said = message()
      Object.defineProperty(said, 'body', {
        get: () => {
          draws += 1
          return 'Bring water'
        }
      })
      const drawn = (can: MessageBubbleProps['actions']): React.ReactElement =>
        bubble({}, { message: said, actions: can })
      await render(drawn([]))
      expect(find('chat-hover-actions')).equals(undefined)
      const shown = (): string => get('chat-hover-actions').style.opacity
      const point = async (type: string): Promise<void> => {
        await act(async () => {
          get('chat-message-msg_1').dispatchEvent(new window.Event(type))
        })
      }
      // Those that come under the pointer are on show from their first draw.
      await point('pointerenter')
      await render(drawn(['reply', 'react']))
      expect(shown()).equals('1')
      const before = draws
      await point('pointerleave')
      expect(shown()).equals('0')
      await point('pointerenter')
      expect(shown()).equals('1')
      await point('pointerleave')
      await act(async () => {
        labelled(lstrings.chat_reply).focus()
      })
      expect(shown(), 'by the keyboard').equals('1')
      expect(draws).equals(before)
    })

    it('leaves the room of what stands beside it to the browser to open and close', async () => {
      layWidths()
      const beside = (
        shown: boolean,
        side: 'left' | 'right'
      ): React.ReactElement => (
        <>
          <Text testID="words">Bring water</Text>
          <ChatAside shown={shown} gap={4} side={side}>
            <Text testID="more">•••</Text>
          </ChatAside>
        </>
      )
      for (const side of ['left', 'right'] as const) {
        const margin = side === 'left' ? 'marginLeft' : 'marginRight'
        await render(beside(true, side))
        const box = get('more').parentElement!.parentElement!
        const now = (): string[] => [
          box.style.width,
          box.style[margin],
          box.style.opacity
        ]
        // Nothing of a motion on one that stands.
        expect(now()).deep.equals(['', '', ''])
        expect(box.style.transition).equals('')
        await render(beside(false, side))
        expect(now()).deep.equals(['0px', '-4px', '0'])
        expect(box.style.transition).contains('width 220ms')
        expect(box.getAttribute('aria-hidden')).equals('true')
        // Called back on its way it is the same view, which then stands free.
        await step(40)
        await render(beside(true, side))
        expect(get('more').parentElement!.parentElement).equals(box)
        expect(now()).deep.equals(['24px', '0px', '1'])
        await settle()
        expect(now()).deep.equals(['', '', '1'])
        expect(box.style.transition).equals('')
        await render(beside(false, side))
        await settle()
        expect(find('more')).equals(undefined)
        // One that comes later opens its room.
        await render(beside(true, side))
        const next = get('more').parentElement!.parentElement!
        expect(next.style.width).equals('24px')
        expect(next.style.transition).contains('opacity 160ms')
        await settle()
        expect(next.style.width).equals('')
        await render(<Text>None</Text>)
      }
    })

    for (const still of [false, true])
      it(`eases a message back once its swipe lets go, and lets a new drag take it on the way${still ? ', drawn by plain views' : ''}`, async () => {
        await render(
          <RevealLife.Provider value={still ? 'still' : undefined}>
            <SwipeToReply enabled onReply={() => {}}>
              <Text testID="swiped">Bring water</Text>
            </SwipeToReply>
          </RevealLife.Provider>
        )
        const node = get('swiped')
        interface Fiber {
          memoizedProps?: { gesture?: { config: Pan } }
          return?: Fiber
        }
        interface Pan {
          onUpdate: (event: { translationX: number }) => void
          onFinalize: () => void
        }
        const key = Object.keys(node).find(name =>
          name.startsWith('__reactFiber')
        )!
        let fiber = (node as unknown as Record<string, Fiber | undefined>)[key]
        while (fiber != null && fiber.memoizedProps?.gesture == null)
          fiber = fiber.return
        const pan = fiber!.memoizedProps!.gesture!.config
        const x = (): number =>
          Number(
            /translateX\((-?[\d.]+)px\)/.exec(
              node.parentElement!.style.transform
            )?.[1]
          )
        const clock = installFrameClock(performance.now())
        try {
          pan.onUpdate({ translationX: 40 })
          await framesUntil(clock, () => x() === 40)
          expect(x()).equals(40)
          pan.onFinalize()
          await framesUntil(clock, () => x() < 35)
          const at = x()
          expect(at, 'on its way').within(1, 35)
          pan.onUpdate({ translationX: 10 })
          await runFrames(clock, 40)
          expect(x(), 'from where it was').within(10, at + 10.5)
          pan.onFinalize()
          const back: number[] = []
          const from = clock.now()
          await framesUntil(clock, () => {
            back.push(x())
            return back.at(-1) === 0
          })
          falls(back)
          expect(back.at(-1)).equals(0)
          expect(new Set(back).size, 'a step a frame').above(5)
          expect(clock.now() - from).within(150, 300)
        } finally {
          clock.restore()
        }
      })
  })

  it('hears the viewer ask for less motion while it shows, before a query it made earlier answers', async () => {
    let hear: (reduced: boolean) => void = () => {}
    let answer: (reduced: boolean) => void = () => {}
    await render(<View key="none" />)
    AccessibilityInfo.isReduceMotionEnabled = async () =>
      await new Promise(resolve => {
        answer = resolve
      })
    AccessibilityInfo.addEventListener = ((
      _name: string,
      listener: (reduced: boolean) => void
    ) => {
      hear = listener
      return { remove: () => undefined }
    }) as unknown as typeof AccessibilityInfo.addEventListener
    function Says(): React.ReactElement {
      return <Text testID="says">{String(useMotionPreference(true))}</Text>
    }
    await render(<Says />)
    for (const reduced of [true, false]) {
      await act(async () => {
        hear(reduced)
        answer(!reduced)
      })
      await step()
      expect(get('says').textContent).equals(String(reduced))
    }
  })

  describe('attachments', () => {
    const file = (contentType: string, fileName: string): AttachmentRef =>
      ({
        id: 'att_1',
        contentType,
        fileName,
        size: 2048,
        width: 200,
        height: 100
      }) as unknown as AttachmentRef
    const shown = (
      attachment: AttachmentRef,
      openAttachment: () => Promise<Uint8Array>
    ): React.ReactElement => (
      <AttachmentView
        attachment={attachment}
        engine={{ openAttachment }}
        files={files}
        side={130}
      />
    )
    const files = {
      bytesUri: async () => 'blob:opened',
      releaseUri: async () => {},
      saveFile: async () => {}
    }
    it('fades a picture in over its box only once it has loaded', async () => {
      const images: Array<{ onload?: (event: object) => void }> = []
      put(window, 'Image', {
        value: class {
          onload?: (event: object) => void
          src = ''
          decode = undefined
          constructor() {
            images.push(this)
          }
        }
      })
      const picture = file('image/png', 'field.png')
      const opens = async (): Promise<Uint8Array> => new Uint8Array([1])
      await render(shown(picture, opens))
      await step(30)
      const box = document.querySelector<HTMLElement>(
        '[aria-label="field.png"]'
      )!
      const size = [box.style.width, box.style.height]
      // What covers it, which fades off it and goes.
      const cover = box.children[1] as HTMLElement
      const covers = (): number => {
        const over = box.children[1] as HTMLElement | undefined
        if (over == null) return 0
        return over.style.opacity === '' ? 1 : Number(over.style.opacity)
      }
      await step(200)
      expect(cover.isConnected, 'until it has loaded').equals(true)
      expect(covers()).equals(1)
      await act(async () => {
        images.at(-1)?.onload?.({ target: {} })
      })
      const coming = await watch(() => 1 - covers(), 300)
      rises(coming.filter(at => at > 0))
      expect(coming.at(-1)).equals(1)
      expect([box.style.width, box.style.height]).deep.equals(size)
    })

    it('fades in what it says of a picture that did not open', async () => {
      await render(
        shown(file('image/png', 'field.png'), async () => {
          throw new Error('offline')
        })
      )
      const line = saying(lstrings.chat_attachment_failed)[0]
      const coming = await watch(() => seen(line), 220)
      expect(coming.at(-1)).equals(1)
    })

    it('crossfades a video’s icon and size, and then its box into the player', async () => {
      let fails = true
      const clip = file('video/mp4', 'clip.mp4')
      const opens = async (): Promise<Uint8Array> => {
        await step(60)
        if (fails) throw new Error('offline')
        return new Uint8Array([1])
      }
      await render(shown(clip, opens))
      const button = labelled(
        sprintf(lstrings.chat_open_attachment, 'clip.mp4')
      )
      await press(button)
      expect(document.querySelector('[role="progressbar"]')).not.equals(null)
      await settle()
      expect(document.querySelector('[role="progressbar"]')).equals(null)
      expect(words()).contains(lstrings.chat_attachment_failed)
      expect(document.querySelector('video')).equals(null)
      fails = false
      await press(labelled(lstrings.common_retry))
      await settle()
      expect(document.querySelector('video')).not.equals(null)
    })

    it('fades the player in over the box, which then goes', async () => {
      await render(
        shown(file('video/mp4', 'clip.mp4'), async () => new Uint8Array([1]))
      )
      const button = labelled(
        sprintf(lstrings.chat_open_attachment, 'clip.mp4')
      )
      await press(button)
      await step(20)
      const video = document.querySelector('video')!
      expect(button.isConnected, 'the player takes the presses').equals(false)
      const coming = await watch(() => seen(video), 300)
      expect(coming.some(at => at > 0 && at < 1)).equals(true)
      expect(button.isConnected).equals(false)
    })

    it('crossfades a document’s icon and its size line, at one width', async () => {
      put(window.HTMLElement.prototype, 'getBoundingClientRect', {
        value: () => new window.DOMRect(0, 0, 90, 20)
      })
      sizes.unused = 0
      let fail: ((error: Error) => void) | undefined
      await render(
        shown(
          file('text/plain', 'lineup.txt'),
          async () =>
            await new Promise((_resolve, reject) => {
              fail = reject
            })
        )
      )
      const button = labelled(sprintf(lstrings.chat_save_file, 'lineup.txt'))
      await press(button)
      expect(button.querySelector('[role="progressbar"]')).not.equals(null)
      const name = saying('lineup.txt')[0]
      await act(async () => {
        fail!(new Error('offline'))
      })
      expect(name.parentElement!.style.width).equals('90px')
      expect(words())
        .contains('2 KB')
        .and.contains(lstrings.chat_attachment_failed)
      await settle(250)
      expect(words()).not.contains('2 KB')
    })
  })

  it('shrinks from where it is when it goes while it still grows in', async () => {
    const piece = (shown: boolean): React.ReactElement => (
      <Reveal shown={shown}>
        <Text testID="piece">{'Bring water. '.repeat(12)}</Text>
      </Reveal>
    )
    await render(piece(false))
    await render(piece(true))
    const box = reveal(get('piece'))
    const at = parseFloat(box.style.height)
    expect(at, 'part way').lessThan(90)
    await render(piece(false))
    const heights = partWay(await watch(() => box.style.height))
    falls([at + 25, ...heights])
  })

  it('fades out from as faint as it had come, and comes back whole', async () => {
    const piece = (shown: boolean): React.ReactElement => (
      <Reveal shown={shown} still>
        <Text testID="faint" style={{ opacity: 0.25 }}>
          Bring water
        </Text>
      </Reveal>
    )
    await render(piece(true))
    // Part way into the fade that brought it in.
    get('faint').style.animationName = 'FadeIn'
    await render(piece(false))
    const copy = all('faint')[0] as HTMLElement | undefined
    expect(copy == null || copy.style.opacity === '0.25').equals(true)
    await render(piece(true))
    await settle(250)
    expect(all('faint')).has.length(1)
    expect(get('faint').dataset.faint).equals(undefined)
  })

  describe('at rest', () => {
    for (const kind of ['moving', 'still', 'resizes'] as const)
      it(`a ${kind} Reveal comes, goes and changes height in one render`, async () => {
        let gone = 0
        const piece = (
          shown: boolean,
          text = 'Bring water'
        ): React.ReactElement => (
          <RevealAtRest.Provider value>
            <Reveal
              shown={shown}
              still={kind === 'still'}
              resizes={kind === 'resizes'}
              onGone={() => {
                gone += 1
              }}
            >
              <Text testID="piece">{text}</Text>
            </Reveal>
          </RevealAtRest.Provider>
        )
        await render(piece(false))
        await render(piece(true))
        expect(seen(get('piece'))).equals(1)
        expect(plays(get('piece'), 'Fade')).equals(false)
        await render(piece(true, 'Bring water. '.repeat(20)))
        expect(all('piece')).has.length(1)
        const box = get('piece').parentElement!.parentElement!
        expect(['', 'auto']).contains(box.style.height)
        const before = gone
        await render(piece(false))
        expect(find('piece')).equals(undefined)
        expect(gone).equals(before + 1)
      })
  })

  it('follows to the newest message, not into the room the list makes as a band goes', async () => {
    const page = conversation({ messages: posts(20), pins: [pin('msg_20')] })
    await open(page)
    await page.scrollTo(page.history().scrollHeight)
    const inner = page.history().firstElementChild as HTMLElement
    const was = parseFloat(inner.style.paddingTop)
    // The list takes it back 16 ms later: held, to look within them.
    const timer = globalThis.setTimeout
    const held: Array<() => void> = []
    globalThis.setTimeout = ((work: () => void, ms?: number) =>
      ms === 16
        ? held.push(work)
        : timer(work, ms)) as unknown as typeof setTimeout
    await page.update({ pins: [] })
    globalThis.setTimeout = timer
    expect(parseFloat(inner.style.paddingTop)).lessThan(was)
    expect(held.length, 'within the list’s 16 ms').greaterThan(0)
    const end = page.history().scrollHeight - 844
    // The list's box is longer by the old padding for a moment.
    page.extent.more = was
    await act(async () => {
      ;(
        inner as HTMLElement & {
          __reactLayoutHandler: (event: unknown) => void
        }
      ).__reactLayoutHandler({
        nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 5200 } }
      })
    })
    expect(page.history().scrollTop).closeTo(end, 1)
    page.extent.more = 0
    await act(async () => {
      for (const work of held) work()
    })
    await settle(100)
  })

  it('makes the rows that fill the pane before it jumps to a message', async () => {
    const page = conversation({ messages: posts(80), pins: [pin('msg_40')] })
    await open(page)
    await page.scrollTo(page.history().scrollHeight)
    await settle(100)
    const made = (): number[] =>
      Array.from({ length: 80 }, (_, i) => i + 1).filter(
        n => row(`msg_${n}`) != null
      )
    expect(made()).does.not.include(40)
    const start = page.history().scrollTop
    await press(get('chat-pinned-summary'))
    let before: number[] = []
    for (let i = 0; i < 100 && page.history().scrollTop === start; i++) {
      before = made()
      await step(5)
    }
    // From just above it to the foot of an 844-point pane.
    expect(before).includes.members([38, 39, 40, 41, 44, 48])
  })

  it('keeps the pins’ own reader when a pinned message arrives with its mark', async () => {
    const page = await following()
    await page.update({ messages: posts(6), pins: [pin('msg_6')] })
    await settle()
    expect(row('msg_6')).not.equals(undefined)
  })
})
