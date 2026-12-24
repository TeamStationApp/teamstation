import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, Profiler } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import {
  asBattingRow,
  asGameDetail,
  asPitchingRow,
  asVideoSummary,
  type BoxScore,
  type GameDetail,
  type LineScoreSide,
  TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import { asEventInfo } from '../../common/eventInfo'
import { eventArrivalTime, eventHeroLines } from '../../common/eventTime'
import type { GameSocketEvent, PlayEditsData } from '../../common/gameSocket'
import { ACK_GIVE_UP_MS, COALESCE_MS } from '../../common/screenScope'
import { userIdOfGumbo } from '../../common/userId'
import {
  FakeScopeSocket,
  heldTimers,
  testClock
} from '../../test/fakeScreenScope'
import { propsAbove } from '../../test/fiberProps'
import {
  preferMotion,
  restoreMotion,
  withMotion
} from '../../test/motionPreference'
import { NoticesProvider, ScreenNotices } from '../../test/screenNotices'
import { statesSeen } from '../../test/statesSeen'
import { HeaderSlotProvider } from '../components/headerSlot'
import { Reveal } from '../components/Reveal'
import { ScreenScopeProvider } from '../hooks/useScreenScope'
import { lstrings } from '../locales/strings'
import { ThemeProvider } from '../theme/ThemeContext'
import { BOX_LATE_MS } from './boxNews'
import { GameScreen } from './GameScreen'

const notices = new ScreenNotices()

let root: Root | undefined
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  document.body.replaceChildren()
})
function fixture(): { client: TeamStationClient; game: GameDetail } {
  const game = asGameDetail({
    id: 'g1',
    nonMemberView: false,
    homeTeamId: 'home',
    awayTeamId: 'away',
    homeTeamName: 'Owls',
    awayTeamName: 'Eagles',
    divisionId: null,
    startAt: '2027-04-10T18:00:00Z',
    endAt: '2027-04-10T20:00:00Z',
    venue: null,
    status: 'scheduled',
    homeScore: null,
    awayScore: null,
    ingestStatus: 'none',
    ingestMessage: null,
    videos: [],
    canScore: true,
    assignedRoles: {
      away: [],
      home: ['coach', 'scorekeeper', 'songkeeper', 'videographer']
    },
    hasScoringEvents: false
  })
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  client.game = async () => ({ ...game })
  client.teams = async () => []
  client.boxScore = async () => ({
    batting: [],
    pitching: [],
    stats: undefined
  })
  client.gameScheduling = async () => ({
    game: {
      homeTeamId: 'home',
      awayTeamId: 'away',
      divisionId: null,
      startAt: game.startAt!,
      venue: null,
      outsideTournament: null,
      status: 'scheduled',
      exhibition: false,
      timezone: 'UTC'
    },
    version: 'a'.repeat(64),
    canPropose: false,
    withdrawTeamIds: [],
    administeredTeamIds: [],
    canSwap: false,
    plays: undefined
  })
  client.eventInfo = async () =>
    asEventInfo({
      id: 'g1',
      eventKind: game.eventKind ?? 'game',
      title: game.title ?? null,
      teamId: 'home',
      teamName: 'Owls',
      startAt: game.startAt,
      endAt: game.endAt ?? null,
      timezone: 'UTC',
      venue: null,
      address: null,
      latitude: null,
      longitude: null,
      status: game.status,
      canManage: false,
      attendees: [],
      replyUserIds: []
    })
  return { client, game }
}
async function render(
  props: Omit<React.ComponentProps<typeof GameScreen>, 'signedIn'>
): Promise<void> {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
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
}
const selected = (): string | null =>
  document.querySelector('[role="tab"][aria-selected="true"]')?.textContent ??
  null
async function choose(label: string): Promise<void> {
  await act(async () => {
    document
      .querySelector<HTMLElement>(`[role="tab"][aria-label="${label}"]`)!
      .click()
  })
}
describe('the event page’s automatic and explicit sections', () => {
  // Drawn as it is read: with Reduce Motion on the page fades out first.
  withMotion()

  it('opens a game umpire’s league card in the league the block names, and none without it', async () => {
    const block = {
      positions: [
        {
          slot: 'type:1',
          typeId: 'type',
          typeName: 'Plate',
          ordinal: 1,
          required: true,
          person: {
            userId: 'ump',
            name: 'Mike T',
            avatarUrl: null,
            openable: true
          }
        }
      ]
    }
    const opened: unknown[] = []
    const onOpenPerson = (
      group: { kind: 'league'; id: string },
      userId: string,
      name: string
    ): void => {
      opened.push([group, userId, name])
    }
    const row = (): HTMLElement | null =>
      document.querySelector<HTMLElement>(
        '[data-testid="umpire-person-ump"] [role="button"]'
      )
    const named = fixture()
    named.client.game = async () => ({
      ...named.game,
      umpires: { ...block, leagueId: 'lea_1' }
    })
    await render({ client: named.client, gameId: 'g1', onOpenPerson })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(row()).not.equals(null)
    await act(async () => {
      row()!.click()
      await Promise.resolve()
    })
    expect(opened).deep.equals([
      [{ kind: 'league', id: 'lea_1' }, 'ump', 'Mike T']
    ])
    await act(async () => root?.unmount())
    document.body.replaceChildren()
    // A game the phone stored before the league was sent: plain rows.
    const stored = fixture()
    stored.client.game = async () => ({
      ...stored.game,
      umpires: { ...block, leagueId: undefined }
    })
    await render({ client: stored.client, gameId: 'g1', onOpenPerson })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(
      document.querySelector('[data-testid="umpire-person-ump"]')
    ).not.equals(null)
    expect(row()).equals(null)
  })

  it('hands the Info tab’s notices to the shell’s toast', async () => {
    const { client } = fixture()
    const info = await client.eventInfo('g1')
    client.eventInfo = async () => ({ ...info, venue: 'Demo Park' })
    client.eventLocation = async () => ({
      latitude: null,
      longitude: null,
      tileUrl: 'https://example.test/{z}/{x}/{y}',
      mapUnavailable: true
    })
    const shown: Array<[string, 'error' | undefined]> = []
    await render({
      client,
      gameId: 'g1',
      onNotice: (message, tone) => {
        shown.push([message, tone])
      }
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    await act(async () => {
      document
        .querySelector<HTMLElement>('[data-testid="event-directions"]')!
        .click()
    })
    expect(shown).deep.equals([
      ['Directions are unavailable right now.', 'error']
    ])
  })

  it('keeps hero button dimensions fixed as capabilities change and opens DJ separately', async () => {
    const { client, game } = fixture()
    let dj = 0
    let coach = 0
    let record = 0
    const props = {
      client,
      gameId: 'g1',
      onCoachGame: () => {
        coach++
      },
      onDjGame: () => {
        dj++
      },
      recording: {
        open: () => {
          record++
        }
      }
    }
    const dimensions = (label: string): string[] => {
      const button = document.querySelector<HTMLElement>(
        `[role="button"][aria-label="${label}"]`
      )!
      const shell = button.firstElementChild as HTMLElement
      return [
        getComputedStyle(button).flexGrow,
        getComputedStyle(shell).height,
        shell.style.paddingLeft,
        shell.style.paddingRight
      ]
    }
    await render(props)
    const size = dimensions('Score')
    expect(size[0]).equals('1')
    // Only the buttons there are: no spaces holding the other slots.
    expect(
      document.querySelector('[data-testid="game-hero-actions"]')!.children
    ).has.length(2)
    expect(size[1]).equals('24px')
    expect(dimensions('Record')).deep.equals(size)
    game.coachSides = ['home']
    game.canDj = true
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <NoticesProvider notices={notices}>
            <GestureHandlerRootView>
              <GameScreen signedIn key="all-actions" {...props} />
            </GestureHandlerRootView>
          </NoticesProvider>
        </ThemeProvider>
      )
    })
    expect(
      Array.from(
        document.querySelectorAll(
          '[data-testid="game-hero-actions"] [role="button"]'
        ),
        button => button.getAttribute('aria-label')
      )
    ).deep.equals(['Score', 'Record', 'Coach', 'DJ'])
    for (const label of ['Score', 'Record', 'Coach', 'DJ'])
      expect(dimensions(label)).deep.equals(size)
    const djShell = document.querySelector(
      '[aria-label="DJ"][role="button"]'
    )!.firstElementChild!
    expect(getComputedStyle(djShell).backgroundColor).equals('rgb(91, 33, 182)')
    for (const label of ['DJ', 'Coach', 'Record'])
      await act(async () => {
        document
          .querySelector<HTMLElement>(`[role="button"][aria-label="${label}"]`)!
          .click()
      })
    expect([dj, coach, record]).deep.equals([1, 1, 1])
  })
  it('centres one to four actions at a quarter of the row, and each line of two where four cannot fit', async () => {
    const { client, game } = fixture()
    const props = {
      client,
      gameId: 'g1',
      onCoachGame: () => undefined,
      onDjGame: () => undefined,
      recording: { open: () => undefined }
    }
    const row = (): HTMLElement =>
      document.querySelector<HTMLElement>('[data-testid="game-hero-actions"]')!
    // JSDOM lays nothing out: deliver the row's width as React Native web does.
    const layOut = async (width: number): Promise<void> => {
      const handler = (
        row() as unknown as {
          __reactLayoutHandler: (event: {
            nativeEvent: { layout: { width: number } }
          }) => void
        }
      ).__reactLayoutHandler
      await act(async () => {
        handler({ nativeEvent: { layout: { width } } })
      })
    }
    const buttons = (): HTMLElement[] =>
      Array.from(row().querySelectorAll<HTMLElement>('[role="button"]'))
    const sets: Array<[string[], Partial<GameDetail>]> = [
      [['Score'], { assignedRoles: { away: [], home: ['scorekeeper'] } }],
      [['Score', 'Record'], {}],
      [['Score', 'Record', 'Coach'], { coachSides: ['home'] }],
      [
        ['Score', 'Record', 'Coach', 'DJ'],
        { coachSides: ['home'], canDj: true }
      ]
    ]
    for (const [labels, changes] of sets) {
      client.game = async () => ({ ...game, ...changes })
      await render(props)
      // Unmeasured, the row waits unseen rather than draw another size.
      expect(getComputedStyle(row()).opacity).equals('0')
      // 390 wide, inset 16 each side and gaps of 8: quarters of 83.5.
      await layOut(390)
      expect(getComputedStyle(row()).opacity).equals('1')
      expect(getComputedStyle(row()).justifyContent).equals('center')
      expect(getComputedStyle(row()).flexWrap).not.equals('wrap')
      expect(row().children).has.length(labels.length)
      expect(
        buttons().map(button => button.getAttribute('aria-label'))
      ).deep.equals(labels)
      for (const button of buttons()) {
        expect(getComputedStyle(button).flexGrow).equals('1')
        expect(getComputedStyle(button).maxWidth).equals('83.5px')
      }
      // 320 wide holds no four 72-point pills: two to a line, each line
      // centred, each button half the row less half the gap, 140.
      await layOut(320)
      expect(getComputedStyle(row()).flexWrap).equals('wrap')
      expect(getComputedStyle(row()).justifyContent).equals('center')
      expect(row().children).has.length(labels.length)
      for (const button of buttons()) {
        expect(getComputedStyle(button).flexBasis).equals('40%')
        expect(getComputedStyle(button).maxWidth).equals('140px')
      }
      await act(async () => root?.unmount())
      root = undefined
      document.body.replaceChildren()
    }
  })
  // These pages open no replay, so the hero draws no Live button and keeps
  // its inline live label (`GameScreen.replayButton.test.tsx` covers the
  // button standing in for it). The server's flag drives the label, through
  // the socket and on a notice.
  const heroLive = (): boolean => {
    const hero = document.querySelector('[data-testid="event-hero"]')!
    return hero.querySelector('[aria-label="Live now"]') != null
  }
  const heroSays = (words: string): boolean =>
    (
      document.querySelector('[data-testid="event-hero"]')!.textContent ?? ''
    ).includes(words)

  it('follows the game’s live flag for scoring, undo and finalization through the socket', async () => {
    const { client, game } = fixture()
    game.startAt = new Date(Date.now() - 60000).toISOString()
    game.endAt = new Date(Date.now() + 60000).toISOString()
    game.status = 'inProgress'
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
    expect(heroSays('IN PROGRESS')).equals(true)
    for (const hasScoringEvents of [true, false, true]) {
      await act(async () => {
        game.hasScoringEvents = hasScoringEvents
        game.isGameLive = hasScoringEvents
        listener!({ type: 'resync', gameId: 'g1' })
      })
      expect(heroSays('IN PROGRESS')).equals(!hasScoringEvents)
      expect(heroLive()).equals(hasScoringEvents)
    }
    await act(async () => {
      game.status = 'final'
      game.isGameLive = false
      listener!({ type: 'resync', gameId: 'g1' })
    })
    expect(heroLive()).equals(false)
  })

  it('uses the backend LIVE flag and refreshes its decision on its notice', async () => {
    const { client, game } = fixture()
    // Deliberately inconsistent local dates/scoring: the UI must trust the flag.
    game.status = 'inProgress'
    game.isGameLive = true
    await render({ client, gameId: 'g1' })
    expect(heroLive()).equals(true)
    expect(heroSays('IN PROGRESS')).equals(false)
    game.isGameLive = false
    await notices.notify()
    expect(heroLive()).equals(false)
    expect(heroSays('IN PROGRESS')).equals(true)
  })

  it('catches a start crossed during the game request while its end is still future', async () => {
    const { client, game } = fixture()
    const originalNow = Date.now
    let now = Date.parse('2027-04-10T17:59:59Z')
    Date.now = () => now
    game.videos = [
      asVideoSummary({
        id: 'v1',
        kind: 'program',
        title: 'Live',
        status: 'live',
        storage: 'local',
        startAt: null,
        durationSec: null,
        width: null,
        height: null,
        codecs: null
      })
    ]
    client.game = async () => {
      now = Date.parse('2027-04-10T18:00:01Z')
      return { ...game }
    }
    client.highlights = async () => ({
      highlights: [],
      withheld: null,
      droppedCount: 0
    })
    client.playback = async () => {
      throw new Error('No recording')
    }
    try {
      await render({ client, gameId: 'g1' })
      expect(selected()).equals('Videos')
      expect(document.querySelector('[role="tab"]')?.textContent).equals(
        'Videos'
      )
    } finally {
      Date.now = originalNow
    }
  })
  it('reapplies the default when Back clears an explicit section without another game refresh', async () => {
    // One section at a time: with motion on, the last slides out beside it.
    await preferMotion(true)
    const { client, game } = fixture()
    game.status = 'final'
    const show = async (initialTab?: 'watch' | 'boxScore'): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <NoticesProvider notices={notices}>
              <GestureHandlerRootView>
                <GameScreen
                  signedIn
                  client={client}
                  gameId="g1"
                  initialTab={initialTab}
                />
              </GestureHandlerRootView>
            </NoticesProvider>
          </ThemeProvider>
        )
      })
    }
    await render({ client, gameId: 'g1' })
    expect(selected()).equals('Box score')
    await show('watch')
    expect(selected()).equals('Videos')
    await show()
    expect(selected()).equals('Box score')
    game.eventKind = 'event'
    game.title = 'Team dinner'
    game.venue = 'Demo Park'
    game.status = 'cancelled'
    await notices.notify()
    await show('boxScore')
    for (let tries = 0; tries < 150 && selected() !== 'Info'; tries++)
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 20))
      })
    expect(selected()).equals('Info')
    expect(document.body.textContent).not.includes('Demo Park')
    expect(document.body.textContent).includes('Canceled')
    expect(document.body.textContent).includes(
      eventHeroLines(game.startAt!, game.endAt).join('')
    )
    await preferMotion(false)
  })
  it('opens an unscored game on Info and follows the first play through the shared socket', async () => {
    const { client, game } = fixture()
    let listener: ((event: GameSocketEvent) => void) | undefined
    let detached = false
    await render({
      client,
      gameId: 'g1',
      socket: {
        subscribe: (_id, receive) => {
          listener = receive
          return () => {
            detached = true
          }
        }
      }
    })
    expect(selected()).equals('Info')
    await act(async () => {
      game.hasScoringEvents = true
      listener!({ type: 'resync', gameId: 'g1' })
    })
    expect(selected()).equals('Box score')
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    expect(detached).equals(true)
  })
  it('keeps its game subscription when the game arrives from its first read', async () => {
    const { client, game } = fixture()
    // A game says what it is once read: undefined before, 'game' after.
    game.eventKind = 'game'
    let subscribes = 0
    let detaches = 0
    await render({
      client,
      gameId: 'g1',
      socket: {
        subscribe: () => {
          subscribes++
          return () => {
            detaches++
          }
        }
      }
    })
    // The game has loaded (it is shown), and the subscription it began with stands.
    expect(selected()).equals('Info')
    expect(subscribes).equals(1)
    expect(detaches).equals(0)
  })
  it('preserves a chosen Info section while later scoring arrives and responds to explicit address changes', async () => {
    const { client, game } = fixture()
    let listener: ((event: GameSocketEvent) => void) | undefined
    const socket = {
      subscribe: (
        _id: string,
        receive: (event: GameSocketEvent) => void
      ): (() => void) => {
        listener = receive
        return () => undefined
      }
    }
    await render({ client, gameId: 'g1', socket })
    await choose('Info')
    await act(async () => {
      game.hasScoringEvents = true
      listener!({ type: 'resync', gameId: 'g1' })
    })
    expect(selected()).equals('Info')
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <NoticesProvider notices={notices}>
            <GestureHandlerRootView>
              <GameScreen
                signedIn
                client={client}
                gameId="g1"
                initialTab="boxScore"
                socket={socket}
              />
            </GestureHandlerRootView>
          </NoticesProvider>
        </ThemeProvider>
      )
    })
    expect(selected()).equals('Box score')
  })
  it('changes the default and moves Info last at the scheduled end while remaining mounted', async () => {
    const { client, game } = fixture()
    game.startAt = new Date(Date.now() - 60000).toISOString()
    // A second ahead: a render on a busy machine can take the 200 ms this
    // once allowed, and reach the end before the first look.
    game.endAt = new Date(Date.now() + 1000).toISOString()
    await render({ client, gameId: 'g1' })
    expect(selected()).equals('Info')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 1100))
    })
    expect(selected()).equals('Box score')
    const pills = [...document.querySelectorAll('[role="tab"]')].map(
      node => node.textContent
    )
    expect(pills.at(-1)).equals('Info')
  })
  it('shows title-only non-game events on Info even after their end and suppresses the game socket', async () => {
    const { client, game } = fixture()
    game.eventKind = 'event'
    game.title = 'Team dinner'
    game.awayTeamId = ''
    game.awayTeamName = ''
    game.canScore = false
    game.endAt = new Date(Date.now() - 60000).toISOString()
    let subscriptions = 0
    await render({
      client,
      gameId: 'g1',
      initialTab: 'boxScore',
      socket: {
        subscribe: () => {
          subscriptions++
          return () => undefined
        }
      }
    })
    expect(selected()).equals('Info')
    expect(document.body.textContent).includes('Team dinner')
    expect(document.querySelectorAll('[role="tab"]')).length(1)
    expect(subscriptions).at.most(1)
  })
  it('keeps REST foreground refresh working when a socket transport is unavailable', async () => {
    const { client, game } = fixture()
    await render({
      client,
      gameId: 'g1',
      socket: {
        subscribe: () => {
          throw new Error('No socket transport')
        }
      }
    })
    expect(selected()).equals('Info')
    await act(async () => {
      game.hasScoringEvents = true
      notices.notifyNow()
    })
    expect(selected()).equals('Box score')
  })
  it('discards an older game answer after a newer scoring update', async () => {
    const { client, game } = fixture()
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
    let finish: ((game: GameDetail) => void) | undefined
    const old = { ...game }
    client.game = async () =>
      await new Promise(resolve => {
        finish = resolve
      })
    await act(async () => {
      listener!({ type: 'resync', gameId: 'g1' })
    })
    const finishOld = finish!
    client.game = async () => ({ ...game, hasScoringEvents: true })
    await act(async () => {
      listener!({ type: 'resync', gameId: 'g1' })
    })
    expect(selected()).equals('Box score')
    await act(async () => {
      finishOld(old)
    })
    expect(selected()).equals('Box score')
  })
  it('clears a previous game’s cached box score when its address changes', async () => {
    const { client, game } = fixture()
    const boxes: string[] = []
    client.game = async id => ({ ...game, id, hasScoringEvents: true })
    client.boxScore = async id => {
      boxes.push(id)
      return { batting: [], pitching: [], stats: undefined }
    }
    await render({ client, gameId: 'g1', initialTab: 'boxScore' })
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <NoticesProvider notices={notices}>
            <GestureHandlerRootView>
              <GameScreen
                signedIn
                client={client}
                gameId="g2"
                initialTab="boxScore"
              />
            </GestureHandlerRootView>
          </NoticesProvider>
        </ThemeProvider>
      )
    })
    expect(boxes).includes('g1').and.includes('g2')
    expect(selected()).equals('Box score')
  })
  it('applies a newly past scheduled end even when its clock was seeded before that end', async () => {
    const { client, game } = fixture()
    await render({ client, gameId: 'g1' })
    game.startAt = new Date(Date.now() - 60000).toISOString()
    game.endAt = new Date(Date.now() - 1).toISOString()
    await notices.notify()
    expect(selected()).equals('Box score')
    expect(
      [...document.querySelectorAll('[role="tab"]')].at(-1)?.textContent
    ).equals('Info')
  })
  it('keeps the Settings action stable during refresh and removes it when rights are revoked', async () => {
    const { client, game } = fixture()
    // Who keeps the score may open it whatever the scheduling rights say.
    game.canScore = false
    const state = await client.gameScheduling('g1')
    client.gameScheduling = async () => ({
      ...state,
      withdrawTeamIds: ['home']
    })
    await render({ client, gameId: 'g1', onSettings: () => undefined })
    const action = document.querySelector(
      '[aria-label="Event settings"][role="button"]'
    )!
    expect(action).not.equals(null)
    let finish: (value: typeof state) => void = () => undefined
    const pending = new Promise<typeof state>(resolve => {
      finish = resolve
    })
    client.gameScheduling = async () => await pending
    await notices.notify()
    expect(action.isConnected).equals(true)
    await act(async () => {
      finish({ ...state, withdrawTeamIds: [] })
      await pending
    })
    expect(
      document.querySelector('[aria-label="Event settings"][role="button"]')
    ).equals(null)
  })
  it('keeps permissions fresh on focus and reconnect without asking on each play', async () => {
    const { client, game } = fixture()
    game.canScore = false
    const scheduling = client.gameScheduling.bind(client)
    let asks = 0
    client.gameScheduling = async id => {
      asks += 1
      return await scheduling(id)
    }
    let listener: ((event: GameSocketEvent) => void) | undefined
    await render({
      client,
      gameId: 'g1',
      socket: {
        subscribe: (_id, receive) => {
          listener = receive
          return () => {}
        }
      }
    })
    const initial = asks
    expect(initial).greaterThan(0)
    await act(async () => {
      listener!({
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
          currentPlay: null
        }
      })
    })
    await act(async () => {
      listener!({
        type: 'change',
        gameId: 'g1',
        kind: 'game',
        at: new Date().toISOString(),
        data: { status: 'scheduled', awayScore: null, homeScore: null }
      })
    })
    expect(asks).equals(initial)
    await notices.notify()
    expect(asks).equals(initial + 1)
    await act(async () => {
      listener!({ type: 'resync', gameId: 'g1' })
    })
    expect(asks).equals(initial + 2)
    game.divisionId = 'division-new'
    await act(async () => {
      listener!({
        type: 'change',
        gameId: 'g1',
        kind: 'game',
        at: new Date().toISOString(),
        data: { status: 'scheduled', awayScore: null, homeScore: null }
      })
    })
    expect(asks).equals(initial + 3)
    await act(async () => {
      listener!({
        type: 'error',
        gameId: 'g1',
        code: 'internal',
        message: 'internal'
      })
    })
    await act(async () => {
      listener!({ type: 'subscribed', gameId: 'g1' })
    })
    expect(asks).equals(initial + 4)
    let finish: (value: typeof game) => void = () => undefined
    const held = new Promise<typeof game>(resolve => {
      finish = resolve
    })
    let reads = 0
    client.game = async () => (++reads === 1 ? await held : { ...game })
    await notices.notify()
    expect(reads).equals(1)
    await act(async () => {
      listener!({
        type: 'change',
        gameId: 'g1',
        kind: 'playEdits',
        at: new Date().toISOString(),
        data: {
          generation: 0,
          fromDigest: 'd1',
          digest: 'd2',
          namesDigest: 'n0',
          edits: [],
          currentPlay: null
        }
      })
    })
    expect(asks).equals(initial + 5)
    await act(async () => {
      finish({ ...game })
      await held
    })
    expect(asks).equals(initial + 5)
  })

  it('shows the Settings action to a scorekeeper with no scheduling rights (F9)', async () => {
    const { client, game } = fixture()
    expect(game.canScore).equals(true)
    client.gameScheduling = async () => {
      throw new Error('Not a scheduler')
    }
    await render({ client, gameId: 'g1', onSettings: () => undefined })
    expect(
      document.querySelector('[aria-label="Event settings"][role="button"]')
    ).not.equals(null)
  })
  it('refreshes the viewer-local hero zone on foreground even while offline', async () => {
    const { client, game } = fixture()
    await render({ client, gameId: 'g1' })
    const original = Object.getOwnPropertyDescriptor(
      Intl.DateTimeFormat.prototype,
      'resolvedOptions'
    )!.value as Intl.DateTimeFormat['resolvedOptions']
    const nextZone =
      original.call(new Intl.DateTimeFormat()).timeZone === 'Asia/Tokyo'
        ? 'America/Los_Angeles'
        : 'Asia/Tokyo'
    Intl.DateTimeFormat.prototype.resolvedOptions = function (
      this: Intl.DateTimeFormat
    ): Intl.ResolvedDateTimeFormatOptions {
      return { ...original.call(this), timeZone: nextZone }
    }
    client.game = async () => {
      throw new Error('Offline')
    }
    try {
      await notices.notify()
      expect(
        document.querySelector('[data-testid="event-hero"]')?.textContent
      ).includes(
        eventHeroLines(game.startAt!, game.endAt, undefined, nextZone).join('')
      )
    } finally {
      Intl.DateTimeFormat.prototype.resolvedOptions = original
    }
  })
  it('calls a titled practice Practice in its hero and in the header', async () => {
    const { client, game } = fixture()
    game.eventKind = 'event'
    game.eventType = 'practice'
    game.title = 'Pitching clinic'
    const handed: React.ReactNode[] = []
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <NoticesProvider notices={notices}>
            <HeaderSlotProvider
              headerHeight={56}
              onHandoff={node => {
                handed.push(node)
              }}
            >
              <GestureHandlerRootView>
                <GameScreen
                  signedIn
                  client={client}
                  gameId="g1"
                  initialTab="info"
                />
              </GestureHandlerRootView>
            </HeaderSlotProvider>
          </NoticesProvider>
        </ThemeProvider>
      )
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50))
    })
    const hero = document.querySelector('[data-testid="event-hero"]')!
    expect(hero.textContent).includes('Practice')
    expect(hero.textContent).not.includes('Pitching clinic')
    const header = document.createElement('div')
    document.body.append(header)
    const headerRoot = createRoot(header)
    await act(async () => {
      headerRoot.render(
        <ThemeProvider>
          <NoticesProvider notices={notices}>
            {handed.filter(Boolean).at(-1)}
          </NoticesProvider>
        </ThemeProvider>
      )
    })
    expect(header.textContent).equals('Practice')
    await act(async () => {
      headerRoot.unmount()
    })
  })
  for (const kind of ['game', 'event'] as const)
    for (const delta of [null, 0, 45])
      it(`shows actual local arrival only when provided (${kind}, ${String(delta)})`, async () => {
        const { client, game } = fixture()
        game.eventKind = kind
        game.title = kind === 'event' ? 'Demo practice' : null
        game.arrivalTimeDelta = delta
        game.startAt = '2032-03-01T00:15:00Z'
        await render({ client, gameId: 'g1', initialTab: 'info' })
        const hero = document
          .querySelector('[data-testid="event-hero"]')!
          .textContent!.toUpperCase()
        const details = document.querySelectorAll<HTMLElement>(
          '[data-testid="event-hero-date"], [data-testid="event-hero-time"]'
        )
        expect(details).length(2)
        expect(getComputedStyle(details[0]).color).equals('rgb(0, 0, 0)')
        if (delta == null) expect(hero).not.includes('ARRIVAL')
        else
          expect(hero).includes(
            `ARRIVAL ${eventArrivalTime(game.startAt, delta)!.toUpperCase()}`
          )
      })
})

describe('the box score tab as its game is played', () => {
  /**
   * The waits between a notice and the read it asks for, which end when a
   * test says so (`waitOut`): a loaded machine can take longer than one over
   * a single notice.
   */
  let waits: Array<{ end: () => void; handle: unknown }> = []
  const set = globalThis.setTimeout
  const clear = globalThis.clearTimeout
  beforeEach(async () => {
    await preferMotion(false)
    waits = []
    globalThis.setTimeout = ((
      end: () => void,
      ms: number,
      ...args: unknown[]
    ) => {
      if (ms !== 250) return set(end, ms, ...args)
      const handle = set(() => undefined, 60_000)
      waits.push({ end, handle })
      return handle
    }) as typeof setTimeout
    globalThis.clearTimeout = ((handle: Parameters<typeof clear>[0]) => {
      waits = waits.filter(wait => wait.handle !== handle)
      clear(handle)
    }) as typeof clearTimeout
  })
  afterEach(async () => {
    globalThis.setTimeout = set
    globalThis.clearTimeout = clear
    await restoreMotion()
  })

  const side = (runs: number[]): LineScoreSide => ({
    runs,
    r: 1,
    h: 1,
    e: 0,
    bb: 0,
    k: 0,
    hr: 0,
    hbp: 0
  })
  const pitcher = (
    gumboId: number,
    shortName: string
  ): BoxScore['pitching'][number] =>
    asPitchingRow({
      userId: userIdOfGumbo(gumboId),
      gumboId,
      shortName,
      teamId: 'home',
      ip: '1.0',
      outs: 3,
      bf: 4,
      h: 1,
      hr: 0,
      hbp: 0,
      r: 0,
      er: 0,
      bb: 0,
      k: 2,
      lbfp: 12,
      rates: {}
    })
  /** A box whose home side these have pitched for. */
  const boxOf = (...pitching: BoxScore['pitching']): BoxScore => ({
    stats: undefined,
    batting: [
      asBattingRow({
        userId: userIdOfGumbo(1),
        gumboId: 1,
        shortName: 'Alex L',
        teamId: 'away',
        pa: 1,
        ab: 1,
        h: 1,
        singles: 1,
        doubles: 0,
        triples: 0,
        hr: 0,
        bb: 0,
        k: 0,
        hbp: 0,
        rbi: 0,
        rates: {}
      })
    ],
    pitching
  })
  const starter = pitcher(2, 'Blair')
  const reliever = pitcher(3, 'Remy')
  interface Read {
    gameId: string
    resolve: (box: BoxScore) => void
    reject: (error: Error) => void
    /** Says that the answer is the phone's stored copy. */
    onStored?: () => void
  }
  /**
   * The game on its Box Score tab, each read of the box answered by hand.
   * `renders` counts the times the page has been drawn, and `holdGame` leaves
   * every later read of the game itself without an answer.
   */
  async function boxPage({ noSocket = false } = {}): Promise<{
    reads: Read[]
    /** How many times the game itself has been read. */
    gameReads: () => number
    hear: (event: Partial<GameSocketEvent>) => Promise<void>
    show: (gameId: string) => Promise<void>
    renders: () => number
    holdGame: () => void
  }> {
    const { client, game } = fixture()
    let held = false
    let gamesRead = 0
    client.game = async id => {
      gamesRead++
      return held
        ? await new Promise(() => undefined)
        : {
            ...game,
            id,
            status: 'inProgress',
            hasScoringEvents: true,
            linescore: { away: side([1]), home: side([0]) }
          }
    }
    const reads: Read[] = []
    client.boxScore = async (gameId, options) =>
      await new Promise((resolve, reject) => {
        reads.push({ gameId, resolve, reject, onStored: options?.onStored })
      })
    const listeners = new Map<string, (event: GameSocketEvent) => void>()
    const socket = {
      subscribe: (id: string, receive: (event: GameSocketEvent) => void) => {
        if (noSocket) throw new Error('This platform has no WebSocket')
        listeners.set(id, receive)
        return () => {
          listeners.delete(id)
        }
      }
    }
    const show = async (gameId: string): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <NoticesProvider notices={notices}>
              <GestureHandlerRootView>
                <Profiler id="page" onRender={() => drawn++}>
                  <GameScreen
                    signedIn
                    client={client}
                    gameId={gameId}
                    initialTab="boxScore"
                    socket={socket}
                  />
                </Profiler>
              </GestureHandlerRootView>
            </NoticesProvider>
          </ThemeProvider>
        )
      })
    }
    let drawn = 0
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await show('g1')
    return {
      reads,
      gameReads: () => gamesRead,
      show,
      renders: () => drawn,
      holdGame: () => {
        held = true
      },
      hear: async event => {
        await act(async () => {
          listeners.get('g1')!({
            gameId: 'g1',
            ...event
          } as unknown as GameSocketEvent)
        })
      }
    }
  }
  const answer = async (read: Read, box: BoxScore): Promise<void> => {
    await act(async () => {
      read.resolve(box)
    })
  }
  /** Past the wait between a notice and the read it asks for. */
  const waitOut = async (): Promise<void> => {
    await act(async () => {
      for (const { end, handle } of waits.splice(0)) {
        clear(handle as Parameters<typeof clear>[0])
        end()
      }
      await new Promise(resolve => setTimeout(resolve, 20))
    })
  }
  const el = (id: string): HTMLElement | null =>
    document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
  const parts = (): Array<HTMLElement | null> => [
    el('box-score'),
    el('box-line-score'),
    el('box-tables'),
    el('box-side-home'),
    el('box-stats-key'),
    innings()
  ]
  const innings = (): HTMLElement | null =>
    el('box-line-score')?.querySelector<HTMLElement>(
      '[data-testid="frozen-figures"]'
    ) ?? null
  const spinner = (): HTMLElement | null =>
    document.querySelector('[role="progressbar"]')
  const says = (words: string): boolean =>
    document.body.textContent!.includes(words)

  /** A `playEdits` that names no edit: the game is to be read again. */
  const readAgain = (
    marks: Partial<PlayEditsData> = {}
  ): Partial<GameSocketEvent> => ({
    type: 'change',
    kind: 'playEdits',
    data: {
      generation: 0,
      fromDigest: null,
      digest: null,
      namesDigest: null,
      edits: null,
      ...marks
    }
  })
  const built: Partial<GameSocketEvent> = {
    type: 'change',
    kind: 'boxScore',
    data: {}
  }
  /** What one post of a play sends, a few ms apart. */
  const post: Array<Partial<GameSocketEvent>> = [
    {
      type: 'change',
      kind: 'playEdits',
      data: {
        generation: 0,
        fromDigest: 'd0',
        digest: 'd1',
        namesDigest: 'n0',
        edits: [{ op: 'remove', atBatIndex: 3 }],
        currentPlay: null
      }
    },
    {
      type: 'change',
      kind: 'game',
      data: { status: 'inProgress', awayScore: 1, homeScore: 0 }
    }
  ]
  const news: Array<[string, Array<Partial<GameSocketEvent>>]> = [
    ['build', [built]],
    ['rename', [readAgain()]],
    ['build and a rename at once', [built, readAgain()]],
    ['resync', [{ type: 'resync' }]]
  ]
  for (const [name, events] of news)
    it(`keeps the box on show while a ${name} has it read again, once, and once more for however many came during it`, async () => {
      const { reads, hear } = await boxPage()
      expect(reads).length(1)
      expect(spinner()).not.equals(null)
      await answer(reads[0], boxOf(starter))
      expect(spinner()).equals(null)
      const shown = parts()
      expect(shown).not.includes(null)
      innings()!.scrollLeft = 90
      const heard = async (): Promise<void> => {
        for (const event of events) {
          await hear(event)
          await new Promise(resolve => setTimeout(resolve, 5))
        }
        await waitOut()
      }
      await heard()
      expect(reads, 'one read for them all').length(2)
      for (let more = 0; more < 3; more++) await heard()
      expect(reads, 'one read at a time').length(2)
      expect(parts()).deep.equals(shown)
      expect(spinner()).equals(null)
      expect(says('Remy')).equals(false)
      await answer(reads[1], boxOf(starter, reliever))
      // The reliever's row, in the side that was there.
      expect(parts()).deep.equals(shown)
      expect(el('box-side-home')!.textContent).includes('Remy')
      expect(innings()!.scrollLeft).equals(90)
      // One more, for the three heard while it was out.
      expect(reads).length(3)
      await answer(reads[2], boxOf(starter, reliever))
      await waitOut()
      expect(reads).length(3)
      expect(parts()).deep.equals(shown)
    })

  it('reads once for a build and a rename whose notices stand either side of an answer', async () => {
    const { reads, hear } = await boxPage()
    await answer(reads[0], boxOf(starter))
    await hear(built)
    await waitOut()
    expect(reads).length(2)
    // The next build's notice, the answer, then the rename's.
    await hear(built)
    await answer(reads[1], boxOf(starter))
    await hear(readAgain())
    expect(reads).length(2)
    await waitOut()
    expect(reads).length(3)
    await answer(reads[2], boxOf(starter))
    await waitOut()
    expect(reads).length(3)
  })

  it('reads the game and not the box as a play arrives, and the box once when its figures are built', async () => {
    const { reads, gameReads, hear } = await boxPage()
    await answer(reads[0], boxOf(starter))
    const before = gameReads()
    for (const event of post) await hear(event)
    await waitOut()
    expect(gameReads()).equals(before + 2)
    expect(reads).length(1)
    await hear(built)
    await waitOut()
    expect(reads).length(2)
    expect(gameReads(), 'a build changes only the box').equals(before + 2)
    await answer(reads[1], boxOf(starter, reliever))
    expect(says('Remy')).equals(true)
    await waitOut()
    expect(reads).length(2)
  })

  it('reads the game and never the box for a run of radar corrections', async () => {
    const { reads, gameReads, hear } = await boxPage()
    await answer(reads[0], boxOf(starter))
    const before = gameReads()
    for (let pitch = 0; pitch < 10; pitch++)
      await hear(readAgain({ speedsOnly: true }))
    await waitOut()
    expect(gameReads()).equals(before + 10)
    expect(reads).length(1)
  })

  it('reads a box answered as pending again after the late wait, once, when no build is announced', async () => {
    const late = heldTimers(BOX_LATE_MS)
    try {
      const { reads } = await boxPage()
      const pending: BoxScore = {
        ...boxOf(starter),
        stats: { status: 'pending', detail: null, builtAt: null }
      }
      await answer(reads[0], pending)
      expect(late.pending()).equals(1)
      await act(async () => {
        late.fire()
      })
      await waitOut()
      expect(reads).length(2)
      await answer(reads[1], pending)
      expect(late.pending()).equals(0)
      await waitOut()
      expect(reads).length(2)
    } finally {
      late.restore()
    }
  })

  it('starts the late wait for a pending box when the tab closed before the late read went out', async () => {
    const late = heldTimers(BOX_LATE_MS)
    try {
      const { reads } = await boxPage()
      const pending: BoxScore = {
        ...boxOf(starter),
        stats: { status: 'pending', detail: null, builtAt: null }
      }
      await answer(reads[0], pending)
      await act(async () => {
        late.fire()
      })
      await choose('Info')
      await waitOut()
      expect(reads, 'the tab is closed').length(1)
      await choose('Box score')
      expect(reads).length(2)
      await answer(reads[1], pending)
      expect(late.pending()).equals(1)
    } finally {
      late.restore()
    }
  })

  /** The box built at `second`, as these have pitched. */
  const builtBox = (
    second: number,
    ...pitching: BoxScore['pitching']
  ): BoxScore => ({
    ...boxOf(...pitching),
    stats: {
      status: 'built',
      detail: null,
      builtAt: `2027-04-10T18:00:0${second}.000Z`
    }
  })
  for (const [how, end] of [
    [
      'fails',
      async (read: Read) => {
        await act(async () => {
          read.reject(new Error('No signal'))
        })
      }
    ],
    [
      'answers the phone’s stored copy',
      async (read: Read) => {
        read.onStored?.()
        await answer(read, builtBox(1, starter))
      }
    ],
    [
      'answers the box on show',
      async (read: Read) => {
        await answer(read, builtBox(1, starter))
      }
    ]
  ] as const)
    it(`reads once more, late, when the read a build called for ${how}`, async () => {
      const late = heldTimers(BOX_LATE_MS)
      try {
        const { reads, hear } = await boxPage()
        await answer(reads[0], builtBox(1, starter))
        await hear(built)
        await waitOut()
        expect(reads).length(2)
        expect(late.pending(), 'while the read is out').equals(0)
        await end(reads[1])
        expect(says('Blair')).equals(true)
        expect(late.pending()).equals(1)
        await act(async () => {
          late.fire()
        })
        await waitOut()
        expect(reads).length(3)
        await end(reads[2])
        await waitOut()
        expect(late.pending(), 'no server is polled').equals(0)
        expect(reads).length(3)
        // The next build is read, and has nothing read late.
        await hear(built)
        await waitOut()
        await answer(reads[3], builtBox(2, starter, reliever))
        expect(says('Remy')).equals(true)
        expect(late.pending()).equals(0)
      } finally {
        late.restore()
      }
    })

  it('reads again as the tab opens after an answer that was the phone’s stored copy, the first one too', async () => {
    const { reads, hear } = await boxPage()
    for (const [at, box] of [
      [0, builtBox(1, starter)],
      [1, builtBox(1, starter)]
    ] as const) {
      expect(reads).length(at + 1)
      reads[at].onStored?.()
      await answer(reads[at], box)
      expect(says('Blair'), 'the copy is drawn').equals(true)
      await choose('Info')
      await choose('Box score')
    }
    expect(reads).length(3)
    await answer(reads[2], builtBox(2, starter, reliever))
    expect(says('Remy')).equals(true)
    await choose('Info')
    await choose('Box score')
    expect(reads, 'the server has answered').length(3)
    await hear({ type: 'subscribed' })
    await waitOut()
    expect(reads, 'read before the subscription').length(4)
  })

  it('stops its late wait as it goes, where no socket can be had', async () => {
    const late = heldTimers(BOX_LATE_MS)
    try {
      const { reads } = await boxPage({ noSocket: true })
      await answer(reads[0], {
        ...boxOf(starter),
        stats: { status: 'pending', detail: null, builtAt: null }
      })
      expect(late.pending()).equals(1)
      await act(async () => {
        root!.unmount()
      })
      root = undefined
      expect(late.pending()).equals(0)
    } finally {
      late.restore()
    }
  })

  it('keeps the box when a read again fails, and reads at the next notice', async () => {
    const { reads, hear } = await boxPage()
    await answer(reads[0], boxOf(starter))
    const shown = parts()
    await hear({ type: 'resync' })
    await waitOut()
    await act(async () => {
      reads[1].reject(new Error('No signal'))
    })
    await waitOut()
    expect(parts()).deep.equals(shown)
    expect(says('Blair')).equals(true)
    expect(reads, 'not tried again by itself').length(2)
    await hear({ type: 'resync' })
    await waitOut()
    expect(reads).length(3)
    await answer(reads[2], boxOf(starter, reliever))
    expect(says('Remy')).equals(true)
  })

  it('reads again as the tab opens after a read that failed, with nothing heard between', async () => {
    const { reads, hear } = await boxPage()
    await answer(reads[0], boxOf(starter))
    await hear({ type: 'resync' })
    await waitOut()
    await act(async () => {
      reads[1].reject(new Error('No signal'))
    })
    await choose('Info')
    expect(reads).length(2)
    await choose('Box score')
    expect(reads).length(3)
    expect(says('Blair')).equals(true)
    await answer(reads[2], boxOf(starter, reliever))
    expect(says('Remy')).equals(true)
    await choose('Info')
    await choose('Box score')
    expect(reads).length(3)
  })

  it('draws no tables when its first read fails, and reads at the next notice', async () => {
    const { reads, hear } = await boxPage()
    await act(async () => {
      reads[0].reject(new Error('No signal'))
    })
    expect(spinner()).equals(null)
    expect(el('box-line-score')).not.equals(null)
    expect(el('box-stats-key')).equals(null)
    await hear({ type: 'resync' })
    await waitOut()
    await answer(reads[1], boxOf(starter))
    expect(says('Blair')).equals(true)
  })

  it('reads for a notice heard on another tab when Box Score opens, over the box it had', async () => {
    const { reads, hear } = await boxPage()
    await answer(reads[0], boxOf(starter))
    await choose('Info')
    await hear(built)
    expect(reads).length(1)
    await choose('Box score')
    expect(reads).length(2)
    expect(says('Blair')).equals(true)
    expect(spinner()).equals(null)
    await answer(reads[1], boxOf(starter, reliever))
    expect(says('Remy')).equals(true)
    // Opened again with nothing heard, it is not read again.
    await choose('Info')
    await choose('Box score')
    expect(reads).length(2)
  })

  it('draws nothing for a post and its build heard on another tab, but for the game read it asks for', async () => {
    const { reads, hear, renders, holdGame } = await boxPage()
    await answer(reads[0], boxOf(starter))
    await choose('Info')
    await waitOut()
    holdGame()
    const before = renders()
    for (const event of [...post, built]) await hear(event)
    await waitOut()
    expect(renders() - before).equals(0)
    expect(reads).length(1)
  })

  it('clears the box at another game’s address, and never draws the first game’s late answer', async () => {
    const { reads, hear, show } = await boxPage()
    await answer(reads[0], boxOf(starter))
    await hear(built)
    await waitOut()
    expect(reads.map(read => read.gameId)).deep.equals(['g1', 'g1'])
    // Heard and not yet read for: that read is not made of the next game.
    await hear({ type: 'resync' })
    await show('g2')
    expect(says('Blair')).equals(false)
    expect(reads.map(read => read.gameId)).deep.equals(['g1', 'g1', 'g2'])
    await answer(reads[1], boxOf(starter, reliever))
    await waitOut()
    expect(reads).length(3)
    expect(says('Remy')).equals(false)
    expect(spinner()).not.equals(null)
    await answer(reads[2], boxOf(pitcher(4, 'Drew')))
    expect(says('Drew')).equals(true)
    expect(says('Blair')).equals(false)
  })
})

describe('the event page as its game goes live', () => {
  afterEach(restoreMotion)

  const line = (runs: number): LineScoreSide => ({
    runs: [runs],
    r: runs,
    h: runs,
    e: 0,
    bb: 0,
    k: 0,
    hr: 0,
    hbp: 0
  })
  const el = (id: string): HTMLElement | null =>
    document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
  const pills = (): string[] =>
    [...document.querySelectorAll('[role="tab"]')].map(
      node => node.textContent ?? ''
    )
  const stats = (): HTMLElement | undefined =>
    [...document.querySelectorAll<HTMLElement>('*')].find(
      node => node.children.length === 0 && node.textContent === 'Def:'
    )
  async function scheduled(): Promise<() => Promise<void>> {
    const { client, game } = fixture()
    let listener: ((event: GameSocketEvent) => void) | undefined
    await render({
      client,
      gameId: 'g1',
      onReplay: () => undefined,
      socket: {
        subscribe: (_id, receive) => {
          listener = receive
          return () => undefined
        }
      }
    })
    // The first play.
    return async () => {
      await act(async () => {
        Object.assign(game, {
          status: 'inProgress',
          hasScoringEvents: true,
          isGameLive: true,
          replayable: true,
          awayScore: 1,
          homeScore: 0,
          linescore: { away: line(1), home: line(0) }
        })
        listener!({ type: 'resync', gameId: 'g1' })
      })
    }
  }

  it('eases the card’s new lines in over what is under it', async () => {
    await preferMotion(false)
    const play = await scheduled()
    expect([stats(), el('game-hero-replay')]).deep.equals([undefined, null])
    const before = pills()
    expect(before[0]).equals('Info')
    await play()
    for (const row of [stats()!, el('game-hero-replay')!]) {
      const [box] = propsAbove<{ onEase?: unknown }>(row, Reveal)
      expect(box).includes({ shown: true, resizes: true })
      // The pinned head is told, for it moves the pills and the tab.
      expect(typeof box.onEase).equals('function')
    }
    // The pills in their new order.
    expect(pills()[0]).equals('Box score')
    expect(pills().at(-1)).equals('Info')
  })

  it('takes them, and the pills’ new order, only while it is faded out with Reduce Motion on', async () => {
    await preferMotion(true)
    const play = await scheduled()
    const shows = (): string => {
      const held = [
        stats() != null && 'stats',
        el('game-hero-replay') != null && 'live',
        pills()[0],
        `over ${el('event-info') == null ? 'the box' : 'info'}`
      ].filter(part => part !== false)
      return `${held.join(' ')} ${el('gameSection')?.style.opacity === '0' ? 'unseen' : 'seen'}`
    }
    expect(shows()).equals('Info over info seen')
    const seen = statesSeen(document.body, shows)
    await play()
    for (
      let tries = 0;
      tries < 150 &&
      !(
        shows() === 'stats live Box score over the box seen' &&
        el('gameSection')!.style.opacity === '1'
      );
      tries++
    )
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 20))
      })
    // All of it at once, in a page nobody sees.
    expect(seen.find(state => !state.startsWith('Info over info'))).equals(
      'stats live Box score over the box unseen'
    )
    expect(shows()).equals('stats live Box score over the box seen')
  })
})

describe('the event page’s screen scope', () => {
  let timers: ReturnType<typeof heldTimers> | undefined
  afterEach(() => {
    timers?.restore()
    timers = undefined
  })

  /** The game's REST read, counted, on the fixture's client. */
  function counted(): {
    client: TeamStationClient
    game: GameDetail
    reads: () => number
  } {
    const { client, game } = fixture()
    let reads = 0
    client.game = async () => {
      reads++
      return { ...game }
    }
    return { client, game, reads: () => reads }
  }

  async function renderScoped(
    props: Omit<React.ComponentProps<typeof GameScreen>, 'signedIn'>,
    socket: FakeScopeSocket,
    clock?: ReturnType<typeof testClock>
  ): Promise<void> {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <NoticesProvider notices={notices}>
            <GestureHandlerRootView>
              <ScreenScopeProvider
                socket={socket}
                scope={{ scope: 'event', gameId: props.gameId }}
                timers={clock}
              >
                <GameScreen signedIn {...props} />
              </ScreenScopeProvider>
            </GestureHandlerRootView>
          </NoticesProvider>
        </ThemeProvider>
      )
    })
  }

  it('paints the stored game at once when its read goes out at once and never settles (no signal, every request held)', async () => {
    const { client, game } = fixture()
    let reads = 0
    // The phone with no signal: the read goes at once, and nothing answers.
    client.game = async () => {
      reads++
      return await new Promise<never>(() => undefined)
    }
    client.eventInfo = async () => await new Promise<never>(() => undefined)
    client.gameScheduling = async () =>
      await new Promise<never>(() => undefined)
    client.cached = (async (key: string) => {
      // The phone's file answers after the read has gone out.
      await new Promise(resolve => setTimeout(resolve, 5))
      return key === 'game.g1' ? { ...game } : undefined
    }) as TeamStationClient['cached']
    await render({ client, gameId: 'g1', onScoreGame: () => undefined })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(reads, 'the read went out').greaterThan(0)
    expect(
      document.querySelector('[role="button"][aria-label="Score"]'),
      'the stored game, with its Score'
    ).not.equals(null)
    expect(document.body.textContent).includes('Owls')
  })

  it('reads the game at once for a visitor with no socket', async () => {
    timers = heldTimers(ACK_GIVE_UP_MS)
    const { client, reads } = counted()
    await render({ client, gameId: 'g1' })
    expect(reads(), 'client.game with no socket').greaterThan(0)
    expect(timers.pending()).equals(0)
    expect(selected()).equals('Info')
  })

  it('waits for the event’s subscribed, then reads, and reads again for a changed', async () => {
    const clock = testClock(0)
    const socket = new FakeScopeSocket()
    const { client, reads } = counted()
    let listener: ((event: GameSocketEvent) => void) | undefined
    await renderScoped(
      {
        client,
        gameId: 'g1',
        socket: {
          subscribe: (_id, receive) => {
            listener = receive
            return () => undefined
          }
        }
      },
      socket,
      clock
    )
    expect(socket.asked()).deep.equals(['event:g1'])
    expect(reads(), 'client.game before subscribed').equals(0)
    await act(async () => {
      socket.ack()
    })
    expect(reads(), 'client.game after subscribed').equals(1)
    expect(selected()).equals('Info')
    clock.advance(COALESCE_MS)
    await act(async () => {
      socket.changed()
    })
    expect(reads()).equals(2)
    // A play body on the game's own subscription still reads at once.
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
          currentPlay: null
        }
      })
    })
    expect(reads()).equals(3)
  })

  it('lets a post’s notice of its own game pass, its frames having read it, and reads one from any other write through the gate', async () => {
    const clock = testClock(0)
    const socket = new FakeScopeSocket()
    const { client, game } = fixture()
    const began: number[] = []
    client.game = async () => {
      began.push(clock.now())
      return { ...game }
    }
    let listener: ((event: GameSocketEvent) => void) | undefined
    await renderScoped(
      {
        client,
        gameId: 'g1',
        socket: {
          subscribe: (_id, receive) => {
            listener = receive
            return () => undefined
          }
        }
      },
      socket,
      clock
    )
    await act(async () => {
      socket.ack()
    })
    expect(began).deep.equals([0])
    // The socket holds the game: its acknowledgement reads nothing itself.
    await act(async () => {
      listener!({ type: 'subscribed', gameId: 'g1' })
    })
    expect(began).deep.equals([0])
    // The post's play frame reads the game; its notice reads nothing more.
    clock.advance(5000)
    await act(async () => {
      listener!({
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
          currentPlay: null
        }
      })
    })
    expect(began).deep.equals([0, 5000])
    clock.advance(300)
    await act(async () => {
      socket.changed('g1', true)
    })
    await act(async () => {
      clock.advance(10_000)
    })
    expect(began).deep.equals([0, 5000])
    // Event info, an umpire or a video names the game with no post behind it.
    await act(async () => {
      socket.changed('g1')
    })
    expect(began).deep.equals([0, 5000, 15300])
    // Another game's post is not this screen's own.
    await act(async () => {
      clock.advance(COALESCE_MS)
      socket.changed('g2', true)
    })
    expect(began).deep.equals([0, 5000, 15300, 18300])
  })

  it('reads a post’s notice of its own game while the socket does not hold the game, and reads again once it does after a refusal', async () => {
    const clock = testClock(0)
    const socket = new FakeScopeSocket()
    const { client, game } = fixture()
    const began: number[] = []
    client.game = async () => {
      began.push(clock.now())
      return { ...game }
    }
    let listener: ((event: GameSocketEvent) => void) | undefined
    await renderScoped(
      {
        client,
        gameId: 'g1',
        socket: {
          subscribe: (_id, receive) => {
            listener = receive
            return () => undefined
          }
        }
      },
      socket,
      clock
    )
    await act(async () => {
      socket.ack()
    })
    expect(began).deep.equals([0])
    // A saturated database refuses the game's subscribe: no play frame
    // comes, so the post's notice is the only news of it.
    await act(async () => {
      listener!({
        type: 'error',
        gameId: 'g1',
        code: 'internal',
        message: 'internal'
      })
    })
    clock.advance(5000)
    await act(async () => {
      socket.changed('g1', true)
    })
    expect(began).deep.equals([0, 5000])
    // The retried subscribe is acknowledged: what the refused frames carried
    // is read.
    clock.advance(5000)
    await act(async () => {
      listener!({ type: 'subscribed', gameId: 'g1' })
    })
    expect(began).deep.equals([0, 5000, 10000])
    // Held again, a post's notice of the game reads nothing.
    clock.advance(5000)
    await act(async () => {
      socket.changed('g1', true)
    })
    await act(async () => {
      clock.advance(10_000)
    })
    expect(began).deep.equals([0, 5000, 10000])
    // A reconnect asks for the game again: until it is held, its notice reads.
    await act(async () => {
      listener!({ type: 'resync', gameId: 'g1' })
    })
    expect(began).deep.equals([0, 5000, 10000, 25000])
    clock.advance(COALESCE_MS)
    await act(async () => {
      socket.changed('g1', true)
    })
    expect(began).deep.equals([0, 5000, 10000, 25000, 28000])
    // An app too old for the game is never sent it: its notice reads.
    await act(async () => {
      listener!({ type: 'subscribed', gameId: 'g1' })
      listener!({ type: 'updateRequired', gameId: 'g1' })
    })
    clock.advance(COALESCE_MS)
    await act(async () => {
      socket.changed('g1', true)
    })
    expect(began).deep.equals([0, 5000, 10000, 25000, 28000, 31000])
  })

  it('paints the stored game before subscribed (Cache first paint)', async () => {
    timers = heldTimers(ACK_GIVE_UP_MS)
    const socket = new FakeScopeSocket()
    const { client, game, reads } = counted()
    const keys: string[] = []
    client.cached = (async (key: string) => {
      keys.push(key)
      return key === 'game.g1' ? { ...game } : undefined
    }) as TeamStationClient['cached']
    await renderScoped({ client, gameId: 'g1' }, socket)
    expect(reads(), 'client.game before subscribed').equals(0)
    // The game, then the Info section under it, each from the phone.
    expect(keys).deep.equals(['game.g1', '/events/g1/info'])
    expect(selected()).equals('Info')
    await act(async () => {
      socket.ack()
    })
    expect(reads()).equals(1)
  })

  it('says the game is not found when its first read fails, and keeps it shown when a later one does', async () => {
    const clock = testClock(0)
    const socket = new FakeScopeSocket()
    const { client, game } = fixture()
    let fail = true
    client.game = async () => {
      if (fail) throw new Error('No such game')
      return { ...game }
    }
    await renderScoped({ client, gameId: 'g1' }, socket, clock)
    await act(async () => {
      socket.ack()
    })
    expect(document.body.textContent).includes(lstrings.common_not_found)
    fail = false
    clock.advance(COALESCE_MS)
    await act(async () => {
      socket.changed()
    })
    expect(document.body.textContent).not.includes(lstrings.common_not_found)
    fail = true
    clock.advance(COALESCE_MS)
    await act(async () => {
      socket.changed()
    })
    expect(document.body.textContent).not.includes(lstrings.common_not_found)
    expect(selected()).equals('Info')
  })
  it('holds a notice after a play’s own read to its 3 s, and reads once for those during it', async () => {
    const clock = testClock(0)
    const socket = new FakeScopeSocket()
    const { client, game } = fixture()
    const began: number[] = []
    let hold: Promise<void> | undefined
    client.game = async () => {
      began.push(clock.now())
      await hold
      return { ...game }
    }
    let listener: ((event: GameSocketEvent) => void) | undefined
    await renderScoped(
      {
        client,
        gameId: 'g1',
        socket: {
          subscribe: (_id, receive) => {
            listener = receive
            return () => undefined
          }
        }
      },
      socket,
      clock
    )
    await act(async () => {
      socket.ack()
    })
    expect(began).deep.equals([0])
    const play = (): void => {
      listener!({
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
          currentPlay: null
        }
      })
    }
    // A play's frame reads the game at once; the scope's notice of the same
    // commit, half a second later, waits for that read's 3 s.
    clock.advance(5000)
    await act(async () => {
      play()
    })
    expect(began).deep.equals([0, 5000])
    clock.advance(500)
    await act(async () => {
      socket.changed()
    })
    expect(began).deep.equals([0, 5000])
    await act(async () => {
      clock.advance(2500)
    })
    expect(began).deep.equals([0, 5000, 8000])
    // Notices while a frame's read is still out: one read, 3 s after it began.
    let release!: () => void
    hold = new Promise(resolve => {
      release = resolve
    })
    clock.advance(5000)
    await act(async () => {
      play()
    })
    await act(async () => {
      socket.changed()
      socket.changed()
    })
    clock.advance(1000)
    await act(async () => {
      release()
      await hold
    })
    hold = undefined
    expect(began).deep.equals([0, 5000, 8000, 13000])
    await act(async () => {
      clock.advance(2000)
    })
    expect(began).deep.equals([0, 5000, 8000, 13000, 16000])
  })

  it('says a stored game the server no longer has is not found, and keeps it through no signal', async () => {
    const clock = testClock(0)
    const socket = new FakeScopeSocket()
    const { client, game } = fixture()
    // The phone stored the game, and nothing else.
    client.cached = (async (key: string) =>
      key === 'game.g1'
        ? { ...game }
        : undefined) as TeamStationClient['cached']
    let failure: Error = new HttpError('offline', 'Cannot reach TeamStation.')
    client.game = async () => {
      throw failure
    }
    await renderScoped({ client, gameId: 'g1' }, socket, clock)
    await act(async () => {
      socket.ack()
    })
    expect(document.body.textContent).not.includes(lstrings.common_not_found)
    expect(selected()).equals('Info')
    for (const code of ['notFound', 'forbidden'] as const) {
      failure = new HttpError(code, 'Gone')
      clock.advance(COALESCE_MS)
      await act(async () => {
        socket.changed()
      })
      expect(document.body.textContent, code).includes(
        lstrings.common_not_found
      )
    }
  })
})
