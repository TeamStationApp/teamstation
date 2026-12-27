import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { View } from 'react-native'

import {
  chatChange,
  chatItem,
  chatMessage,
  FakeChatEngine,
  fakeTessChats
} from '../../test/tessChatFake'
import {
  allByTestId,
  type Box,
  byLabel,
  byTestId,
  click,
  drawnAt,
  fadeOf,
  type ManualClock,
  manualClock,
  type MotionStage,
  motionStage,
  partWay,
  render,
  rerender,
  revealsDrawn,
  settle,
  stands,
  unmount
} from '../../test/tessTestKit'
import { ChangeBatch, SLIDING_ROWS } from './ChangeBatch'
import { ChatCardsContext } from './chatCards'
import { HOLD_MS } from './HoldToConfirm'
import type { ChatCards } from './tessChats'
import { TessOverlayHost, TessOverlayProvider } from './TessOverlay'
import type { TessChange } from './tessTypes'

let clock: ManualClock | undefined

const game = (
  id: string,
  date: string,
  status: TessChange['status'] = 'pending'
): TessChange => ({
  id,
  // The model's words disagree with what will run.
  summary: 'Rename the team to Comets',
  method: 'POST',
  path: '/teams/t1/games',
  body: { games: [{ opponent: { name: 'Demo Eagles' }, date }] },
  status,
  details: [
    { label: 'Opponent', value: 'Demo Eagles' },
    { label: 'Date', value: date },
    { label: 'Field', value: 'Demo Field' }
  ]
})
const GAMES = [
  game('g1', 'Sat May 22'),
  game('g2', 'Sat May 29'),
  game('g3', 'Sat Jun 5')
]
const FOLLOW: TessChange = {
  id: 'f1',
  summary: 'Follow Demo Hawks',
  method: 'DELETE',
  path: '/me/follows/team/t1',
  body: null,
  status: 'pending'
}

function texts(id: string): string[] {
  return [...document.body.querySelectorAll(`[data-testid="${id}"]`)].map(
    node => node.textContent ?? ''
  )
}

function toggle(): HTMLElement {
  return [
    ...document.body.querySelectorAll<HTMLElement>('[role="button"]')
  ].find(node => node.textContent?.includes('Request details') === true)!
}

describe('ChangeBatch', function () {
  afterEach(async () => {
    await unmount()
    clock?.restore()
    clock = undefined
  })

  it('shows a reply’s changes as one table of plain words, with no request in sight', async function () {
    await render(
      <ChangeBatch
        changes={GAMES}
        onConfirmAll={() => undefined}
        onNavigate={() => undefined}
      />
    )
    expect(texts('Tess change table')).length(1)
    const headings = byTestId('Tess change')!.previousElementSibling!
    expect(headings.textContent).equals('OpponentDateField')
    expect(texts('Tess change')).deep.equals([
      'Demo EaglesSat May 22Demo Field',
      'Demo EaglesSat May 29Demo Field',
      'Demo EaglesSat Jun 5Demo Field'
    ])
    // Nothing of the request until it is asked for.
    expect(document.body.textContent).not.includes('/teams/t1/games')
    expect(document.body.textContent).not.includes('"opponent"')
    expect(texts('Tess change status')).deep.equals([])
    expect(toggle().getAttribute('aria-expanded')).equals('false')
  })

  it('identifies two player registrations, the requested action and a clear before the organizer holds Confirm', async () => {
    const changes: TessChange[] = [
      ['one', 'Tim R', 'Set registration birth date', '2014-08-16'],
      [
        'two',
        'Ichiro',
        'Clear registration birth date',
        'Clear saved birth date'
      ]
    ].map(([id, name, action, date]) => ({
      id,
      summary: 'Review player registration',
      method: 'PUT',
      path: '/leagues/spring/player-registrations/' + id,
      body: {},
      status: 'pending',
      details: [
        { label: 'Player', value: name },
        { label: 'Action', value: action },
        { label: 'Birth date', value: date }
      ]
    }))
    await render(
      <ChangeBatch
        changes={changes}
        onConfirmAll={() => undefined}
        onNavigate={() => undefined}
      />
    )
    expect(texts('Tess change table')).length(1)
    expect(texts('Tess change table')[0]).match(/^PlayerActionBirth dateTim R/)
    expect(texts('Tess change')).deep.eq([
      'Tim RSet registration birth date2014-08-16',
      'IchiroClear registration birth dateClear saved birth date'
    ])
    expect(texts('Tess change request')).deep.eq([])
    expect(byLabel('Hold to confirm')).not.eq(undefined)
  })

  it('opens the request of each change, method, path and body, and folds it again', async function () {
    await render(
      <ChangeBatch
        changes={[GAMES[0], FOLLOW]}
        onConfirmAll={() => undefined}
        onNavigate={() => undefined}
      />
    )
    // A change without details is a row of its summary, in a table of its own.
    expect(texts('Tess change table')).length(2)
    expect(texts('Tess change').at(-1)).equals('Follow Demo Hawks')
    await click(toggle())
    expect(toggle().getAttribute('aria-expanded')).equals('true')
    expect(texts('Tess change request')).deep.equals([
      'POST /teams/t1/games',
      'DELETE /me/follows/team/t1'
    ])
    // Only the change with a body shows one.
    expect(texts('Tess change body')).deep.equals([
      JSON.stringify(GAMES[0].body, null, 2)
    ])
    await click(toggle())
    expect(texts('Tess change request')).deep.equals([])
  })

  it('confirms every pending change, in order, with one full hold', async function () {
    const confirmed: string[][] = []
    clock = manualClock()
    await render(
      <ChangeBatch
        changes={[
          GAMES[0],
          game('g9', 'Sat Jun 12', 'expired'),
          ...GAMES.slice(1)
        ]}
        onConfirmAll={ids => confirmed.push(ids)}
        onNavigate={() => undefined}
      />
    )
    expect(texts('Tess hold')).length(1)
    await act(async () => {
      byLabel('Hold to confirm').dispatchEvent(
        new window.MouseEvent('mousedown', { bubbles: true })
      )
      await new Promise(resolve => setTimeout(resolve, 80))
    })
    await clock.advance(HOLD_MS - 1)
    expect(confirmed).deep.equals([])
    await clock.advance(1)
    expect(confirmed).deep.equals([['g1', 'g2', 'g3']])
  })

  it('takes no hold while Tess answers, says Confirming… while they run, and shows a Status column once any has ended', async function () {
    await render(
      <ChangeBatch
        changes={GAMES}
        onConfirmAll={() => undefined}
        onNavigate={() => undefined}
        holdDisabled
      />
    )
    expect(byLabel('Hold to confirm').getAttribute('aria-disabled')).equals(
      'true'
    )
    await unmount()
    await render(
      <ChangeBatch
        changes={GAMES.map(change => ({ ...change, status: 'running' }))}
        onConfirmAll={() => undefined}
        onNavigate={() => undefined}
      />
    )
    expect(byLabel('Confirming…').getAttribute('aria-disabled')).equals('true')
    expect(texts('Tess change status')).deep.equals([])
    await unmount()
    await render(
      <ChangeBatch
        changes={[
          game('g1', 'Sat May 22', 'done'),
          game('g2', 'Sat May 29', 'failed'),
          game('g3', 'Sat Jun 5', 'expired'),
          game('g4', 'Sat Jun 12', 'unknown')
        ]}
        onConfirmAll={() => undefined}
        onNavigate={() => undefined}
      />
    )
    expect(
      byTestId('Tess change table')!.firstElementChild!.textContent
    ).equals('OpponentDateFieldStatus')
    expect(texts('Tess change status')).deep.equals([
      'Done',
      'Failed',
      'Expired',
      'Check'
    ])
    expect(document.body.textContent).includes(
      'A change marked Check may or may not have run.'
    )
    expect(byTestId('Tess hold')).equals(null)
    await unmount()
    // One ended and one waiting: the column, and a hold for the other.
    await render(
      <ChangeBatch
        changes={[game('g1', 'Sat May 22', 'done'), GAMES[1]]}
        onConfirmAll={() => undefined}
        onNavigate={() => undefined}
      />
    )
    expect(texts('Tess change status')).deep.equals(['Done', ''])
    expect(byTestId('Tess hold')).not.equals(null)
    expect(document.body.textContent).not.includes('marked Check')
  })

  it('says what the first scoring write of a game whose team is TBD settles, until it is settled', async function () {
    const note = (): string | undefined =>
      byTestId('Tess change open side')?.textContent ?? undefined
    const strike: TessChange = {
      id: 's1',
      summary: 'Strike one on Tony Gwynn',
      method: 'POST',
      path: '/games/gam_1/events',
      body: { mode: 'live' },
      status: 'pending'
    }
    const batch = (...changes: TessChange[]): React.ReactElement => (
      <ChangeBatch
        changes={changes}
        onConfirmAll={() => undefined}
        onNavigate={() => undefined}
      />
    )
    await render(batch(strike))
    expect(note()).equals(undefined)
    await unmount()
    await render(batch(GAMES[0], { ...strike, openSides: 1 }))
    expect(note()).equals(
      'The opponent is TBD. This plays the game against a placeholder team named TBD, and the team cannot be chosen after that.'
    )
    expect(byTestId('Tess hold')).not.equals(null)
    await unmount()
    await render(batch({ ...strike, openSides: 2 }))
    expect(note()).equals(
      'Both teams are TBD. This plays the game against placeholder teams named TBD, and the teams cannot be chosen after that.'
    )
    await unmount()
    await render(batch({ ...strike, status: 'done' }))
    expect(note()).equals(undefined)
  })

  it('offers Expand only beside a pane, and opens the table over it', async function () {
    await render(
      <ChangeBatch
        changes={GAMES}
        onConfirmAll={() => undefined}
        onNavigate={() => undefined}
      />
    )
    expect(
      document.body.querySelector(
        '[aria-label="Expand the changes over the page"]'
      )
    ).equals(null)
    await unmount()
    await render(
      <TessOverlayProvider>
        <View testID="chat">
          <ChangeBatch
            changes={GAMES}
            retryAt={new Map([[GAMES[0].id, Date.now() + 6500]])}
            onConfirmAll={() => undefined}
            onNavigate={() => undefined}
          />
        </View>
        <View testID="pane">
          <TessOverlayHost />
        </View>
      </TessOverlayProvider>
    )
    expect(byTestId('Tess overlay')).equals(null)
    await click(byLabel('Expand the changes over the page'))
    const overlay = byTestId('Tess overlay')!
    const frame = overlay.querySelector('iframe')!
    expect(frame.getAttribute('sandbox')).equals('')
    const page = frame.getAttribute('srcdoc')!
    expect(page).includes('<th>Opponent</th><th>Date</th><th>Field</th>')
    expect(page).includes('<th>Status</th>')
    const retry = texts('Tess change status')[0]
    expect(retry).matches(/Retry in [67]s/)
    expect(page).includes(`<td>${retry}</td>`)
    expect(page).includes('<td>Sat Jun 5</td>')
  })
})

describe('the card of a change to a chat', function () {
  afterEach(async () => {
    await unmount()
    clock?.restore()
    clock = undefined
  })

  const STAFF = 'cnv_staff'
  const LONG = 'Practice at six\n\nBring water\nand a glove'
  const engineWith = (
    ...messages: Array<ReturnType<typeof chatMessage>>
  ): FakeChatEngine =>
    new FakeChatEngine().add(chatItem(STAFF, 'Demo Staff'), messages)

  const card = (
    cards: ChatCards | undefined,
    changes: TessChange[],
    confirmed: string[][] = [],
    gone: string[] = []
  ): React.ReactElement => (
    <ChatCardsContext.Provider value={cards}>
      <ChangeBatch
        changes={changes}
        onConfirmAll={ids => confirmed.push(ids)}
        onNavigate={path => gone.push(path)}
      />
    </ChatCardsContext.Provider>
  )
  const cells = (): string[] => texts('Tess chat cell')
  const spinners = (): number =>
    document.body.querySelectorAll('[aria-label="Loading…"]').length
  const refusesHold = (): boolean =>
    byLabel('Hold to confirm').getAttribute('aria-disabled') === 'true'

  it('shows the message it deletes whole, once it has come, and only then takes a hold', async function () {
    const engine = engineWith(chatMessage('msg_1', LONG))
    let open: () => void = () => undefined
    engine.instead.open = async () => {
      await new Promise<void>(resolve => {
        open = resolve
      })
    }
    const cards = fakeTessChats(engine).chats.cards()
    const change = chatChange({
      conversationId: STAFF,
      action: 'delete',
      messageId: 'msg_1'
    })
    const other = { ...FOLLOW, summary: 'Follow '.repeat(60) }
    const confirmed: string[][] = []
    await render(card(cards, [change, other], confirmed))
    await settle()
    expect(texts('Tess change table')[0]).contains('ChatMessage to delete')
    // The chat's title has come, and its message has not.
    expect(cells()).deep.equals(['Demo Staff', ''])
    expect(spinners()).equals(1)
    expect(refusesHold()).equals(true)
    await act(async () => {
      open()
    })
    await settle()
    expect(cells()).deep.equals(['Demo Staff', LONG])
    expect(refusesHold()).equals(false)
    // Every line of it, where another change's words keep two.
    const clamped = (text: string): boolean => {
      const node = [...document.body.querySelectorAll('div')].find(
        each => each.childElementCount === 0 && each.textContent === text
      )!
      return node.style.webkitLineClamp === '2'
    }
    expect(clamped(LONG)).equals(false)
    expect(clamped('Demo Staff')).equals(true)
    expect(clamped(other.summary)).equals(true)

    await click(toggle())
    expect(texts('Tess change request')[0]).equals(
      `POST /chat/conversations/${STAFF}/messages`
    )
    expect(texts('Tess change body')).deep.equals([
      JSON.stringify({ action: 'delete', messageId: 'msg_1' }, null, 2)
    ])
    // Its words stay as it ends, and its request reads the same.
    const request = texts('Tess change body')
    await rerender(
      card(cards, [
        { ...change, status: 'done' },
        { ...other, status: 'done' }
      ])
    )
    expect(cells()).deep.equals(['Demo Staff', LONG])
    expect(texts('Tess change body')).deep.equals(request)
    expect(engine.openChats()).deep.equals([])
  })

  it('is drawn again for words of its own, and not for a message in any other chat', async function () {
    const engine = new FakeChatEngine()
      .add(chatItem('cnv_1', 'Demo Staff'), [
        chatMessage('msg_1', 'Practice at six')
      ])
      .add(chatItem('cnv_2', 'Demo Fans'))
    const cards = fakeTessChats(engine).chats.cards()
    const changes = [
      chatChange({
        conversationId: 'cnv_1',
        action: 'delete',
        messageId: 'msg_1'
      }),
      chatChange(
        { conversationId: 'cnv_1', action: 'delete', messageId: 'msg_0' },
        { status: 'done' }
      )
    ]
    let drawn = 0
    await render(
      <ChatCardsContext.Provider value={cards}>
        <React.Profiler
          id="card"
          onRender={() => {
            drawn++
          }}
        >
          <ChangeBatch
            changes={changes}
            onConfirmAll={() => undefined}
            onNavigate={() => undefined}
          />
        </React.Profiler>
      </ChatCardsContext.Provider>
    )
    await settle()
    expect(texts('Tess change')[0]).contains('Practice at six')
    drawn = 0
    for (let at = 0; at < 3; at++)
      await act(async () => {
        engine.changed()
      })
    expect(drawn).equals(0)
    engine.add(chatItem('cnv_1', 'Demo Coaches'))
    await act(async () => {
      engine.changed()
    })
    // The card read keeps its title; the ended one takes the new one.
    expect(drawn).greaterThan(0)
    expect(texts('Tess change')[1]).contains('Demo Coaches')
  })

  it('sends a device without keys to Chat devices, and confirms nothing', async function () {
    const engine = engineWith()
    engine.status = 'idle'
    const cards = fakeTessChats(engine, { unlinked: true }).chats.cards()
    const gone: string[] = []
    await render(
      card(
        cards,
        [chatChange({ conversationId: STAFF, action: 'send', text: 'Hello' })],
        [],
        gone
      )
    )
    await settle()
    expect(spinners()).equals(0)
    expect(cells()).deep.equals(['Demo Staff', 'Hello'])
    expect(texts('Tess chat unlinked')).deep.equals([
      'This device cannot read your chats yet, so this cannot be confirmed here.Chat deviceschevron_right'
    ])
    expect(byTestId('Tess chat unshown')).equals(null)
    expect(refusesHold()).equals(true)
    await click(byTestId('Tess way')!)
    expect(gone).deep.equals(['/chat/devices'])
    expect(engine.requests).deep.equals([])
  })

  it('says a message could not be shown, with no way anywhere, and confirms nothing', async function () {
    const engine = engineWith(chatMessage('msg_1', LONG))
    const cards = fakeTessChats(engine).chats.cards()
    const lost = chatChange({
      conversationId: STAFF,
      action: 'react',
      messageId: 'msg_nowhere',
      text: '👍'
    })
    await render(card(cards, [lost]))
    await settle()
    expect(cells()).deep.equals(['Demo Staff', '', '👍'])
    expect(texts('Tess chat unshown')).deep.equals([
      'This message could not be shown, so this cannot be confirmed.'
    ])
    expect(byTestId('Tess way')).equals(null)
    expect(refusesHold()).equals(true)
    await unmount()
    // Nor can an app that reads no chats show one.
    await render(card(undefined, [lost]))
    expect(texts('Tess chat unshown')).length(1)
    expect(refusesHold()).equals(true)
  })

  it('says what was not kept on a card reopened after its change ended, and reads nothing for it', async function () {
    const engine = engineWith(chatMessage('msg_1', LONG))
    engine.status = 'idle'
    const cards = fakeTessChats(engine).chats.cards()
    const ended = chatChange(
      { conversationId: STAFF, action: 'edit', messageId: 'msg_1' },
      { status: 'done' }
    )
    const later: TessChange = {
      ...FOLLOW,
      id: 'n1',
      method: 'PATCH',
      path: '/events/e1',
      status: 'failed',
      notKept: true
    }
    await render(card(cards, [ended, later]))
    await settle()
    expect(cells()).deep.equals(['A chat', 'Not kept', 'Not kept'])
    expect(engine.requests).deep.equals([])
    await click(toggle())
    expect(texts('Tess change body').at(-1)).equals('Not kept')
  })

  it('opens whole over the pane, and says what is still on its way there', async function () {
    const engine = engineWith(chatMessage('msg_1', LONG))
    let open: () => void = () => undefined
    engine.instead.open = async () => {
      await new Promise<void>(resolve => {
        open = resolve
      })
    }
    const cards = fakeTessChats(engine).chats.cards()
    await render(
      <TessOverlayProvider>
        <View>
          {card(cards, [
            chatChange({
              conversationId: STAFF,
              action: 'edit',
              messageId: 'msg_1',
              text: 'At seven\nsharp'
            })
          ])}
        </View>
        <TessOverlayHost />
      </TessOverlayProvider>
    )
    await settle()
    await click(byLabel('Expand the changes over the page'))
    const page = (): string =>
      byTestId('Tess overlay')!.querySelector('iframe')!.getAttribute('srcdoc')!
    expect(page()).contains('<td>Loading…</td><td>At seven<br>sharp</td>')
    await act(async () => {
      open()
    })
    await settle()
    expect(page()).contains(
      '<td>Practice at six<br><br>Bring water<br>and a glove</td>'
    )
  })
})

describe('the card, as it changes', function () {
  let stage: MotionStage | undefined

  afterEach(async () => {
    await unmount()
    clock?.restore()
    clock = undefined
    stage?.restore()
    stage = undefined
  })

  const card = (
    changes: TessChange[],
    extra: Partial<React.ComponentProps<typeof ChangeBatch>> = {}
  ): React.ReactElement => (
    <ChangeBatch
      changes={changes}
      onConfirmAll={() => undefined}
      onNavigate={() => undefined}
      {...extra}
    />
  )
  const [one, two] = GAMES
  const done: TessChange = { ...one, status: 'done' }
  const column = (): HTMLElement | null => byTestId('Tess status column')
  /** Checks that the Status column is part of its width, its words faded. */
  const columnPartWay = (): void => {
    const full = parseFloat(
      getComputedStyle(column()!.firstElementChild!).width
    )
    expect(parseFloat(column()!.style.width)).greaterThan(0).and.lessThan(full)
    expect(drawnAt(column()!).opacity).greaterThan(0).and.lessThan(1)
  }
  /** The outcome drawn with these words. */
  const outcome = (words: string): HTMLElement =>
    [...document.body.querySelectorAll<HTMLElement>('div')].find(
      node => node.childElementCount === 0 && node.textContent === words
    )!

  /** Runs `body` with the time of day under the test's hand. */
  const withTime = async (
    body: (
      pass: (ms: number) => Promise<void>,
      now: () => number
    ) => Promise<void>
  ): Promise<void> => {
    const real = Date.now
    let now = real()
    Date.now = () => now
    clock = manualClock(600, { intervals: true })
    try {
      await body(
        async ms => {
          now += ms
          await clock!.advance(ms)
        },
        () => now
      )
    } finally {
      Date.now = real
    }
  }

  it('widens the Status column as a change ends, in every row together', async function () {
    stage = await motionStage()
    await render(card([one, two]))
    expect(column()).equals(null)
    await rerender(card([done, two]))
    await stage.advance(48)
    columnPartWay()
    const widths = allByTestId('Tess status column').map(
      node => node.style.width
    )
    expect(widths).length(3)
    expect(new Set(widths).size).equals(1)
    await stage.advance(300)
    expect(column()!.style.width).equals(
      getComputedStyle(column()!.firstElementChild!).width
    )
    expect(drawnAt(column()!).opacity).equals(1)
  })

  it('counts a wait down with no fade, and narrows the column away once it ends', async function () {
    stage = await motionStage()
    await withTime(async (pass, now) => {
      await render(
        card([one, two], { retryAt: new Map([[one.id, now() + 2000]]) })
      )
      const words = outcome('Retry in 2s')
      await pass(1000)
      expect(words.textContent).equals('Retry in 1s')
      expect(document.body.contains(words)).equals(true)
      expect(fadeOf(words)).equals(undefined)
      await pass(1000)
      await stage!.advance(48)
      columnPartWay()
      // Its words go as they were.
      expect(texts('Tess change status')[0]).equals('Retry in 1s')
      await stage!.advance(300)
      expect(column()).equals(null)
    })
  })

  it('cross-fades one outcome into another where the column stands', async function () {
    stage = await motionStage()
    await withTime(async (pass, now) => {
      const waits = { retryAt: new Map([[two.id, now() + 1000]]) }
      await render(card([done, two], waits))
      await pass(1000)
      expect(fadeOf(outcome('Retry in 1s'))).equals('out')
      expect(texts('Tess change status')).deep.equals(['Done', ''])
      await rerender(card([done, { ...two, status: 'unknown' }], waits))
      await stage!.advance(16)
      expect(fadeOf(outcome('Check'))).equals('in')
      await rerender(card([done, { ...two, status: 'failed' }], waits))
      await stage!.advance(16)
      expect(fadeOf(outcome('Check'))).equals('out')
      expect(fadeOf(outcome('Failed'))).equals('in')
      expect(drawnAt(column()!).opacity).equals(1)
    })
  })

  it('grows Request details, the note of an unknown change and the footer, and shrinks them away', async function () {
    stage = await motionStage()
    await render(card([one]))
    const requests = (): HTMLElement | null => byTestId('Tess change requests')
    const chevron = (): number =>
      Number(
        /rotate\((.*)deg\)/.exec(byTestId('Tess chevron')!.style.transform)?.[1]
      )
    for (const end of [90, 0]) {
      await click(toggle())
      await stage.advance(48)
      partWay(requests()!)
      expect(chevron()).greaterThan(0).and.lessThan(90)
      await stage.advance(300)
      expect(chevron()).equals(end)
    }
    expect(requests()).equals(null)
    const note = (): HTMLElement | null => byTestId('Tess change unknown')
    const footer = (): HTMLElement | null => byTestId('Tess change footer')
    stands(footer()!)
    await rerender(card([{ ...one, status: 'unknown' }]))
    await stage.advance(48)
    partWay(note()!)
    partWay(footer()!)
    await stage.advance(300)
    stands(note()!)
    expect(footer()).equals(null)
    await rerender(card([one]))
    await stage.advance(48)
    partWay(note()!)
    partWay(footer()!)
    await stage.advance(300)
    expect(note()).equals(null)
    stands(footer()!)
  })

  /** So many games, each with its own day. */
  const games = (count: number): TessChange[] =>
    Array.from({ length: count }, (_, at) => game(`m${at}`, `May ${at + 1}`))

  /** The views fading where they stand, by the way they fade. */
  const fading = (duration: '0.16s' | '0.12s'): HTMLElement[] =>
    [...document.body.querySelectorAll<HTMLElement>('div')].filter(
      node => node.style.animationDuration === duration
    )

  it('slides the columns of a table of twelve, and cross-fades a longer one as one', async function () {
    stage = await motionStage()
    // The heading is a row too.
    for (const count of [SLIDING_ROWS - 1, SLIDING_ROWS]) {
      const [first, ...rest] = games(count)
      await render(card([first, ...rest]))
      await rerender(card([{ ...first, status: 'done' }, ...rest]))
      await stage.advance(48)
      if (count === 12) columnPartWay()
      else {
        // In its new layout from the first frame, over the old one's fade.
        expect(column()!.style.width).equals(
          getComputedStyle(column()!.firstElementChild!).width
        )
        const rows = allByTestId('Tess change').map(fadeOf)
        expect(rows.filter(fade => fade === 'in')).length(count)
        expect(rows.filter(fade => fade === 'out')).length(count)
        expect([fading('0.16s'), fading('0.12s')].map(all => all.length))
          // However many rows it has.
          .deep.equals([1, 1])
      }
      await stage.advance(300)
      expect(allByTestId('Tess status column')).length(count + 1)
      await unmount()
      document.body.replaceChildren()
    }
  })

  it('slides no column of a card whose tables hold more rows between them', async function () {
    stage = await motionStage()
    // Each with labels of its own, so in a table of its own, with a heading.
    const mixed = (count: number): TessChange[] =>
      games(count).map((change, at) => ({
        ...change,
        details: [{ label: `Field ${at % 2}`, value: 'Demo Field' }]
      }))
    for (const count of [6, 7]) {
      const [first, ...rest] = mixed(count)
      await render(card([first, ...rest]))
      expect(allByTestId('Tess change table')).length(count)
      await rerender(card([{ ...first, status: 'done' }, ...rest]))
      await stage.advance(48)
      const columns = allByTestId('Tess status column')
      expect(columns).length(2 * count)
      const full = getComputedStyle(columns[0].firstElementChild!).width
      for (const each of columns)
        if (count === 6)
          expect(parseFloat(each.style.width))
            .greaterThan(0)
            .and.lessThan(parseFloat(full))
        else expect(each.style.width).equals(full)
      expect(fading('0.16s')).length(count === 6 ? 0 : count)
      await stage.advance(300)
      await unmount()
      document.body.replaceChildren()
    }
  })

  it('stands a table whose changes had all ended in plain views, with nothing to move', async function () {
    stage = await motionStage()
    const ended = games(2).map((change, at): TessChange => ({
      ...change,
      status: at === 0 ? 'done' : 'failed'
    }))
    const inTable = async (changes: TessChange[]): Promise<number> => {
      const drawn = await revealsDrawn(async () => {
        await render(card(changes))
      })
      return drawn.filter(view => byTestId('Tess change table')!.contains(view))
        .length
    }
    expect(await inTable(ended)).equals(0)
    expect(texts('Tess change status')).deep.equals(['Done', 'Failed'])
    expect(allByTestId('Tess status column')).length(3)
    const shares = (row: Element): string[] =>
      [
        ...row.querySelectorAll<HTMLElement>('[data-testid="Tess change cell"]')
      ].map(cell => cell.style.flexGrow)
    const [one, two] = allByTestId('Tess change').map(shares)
    expect(one).length(3).and.deep.equals(two)
    // Its request is there to open all the same.
    await click(toggle())
    expect(texts('Tess change request')).length(2)
    await unmount()
    expect(await inTable([...ended, FOLLOW])).equals(0)
    await unmount()
    expect(await inTable(games(2))).greaterThan(0)
  })

  it('draws only the row whose wait counts down, or whose change ends', async function () {
    stage = await motionStage()
    await withTime(async (pass, now) => {
      const [first, second, third] = games(3)
      const retryAt = new Map([[first.id, now() + 5000]])
      const drawnRows = async (run: () => Promise<void>): Promise<number[]> => {
        const drawn = await revealsDrawn(run)
        return allByTestId('Tess change').map(
          row => drawn.filter(view => row.contains(view)).length
        )
      }
      await render(card([first, second, third], { retryAt }))
      const counted = await drawnRows(async () => {
        await pass(1000)
      })
      expect(texts('Tess change status')[0]).equals('Retry in 4s')
      expect(counted[0]).greaterThan(0)
      expect(counted.slice(1)).deep.equals([0, 0])
      const ended = await drawnRows(async () => {
        await rerender(
          card([first, { ...second, status: 'done' }, third], { retryAt })
        )
      })
      expect(ended[1]).greaterThan(0)
      expect([ended[0], ended[2]]).deep.equals([0, 0])
    })
  })

  it('writes the requests out only while they are open', async function () {
    let written = 0
    const change: TessChange = {
      ...GAMES[0],
      body: {
        toJSON: () => {
          written += 1
          return { date: 'Sat May 22' }
        }
      }
    }
    await render(card([change]))
    await rerender(card([change], { holdDisabled: true }))
    expect(written).equals(0)
    await click(toggle())
    expect(written).equals(1)
    expect(texts('Tess change body')).deep.equals([
      '{\n  "date": "Sat May 22"\n}'
    ])
  })

  it('cross-fades each row to its new layout with Reduce Motion on, both ways', async function () {
    stage = await motionStage({ reduced: true })
    await render(card([one]))
    await rerender(card([done]))
    await stage.advance(16)
    expect(allByTestId('Tess change').map(fadeOf)).members(['in', 'out'])
    expect(column()!.style.width).equals(
      getComputedStyle(column()!.firstElementChild!).width
    )
    await rerender(card([one]))
    // The row with the column fades out over the one without.
    const [, , last] = allByTestId('Tess change')
    expect(fadeOf(last)).equals('out')
    expect(allByTestId('Tess change')[0].textContent).not.includes('Done')
    await click(toggle())
    await stage.advance(16)
    expect(byTestId('Tess change requests')!.style.height).equals('')
    expect(fadeOf(byTestId('Tess change request')!)).equals('in')
  })

  it('opens over the pane from Expand, and shrinks back to it', async function () {
    const EXPAND: Box = { x: 700, y: 600, width: 90, height: 48 }
    stage = await motionStage({
      layout: node =>
        node.getAttribute('aria-label') === 'Expand the changes over the page'
          ? EXPAND
          : undefined
    })
    const view = (changes: TessChange[]): React.ReactElement => (
      <TessOverlayProvider>
        {card(changes)}
        <TessOverlayHost />
      </TessOverlayProvider>
    )
    await render(view([one]))
    const frame = (): HTMLElement | null => byTestId('Tess overlay frame')
    const pane = (): number =>
      parseFloat((frame()!.firstElementChild as HTMLElement).style.width)
    const between = (): void => {
      const low = Math.min(EXPAND.width, pane())
      const high = Math.max(EXPAND.width, pane())
      expect(parseFloat(frame()!.style.width))
        .greaterThan(low)
        .and.lessThan(high)
      expect(parseFloat(frame()!.style.left)).greaterThan(0).and.lessThan(700)
      expect(drawnAt(frame()!).opacity).greaterThan(0).and.lessThan(1)
    }
    await click(byLabel('Expand the changes over the page'))
    await stage.advance(48)
    between()
    await stage.advance(300)
    // A change that ends meanwhile is drawn in the open page, which stays.
    const open = frame()
    await rerender(view([done]))
    await stage.advance(300)
    expect(frame()).equals(open)
    expect(open!.querySelector('iframe')!.getAttribute('srcdoc')).includes(
      '<td>Done</td>'
    )
    // Confirm has gone from beside Expand, which stays.
    expect(byTestId('Tess change footer')).not.equals(null)
    await click(byLabel('Close'))
    await stage.advance(48)
    between()
    await stage.advance(300)
    expect(byTestId('Tess overlay')).equals(null)
  })
})

describe('the card of a change to a chat, as its words arrive', function () {
  let stage: MotionStage | undefined

  afterEach(async () => {
    await unmount()
    stage?.restore()
    stage = undefined
  })

  const CHAT = 'cnv_staff'
  const LONG = 'Practice at six\n\nBring water\nand a glove'
  const TITLE = 'Demo Staff of the whole Demo Hawks club'
  const card = (
    cards: ChatCards,
    changes: TessChange[]
  ): React.ReactElement => (
    <ChatCardsContext.Provider value={cards}>
      <ChangeBatch
        changes={changes}
        onConfirmAll={() => undefined}
        onNavigate={() => undefined}
      />
    </ChatCardsContext.Provider>
  )
  /** An engine whose chat opens, or whose start ends, when the test says. */
  const held = (
    step: 'start' | 'open',
    ...messages: Array<ReturnType<typeof chatMessage>>
  ): { engine: FakeChatEngine; go: () => Promise<void> } => {
    const engine = new FakeChatEngine().add(chatItem(CHAT, TITLE), messages)
    let release: () => void = () => undefined
    engine.instead[step] = async () => {
      await new Promise<void>(resolve => {
        release = resolve
      })
    }
    return {
      engine,
      go: async () => {
        await act(async () => {
          release()
        })
        await settle()
      }
    }
  }
  const remove = (messageId = 'msg_1'): TessChange =>
    chatChange({ conversationId: CHAT, action: 'delete', messageId })
  /** Each column's share of the change's row. */
  const shares = (): number[] =>
    [
      ...allByTestId('Tess change')[0].querySelectorAll<HTMLElement>(
        '[data-testid="Tess change cell"]'
      )
    ].map(cell => Number(cell.style.flexGrow))
  const spinner = (): HTMLElement =>
    [
      ...document.body.querySelectorAll<HTMLElement>('[aria-label="Loading…"]')
    ].at(-1)!
  const leaf = (words: string): HTMLElement =>
    [...document.body.querySelectorAll<HTMLElement>('div')].find(
      node => node.childElementCount === 0 && node.textContent === words
    )!

  /** An engine that learns the chat's title when the test says. */
  const untitled = (): {
    engine: FakeChatEngine
    learn: () => Promise<void>
  } => {
    const engine = new FakeChatEngine()
    // Its list is on its way until then.
    let arrive = (): void => undefined
    const list = new Promise<void>(resolve => {
      arrive = resolve
    })
    engine.instead.refresh = async () => {
      await list
    }
    return {
      engine,
      learn: async () => {
        engine.add(chatItem(CHAT, TITLE), [chatMessage('msg_1', LONG)])
        await act(async () => {
          arrive()
        })
        await settle()
      }
    }
  }

  it('eases the columns to their new shares as a title arrives, which fades in for its spinner', async function () {
    stage = await motionStage()
    const { engine, learn } = untitled()
    await render(card(fakeTessChats(engine).chats.cards(), [remove()]))
    await settle()
    const before = shares()
    await learn()
    await stage.advance(16)
    expect(fadeOf(leaf(TITLE))).equals('in')
    expect(fadeOf(spinner())).equals('out')
    await stage.advance(48)
    const during = shares()
    await stage.advance(300)
    const after = shares()
    expect(after[0]).greaterThan(before[0])
    expect(during[0]).greaterThan(before[0]).and.lessThan(after[0])
    // The message's own share is the same all along.
    expect(new Set([before[1], during[1], after[1]]).size).equals(1)
  })

  it('cross-fades the row as a title arrives with Reduce Motion on', async function () {
    stage = await motionStage({ reduced: true })
    const { engine, learn } = untitled()
    await render(card(fakeTessChats(engine).chats.cards(), [remove()]))
    await settle()
    await learn()
    await stage.advance(16)
    expect(allByTestId('Tess change').map(fadeOf)).members(['in', 'out'])
  })

  for (const phone of [false, true])
    it(`eases the row to a late message's height${phone ? ' on a phone' : ''}, and moves no column`, async function () {
      stage = await motionStage({
        phone,
        layout: node => ({
          height: node.textContent?.includes('Bring water') === true ? 100 : 20
        })
      })
      const { engine, go } = held('open', chatMessage('msg_1', LONG))
      await render(card(fakeTessChats(engine).chats.cards(), [remove()]))
      await settle()
      await stage.advance(300)
      const before = shares()
      const cell = (): HTMLElement =>
        allByTestId('Tess chat cell')[1].firstElementChild as HTMLElement
      await go()
      await stage.advance(16)
      expect(cell().textContent).equals(LONG)
      expect(fadeOf(leaf(LONG))).equals('in')
      await stage.advance(48)
      expect(drawnAt(cell()).height).greaterThan(20).and.lessThan(100)
      expect(shares()).deep.equals(before)
      await stage.advance(300)
      const { height } = drawnAt(cell())
      expect(height).equals(phone ? 100 : undefined)
      expect(shares()).deep.equals(before)
    })

  /** Every view on the page now, to tell a new one from it later. */
  const standing = (): Set<Element> =>
    new Set(document.body.querySelectorAll('div'))
  /** The words fade in, in a view that was not there before they came. */
  const fadesInAnew = (words: string, before: Set<Element>): void => {
    const node = leaf(words)
    expect(fadeOf(node), words).equals('in')
    let view: HTMLElement | null = node
    while (view?.style.animationDuration === '') view = view.parentElement
    expect(view, words).not.equals(null)
    expect(before.has(view!), `${words}: a view that stood`).equals(false)
  }

  for (const reduced of [false, true])
    it(`fades in words that a second try brings${reduced ? ' with Reduce Motion on' : ''}`, async function () {
      stage = await motionStage({
        reduced,
        layout: node => ({
          height: node.textContent?.includes('Bring water') === true ? 100 : 20
        })
      })
      const engine = new FakeChatEngine().add(chatItem(CHAT, TITLE), [
        chatMessage('msg_1', LONG)
      ])
      // The second try is held until the card has been seen without the words:
      // on a busy machine it would otherwise come before that is looked at.
      let tries = 0
      let connect!: () => void
      const connected = new Promise<void>(resolve => {
        connect = resolve
      })
      let retry!: () => void
      const retried = new Promise<void>(resolve => {
        retry = resolve
      })
      engine.instead.open = async () => {
        tries += 1
        if (tries === 1) throw new Error('No connection')
        retry()
        await connected
      }
      const { chats } = fakeTessChats(engine, { cardRetryMs: 40 })
      await render(card(chats.cards(), [remove()]))
      await settle()
      await stage.advance(300)
      expect(byTestId('Tess chat unshown')).not.equals(null)
      expect(leaf(LONG)).equals(undefined)
      const before = standing()
      await act(async () => {
        await retried
        connect()
      })
      await settle()
      await stage.advance(16)
      expect(tries).equals(2)
      fadesInAnew(LONG, before)
      if (reduced) return
      await stage.advance(48)
      const cell = allByTestId('Tess chat cell')[1]
      expect(drawnAt(cell.firstElementChild as HTMLElement).height)
        .greaterThan(20)
        .and.lessThan(100)
    })

  for (const reduced of [false, true])
    it(`fades in a title that comes once chat opens on a second try${reduced ? ' with Reduce Motion on' : ''}`, async function () {
      stage = await motionStage({ reduced })
      const engine = new FakeChatEngine().add(chatItem(CHAT, TITLE), [
        chatMessage('msg_1', LONG)
      ])
      engine.status = 'idle'
      engine.listed = false
      // Held for the same reason as above.
      let tries = 0
      let connect!: () => void
      const connected = new Promise<void>(resolve => {
        connect = resolve
      })
      let retry!: () => void
      const retried = new Promise<void>(resolve => {
        retry = resolve
      })
      engine.instead.start = async () => {
        tries += 1
        if (tries === 1) throw new Error('No connection')
        retry()
        await connected
      }
      const { chats } = fakeTessChats(engine, { cardRetryMs: 40 })
      await render(card(chats.cards(), [remove()]))
      await settle()
      await stage.advance(300)
      expect(leaf(TITLE)).equals(undefined)
      const before = shares()
      const stood = standing()
      await act(async () => {
        await retried
        connect()
      })
      await settle()
      await stage.advance(16)
      fadesInAnew(TITLE, stood)
      fadesInAnew(LONG, stood)
      if (reduced) return
      await stage.advance(48)
      const during = shares()
      await stage.advance(300)
      expect(during[0]).greaterThan(before[0]).and.lessThan(shares()[0])
    })

  it('moves no column for a message that cannot be shown, whose sentence grows in and goes with the change', async function () {
    stage = await motionStage()
    const { engine, go } = held('open', chatMessage('msg_1', LONG))
    const cards = fakeTessChats(engine).chats.cards()
    const change = remove('msg_nowhere')
    await render(card(cards, [change]))
    await settle()
    await stage.advance(300)
    const before = shares()
    await go()
    await stage.advance(48)
    const sentence = (): HTMLElement | null => byTestId('Tess chat unshown')
    partWay(sentence()!)
    expect(shares()).deep.equals(before)
    await stage.advance(300)
    stands(sentence()!)
    await rerender(card(cards, [{ ...change, status: 'expired' }]))
    await stage.advance(48)
    partWay(sentence()!)
    await stage.advance(300)
    expect(sentence()).equals(null)
  })

  it('grows the sentence and its way in on a device without keys, and shrinks them away', async function () {
    stage = await motionStage()
    const engine = new FakeChatEngine().add(chatItem(CHAT, TITLE))
    engine.status = 'idle'
    const cards = fakeTessChats(engine, { unlinked: true }).chats.cards()
    const change = remove()
    await render(card(cards, [change]))
    await settle()
    await stage.advance(48)
    const sentence = (): HTMLElement | null => byTestId('Tess chat unlinked')
    partWay(sentence()!)
    expect(sentence()!.contains(byTestId('Tess way'))).equals(true)
    await stage.advance(300)
    stands(sentence()!)
    await rerender(card(cards, [{ ...change, status: 'expired' }]))
    await stage.advance(48)
    partWay(sentence()!)
    await stage.advance(300)
    expect(sentence()).equals(null)
  })
})
