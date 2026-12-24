import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import {
  chatItem,
  FakeChatEngine,
  fakeTessChats
} from '../../test/tessChatFake'
import {
  allByTestId,
  byTestId,
  click,
  drawnAt,
  fadeOf,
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
import { ChatCardsContext } from './chatCards'
import { TessThinking } from './TessThinking'
import type { TessStep } from './tessTypes'

afterEach(unmount)

const STEPS = [
  { label: 'Reading: A team’s games, newest first', status: 'done' as const },
  {
    label: 'Not allowed: Tess may not use sign-in.',
    status: 'failed' as const
  },
  { label: 'Preparing a change for you to confirm', status: 'running' as const }
]

function row(): HTMLElement {
  return byTestId('Tess thought')!.querySelector<HTMLElement>(
    '[role="button"]'
  )!
}

describe("Tess's thinking row", () => {
  it('is closed once she is done, one line saying how long she thought, and opens to the summary and steps', async () => {
    await render(
      <TessThinking thinking="I read the games." steps={STEPS} seconds={12} />
    )
    expect(row().getAttribute('aria-label')).equals('Thought for 12s')
    expect(row().getAttribute('aria-expanded')).equals('false')
    expect(row().textContent).equals('auto_awesomeThought for 12schevron_right')
    expect(byTestId('Tess thought body')).equals(null)
    await click(row())
    expect(row().getAttribute('aria-expanded')).equals('true')
    expect(byTestId('Tess thought body')!.textContent).contains(
      'I read the games.'
    )
    const steps = [
      ...document.body.querySelectorAll<HTMLElement>(
        '[data-testid="Tess step"]'
      )
    ]
    expect(steps.map(step => step.getAttribute('aria-label'))).deep.equals([
      'Reading: A team’s games, newest first, done',
      'Not allowed: Tess may not use sign-in., failed',
      'Preparing a change for you to confirm, in progress'
    ])
    expect(steps[0].querySelector('[data-testid="Tess step done"]')).not.equals(
      null
    )
    expect(steps[1].textContent).contains('close')
    expect(steps[2].querySelector('[role="progressbar"]')).not.equals(null)
    await click(row())
    expect(byTestId('Tess thought body')).equals(null)
  })

  it('says "Thinking" for a reply from history, and opens to its steps alone', async () => {
    await render(<TessThinking steps={STEPS.slice(0, 1)} />)
    expect(row().getAttribute('aria-label')).equals('Thinking')
    await click(row())
    expect(byTestId('Tess thought body')!.textContent).equals(
      'Reading: A team’s games, newest first'
    )
  })

  it('is open with a spinner while she works, and shows nothing under it until she has told something', async () => {
    await render(<TessThinking live seconds={3} />)
    expect(row().getAttribute('aria-label')).equals('Thinking')
    expect(row().getAttribute('aria-expanded')).equals('true')
    expect(row().querySelector('[role="progressbar"]')).not.equals(null)
    expect(byTestId('Tess thought body')).equals(null)
  })
})

describe('a step that read a chat', () => {
  const step = (): HTMLElement => byTestId('Tess step')!

  it('names the chat the app knows, or once it learns it, and starts nothing for it', async () => {
    const engine = new FakeChatEngine().add(chatItem('cnv_1', 'Demo Staff'))
    engine.status = 'idle'
    const cards = fakeTessChats(engine).chats.cards()
    const reading = (conversationId: string): React.ReactElement => (
      <ChatCardsContext.Provider value={cards}>
        <TessThinking
          live
          steps={[{ label: 'Reading a chat', status: 'done', conversationId }]}
        />
      </ChatCardsContext.Provider>
    )
    await render(reading('cnv_1'))
    expect(step().textContent).equals('Reading Demo Staff')
    expect(step().getAttribute('aria-label')).equals('Reading Demo Staff, done')
    await unmount()

    await render(reading('cnv_2'))
    expect(step().textContent).equals('Reading a chat')
    engine.add(chatItem('cnv_2', 'Demo Fans'))
    await act(async () => {
      engine.changed()
    })
    expect(byTestId('Tess step chat')!.textContent).equals('Reading Demo Fans')
    expect(step().getAttribute('aria-label')).equals('Reading Demo Fans, done')
    expect(engine.requests).deep.equals([])
  })

  it('reads the list of chats once as it changes, however many replies there are, and draws again only what names a chat', async () => {
    const engine = new FakeChatEngine().add(chatItem('cnv_1', 'Demo Staff'))
    let lists = 0
    const { titles } = engine
    engine.titles = () => {
      lists++
      return titles()
    }
    // The whole list folds every message read of every chat.
    engine.conversations = () => {
      throw new Error('Read in full')
    }
    const cards = fakeTessChats(engine).chats.cards()
    const drawn = { chat: 0, other: 0 }
    const reply = (
      kind: 'chat' | 'other',
      conversationId?: string
    ): React.ReactElement => (
      <React.Profiler
        id={kind}
        onRender={() => {
          drawn[kind]++
        }}
      >
        <TessThinking
          live
          steps={[{ label: 'Reading a chat', status: 'done', conversationId }]}
        />
      </React.Profiler>
    )
    /** What a change of the list costs `count` replies of each kind. */
    const cost = async (
      count: number,
      change: () => void
    ): Promise<{ lists: number; chat: number; other: number }> => {
      lists = 0
      await render(
        <ChatCardsContext.Provider value={cards}>
          {Array.from({ length: count }, (_, at) => (
            <React.Fragment key={at}>
              {reply('chat', 'cnv_1')}
              {reply('other')}
            </React.Fragment>
          ))}
        </ChatCardsContext.Provider>
      )
      // Once to draw them all, and once more as they start to listen.
      expect(lists).lessThan(3)
      lists = drawn.chat = drawn.other = 0
      change()
      await act(async () => {
        engine.changed()
      })
      const spent = { lists, ...drawn }
      await unmount()
      return spent
    }
    // A message in some chat: no title is another.
    const same = (): void => undefined
    const quiet = { lists: 1, chat: 0, other: 0 }
    expect(await cost(2, same)).deep.equals(quiet)
    expect(await cost(20, same)).deep.equals(quiet)
    const renamed = await cost(20, () => {
      engine.add(chatItem('cnv_1', 'Demo Coaches'))
    })
    expect(renamed.lists).equals(1)
    expect(renamed.chat).greaterThan(0)
    expect(renamed.other).equals(0)
  })

  it('has the server’s words where the app reads no chats', async () => {
    await render(
      <TessThinking
        live
        steps={[
          { label: 'Reading a chat', status: 'done', conversationId: 'cnv_1' }
        ]}
      />
    )
    expect(step().textContent).equals('Reading a chat')
  })
})

describe("Tess's thinking, as it changes", () => {
  let stage: MotionStage | undefined

  afterEach(async () => {
    await unmount()
    stage?.restore()
    stage = undefined
  })

  const READING: TessStep = { label: 'Reading a team', status: 'running' }
  const READ: TessStep = { ...READING, status: 'done' }
  const NEXT: TessStep = { label: 'Reading its games', status: 'running' }
  const steps = (): HTMLElement[] => allByTestId('Tess step')
  const body = (): HTMLElement => revealOf(byTestId('Tess thought body'))
  const spinners = (): HTMLElement[] => [
    ...document.body.querySelectorAll<HTMLElement>('[role="progressbar"]')
  ]
  /** How far the row's chevron has turned, in degrees. */
  const turned = (): number =>
    Number(
      /rotate\((.*)deg\)/.exec(
        row().querySelector<HTMLElement>('[data-testid="Tess chevron"]')!.style
          .transform
      )?.[1]
    )

  it('grows each step in as it starts, and fades its spinner to its mark in place', async () => {
    stage = await motionStage()
    await render(<TessThinking live steps={[READING]} />)
    stands(body())
    stands(revealOf(steps()[0]))
    await rerender(<TessThinking live steps={[READ, NEXT]} />)
    await stage.advance(16)
    expect(fadeOf(byTestId('Tess step done')!)).equals('in')
    expect(spinners().map(fadeOf)).includes('out')
    await stage.advance(48)
    // The step's name fades in with it.
    expect(steps()[1].textContent).equals('Reading its games')
    partWay(revealOf(steps()[1]))
    stands(revealOf(steps()[0]))
    await stage.advance(300)
    stands(revealOf(steps()[1]))
  })

  it('draws only what changed as she tells more: no step for her words, and one for its own', async () => {
    stage = await motionStage()
    const known = [READ, { ...READ, label: 'Reading its players' }]
    const telling = (
      thinking: string,
      told: TessStep[]
    ): React.ReactElement => (
      <TessThinking live steps={told} thinking={thinking} />
    )
    await render(telling('I read', [...known, READING]))
    const inSteps = async (next: React.ReactElement): Promise<number[]> => {
      const drawn = await revealsDrawn(async () => {
        await rerender(next)
      })
      expect(drawn).not.length(0)
      return steps().map(
        step => drawn.filter(view => step.contains(view)).length
      )
    }
    // The body, once on show, has each step that joins it grow in.
    await inSteps(telling('I read the', [...known, READING]))
    expect(
      await inSteps(telling('I read the games', [...known, READING]))
    ).deep.equals([0, 0, 0])
    const [first, second, third] = await inSteps(
      telling('I read the games', [...known, READ])
    )
    expect([first, second]).deep.equals([0, 0])
    expect(third).greaterThan(0)
  })

  it('grows the first step in with the body, and her summary above the steps', async () => {
    stage = await motionStage()
    await render(<TessThinking live />)
    await rerender(<TessThinking live steps={[READING]} />)
    await stage.advance(48)
    partWay(body())
    stands(revealOf(steps()[0]))
    await stage.advance(300)
    await rerender(
      <TessThinking live steps={[READING]} thinking="I read the games." />
    )
    await stage.advance(48)
    partWay(revealOf(byTestId('Tess thought summary')))
  })

  for (const phone of [false, true])
    it(`eases the steps down as her summary grows ${phone ? 'on a phone' : 'in a browser'}`, async () => {
      let tall = 40
      stage = await motionStage({
        phone,
        layout: node =>
          node.querySelector('[data-testid="Tess thought summary"]') == null
            ? undefined
            : { height: tall }
      })
      const telling = (thinking: string): React.ReactElement => (
        <TessThinking live steps={[READING]} thinking={thinking} />
      )
      const height = (): number | undefined =>
        drawnAt(revealOf(byTestId('Tess thought summary'))).height
      await render(telling('I read the games.'))
      await stage.advance(300)
      tall = 100
      await rerender(telling('I read the games. Then I read their scores.'))
      expect(height()).equals(40)
      await stage.advance(48)
      expect(height()).greaterThan(40).and.lessThan(100)
      await stage.advance(300)
      // On a phone it stands at its height in pixels, for the next line.
      expect(height()).equals(phone ? 100 : undefined)
    })

  it('stands at its own height on a phone when it comes from history', async () => {
    stage = await motionStage({ phone: true })
    await render(<TessThinking steps={[READ]} thinking="I read the games." />)
    await click(row())
    await stage.advance(300)
    const box = revealOf(byTestId('Tess thought summary'))
    expect(box.style.height).equals('auto')
  })

  it('cross-fades the spinner and the title as she finishes, and closes the steps', async () => {
    stage = await motionStage()
    await render(<TessThinking live steps={[READING]} />)
    await rerender(<TessThinking steps={[READ]} seconds={12} />)
    const title = (text: string): HTMLElement =>
      [...document.body.querySelectorAll<HTMLElement>('div')].find(
        node => node.childElementCount === 0 && node.textContent === text
      )!
    await stage.advance(16)
    expect(fadeOf(title('Thinking'))).equals('out')
    expect(fadeOf(title('Thought for 12s'))).equals('in')
    expect(fadeOf(title('auto_awesome'))).equals('in')
    expect(spinners().map(fadeOf)).includes('out')
    await stage.advance(48)
    partWay(body())
    expect(turned()).greaterThan(0).and.lessThan(90)
    await stage.advance(300)
    expect(byTestId('Tess thought body')).equals(null)
    expect(turned()).equals(0)
  })

  it('opens and closes the steps on a tap, the chevron turning both ways', async () => {
    stage = await motionStage()
    await render(<TessThinking steps={[READ]} seconds={12} />)
    expect(turned()).equals(0)
    for (const end of [90, 0]) {
      await click(row())
      await stage.advance(48)
      partWay(body())
      expect(turned()).greaterThan(0).and.lessThan(90)
      await stage.advance(300)
      expect(turned()).equals(end)
    }
    expect(byTestId('Tess thought body')).equals(null)
  })

  it('only fades with Reduce Motion on, the chevron’s two directions both drawn', async () => {
    stage = await motionStage({ reduced: true })
    await render(<TessThinking steps={[READ]} seconds={12} />)
    await click(row())
    await stage.advance(16)
    expect(body().style.height).equals('')
    expect(fadeOf(byTestId('Tess thought body')!)).equals('in')
    expect(allByTestId('Tess chevron').map(fadeOf)).members(['in', 'out'])
    await click(row())
    expect(fadeOf(byTestId('Tess thought body')!)).equals('out')
    expect(row().getAttribute('aria-expanded')).equals('false')
  })
})
