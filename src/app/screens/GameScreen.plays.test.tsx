import { expect } from 'chai'
import { afterEach, before, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import {
  asBattingRow,
  asGameDetail,
  type BattingRow,
  type GameDetail,
  TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import type { GameSocket, GameSocketEvent } from '../../common/gameSocket'
import type { StoredGame } from '../../common/scoring/session'
import { userIdOfGumbo } from '../../common/userId'
import { editsBetween, liveGames } from '../../test/playsLive'
import { finalGame, inProgressGame } from '../../test/replayGameFixture'
import { NoticesProvider, ScreenNotices } from '../../test/screenNotices'
import { SHUT_MS } from '../plays/PlaysTab'
import { REREAD_FIRST_MS } from '../plays/usePlays'
import { ThemeProvider } from '../theme/ThemeContext'
import { GameScreen } from './GameScreen'

const notices = new ScreenNotices()

let root: Root | undefined
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  document.body.replaceChildren()
})

function fixture(fields: Partial<GameDetail> = {}): {
  client: TeamStationClient
  game: GameDetail
  reads: string[]
} {
  const game = {
    ...asGameDetail({
      id: 'g1',
      nonMemberView: false,
      homeTeamId: 'home',
      awayTeamId: 'away',
      homeTeamName: 'Valley Pines',
      awayTeamName: 'Harbor Hawks',
      divisionId: null,
      startAt: '2027-04-10T18:00:00Z',
      endAt: '2027-04-10T20:00:00Z',
      venue: null,
      status: 'final',
      homeScore: 2,
      awayScore: 3,
      ingestStatus: 'none',
      ingestMessage: null,
      videos: [],
      canScore: false,
      assignedRoles: { away: [], home: [] },
      hasScoringEvents: true
    }),
    ...fields
  }
  const reads: string[] = []
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  client.game = async () => ({ ...game })
  client.teams = async () => []
  client.roster = async () => []
  client.boxScore = async () => ({
    batting: [],
    pitching: [],
    stats: undefined
  })
  client.gameEvents = async gameId => {
    reads.push(gameId)
    return stored
  }
  return { client, game, reads }
}

let stored: StoredGame

type ScreenProps = Omit<React.ComponentProps<typeof GameScreen>, 'signedIn'> & {
  signedIn?: boolean | null
}

async function render(props: ScreenProps): Promise<void> {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await rerender(props)
}

/** The same screen given new props, as a navigation that reuses it would. */
async function rerender(props: ScreenProps): Promise<void> {
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <NoticesProvider notices={notices}>
          <GestureHandlerRootView>
            <GameScreen signedIn {...props} />
          </GestureHandlerRootView>
        </NoticesProvider>
      </ThemeProvider>
    )
  })
  await settle()
}

async function settle(milliseconds = 50): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, milliseconds))
  })
}

const selected = (): string | null =>
  document.querySelector('[role="tab"][aria-selected="true"]')?.textContent ??
  null

/** The pills that stand, not one still closing its place. */
const pills = (): string[] =>
  [...document.querySelectorAll('[role="tab"]')]
    .filter(tab => tab.closest('[aria-hidden="true"]') == null)
    .map(tab => tab.textContent ?? '')

async function choose(label: string): Promise<void> {
  await act(async () => {
    document
      .querySelector<HTMLElement>(`[role="tab"][aria-label="${label}"]`)!
      .click()
  })
  await settle()
}

const shown = (testId: string): boolean =>
  document.querySelector(`[data-testid="${testId}"]`) != null

const MEMBERS_ONLY =
  "You need to be a member of one of these teams to see this game's Plays."

describe('the Plays tab', function () {
  this.timeout(20000)
  before(async () => {
    stored = await finalGame()
  })

  it('shows the stream from its pill, read once', async () => {
    const { client, reads } = fixture()
    const tabs: string[] = []
    await render({
      client,
      gameId: 'g1',
      onTab: tab => {
        tabs.push(tab)
      }
    })
    expect(pills()).deep.equals(['Box score', 'Videos', 'Plays', 'Info'])
    expect(selected()).equals('Box score')
    expect(reads).deep.equals([])
    await choose('Plays')
    expect(selected()).equals('Plays')
    expect(shown('plays-stream')).equals(true)
    expect(document.body.textContent).includes('Top 1st')
    expect(reads).deep.equals(['g1'])
    expect(tabs).deep.equals(['plays'])
    await choose('Info')
    await choose('Plays')
    expect(shown('plays-stream')).equals(true)
  })

  it('opens on Plays from the address', async () => {
    const { client, reads } = fixture()
    const tabs: string[] = []
    await render({
      client,
      gameId: 'g1',
      initialTab: 'plays',
      onTab: tab => {
        tabs.push(tab)
      }
    })
    expect(selected()).equals('Plays')
    expect(shown('plays-stream')).equals(true)
    expect(reads).deep.equals(['g1'])
    expect(tabs).deep.equals([])
  })

  it('shows the at-bat in progress of a game being scored', async () => {
    const live = await inProgressGame()
    const before = stored
    stored = live
    try {
      const { client } = fixture({ status: 'inProgress', homeScore: 0 })
      await render({ client, gameId: 'g1', initialTab: 'plays' })
      expect(
        document.querySelector(
          `[data-testid="plays-line-${live.currentPlay!.about.atBatIndex}"]`
        )
      ).not.equals(null)
      expect(document.body.textContent).includes('batting, ')
    } finally {
      stored = before
    }
  })

  it('asks a non-member to become a member, never reads the plays, and ignores the socket on Plays', async () => {
    const { client, reads } = fixture({ nonMemberView: true })
    let listener: ((event: GameSocketEvent) => void) | undefined
    await render({
      client,
      gameId: 'g1',
      socket: {
        subscribe: (_id, receive) => {
          listener = receive
          return () => undefined
        }
      }
    })
    expect(pills()).includes('Plays')
    await choose('Plays')
    expect(document.body.textContent).includes(MEMBERS_ONLY)
    expect(shown('plays-members-only')).equals(true)
    const before = document.querySelector(
      '[data-testid="eventTabContent"]'
    )!.textContent
    await act(async () => {
      listener?.({
        type: 'change',
        gameId: 'g1',
        kind: 'playEdits',
        at: new Date().toISOString(),
        data: {
          generation: 0,
          fromDigest: 'd0',
          digest: 'd1',
          namesDigest: 'n0',
          edits: [],
          currentPlay: stored.plays[0]
        }
      })
    })
    await settle()
    expect(shown('plays-stream')).equals(false)
    expect(
      document.querySelector('[data-testid="eventTabContent"]')!.textContent
    ).equals(before)
    expect(reads).deep.equals([])
  })

  it('asks a guest to sign in first, and never reads the plays', async () => {
    const { client, reads } = fixture({ nonMemberView: true })
    let signIns = 0
    await render({
      client,
      gameId: 'g1',
      signedIn: false,
      initialTab: 'plays',
      onSignIn: () => {
        signIns++
      }
    })
    expect(selected()).equals('Plays')
    expect(document.body.textContent).includes(MEMBERS_ONLY)
    expect(document.body.textContent).includes(
      'Log in or create an account first to request membership.'
    )
    await act(async () => {
      ;[...document.querySelectorAll<HTMLElement>('[role="button"]')]
        .find(button => button.textContent === 'Log in / Sign up')!
        .click()
    })
    expect(signIns).equals(1)
    expect(reads).deep.equals([])
  })

  for (const [name, fields, fallback, label] of [
    [
      'a game nobody has pitched in',
      { status: 'scheduled', hasScoringEvents: false, homeScore: null },
      'info',
      'Info'
    ],
    [
      'a final game with no pitch standing',
      { status: 'final', hasScoringEvents: false },
      'boxScore',
      'Box score'
    ]
  ] as const)
    it(`falls back to the default tab for ?tab=plays on ${name}`, async () => {
      const { client, reads } = fixture({
        ...fields,
        startAt: '2099-04-10T18:00:00Z',
        endAt: '2099-04-10T20:00:00Z'
      })
      const tabs: string[] = []
      await render({
        client,
        gameId: 'g1',
        initialTab: 'plays',
        onTab: tab => {
          tabs.push(tab)
        }
      })
      expect(pills()).not.includes('Plays')
      expect(selected()).equals(label)
      expect(shown('plays-stream')).equals(false)
      expect(shown('plays-loading')).equals(false)
      expect(tabs).deep.equals([fallback])
      expect(reads).deep.equals([])
    })

  it('still moves to the default tab once the game goes live, after the address takes the fallback', async () => {
    const { client, game } = fixture({
      status: 'scheduled',
      hasScoringEvents: false,
      homeScore: null,
      startAt: '2099-04-10T18:00:00Z',
      endAt: '2099-04-10T20:00:00Z'
    })
    const { socket, send } = fakeSocket()
    const tabs: string[] = []
    const props = (initialTab: string): ScreenProps => ({
      client,
      gameId: 'g1',
      initialTab: initialTab as ScreenProps['initialTab'],
      socket,
      onTab: tab => {
        tabs.push(tab)
      }
    })
    await render(props('plays'))
    expect(selected()).equals('Info')
    expect(tabs).deep.equals(['info'])
    // The app writes the fallback into the address, which comes back here.
    await rerender(props('info'))
    expect(selected()).equals('Info')
    // The first pitch: the game's default section is Box score now.
    client.game = async () => ({
      ...game,
      status: 'inProgress',
      homeScore: 0,
      awayScore: 0,
      hasScoringEvents: true
    })
    const games = await liveGames()
    await send(playEdits(editsBetween(games.start, games.pitched)))
    await pillsShow(() => pills().includes('Plays'))
    expect(pills()).includes('Plays')
    expect(selected()).equals('Box score')
  })
})

/** Waits until the pills have changed. */
async function pillsShow(changed: () => boolean): Promise<void> {
  for (let tries = 0; tries < 150 && !changed(); tries++) await settle()
}

/** A game socket the test speaks for: what it sends, every listener hears. */
function fakeSocket(): {
  socket: Pick<GameSocket, 'subscribe'>
  send: (event: GameSocketEvent) => Promise<void>
} {
  const listeners = new Set<(event: GameSocketEvent) => void>()
  return {
    socket: {
      subscribe: (_gameId, listener) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      }
    },
    send: async event => {
      await act(async () => {
        for (const listener of [...listeners]) listener(event)
      })
      await settle()
    }
  }
}

function playEdits(data: ReturnType<typeof editsBetween>): GameSocketEvent {
  return {
    type: 'change',
    gameId: 'g1',
    kind: 'playEdits',
    at: new Date().toISOString(),
    data
  }
}

describe('the Plays tab of a game being scored', function () {
  this.timeout(30000)
  let games: Awaited<ReturnType<typeof liveGames>>
  before(async () => {
    games = await liveGames()
  })

  // jsdom lays nothing out. Here the stream stands TOP down the page, each
  // line LINE high and each pitch row under an open line PITCH more, and the
  // page that scrolls is VIEWPORT high and as long as what it holds.
  const TOP = 500
  const LINE = 100
  const PITCH = 80
  const VIEWPORT = 800
  /** How far down the page the pills are, and so pin: at its top if 0. */
  let pillsAt = 0
  let scrollTop = 0
  const original = {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- restored onto the prototype it came from
    rect: HTMLElement.prototype.getBoundingClientRect,
    scrollTop: Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop'),
    clientHeight: Object.getOwnPropertyDescriptor(
      Element.prototype,
      'clientHeight'
    ),
    scrollHeight: Object.getOwnPropertyDescriptor(
      Element.prototype,
      'scrollHeight'
    )
  }
  const scrolls = (node: Element): boolean =>
    ['auto', 'scroll'].includes(getComputedStyle(node).overflowY)
  /** The band of pills, in the column with the stream. */
  const isPillBand = (node: Element): boolean =>
    node.parentElement?.querySelector(
      ':scope > * [data-testid="eventTabContent"]'
    ) != null &&
    node.querySelector('[role="tablist"]') != null &&
    node.querySelector('[data-testid="eventTabContent"]') == null
  const streamHeight = (): number =>
    document.querySelectorAll('[data-testid^="plays-line-"]').length * LINE +
    document.querySelectorAll('[data-testid="plays-pitch"]').length * PITCH
  const spacerHeight = (): number => {
    const height =
      document.querySelector<HTMLElement>('[data-testid="pinnedSpacer"]')?.style
        .height ?? ''
    return height === '' ? 0 : Number.parseFloat(height)
  }
  /**
   * The screen's bottom margin under the stream, as the page opened at its
   * end shows it: the page can always scroll that much further.
   */
  let tail = 0
  /** The farthest the page can scroll with no room kept under the stream. */
  const contentEnd = (): number => TOP + streamHeight() + tail - VIEWPORT
  const page = (): HTMLElement =>
    [...document.querySelectorAll<HTMLElement>('div')].find(
      node =>
        scrolls(node) &&
        node.querySelector('[data-testid="eventTabContent"]') != null
    )!
  const smooth: number[] = []
  /**
   * What watches the stream's size: jsdom resizes nothing, so `layOut`
   * reports the stream's new height to these, as the browser would.
   */
  const resizeWatchers = new Map<ResizeObserver, Set<Element>>()
  const BaseObserver = globalThis.ResizeObserver
  class WatchedObserver extends BaseObserver {
    constructor(callback: ResizeObserverCallback) {
      super(callback)
      const watch = (): void => {
        callback([], this)
      }
      resizeWatchers.set(this, new Set())
      watched.set(this, watch)
    }

    observe(node: Element, options?: ResizeObserverOptions): void {
      super.observe(node, options)
      resizeWatchers.get(this)?.add(node)
    }

    unobserve(node: Element): void {
      super.unobserve(node)
      resizeWatchers.get(this)?.delete(node)
    }

    disconnect(): void {
      super.disconnect()
      resizeWatchers.get(this)?.clear()
    }
  }
  const watched = new Map<ResizeObserver, () => void>()

  beforeEach(function () {
    scrollTop = 0
    pillsAt = 0
    tail = 0
    smooth.length = 0
    resizeWatchers.clear()
    watched.clear()
    globalThis.ResizeObserver = WatchedObserver
    window.ResizeObserver = WatchedObserver
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.dataset.testid === 'eventTabContent') {
        const top = TOP - scrollTop
        const height = streamHeight()
        return { top, bottom: top + height, height } as unknown as DOMRect
      }
      if (scrolls(this))
        return {
          top: 0,
          bottom: VIEWPORT,
          height: VIEWPORT
        } as unknown as DOMRect
      if (pillsAt > 0 && isPillBand(this))
        return { top: pillsAt } as unknown as DOMRect
      return original.rect.call(this)
    }
    Object.defineProperty(Element.prototype, 'scrollTop', {
      configurable: true,
      get(this: Element) {
        return scrolls(this) ? scrollTop : 0
      },
      set(this: Element, y: number) {
        if (scrolls(this)) scrollTop = y
      }
    })
    Object.defineProperty(Element.prototype, 'clientHeight', {
      configurable: true,
      get(this: Element) {
        return scrolls(this) ? VIEWPORT : 0
      }
    })
    Object.defineProperty(Element.prototype, 'scrollHeight', {
      configurable: true,
      get(this: Element) {
        return scrolls(this)
          ? Math.max(VIEWPORT, TOP + streamHeight() + spacerHeight() + tail)
          : 0
      }
    })
    // A smooth scroll lands where it was sent, as the browser's would.
    HTMLElement.prototype.scroll = function (
      this: HTMLElement,
      options?: ScrollToOptions | number
    ) {
      const top = typeof options === 'number' ? options : (options?.top ?? 0)
      smooth.push(top)
      scrollTop = top
      this.dispatchEvent(new window.Event('scroll'))
    }
  })

  afterEach(function () {
    globalThis.ResizeObserver = BaseObserver
    window.ResizeObserver = BaseObserver
    HTMLElement.prototype.getBoundingClientRect = original.rect
    for (const key of ['scrollTop', 'clientHeight', 'scrollHeight'] as const) {
      const descriptor = original[key]
      if (descriptor != null)
        Object.defineProperty(Element.prototype, key, descriptor)
    }
    delete (HTMLElement.prototype as Partial<HTMLElement>).scroll
  })

  /** The stream lays out again, as the browser reports it. */
  async function layOut(): Promise<void> {
    const stream = document.querySelector<
      HTMLElement & { __reactLayoutHandler?: (event: unknown) => void }
    >('[data-testid="plays-stream"]')
    expect(stream, 'the stream').not.equals(null)
    await act(async () => {
      stream!.__reactLayoutHandler?.({
        nativeEvent: {
          layout: { x: 0, y: 0, width: 393, height: streamHeight() }
        },
        timeStamp: Date.now()
      })
      const content = document.querySelector('[data-testid="eventTabContent"]')
      for (const [observer, nodes] of resizeWatchers) {
        if (content != null && nodes.has(content)) watched.get(observer)?.()
      }
    })
    await settle()
  }

  async function scrollTo(y: number): Promise<void> {
    scrollTop = y
    await act(async () => {
      page().dispatchEvent(new window.Event('scroll'))
    })
    // The button fades over 200 ms.
    await settle(280)
  }

  const button = (): HTMLElement | null =>
    document.querySelector<HTMLElement>('[data-testid="plays-latest"]')

  async function openLive(socket: Pick<GameSocket, 'subscribe'>): Promise<{
    tabs: string[]
    client: TeamStationClient
    game: GameDetail
  }> {
    stored = games.start
    const { client, game } = fixture({ status: 'inProgress', homeScore: 0 })
    const tabs: string[] = []
    await render({
      client,
      gameId: 'g1',
      initialTab: 'plays',
      socket,
      onTab: tab => {
        tabs.push(tab)
      }
    })
    await layOut()
    tail = scrollTop - contentEnd()
    expect(tail).within(0, 200)
    return { tabs, client, game }
  }

  it('opens at the end, following each new play down, until the viewer scrolls up', async () => {
    const { socket, send } = fakeSocket()
    await openLive(socket)
    expect(scrollTop).equals(contentEnd())
    expect(button()).equals(null)
    // A pitch grows the open line: the page goes with it.
    await send(playEdits(editsBetween(games.start, games.pitched)))
    await layOut()
    expect(scrollTop).equals(contentEnd())
    expect(button()).equals(null)
    // Scrolled up, it stays where the viewer put it, and the button shows.
    const up = contentEnd() - 2 * VIEWPORT
    await scrollTo(up)
    expect(button()).not.equals(null)
    expect(button()!.getAttribute('aria-label')).equals('Latest play')
    await send(playEdits(editsBetween(games.pitched, games.stored)))
    await layOut()
    expect(scrollTop).equals(up)
    expect(button()).not.equals(null)
  })

  it('goes back to the end from the button, and following again hides it', async () => {
    const { socket, send } = fakeSocket()
    await openLive(socket)
    await scrollTo(contentEnd() - VIEWPORT)
    expect(button()).not.equals(null)
    await act(async () => {
      button()!.click()
    })
    await settle(280)
    expect(smooth.at(-1)).equals(contentEnd())
    expect(scrollTop).equals(contentEnd())
    expect(button()).equals(null)
    await send(playEdits(editsBetween(games.start, games.pitched)))
    await layOut()
    expect(scrollTop).equals(contentEnd())
  })

  it('follows again when the viewer scrolls back to the end by hand', async () => {
    const { socket } = fakeSocket()
    await openLive(socket)
    const end = contentEnd()
    await scrollTo(end - 300)
    expect(button()).not.equals(null)
    await scrollTo(end)
    expect(button()).equals(null)
  })

  it('stays put, and stops following, when the viewer opens a line at the end', async () => {
    const { socket, send } = fakeSocket()
    await openLive(socket)
    const end = contentEnd()
    expect(scrollTop).equals(end)
    const stored = [
      ...document.querySelectorAll<HTMLElement>('[aria-expanded="false"]')
    ].at(-1)
    expect(stored, 'a stored line that opens').not.equals(undefined)
    await act(async () => {
      stored!.click()
    })
    // A scroll reported from where the page stands, before the line's growth
    // is measured (the page is still at the old end): not the viewer
    // scrolling, so it does not start following again.
    await act(async () => {
      page().dispatchEvent(new window.Event('scroll'))
    })
    await layOut()
    expect(stored!.getAttribute('aria-expanded')).equals('true')
    // The page grew under the line opened, and did not go after it.
    expect(contentEnd()).greaterThan(end)
    expect(scrollTop).equals(end)
    await settle(280)
    expect(button()).not.equals(null)
    // Nor after the next play, until the viewer asks.
    await send(playEdits(editsBetween(games.start, games.pitched)))
    await layOut()
    expect(scrollTop).equals(end)
  })

  it('opens another game shown on the same screen at its end, following', async () => {
    const { socket } = fakeSocket()
    const { client } = await openLive(socket)
    await scrollTo(contentEnd() - VIEWPORT)
    expect(button()).not.equals(null)
    await rerender({ client, gameId: 'g2', initialTab: 'plays', socket })
    await layOut()
    expect(scrollTop).equals(contentEnd())
    await settle(280)
    expect(button()).equals(null)
  })

  it('leaves no room under the stream when the at-bat in progress is stored and shuts', async () => {
    const { socket, send } = fakeSocket()
    await openLive(socket)
    await send(playEdits(editsBetween(games.start, games.pitched)))
    await layOut()
    const before = streamHeight()
    await send(playEdits(editsBetween(games.pitched, games.stored)))
    await settle(SHUT_MS + 150)
    await layOut()
    // Two pitch rows went with the line that shut; the next batter's came.
    expect(streamHeight()).lessThan(before)
    expect(scrollTop).equals(contentEnd())
    expect(spacerHeight()).equals(0)
    expect(button()).equals(null)
  })

  it('opens a final game at the top of its plays, with no button', async () => {
    stored = await finalGame()
    const { client } = fixture()
    await render({ client, gameId: 'g1', initialTab: 'plays' })
    await layOut()
    expect(scrollTop).lessThan(contentEnd())
    await scrollTo(contentEnd() - VIEWPORT)
    await scrollTo(10)
    expect(button()).equals(null)
  })

  it('does not scroll a page on Plays as its game is reopened, nor follow it until the viewer asks', async () => {
    stored = await finalGame()
    const { client, game } = fixture()
    const { socket, send } = fakeSocket()
    await render({ client, gameId: 'g1', initialTab: 'plays', socket })
    await layOut()
    const reading = Math.round(contentEnd() / 2)
    await scrollTo(reading)
    expect(button()).equals(null)
    client.game = async () => ({ ...game, status: 'inProgress' })
    await send({
      type: 'change',
      gameId: 'g1',
      kind: 'game',
      at: new Date().toISOString()
    } as unknown as GameSocketEvent)
    await layOut()
    await settle(280)
    expect(scrollTop).equals(reading)
    expect(smooth).deep.equals([])
    // The way to the newest play is offered instead, and starts it.
    expect(button()).not.equals(null)
    await act(async () => {
      button()!.click()
    })
    await settle(280)
    // The end, the screen's margin under the stream included.
    expect(scrollTop - contentEnd()).within(0, 200)
    expect(button()).equals(null)
  })

  /** The screen closed, and the next one opened at its top. */
  async function leave(): Promise<void> {
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
    pillsAt = 0
    scrollTop = 0
  }

  // A game reopened from what another service has keeps none of its plays, and
  // the phone hears of the plays and of the status in either order.
  for (const first of ['plays', 'status'] as const) {
    /**
     * A final game's Plays, scrolled to `at`, as the game is reopened, with
     * its plays gone or kept; what it hears first is `first`.
     */
    const reopen = async (
      at: () => number,
      gone: boolean
    ): Promise<{ play: () => Promise<void> }> => {
      // The screen's margin under the stream (`tail`), from a page at its end.
      tail = 0
      await openLive(fakeSocket().socket)
      await leave()
      pillsAt = 300
      stored = await finalGame()
      const { client, game } = fixture()
      const { socket, send } = fakeSocket()
      await render({ client, gameId: 'g1', initialTab: 'plays', socket })
      await layOut()
      await scrollTo(at())
      const steps = {
        plays: async (): Promise<void> => {
          if (gone)
            stored = {
              ...stored,
              plays: [],
              currentPlay: null,
              playsDigest: 'none'
            }
          await send({ type: 'resync', gameId: 'g1' })
        },
        status: async (): Promise<void> => {
          client.game = async () => ({ ...game, status: 'inProgress' })
          await send({
            type: 'change',
            gameId: 'g1',
            kind: 'game',
            at: new Date().toISOString()
          } as unknown as GameSocketEvent)
        }
      }
      for (const step of first === 'plays'
        ? [steps.plays, steps.status]
        : [steps.status, steps.plays]) {
        await step()
        // The status alone lays out nothing again, to say where the page is.
        if (step === steps.plays) await layOut()
        await settle(280)
      }
      expect(shown('plays-none')).equals(gone)
      return {
        play: async () => {
          stored = games.start
          await send({ type: 'resync', gameId: 'g1' })
          await layOut()
          await settle(280)
          expect(shown('plays-none')).equals(false)
        }
      }
    }

    it(`follows a game reopened with no play left from the page's end, its ${first} heard of first`, async () => {
      for (const at of [contentEnd, () => 300]) {
        const { play } = await reopen(at, true)
        // As far up as the pills pin: where a page with no play ends.
        expect(scrollTop).equals(300)
        expect(button()).equals(null)
        await play()
        expect(contentEnd()).greaterThan(300)
        expect(scrollTop).equals(contentEnd())
        expect(button()).equals(null)
        await leave()
      }
    })

    it(`leaves the page of a game reopened with no play left where it is above its end, its ${first} heard of first`, async () => {
      const { play } = await reopen(() => 100, true)
      expect(scrollTop).equals(100)
      await play()
      expect(scrollTop).equals(100)
      expect(button()).not.equals(null)
    })

    it(`leaves the page of a game reopened with its plays where it is, its ${first} heard of first`, async () => {
      let reading = 0
      const { play } = await reopen(() => {
        reading = Math.round(contentEnd() / 2)
        return reading
      }, false)
      expect(reading).greaterThan(300)
      expect(scrollTop).equals(reading)
      expect(button()).not.equals(null)
      await play()
      expect(scrollTop).equals(reading)
      expect(button()).not.equals(null)
    })
  }

  it('does not send a page on Plays to its end when the hero changes height in the commit that reopens its game', async () => {
    const height = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'offsetHeight'
    )!
    // The hero is a row taller while the game is under way.
    let taller = 0
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get: () => {
        const under = /in progress/i.test(document.body.textContent ?? '')
        if (under) taller++
        return under ? 264 : 200
      }
    })
    try {
      stored = await finalGame()
      const { client, game } = fixture()
      const { socket, send } = fakeSocket()
      await render({ client, gameId: 'g1', initialTab: 'plays', socket })
      await layOut()
      const reading = Math.round(contentEnd() / 2)
      await scrollTo(reading)
      expect(taller).equals(0)
      client.game = async () => ({ ...game, status: 'inProgress' })
      await send({
        type: 'change',
        gameId: 'g1',
        kind: 'game',
        at: new Date().toISOString()
      } as unknown as GameSocketEvent)
      await settle(280)
      expect(taller).above(0)
      expect(scrollTop).equals(reading)
      expect(button()).not.equals(null)
    } finally {
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', height)
    }
  })

  it('offers no way to the newest play while there is none, and does once one comes', async () => {
    const { socket, send } = fakeSocket()
    stored = {
      ...games.start,
      plays: [],
      currentPlay: null,
      playsDigest: 'none'
    }
    const { client } = fixture({ status: 'inProgress', homeScore: 0 })
    await render({ client, gameId: 'g1', initialTab: 'plays', socket })
    await layOut()
    expect(shown('plays-none')).equals(true)
    await scrollTo(0)
    expect(button()).equals(null)
    stored = games.start
    await send({ type: 'resync', gameId: 'g1' })
    await layOut()
    await scrollTo(0)
    expect(shown('plays-none')).equals(false)
    expect(button()).not.equals(null)
  })

  it('moves a viewer on Plays to the default tab when an undo takes the last pitch away, and back to the pill on the next', async () => {
    const { socket, send } = fakeSocket()
    const { tabs, client, game } = await openLive(socket)
    expect(selected()).equals('Plays')
    client.game = async () => ({ ...game, hasScoringEvents: false })
    await send(playEdits(editsBetween(games.start, games.pitched)))
    await pillsShow(() => !pills().includes('Plays'))
    expect(pills()).not.includes('Plays')
    expect(selected()).equals('Info')
    // Its section slides out first.
    for (let look = 0; look < 40 && shown('plays-stream'); look++)
      await settle(25)
    expect(shown('plays-stream')).equals(false)
    expect(button()).equals(null)
    expect(tabs).deep.equals(['info'])
    client.game = async () => ({ ...game, hasScoringEvents: true })
    await send(playEdits(editsBetween(games.pitched, games.stored)))
    // Back with the pill; the viewer stays on the game's default section.
    await pillsShow(() => pills().includes('Plays'))
    expect(pills()).includes('Plays')
    expect(selected()).not.equals('Plays')
  })
})

describe('the Box score section of a game that changes', function () {
  const batter = (name: string, h: number): BattingRow =>
    asBattingRow({
      userId: userIdOfGumbo(1),
      gumboId: 1,
      shortName: name,
      teamId: 'away',
      pa: 3,
      ab: 3,
      h,
      singles: h,
      doubles: 0,
      triples: 0,
      hr: 0,
      bb: 0,
      k: 0,
      hbp: 0,
      rbi: 0,
      rates: {}
    })
  /** Box reads held until the test answers each. */
  function heldBoxes(client: TeamStationClient): {
    asked: string[]
    /** `pending` while the server still works its figures out. */
    answer: (h: number | Error, pending?: boolean) => Promise<void>
  } {
    const asked: string[] = []
    const waiting: Array<(h: number | Error, pending: boolean) => void> = []
    client.boxScore = async gameId => {
      asked.push(gameId)
      return await new Promise((resolve, reject) => {
        waiting.push((h, pending) => {
          if (typeof h === 'number')
            resolve({
              batting: [batter('Alex L', h)],
              pitching: [],
              stats: {
                status: pending ? 'pending' : 'built',
                detail: null,
                builtAt: null
              }
            })
          else reject(h)
        })
      })
    }
    return {
      asked,
      answer: async (h, pending = false) => {
        await act(async () => {
          waiting.shift()!(h, pending)
        })
        await settle(250)
      }
    }
  }
  const play: GameSocketEvent = {
    type: 'change',
    gameId: 'g1',
    kind: 'game',
    at: new Date().toISOString()
  } as unknown as GameSocketEvent
  /** Longer than a notice waits before the box is read for it. */
  const BOX_WAIT_MS = 300
  const table = (): HTMLElement | null =>
    [
      ...document.querySelectorAll<HTMLElement>('[data-testid="frozen-names"]')
    ].find(node => node.textContent!.includes('Alex L')) ?? null
  const figures = (): string =>
    table()!.parentElement!.querySelector('[data-testid="frozen-figures"]')!
      .textContent ?? ''

  it('keeps its tables while it reads again, one read at a time, and one more for what it heard meanwhile', async () => {
    const { client } = fixture()
    const boxes = heldBoxes(client)
    const { socket, send } = fakeSocket()
    await render({ client, gameId: 'g1', initialTab: 'boxScore', socket })
    expect(boxes.asked).length(1)
    await boxes.answer(1)
    const drawn = table()
    expect(drawn).not.equals(null)
    const before = figures()
    await send(play)
    await settle(BOX_WAIT_MS)
    expect(boxes.asked).length(2)
    expect(table()).equals(drawn)
    // Two more while that one is out ask nothing, then one read for both.
    await send(play)
    await send(play)
    await settle(BOX_WAIT_MS)
    expect(boxes.asked).length(2)
    await boxes.answer(2)
    expect(table()).equals(drawn)
    expect(figures()).not.equals(before)
    expect(boxes.asked).length(3)
    await boxes.answer(3)
    expect(table()).equals(drawn)
    expect(boxes.asked).length(3)
  })

  it('keeps what it shows through a read that fails, and asks again after a wait, or as the section is chosen again', async () => {
    const { client } = fixture()
    const boxes = heldBoxes(client)
    const { socket, send } = fakeSocket()
    await render({ client, gameId: 'g1', initialTab: 'boxScore', socket })
    await boxes.answer(2)
    const drawn = table()
    const before = figures()
    await send(play)
    await settle(BOX_WAIT_MS)
    await boxes.answer(new Error('offline'))
    expect(table()).equals(drawn)
    expect(figures()).equals(before)
    // Not at once, and then with nothing more heard.
    expect(boxes.asked).length(2)
    await settle(REREAD_FIRST_MS)
    expect(boxes.asked).length(3)
    await boxes.answer(new Error('offline'))
    // The next wait is longer; the section left and chosen again has none.
    await settle(REREAD_FIRST_MS)
    expect(boxes.asked).length(3)
    await choose('Info')
    await choose('Box Score')
    expect(boxes.asked).length(4)
    await boxes.answer(3)
    expect(figures()).not.equals(before)
    await settle(REREAD_FIRST_MS * 2)
    expect(boxes.asked).length(4)
  })

  for (const code of ['forbidden', 'notFound'] as const)
    it(`waits for a notice, or the section chosen again, after a read refused as ${code}`, async () => {
      const { client } = fixture()
      const boxes = heldBoxes(client)
      const { socket, send } = fakeSocket()
      await render({ client, gameId: 'g1', initialTab: 'boxScore', socket })
      await boxes.answer(new HttpError(code, 'Refused'))
      await settle(REREAD_FIRST_MS * 2)
      expect(boxes.asked).length(1)
      await send(play)
      await settle(BOX_WAIT_MS)
      expect(boxes.asked).length(2)
      await boxes.answer(new HttpError(code, 'Refused'))
      await choose('Info')
      await choose('Box Score')
      expect(boxes.asked).length(3)
    })

  it('asks nothing more once the page has gone, for a read that fails after it', async () => {
    const { client } = fixture()
    const boxes = heldBoxes(client)
    await render({ client, gameId: 'g1', initialTab: 'boxScore' })
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    await boxes.answer(new Error('offline'))
    await settle(REREAD_FIRST_MS + 100)
    expect(boxes.asked).length(1)
  })

  it('reads again while the server still works its figures out, which it does not say when it has', async () => {
    const { client } = fixture()
    const boxes = heldBoxes(client)
    const { socket, send } = fakeSocket()
    await render({ client, gameId: 'g1', initialTab: 'boxScore', socket })
    await boxes.answer(3)
    const before = figures()
    // The figures of plays a reopen has taken out, and then those without.
    await send(play)
    await settle(BOX_WAIT_MS)
    await boxes.answer(3, true)
    expect(figures()).equals(before)
    expect(boxes.asked).length(2)
    await settle(REREAD_FIRST_MS)
    expect(boxes.asked).length(3)
    await boxes.answer(3, true)
    // The next wait is longer, but not after something new is heard.
    await settle(REREAD_FIRST_MS)
    expect(boxes.asked).length(3)
    await send(play)
    await settle(BOX_WAIT_MS)
    expect(boxes.asked).length(4)
    await boxes.answer(3, true)
    await settle(REREAD_FIRST_MS)
    expect(boxes.asked).length(5)
    await boxes.answer(1)
    expect(figures()).not.equals(before)
    await settle(REREAD_FIRST_MS * 2)
    expect(boxes.asked).length(5)
  })

  it('clears for another game, whose own read is the one that lands', async () => {
    const { client, game } = fixture()
    client.game = async id => ({ ...game, id })
    const boxes = heldBoxes(client)
    const { socket, send } = fakeSocket()
    await render({ client, gameId: 'g1', initialTab: 'boxScore', socket })
    await boxes.answer(2)
    await send(play)
    await settle(BOX_WAIT_MS)
    await rerender({ client, gameId: 'g2', initialTab: 'boxScore', socket })
    expect(table()).equals(null)
    expect(boxes.asked).deep.equals(['g1', 'g1', 'g2'])
    // The first game's answer, late, is not this one's.
    await boxes.answer(2)
    expect(table()).equals(null)
    await boxes.answer(1)
    expect(table()).not.equals(null)
  })
})
