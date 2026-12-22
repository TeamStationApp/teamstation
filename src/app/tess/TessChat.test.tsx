import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { AccessibilityInfo } from 'react-native'

import {
  allByTestId,
  type Box,
  byLabel,
  byTestId,
  click,
  drawnAt,
  fadeOf,
  manualClock,
  type MotionStage,
  motionStage,
  partWay,
  render,
  rerender,
  revealOf,
  revealsDrawn,
  stands,
  unmount
} from '../../test/tessTestKit'
import { lstrings } from '../locales/strings'
import { HOLD_MS } from './HoldToConfirm'
import { TessChat } from './TessChat'
import { TessOverlayHost, TessOverlayProvider } from './TessOverlay'
import type { TessChange, TessMessage } from './tessTypes'
import type { TessChatState, TessLive } from './useTess'

afterEach(unmount)

const tess: TessChatState = {
  retryAt: new Map(),
  loading: false,
  messages: [],
  thinking: false,
  live: null,
  thoughtSeconds: {},
  error: null,
  send: async () => true,
  queued: [],
  sendNow: async () => undefined,
  unqueue: () => undefined,
  editQueued: () => null,
  upload: async () => null,
  confirmAll: async () => undefined,
  stop: async () => undefined,
  showError: () => undefined
}

describe("Tess's chat", () => {
  it('is titled "Ask Tess" after her icon at the top left, with the X at the right', async () => {
    let closed = 0
    const host = await render(
      <TessChat
        tess={tess}
        onClose={() => {
          closed++
        }}
        onNavigate={() => undefined}
      />
    )
    const title = host.querySelector<HTMLElement>('[role="heading"]')!
    expect(title.textContent).equals('Ask Tess')
    const heading = title.parentElement!
    // The icon, then the title, in the bar's first place; the X after them.
    expect(heading.firstElementChild!.textContent).equals('auto_awesome')
    expect(heading.nextElementSibling).equals(byLabel('Close Tess'))
    await click(byLabel('Close Tess'))
    expect(closed).equals(1)
  })

  it('shows each turn’s changes as one batch under its last reply, held once', async () => {
    const change = (id: string, date: string): TessChange => ({
      id,
      summary: `Add a game on ${date}`,
      method: 'POST',
      path: '/teams/t1/games',
      body: null,
      status: 'pending',
      details: [
        { label: 'Opponent', value: 'Demo Eagles' },
        { label: 'Date', value: date }
      ]
    })
    const message = (
      id: string,
      role: 'user' | 'assistant',
      text: string,
      changes: TessChange[] = []
    ): TessMessage => ({
      id,
      role,
      text,
      attachments: [],
      changes,
      createdAt: '2026-05-02T10:00:00.000Z'
    })
    const held: string[][] = []
    const clock = manualClock()
    try {
      await render(
        <TessChat
          tess={{
            ...tess,
            messages: [
              message('1', 'user', 'Schedule two games'),
              message('2', 'assistant', 'The first.', [
                change('g1', 'Sat May 22')
              ]),
              message('3', 'assistant', 'And the second.', [
                change('g2', 'Sat May 29')
              ]),
              message('4', 'user', 'And one more'),
              message('5', 'assistant', 'Here it is.', [
                change('g3', 'Sat Jun 5')
              ])
            ],
            confirmAll: async ids => {
              held.push(ids)
            }
          }}
          onClose={() => undefined}
          onNavigate={() => undefined}
        />
      )
      const replies = [
        ...document.body.querySelectorAll('[data-testid="Tess reply"]')
      ]
      const rows = (reply: Element): string[] =>
        [...reply.querySelectorAll('[data-testid="Tess change"]')].map(
          row => row.textContent ?? ''
        )
      expect(replies.map(rows)).deep.equals([
        [],
        ['Demo EaglesSat May 22', 'Demo EaglesSat May 29'],
        ['Demo EaglesSat Jun 5']
      ])
      const pill = replies[1].querySelector<HTMLElement>(
        '[aria-label="Hold to confirm"]'
      )!
      await act(async () => {
        pill.dispatchEvent(
          new window.MouseEvent('mousedown', { bubbles: true })
        )
        await new Promise(resolve => setTimeout(resolve, 80))
      })
      await clock.advance(HOLD_MS)
      expect(held).deep.equals([['g1', 'g2']])
    } finally {
      clock.restore()
    }
  })
})

describe("Tess's conversation, as it changes", () => {
  let stage: MotionStage | undefined

  afterEach(async () => {
    await unmount()
    stage?.restore()
    stage = undefined
  })

  const chat = (state: Partial<TessChatState>): React.ReactElement => (
    <TessChat
      tess={{ ...tess, ...state }}
      onClose={() => undefined}
      onNavigate={() => undefined}
    />
  )
  const message = (
    id: string,
    role: 'user' | 'assistant',
    text: string,
    extra: Partial<TessMessage> = {}
  ): TessMessage => ({
    id,
    role,
    text,
    attachments: [],
    changes: [],
    createdAt: '2026-05-02T10:00:00.000Z',
    ...extra
  })
  const live = (extra: Partial<TessLive> = {}): TessLive => ({
    thinking: '',
    steps: [],
    text: '',
    ...extra
  })
  const change: TessChange = {
    id: 'c1',
    summary: 'Follow Demo Hawks',
    method: 'PUT',
    path: '/me/follows/team/t1',
    body: null,
    status: 'done'
  }
  const leaf = (text: string): HTMLElement => {
    const found = [
      ...document.body.querySelectorAll<HTMLElement>('div, span, a')
    ].find(node => node.childElementCount === 0 && node.textContent === text)
    if (found == null) throw new Error(`Nothing says ${text}`)
    return found
  }

  it('grows the first message as the empty chat’s sentence shrinks, and back when it is taken back', async () => {
    stage = await motionStage()
    await render(chat({}))
    const empty = (): HTMLElement | undefined =>
      [...document.body.querySelectorAll<HTMLElement>('div')].find(
        node =>
          node.childElementCount === 0 &&
          node.textContent === lstrings.tess_empty
      )
    stands(revealOf(empty()!))
    const sent = message('pending-1', 'user', 'Who pitches?', {
      clientId: 'm1'
    })
    await rerender(chat({ messages: [sent], thinking: true }))
    await stage.advance(48)
    partWay(revealOf(empty()!))
    partWay(revealOf(byTestId('Tess user message')))
    partWay(byTestId('Tess thinking')!)
    // Stored, it is the same message, and moves nothing.
    await rerender(chat({ messages: [{ ...sent, id: '1' }], thinking: true }))
    expect(
      document.body.querySelectorAll('[data-testid="Tess user message"]')
    ).length(1)
    await stage.advance(300)
    expect(empty()).equals(undefined)
    stands(revealOf(byTestId('Tess user message')))
    // Refused, it goes by the path it came, and so does the sentence.
    await rerender(chat({}))
    await stage.advance(48)
    partWay(revealOf(byTestId('Tess user message')))
    partWay(revealOf(empty()!))
    await stage.advance(300)
    expect(byTestId('Tess user message')).equals(null)
    expect(byTestId('Tess thinking')).equals(null)
    stands(revealOf(empty()!))
  })

  it('shrinks “Tess is thinking…” as the live reply grows, whose place the stored reply takes standing', async () => {
    stage = await motionStage()
    const asked = [message('1', 'user', 'Who pitches?')]
    await render(chat({ messages: asked, thinking: true }))
    // A conversation there as the chat opens stands at once.
    stands(revealOf(byTestId('Tess user message')))
    stands(byTestId('Tess thinking')!)
    await rerender(
      chat({
        messages: asked,
        thinking: true,
        live: live({ text: 'Demo Hawks' })
      })
    )
    await stage.advance(48)
    const [waiting, telling] = [
      ...document.body.querySelectorAll<HTMLElement>(
        '[data-testid="Tess thinking"]'
      )
    ]
    expect(waiting.textContent).equals('Tess is thinking…')
    partWay(waiting)
    partWay(telling)
    await stage.advance(300)
    const words = byTestId('Tess live text')!
    const stored = message('2', 'assistant', 'Demo Hawks', {
      stopped: true,
      changes: [change]
    })
    await rerender(chat({ messages: [...asked, stored] }))
    // The same view, standing, with what is new under it on its way.
    expect(byTestId('Tess live reply')).equals(null)
    const reply = byTestId('Tess reply')!
    expect(reply.contains(words)).equals(true)
    stands(revealOf(reply))
    await stage.advance(48)
    partWay(revealOf(byTestId('Tess stopped')))
    partWay(revealOf(byTestId('Tess changes')))
    await stage.advance(300)
    stands(revealOf(byTestId('Tess stopped')))
  })

  it('stands a conversation in its spinner’s place once it is read, the spinner fading', async () => {
    stage = await motionStage()
    await render(chat({ loading: true }))
    const spinner = (): Element | null =>
      document.body.querySelector('[role="progressbar"]')
    expect(spinner()).not.equals(null)
    await rerender(
      chat({
        messages: [
          message('1', 'user', 'Who pitches?'),
          message('2', 'assistant', '', { notKept: true })
        ]
      })
    )
    expect(fadeOf(spinner()!)).equals('out')
    stands(revealOf(byTestId('Tess user message')))
    stands(revealOf(byTestId('Tess reply')))
    stands(revealOf(byTestId('Tess not kept')))
    await unmount()
    // An empty chat's sentence stands there as well.
    await render(chat({ loading: true }))
    await rerender(chat({}))
    stands(revealOf(leaf(lstrings.tess_empty)))
  })

  it('moves a turn’s card below her report: it shrinks away above as it grows below', async () => {
    stage = await motionStage()
    const proposed = [
      message('1', 'user', 'Follow them'),
      message('2', 'assistant', 'Hold Confirm.', { changes: [change] })
    ]
    await render(chat({ messages: proposed }))
    stands(revealOf(byTestId('Tess changes')))
    await rerender(
      chat({ messages: [...proposed, message('3', 'assistant', 'Done.')] })
    )
    const cards = [
      ...document.body.querySelectorAll<HTMLElement>(
        '[data-testid="Tess changes"]'
      )
    ]
    expect(cards).length(2)
    await stage.advance(48)
    partWay(revealOf(cards[0]))
    // Hers is part of the report, which grows with it in it.
    partWay(
      revealOf(cards[1].closest<HTMLElement>('[data-testid="Tess reply"]'))
    )
    await stage.advance(300)
    expect(
      document.body.querySelectorAll('[data-testid="Tess changes"]')
    ).length(1)
  })

  it('closes a table open over the pane as a link goes to its page: it shrinks back to where its card was in the list', async () => {
    let card: Box = { x: 700, y: 300, width: 280, height: 220 }
    stage = await motionStage({
      layout: node =>
        node.dataset.testid === 'Tess rich block'
          ? card
          : { x: 0, y: 0, width: 1000, height: 900 }
    })
    const gone: string[] = []
    const reply = message(
      '1',
      'assistant',
      'See [Demo Hawks](/teams/t1).\n\n| Team |\n| --- |\n| Demo Hawks |'
    )
    await render(
      <TessOverlayProvider>
        <TessChat
          tess={{ ...tess, messages: [reply] }}
          onClose={() => undefined}
          onNavigate={path => gone.push(path)}
        />
        <TessOverlayHost />
      </TessOverlayProvider>
    )
    await click(byLabel('Open full screen'))
    await stage.advance(300)
    const layer = byTestId('Tess overlay frame')!
    expect(drawnAt(layer).opacity).equals(1)
    // The list scrolls on, and takes the card out of sight.
    card = { ...card, y: -2000 }
    await click(leaf('Demo Hawks'))
    expect(gone).deep.equals(['/teams/t1'])
    await stage.advance(48)
    expect(drawnAt(layer).opacity).greaterThan(0).and.lessThan(1)
    expect(parseFloat(layer.style.left)).greaterThan(0).and.lessThan(700)
    expect(parseFloat(layer.style.top)).greaterThan(0).and.lessThan(300)
    await stage.advance(300)
    expect(byTestId('Tess overlay')).equals(null)
  })

  it('asks for Reduce Motion, and listens for it, as often for forty replies as for one', async () => {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Put back below.
    const query = AccessibilityInfo.isReduceMotionEnabled
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Put back below.
    const subscribe = AccessibilityInfo.addEventListener
    const cost = async (
      count: number
    ): Promise<{ asked: number; heard: number }> => {
      let asked = 0
      let heard = 0
      AccessibilityInfo.isReduceMotionEnabled = async () => {
        asked++
        return false
      }
      AccessibilityInfo.addEventListener = () => {
        heard++
        return { remove: () => undefined }
      }
      await render(
        chat({
          messages: Array.from({ length: count }, (_, at) =>
            message(String(at), 'assistant', `Reply ${at}`, {
              thinking: 'I read the games.',
              steps: [{ label: 'Reading games', status: 'done' }]
            })
          )
        })
      )
      expect(
        document.body.querySelectorAll('[data-testid="Tess reply"]')
      ).length(count)
      await unmount()
      return { asked, heard }
    }
    try {
      const one = await cost(1)
      expect(one.asked).greaterThan(0)
      expect(await cost(40)).deep.equals(one)
    } finally {
      AccessibilityInfo.isReduceMotionEnabled = query
      AccessibilityInfo.addEventListener = subscribe
    }
  })

  it('eases a reply as she tells it on a phone, and stands one from history at its own height', async () => {
    let tall = 40
    stage = await motionStage({
      phone: true,
      layout: node =>
        node.querySelector('[data-testid="Tess live text"]') == null
          ? undefined
          : { height: tall }
    })
    const asked = [
      message('1', 'user', 'Who pitches?'),
      message('2', 'assistant', 'Demo Hawks'),
      message('3', 'user', 'And who catches?')
    ]
    const telling = (text: string): React.ReactElement =>
      chat({ messages: asked, thinking: true, live: live({ text }) })
    await render(telling('Nolan Ryan'))
    await stage.advance(300)
    const box = (): HTMLElement => revealOf(byTestId('Tess live text'))
    expect(drawnAt(box()).height).equals(40)
    tall = 100
    await rerender(telling('Nolan Ryan pitches, and Yogi Berra catches.'))
    expect(drawnAt(box()).height).equals(40)
    await stage.advance(48)
    expect(drawnAt(box()).height).greaterThan(40).and.lessThan(100)
    await stage.advance(300)
    expect(drawnAt(box()).height).equals(100)
    const [before] = document.body.querySelectorAll<HTMLElement>(
      '[data-testid="Tess reply"]'
    )
    for (const each of before.children)
      expect((each as HTMLElement).style.height).equals('auto')
  })

  /** Two past turns, each with thinking and a card that is done. */
  const history = (): TessMessage[] =>
    ['1', '2'].flatMap(at => [
      message(`u${at}`, 'user', `Question ${at}`),
      message(`a${at}`, 'assistant', `Answer ${at}`, {
        thinking: 'I read the games.',
        steps: [{ label: 'Reading games', status: 'done' }],
        changes: [{ ...change, id: `c${at}` }]
      })
    ])

  it('draws only her live reply as its words come, and nothing beside the conversation', async () => {
    stage = await motionStage()
    const state = {
      messages: [...history(), message('u3', 'user', 'And now?')],
      thinking: true,
      queued: [{ id: 'q1', text: 'Later', attachments: [], seq: 1 }]
    }
    const read = { id: 's1', label: 'Reading games', status: 'done' as const }
    const steps = [read]
    const telling = (text: string): React.ReactElement =>
      chat({
        ...state,
        live: live({ text, steps }),
        // Handlers of its own each time.
        send: async () => true,
        sendNow: async () => undefined
      })
    await render(telling('One'))
    const drawn = await revealsDrawn(async () => {
      await rerender(telling('One, two'))
    })
    const reply = byTestId('Tess live reply')!
    expect(drawn).not.length(0)
    for (const view of drawn)
      expect(reply.contains(view) || view.contains(reply)).equals(true)
    // Nothing of her thinking changed: its row, open as she works, stands.
    const thought = reply.querySelector('[data-testid="Tess thought"]')!
    expect(thought.querySelector('[data-testid="Tess step"]')).not.equals(null)
    expect(drawn.filter(view => thought.contains(view))).length(0)
  })

  it('draws no past row again for a message sent, answered or a card confirmed', async () => {
    stage = await motionStage()
    const past = history()
    const waiting = message('a3', 'assistant', 'Hold Confirm.', {
      changes: [{ ...change, id: 'c3', status: 'pending' }]
    })
    const said = [...past, message('u3', 'user', 'Follow them'), waiting]
    await render(chat({ messages: said, retryAt: new Map() }))
    const pastDrawn = async (
      state: Partial<TessChatState>
    ): Promise<number> => {
      const drawn = await revealsDrawn(async () => {
        // As the chat makes it anew for every list of messages.
        await rerender(chat({ ...state, retryAt: new Map() }))
      })
      expect(drawn).not.length(0)
      const replies = allByTestId('Tess reply').slice(0, 2)
      const asked = allByTestId('Tess user message').slice(0, 2)
      return drawn.filter(view =>
        [...replies, ...asked].some(
          row => row.contains(view) || view === row.parentElement
        )
      ).length
    }
    const next = message('u4', 'user', 'Thanks')
    expect(
      await pastDrawn({ messages: [...said, next], thinking: true })
    ).equals(0)
    expect(
      await pastDrawn({
        messages: [...said, next, message('a4', 'assistant', 'Sure.')]
      })
    ).equals(0)
    const done = { ...waiting, changes: [{ ...change, id: 'c3' }] }
    expect(
      await pastDrawn({ messages: [...past, said[4], done, next] })
    ).equals(0)
  })

  interface Laid {
    __reactLayoutHandler: (event: object) => void
    getScrollResponder: () => {
      scrollResponderHandleScrollBeginDrag: (event: object) => void
    }
  }

  /**
   * The conversation's list with a size and a place of its own, as a browser
   * gives one: 400 px of 1000, at its end.
   */
  class ListOnPage {
    top = 0
    tall = 0
    view = 0
    /** How each scroll the app made was to go: at once, or by the browser. */
    readonly behaviors = new Set<string>()
    private readonly list = byTestId('Tess conversation')!
      .firstElementChild as HTMLElement & Laid

    constructor() {
      for (const [key, value] of [
        ['scrollHeight', () => this.tall],
        ['offsetHeight', () => this.view],
        ['scrollTop', () => this.top]
      ] as const)
        Object.defineProperty(this.list, key, {
          configurable: true,
          get: value
        })
      this.list.scroll = ((to: { top: number; behavior: string }) => {
        this.behaviors.add(to.behavior)
        this.top = Math.min(to.top, this.end())
      }) as typeof this.list.scroll
    }

    end(): number {
      return Math.max(0, this.tall - this.view)
    }

    async stands(): Promise<this> {
      await this.sized(400)
      await this.grows(1000)
      await this.scrolled(this.top)
      expect(this.top).equals(600)
      return this
    }

    /** What is in it takes another height. */
    async grows(to: number): Promise<void> {
      this.tall = to
      await this.laidOut(this.list.firstElementChild as HTMLElement & Laid, to)
    }

    /** It takes another height itself. */
    async sized(to: number): Promise<void> {
      this.view = to
      await this.laidOut(this.list, to)
    }

    /** The page tells of a scroll, the person's or the app's. */
    async scrolled(to: number): Promise<void> {
      this.top = to
      await act(async () => {
        this.list.dispatchEvent(new window.Event('scroll'))
        // Past the throttle of a frame.
        await new Promise(resolve => setTimeout(resolve, 20))
      })
    }

    async dragged(): Promise<void> {
      await act(async () => {
        this.list.getScrollResponder().scrollResponderHandleScrollBeginDrag({})
      })
    }

    private async laidOut(node: Laid, height: number): Promise<void> {
      await act(async () => {
        node.__reactLayoutHandler({
          nativeEvent: { layout: { x: 0, y: 0, width: 375, height } }
        })
      })
    }
  }

  const say = async (words: string): Promise<void> => {
    const field = byLabel('Ask Tess') as HTMLTextAreaElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        'value'
      )!.set!.call(field, words)
      field.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    await click(byLabel('Send'))
  }

  /** Where the list is after each of the frames of the next `ms`. */
  const frames = async (list: ListOnPage, ms: number): Promise<number[]> => {
    const tops: number[] = []
    for (let at = 0; at < ms; at += 16) {
      await stage!.advance(16)
      tops.push(list.top)
    }
    return tops
  }

  /** Checks that a way was eased: never back, never most of it in a frame. */
  const eased = (from: number, tops: number[]): void => {
    const steps = tops.map((top, at) => top - (tops[at - 1] ?? from))
    const all = tops.at(-1)! - from
    expect(all).greaterThan(0)
    expect(Math.min(...steps)).least(0)
    expect(Math.max(...steps)).lessThan(all / 2)
  }

  it('goes with its newest words frame by frame, and leaves a person who scrolled up where they are', async () => {
    stage = await motionStage()
    await render(chat({ messages: history(), send: async () => true }))
    const list = await new ListOnPage().stands()
    // The scroll is heard once more has come: that is no scroll up.
    list.tall = 1300
    await list.scrolled(600)
    await list.grows(1300)
    expect(list.top).equals(900)
    await list.scrolled(900)
    await list.scrolled(700)
    await list.grows(1500)
    await list.grows(1600)
    expect(list.top).equals(700)
    // Down, but not back at the end.
    await list.scrolled(900)
    await list.grows(1700)
    expect(list.top).equals(900)
    await list.scrolled(1300)
    await list.grows(1800)
    expect(list.top).equals(1400)
    // A message of their own is shown to them: from further up it travels.
    await list.scrolled(1400)
    await list.scrolled(200)
    await say('Hello')
    await list.grows(1900)
    expect(list.top).equals(200)
    const tops = await frames(list, 240)
    expect(tops[2]).greaterThan(200).and.lessThan(1500)
    eased(200, tops)
    expect(list.top).equals(1500)
    expect(list.behaviors).deep.equals(new Set(['auto']))
  })

  it('makes one travel of the way to its end after a send, whatever grows meanwhile, and then goes with each frame', async () => {
    stage = await motionStage()
    await render(chat({ messages: history(), send: async () => true }))
    const list = await new ListOnPage().stands()
    await list.scrolled(100)
    await say('Hello')
    const tops: number[] = []
    // Its own end 220 ms from the send, though something grows in each frame.
    for (let at = 1; at <= 15; at++) {
      tops.push(...(await frames(list, 16)))
      await list.scrolled(list.top)
      await list.grows(1000 + 8 * at)
    }
    eased(100, tops)
    expect(tops[3]).lessThan(700)
    expect(list.top).equals(list.end())
    // There, it is at its end as soon as it grows.
    await list.grows(1200)
    expect(list.top).equals(800)
  })

  it('travels to its end for a waiting message sent now, too', async () => {
    stage = await motionStage()
    const queued = [{ id: 'q1', text: 'Later', attachments: [], seq: 1 }]
    const sentNow: string[] = []
    await render(
      chat({
        messages: history(),
        thinking: true,
        queued,
        sendNow: async id => {
          sentNow.push(id)
        }
      })
    )
    const list = await new ListOnPage().stands()
    await list.scrolled(100)
    await click(byLabel('Send now'))
    expect(sentNow).deep.equals(['q1'])
    const start = await frames(list, 48)
    expect(list.top).greaterThan(100).and.lessThan(600)
    await list.grows(1100)
    eased(100, [...start, ...(await frames(list, 192))])
    expect(list.top).equals(700)
  })

  it('keeps its newest line in sight as it is made shorter, by one travel, and stands as it is made taller', async () => {
    stage = await motionStage()
    await render(chat({ messages: history() }))
    const list = await new ListOnPage().stands()
    // A phone's keyboard, all at once.
    await list.sized(100)
    expect(list.top).equals(600)
    const start = await frames(list, 48)
    expect(list.top).greaterThan(600).and.lessThan(900)
    // A queue that grows frame by frame, on the way.
    await list.sized(80)
    await list.grows(1004)
    eased(600, [...start, ...(await frames(list, 192))])
    expect(list.top).equals(924)
    await list.sized(400)
    list.top = list.end()
    expect(await frames(list, 32)).deep.equals([604, 604])
    // One who has scrolled up is left there.
    await list.scrolled(604)
    await list.scrolled(300)
    await list.sized(100)
    expect(new Set(await frames(list, 240))).deep.equals(new Set([300]))
  })

  it('lets go of a travel at once as the person scrolls up, or a finger takes the list', async () => {
    for (const phone of [false, true]) {
      stage = await motionStage({ phone })
      await render(chat({ messages: history() }))
      const list = await new ListOnPage().stands()
      await list.sized(100)
      await frames(list, 48)
      const reached = list.top
      expect(reached).greaterThan(600).and.lessThan(900)
      if (phone) await list.dragged()
      // Up from where the travel drew it, though not from where it was heard.
      else await list.scrolled(reached - 20)
      const left = list.top
      expect(new Set(await frames(list, 240))).deep.equals(new Set([left]))
      await list.grows(1100)
      expect(list.top).equals(left)
      // Back at its end, it follows again.
      await list.scrolled(1000)
      await list.grows(1200)
      expect(list.top).equals(1100)
      await unmount()
      stage.restore()
    }
  })

  it('is at its end at once with Reduce Motion on', async () => {
    stage = await motionStage({ reduced: true })
    await render(chat({ messages: history(), send: async () => true }))
    const list = await new ListOnPage().stands()
    await list.sized(100)
    expect(list.top).equals(900)
    await list.scrolled(900)
    await list.scrolled(200)
    await say('Hello')
    expect(list.top).equals(900)
    expect(list.behaviors).deep.equals(new Set(['auto']))
  })

  it('gives a long queue only the room the composer leaves, and never pushes the composer', async () => {
    const queued = ['q1', 'q2', 'q3', 'q4'].map((id, at) => ({
      id,
      text: `Question ${id}`,
      attachments: [],
      seq: at + 1
    }))
    await render(chat({ queued }))
    const middle = byTestId('Tess conversation')! as HTMLElement & {
      __reactLayoutHandler: (event: object) => void
    }
    const laidOut = async (height: number): Promise<void> => {
      await act(async () => {
        middle.__reactLayoutHandler({
          nativeEvent: { layout: { x: 0, y: 0, width: 375, height } }
        })
      })
    }
    // What is above the composer takes what is left, and no more: it shrinks
    // before the composer moves, and cuts what does not fit.
    expect(middle.nextElementSibling).equals(byTestId('Tess composer'))
    expect(middle.contains(byTestId('Tess queue'))).equals(true)
    const { flexGrow, flexShrink, flexBasis, overflowY } =
      getComputedStyle(middle)
    expect([flexGrow, flexShrink, flexBasis, overflowY]).deep.equals([
      '1',
      '1',
      '0%',
      'hidden'
    ])
    const most = (): string =>
      getComputedStyle(byTestId('Tess queue')!).maxHeight
    await laidOut(500)
    expect(most()).equals('256px')
    // A small phone with its keyboard up and a long draft; then on its side.
    await laidOut(200)
    expect(most()).equals('200px')
    await laidOut(54)
    expect(most()).equals('54px')
    await laidOut(500)
    expect(most()).equals('256px')
  })

  it('draws the queue alone for a new height, and nothing while none waits', async () => {
    const drawnAtHeight = async (height: number): Promise<HTMLElement[]> => {
      const middle = byTestId('Tess conversation')! as HTMLElement & {
        __reactLayoutHandler: (event: object) => void
      }
      return await revealsDrawn(async () => {
        await act(async () => {
          middle.__reactLayoutHandler({
            nativeEvent: { layout: { x: 0, y: 0, width: 375, height } }
          })
        })
      })
    }
    await render(chat({ messages: history() }))
    expect(await drawnAtHeight(150)).length(0)
    const waits = {
      messages: history(),
      queued: [{ id: 'q1', text: 'Later', attachments: [], seq: 1 }]
    }
    await rerender(chat(waits))
    // The height it has had since before it waited.
    const queue = byTestId('Tess queue')!
    expect(getComputedStyle(queue).maxHeight).equals('150px')
    const drawn = await drawnAtHeight(100)
    expect(getComputedStyle(queue).maxHeight).equals('100px')
    expect(drawn).not.length(0)
    for (const view of drawn)
      expect(queue.contains(view) || view.contains(queue)).equals(true)
  })

  it('only fades what comes and goes with Reduce Motion on', async () => {
    stage = await motionStage({ reduced: true })
    const history = [message('0', 'user', 'Who won?')]
    await render(chat({ messages: history }))
    await stage.advance(16)
    expect(fadeOf(leaf('Who won?'))).equals(undefined)
    await unmount()
    // The copies it left as it went.
    document.body.replaceChildren()
    await render(chat({}))
    await rerender(
      chat({ messages: [message('1', 'user', 'Who pitches?')], thinking: true })
    )
    await stage.advance(16)
    const row = revealOf(byTestId('Tess user message'))
    expect(row.style.height).equals('')
    expect(fadeOf(byTestId('Tess user message')!)).equals('in')
    expect(fadeOf(leaf('Tess is thinking…'))).equals('in')
  })
})
