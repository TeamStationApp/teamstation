import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { BackHandler, Platform } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import {
  asRosterEntry,
  type GameDetail,
  type GameLineupsResponse,
  type GamePlansResponse,
  type Health,
  type Lineup,
  type RosterEntry,
  type SaveLineupsBody,
  type SidePlan,
  TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import type { GamePlan, PlanCell } from '../../common/gamePlan'
import type { GameSocketEvent } from '../../common/gameSocket'
import { withNamedSides } from '../../common/openSides'
import { EMPTY_PLAN_SAME_DAY } from '../../common/planWarnings'
import { DEFAULT_PLAYING_TIME_RULES } from '../../common/playingTimeRules'
import {} from '../../common/scoring/gumbo'
import { ScoringSession } from '../../common/scoring/session'
import {
  copyState,
  type GameState,
  isPosition,
  POSITIONS,
  setupOf
} from '../../common/scoring/state'
import { userIdOfGumbo } from '../../common/userId'
import { confirmedChatAgeHooks } from '../../test/chatAgeTesting'
import {
  dictatingHealth,
  type FakeDictation,
  fakeDictation
} from '../../test/dictationFakes'
import { propsAround } from '../../test/drawnProps'
import { expectEases, layOutAll, revealOf } from '../../test/easedIn'
import { candidate } from '../../test/fakeCandidateClient'
import { preferMotion } from '../../test/gameFormDom'
import { endModalAnimations } from '../../test/heldSheets'
import { measureBoxes } from '../../test/measureBoxes'
import { completeMotions } from '../../test/scoringHelpers'
import { onSteadyClock, steadily } from '../../test/steadyClock'
import { App } from '../App'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { FADE_IN, FADE_OUT } from '../components/presenceMotion'
import { SceneShownProvider } from '../components/sceneShown'
import { edgeMarginRem } from '../layout/margins'
import { lstrings } from '../locales/strings'
import {
  currentRoute,
  showRoute,
  useBrowserBack
} from '../navigation/useAddressBar'
import {
  addDevelopmentPlayer,
  createDevelopmentSession,
  startingSetup,
  teamsOf
} from '../scoring/developmentSession'
import { gameFixture } from '../scoring/isUnscoredGame.test'
import type { GameChanges } from '../scoring/rosterLive'
import { initialScoringState, scoringReducer } from '../scoring/scoringMachine'
import {
  DevelopmentScoringSource,
  memoryStore,
  type NamedGameDetail
} from '../scoring/scoringSource'
import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { battingOrders, CoachGameScreen, lineupsBody } from './CoachGameScreen'
import { GameScreen } from './GameScreen'

let root: Root | undefined
let host: HTMLElement | undefined
const originalFetch = globalThis.fetch

afterEach(async function () {
  await act(async () => {
    try {
      root?.unmount()
    } catch {
      // A sheet's portal can go before its root; the page is torn down.
    }
  })
  root = undefined
  host?.remove()
  host = undefined
  globalThis.fetch = originalFetch
})

const node = (label: string, role?: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(
    role == null
      ? `[aria-label="${label}"]`
      : `[aria-label="${label}"][role="${role}"]`
  )
async function settle(times = 4): Promise<void> {
  for (let i = 0; i < times; i++)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0))
    })
}
/** Longer than what comes and goes in the screen takes. */
async function eased(milliseconds = 300): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, milliseconds))
  })
}
/** Longer than a sheet takes to leave. */
const SHEET_MS = 700
async function click(label: string, role?: string): Promise<void> {
  const found = node(label, role)
  expect(found, label).not.equals(null)
  await act(async () => {
    found!.click()
  })
  await eased()
}
async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (check()) return
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10))
    })
  }
  throw new Error(`Timed out waiting for ${what}`)
}
const saveDisabled = (): boolean =>
  node('Save Rosters')?.getAttribute('aria-disabled') === 'true'

/** Nine players a side, fielding P to RF in batting order. */
function roster(teamId: string): RosterEntry[] {
  const first = teamId === 'away' ? 101 : 201
  return POSITIONS.map((position, i) =>
    asRosterEntry({
      userId: userIdOfGumbo(first + i),
      gumboId: first + i,
      shortName: `${teamId === 'away' ? 'Owl' : 'Hawk'} ${i + 1}`,
      jersey: String(i + 1),
      positions: [position],
      isPlayer: true,
      role: 'member',
      section: 'player',
      staffRoles: [],
      inheritedFrom: null
    })
  )
}

const NO_LINEUP: Lineup = {
  batters: [],
  defense: Object.fromEntries(
    POSITIONS.map(position => [position, null])
  ) as Lineup['defense']
}
function lineups(digest: string, held: boolean): GameLineupsResponse {
  const side = (
    teamId: string,
    teamName: string
  ): GameLineupsResponse['home'] => ({
    teamId,
    teamName,
    start: null,
    changes: [],
    current: held ? NO_LINEUP : null
  })
  return {
    away: side('away', 'Owls'),
    home: side('home', 'Hawks'),
    digest
  }
}

const NO_DICTATION: Health = {
  status: 'ok',
  version: '',
  database: 'ok',
  migrations: 0,
  dictation: false,
  dictationModels: []
}

/** His side's plan as `GET /games/:gameId/plans` answers it, none saved. */
const HOME_PLAN: SidePlan = {
  teamId: 'home',
  plan: null,
  rules: null,
  sameDay: EMPTY_PLAN_SAME_DAY
}

/** The server, as the screen asks it things: what it was asked, and sent. */
interface Server {
  client: TeamStationClient
  saved: SaveLineupsBody[]
  /** Each game plan saved, and every save of either kind in order. */
  savedPlans: GamePlan[]
  writes: string[]
  plans: GamePlansResponse
  reads: { events: number; boxScore: number; lineups: number }
  game: NamedGameDetail
  answer: (body: SaveLineupsBody) => Promise<GameLineupsResponse>
  /**
   * Whether a save is refused as the server refuses it, without every
   * available roster player and game guest of its side. Off only where a
   * test fields somebody it does not give this fake's rosters or guests.
   */
  checksLineups: boolean
}
function server(game: Partial<NamedGameDetail> = {}): Server {
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  const held: Server = {
    client,
    saved: [],
    savedPlans: [],
    writes: [],
    plans: { away: null, home: HOME_PLAN },
    reads: { events: 0, boxScore: 0, lineups: 0 },
    game: {
      ...gameFixture,
      canScore: false,
      coachSides: ['home'],
      assignedRoles: { away: ['coach'], home: ['coach'] },
      ...game
    },
    answer: async () => lineups('mine', true),
    checksLineups: true
  }
  client.game = async () => held.game
  client.roster = async teamId => roster(teamId)
  client.defaultLineup = async () => ({
    lineup: null,
    fromGameId: null,
    setAt: null
  })
  client.gameEvents = async () => {
    held.reads.events++
    return { plays: [], currentPlay: null }
  }
  client.gameLineups = async () => {
    held.reads.lineups++
    return lineups('first', false)
  }
  client.boxScore = async () => {
    held.reads.boxScore++
    return { batting: [], pitching: [], stats: undefined }
  }
  client.health = async () => NO_DICTATION
  client.saveLineups = async (_gameId, body) => {
    if (held.checksLineups) await refuseIncomplete(held, body)
    held.saved.push(body)
    held.writes.push('lineups')
    return await held.answer(body)
  }
  client.gamePlans = async () => held.plans
  client.saveGamePlan = async (_gameId, teamId, plan) => {
    held.savedPlans.push(plan)
    held.writes.push('plan')
    const side = { ...HOME_PLAN, ...held.plans.home, teamId, plan }
    held.plans = { ...held.plans, home: side }
    return side
  }
  return held
}

/**
 * Refuses a lineup as `POST /games/:gameId/lineups` does: a side's lineup
 * must hold every available roster player and game guest of it, no more.
 */
async function refuseIncomplete(
  held: Server,
  body: SaveLineupsBody
): Promise<void> {
  const game = held.game
  const client = held.client
  const teamId = body.side === 'home' ? game.homeTeamId : game.awayTeamId
  const required = new Set([
    ...(await client.roster(teamId))
      .filter(
        row =>
          row.isPlayer &&
          row.gumboId != null &&
          !(game.unrostered?.[body.side] ?? []).includes(row.gumboId)
      )
      .map(row => row.gumboId),
    ...(game.guestPlayers?.[body.side] ?? []).map(row => row.gumboId)
  ])
  const sent = body.players.map(player => player.gumboId)
  if (
    sent.length !== required.size ||
    sent.some(id => id == null || !required.has(id))
  )
    throw new HttpError(
      'badRequest',
      'The lineup must include every available roster player and game guest'
    )
}

/** The game socket, as a test sends to it. */
class FakeChanges implements GameChanges {
  readonly listeners = new Set<(event: GameSocketEvent) => void>()
  subscribe(
    _gameId: string,
    listener: (event: GameSocketEvent) => void
  ): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  async emit(event: GameSocketEvent): Promise<void> {
    await act(async () => {
      for (const listener of [...this.listeners]) listener(event)
    })
    await settle()
  }

  async change(
    kind: 'lineups' | 'playEdits',
    digest = '',
    count = 1
  ): Promise<void> {
    const event = {
      type: 'change',
      gameId: 'g1',
      kind,
      at: '2026-10-12T12:00:00Z',
      data: { digest }
    } as unknown as GameSocketEvent
    // A burst of the same notice arrives back to back, in one turn.
    await act(async () => {
      for (let at = 0; at < count; at++)
        for (const listener of [...this.listeners]) listener(event)
    })
    await settle()
  }

  /** A save of a team's game plan, announced. */
  async plans(teamId: string): Promise<void> {
    await this.emit({
      type: 'change',
      gameId: 'g1',
      kind: 'plans',
      at: '2026-10-12T12:00:00Z',
      data: { teamId }
    } as unknown as GameSocketEvent)
  }
}

/** A quarter of what a sheet takes to go, where no animation ends. */
let dismissMs = 0
async function render(element: React.ReactElement): Promise<void> {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(
      <ThemeProvider>
        <ModalPresenceProvider presence={createModalPresence(dismissMs)}>
          <GestureHandlerRootView>{element}</GestureHandlerRootView>
        </ModalPresenceProvider>
      </ThemeProvider>
    )
  })
  await settle()
}

async function coach(
  held: Server,
  props: Partial<React.ComponentProps<typeof CoachGameScreen>> = {}
): Promise<{ exits: () => number }> {
  let exits = 0
  await render(
    <CoachGameScreen
      client={held.client}
      gameId="g1"
      teamId="home"
      onExit={() => {
        exits++
      }}
      {...props}
    />
  )
  await waitFor(() => node('Save Rosters') != null, 'the roster screen')
  return { exits: () => exits }
}

/** Takes the first batter out of the lineup: a change staged by hand. */
async function stageChange(): Promise<string> {
  await click('Lineup', 'tab')
  const remove = document.querySelector<HTMLElement>('[aria-label^="Remove "]')
  expect(remove).not.equals(null)
  const label = remove!.getAttribute('aria-label')!
  await act(async () => {
    remove!.click()
  })
  await eased()
  return label
}

/**
 * A game under way, the visitors batting with their leadoff on first, so a
 * pinch runner can be staged. Saving him leaves the setup equal: a courtesy
 * runner keeps the order and the players.
 */
function gameUnderWay(): GameState {
  const initial = initialScoringState(
    createDevelopmentSession(gameFixture, roster('away'), roster('home'))
  )
  const fielder = initial.session.liveData.boxscore.teams.home.defense.RF!
  let live = completeMotions(
    scoringReducer(initial, {
      type: 'DICTATED',
      transcript: 'single to center',
      actions: [
        { type: 'ballInPlay', contact: 'swing', fielder },
        { type: 'result', eventType: 'single' }
      ]
    })
  )
  live = completeMotions(scoringReducer(live, { type: 'CLOSE_PLAY' }))
  return live.session
}

/** One sentence on the coach's microphone, and the server's reply to it. */
async function say(
  fake: FakeDictation,
  transcript: string,
  roster: Array<Record<string, unknown>>
): Promise<void> {
  const pointer = async (type: 'pointerdown' | 'pointerup'): Promise<void> => {
    await act(async () => {
      node('Dictation')!.dispatchEvent(
        new window.MouseEvent(type, { bubbles: true })
      )
    })
  }
  if (node('Dictation')!.getAttribute('aria-pressed') !== 'true') {
    await pointer('pointerdown')
    await pointer('pointerup')
    await waitFor(() => fake.sockets.length > 0, 'the dictation socket')
    await act(async () => {
      fake.socket().open()
    })
    await waitFor(
      () => document.body.textContent!.includes('Push to talk'),
      'dictation ready'
    )
  }
  await pointer('pointerdown')
  const start = fake.socket().frames.at(-1)!
  expect(start.kind).equals('start')
  await act(async () => {
    fake.socket().reply({ kind: 'transcript', id: start.id, text: '…' })
  })
  await pointer('pointerup')
  await act(async () => {
    fake.socket().reply({
      kind: 'actions',
      id: start.id,
      transcript,
      actions: [],
      roster,
      dropped: []
    })
  })
  await settle()
}

describe('Coach Game (U25)', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  /** His game, its opponent TBD until a lineup is saved. */
  function unfilled(): { held: Server; read: string[]; name: () => void } {
    const held = server()
    const read: string[] = []
    let filled = false
    held.client.game = async () =>
      filled
        ? held.game
        : { ...held.game, awayTeamId: null, awayTeamName: 'TBD' }
    held.client.roster = async teamId => {
      read.push(teamId)
      return roster(teamId)
    }
    const save = held.client.saveLineups.bind(held.client)
    held.client.saveLineups = async (gameId, body) => {
      filled = true
      return await save(gameId, body)
    }
    return {
      held,
      read,
      name: () => {
        filled = true
      }
    }
  }
  const asked = async (): Promise<void> => {
    await waitFor(
      () => (document.body.textContent ?? '').includes('The opponent is TBD'),
      'the open-side sheet'
    )
  }
  /** The spinner, while it is on show rather than fading out. */
  const spinner = (): HTMLElement | null => {
    const drawn = node('Loading game')
    return drawn?.closest('[aria-hidden="true"]') == null ? drawn : null
  }

  it('asks in the open-side sheet for a game whose opponent is TBD, reading no roster and saving nothing until answered (U7)', async () => {
    const { held, read } = unfilled()
    // A player marked unavailable or a guest added fills the open side as a
    // lineup does: neither is offered before the sheet is answered.
    const ungated: string[] = []
    held.client.setRostered = async () => {
      ungated.push('availability')
      throw new Error('availability changed behind the gate')
    }
    held.client.createGuestPlayer = async () => {
      ungated.push('guest')
      throw new Error('guest added behind the gate')
    }
    const changes = new FakeChanges()
    await render(
      <CoachGameScreen
        client={held.client}
        gameId="g1"
        teamId="home"
        socket={changes}
        onOpenGameSettings={() => undefined}
        onExit={() => undefined}
      />
    )
    await asked()
    expect(document.body.textContent).includes(
      'Choose the team in Game Settings before you set a lineup.'
    )
    expect(spinner()).equals(null)
    expect(node('Save Rosters')).equals(null)
    expect(read).deep.equals([])
    expect(held.saved).deep.equals([])
    // No roster editor, with its availability switches and guests, stands
    // behind the sheet, so nothing reached either write.
    expect(ungated).deep.equals([])
    // The sheet follows the game on his socket, beside the screen itself.
    const listening = changes.listeners.size
    // His own side's lineup as his editor would first save it, every Hawk
    // on the roster, is the one write a coach may make, and the one the
    // server takes: it fills the open side, and the filled game's editor
    // loads.
    await click('Set lineup against TBD')
    await waitFor(() => node('Save Rosters') != null, 'the roster screen')
    expect(listening).greaterThan(1)
    expect(
      held.saved.map(body => [
        body.side,
        body.players.map(player => player.gumboId)
      ])
    ).deep.equals([['home', roster('home').map(row => row.gumboId)]])
    expect(held.saved[0].battingOrder).has.length(9)
    expect(read).includes('away')
    expect(read).includes('home')
  })
  it('saves no lineup while the team’s default cannot be read, and the roster’s order once there is none', async () => {
    const { held } = unfilled()
    held.client.defaultLineup = async () => {
      throw new Error('The default lineup could not load')
    }
    await render(
      <CoachGameScreen
        client={held.client}
        gameId="g1"
        teamId="home"
        onExit={() => undefined}
      />
    )
    await asked()
    await click('Set lineup against TBD')
    await waitFor(
      () =>
        (document.body.textContent ?? '').includes(
          'The default lineup could not load'
        ),
      'the sheet’s line'
    )
    expect(held.saved).deep.equals([])
    expect(node('Save Rosters')).equals(null)
    // The server answers that the team has none.
    held.client.defaultLineup = async () => ({
      lineup: null,
      fromGameId: null,
      setAt: null
    })
    await click('Set lineup against TBD')
    await waitFor(() => node('Save Rosters') != null, 'the roster screen')
    expect(held.saved).has.length(1)
    expect(held.saved[0].openSides).deep.equals(['away'])
    expect(
      held.saved[0].battingOrder.map(at => held.saved[0].players[at].gumboId)
    ).deep.equals(
      roster('home')
        .slice(0, held.saved[0].battingOrder.length)
        .map(row => row.gumboId)
    )
  })
  for (const [label, event] of [
    ['Choose team', 'settings'],
    ['Cancel', 'exit']
  ] as const)
    it(`leaves the open-side sheet by ${label}, saving nothing (U7)`, async () => {
      const { held } = unfilled()
      const events: string[] = []
      await render(
        <CoachGameScreen
          client={held.client}
          gameId="g1"
          teamId="home"
          onOpenGameSettings={() => events.push('settings')}
          onExit={() => events.push('exit')}
        />
      )
      await asked()
      await click(label)
      expect(events).deep.equals([event])
      expect(held.saved).deep.equals([])
    })
  it('fades between the spinner, the sheet and the editor, his team’s name coming in the header (U7)', async () => {
    const { held } = unfilled()
    const waiting: Array<() => void> = []
    const answer = held.client.game.bind(held.client)
    held.client.game = async gameId => {
      await new Promise<void>(resolve => {
        waiting.push(resolve)
      })
      return await answer(gameId)
    }
    const answerAll = async (): Promise<void> => {
      await act(async () => {
        for (const give of waiting.splice(0)) give()
      })
      await settle()
    }
    const heading = (): Element =>
      document.querySelector('[data-testid="Coach header"] [role="heading"]')!
    await render(
      <CoachGameScreen
        client={held.client}
        gameId="g1"
        teamId="home"
        onExit={() => undefined}
      />
    )
    expect(spinner()).not.equals(null)
    const unread = heading()
    expect(unread.textContent).equals('')
    await answerAll()
    await asked()
    // It gives way to the sheet over nothing (`HeldLayers`).
    await waitFor(() => node('Loading game') == null, 'the spinner gone')
    // Another phone fills the side: the sheet leaves, and the spinner is
    // back while the game is read.
    await answerAll()
    held.client.game = async () => {
      await new Promise<void>(resolve => {
        waiting.push(resolve)
      })
      return held.game
    }
    await click('Set lineup against TBD')
    await answerAll()
    await waitFor(() => spinner() != null, 'the spinner again')
    expect(document.body.textContent).not.includes('The opponent is TBD')
    await answerAll()
    await waitFor(() => node('Save Rosters') != null, 'the roster screen')
    await waitFor(() => node('Loading game') == null, 'the spinner gone again')
    expect(held.saved).deep.equals([])
    expect(heading().textContent).equals('Hawks')
    expect(heading()).not.equals(unread)
    expect(propsAround(heading(), 'exiting')).include({
      entering: FADE_IN,
      exiting: FADE_OUT
    })
  })
  it('saves his team’s lineup on the side it plays now, swapped while the sheet is up (U7)', async () => {
    const { held } = unfilled()
    await render(
      <CoachGameScreen
        client={held.client}
        gameId="g1"
        teamId="home"
        onExit={() => undefined}
      />
    )
    await asked()
    held.game = {
      ...held.game,
      homeTeamId: 'away',
      homeTeamName: 'Owls',
      awayTeamId: 'home',
      awayTeamName: 'Hawks',
      coachSides: ['away']
    }
    held.client.game = async () =>
      held.saved.length > 0
        ? held.game
        : { ...held.game, homeTeamId: null, homeTeamName: 'TBD' }
    await click('Set lineup against TBD')
    await waitFor(() => held.saved.length > 0, 'the save')
    expect(
      held.saved.map(body => [
        body.side,
        body.players.map(player => player.gumboId)
      ])
    ).deep.equals([['away', roster('home').map(row => row.gumboId)]])
  })
  it('saves nothing once his team plays in the game no more (U7)', async () => {
    const { held } = unfilled()
    await render(
      <CoachGameScreen
        client={held.client}
        gameId="g1"
        teamId="home"
        onExit={() => undefined}
      />
    )
    await asked()
    held.client.game = async () => ({
      ...held.game,
      homeTeamId: 'other',
      awayTeamId: null,
      awayTeamName: 'TBD',
      coachSides: []
    })
    await click('Set lineup against TBD')
    await waitFor(
      () =>
        (document.body.textContent ?? '').includes(
          'Only a coach or assistant of this team can coach it here.'
        ),
      'the refusal'
    )
    expect(document.body.textContent).not.includes('The opponent is TBD')
    expect(held.saved).deep.equals([])
  })
  it('reads the game again when shown again after Choose team, and leaves an open lineup alone (U7)', async () => {
    const { held, name } = unfilled()
    let settings = 0
    let opens = 0
    const games = new DevelopmentScoringSource()
    const source = {
      open: async (...args: Parameters<typeof games.open>) => {
        opens++
        return await games.open(...args)
      }
    }
    const screen = (shown: boolean): React.ReactElement => (
      <SceneShownProvider value={shown}>
        <CoachGameScreen
          client={held.client}
          gameId="g1"
          teamId="home"
          source={source}
          onOpenGameSettings={() => settings++}
          onExit={() => undefined}
        />
      </SceneShownProvider>
    )
    const show = async (shown: boolean): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <GestureHandlerRootView>{screen(shown)}</GestureHandlerRootView>
          </ThemeProvider>
        )
      })
      await settle()
    }
    await render(screen(true))
    await asked()
    await click('Choose team')
    expect(settings).equals(1)
    await show(false)
    // No team was named: the sheet asks again.
    await show(true)
    await asked()
    await click('Choose team')
    expect(settings).equals(2)
    await show(false)
    name()
    await show(true)
    await waitFor(() => node('Save Rosters') != null, 'the roster screen')
    expect(held.saved).deep.equals([])
    expect(opens).equals(1)
    const editor = node('Save Rosters')
    await show(false)
    await show(true)
    await settle(20)
    expect(opens).equals(1)
    expect(node('Save Rosters')).equals(editor)
  })
  it('asks again when shown again after Choose team and the stored game answers at once (U7)', async () => {
    const { held } = unfilled()
    let settings = 0
    const screen = (shown: boolean): React.ReactElement => (
      <SceneShownProvider value={shown}>
        <CoachGameScreen
          client={held.client}
          gameId="g1"
          teamId="home"
          onOpenGameSettings={() => settings++}
          onExit={() => undefined}
        />
      </SceneShownProvider>
    )
    const presence = createModalPresence(dismissMs)
    // The tree `render` draws, so the screen stays the one it drew.
    const show = (shown: boolean): void => {
      root!.render(
        <ThemeProvider>
          <ModalPresenceProvider presence={presence}>
            <GestureHandlerRootView>{screen(shown)}</GestureHandlerRootView>
          </ModalPresenceProvider>
        </ThemeProvider>
      )
    }
    await render(screen(true))
    await asked()
    await click('Choose team')
    expect(settings).equals(1)
    await act(async () => {
      show(false)
    })
    await settle()
    // Drawn as the app draws it, not by `act`, which draws the screen
    // without a sheet before the read can answer.
    const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    const acting = environment.IS_REACT_ACT_ENVIRONMENT
    try {
      environment.IS_REACT_ACT_ENVIRONMENT = false
      show(true)
      await new Promise(resolve => setTimeout(resolve, 60))
    } finally {
      environment.IS_REACT_ACT_ENVIRONMENT = acting
    }
    await asked()
    // The sheet that asks works: it is not the last one, its way out taken.
    await click('Choose team')
    expect(settings).equals(2)
    expect(held.saved).deep.equals([])
  })
  it("leaves the browser's Back to the screen over it, which lands on it (U7)", async () => {
    const { held } = unfilled()
    const routes: string[] = []
    const Observer = (): null => {
      useBrowserBack(route => {
        routes.push(route.name)
      })
      return null
    }
    const back = async (): Promise<void> => {
      await act(async () => {
        window.history.back()
        await new Promise(resolve => setTimeout(resolve, 60))
      })
    }
    const screen = (shown: boolean): React.ReactElement => (
      <SceneShownProvider value={shown}>
        <Observer />
        <CoachGameScreen
          client={held.client}
          gameId="g1"
          teamId="home"
          onExit={() => undefined}
        />
      </SceneShownProvider>
    )
    showRoute({ name: 'game', gameId: 'g1' }, true)
    showRoute({ name: 'coachGame', gameId: 'g1', teamId: 'home' })
    showRoute({ name: 'gameSettings', gameId: 'g1' })
    await render(screen(false))
    await back()
    expect(routes).deep.equals(['coachGame'])
    // On show, its own Back goes to the game's Box score.
    showRoute({ name: 'gameSettings', gameId: 'g1' })
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <GestureHandlerRootView>{screen(true)}</GestureHandlerRootView>
        </ThemeProvider>
      )
    })
    await back()
    expect(routes).deep.equals(['coachGame', 'game'])
  })
  it('tells a coach of neither named side he does not coach a game whose opponent is TBD', async () => {
    const held = server({ coachSides: [] })
    held.client.game = async () => ({
      ...held.game,
      awayTeamId: null,
      awayTeamName: 'TBD'
    })
    await render(
      <CoachGameScreen
        client={held.client}
        gameId="g1"
        teamId="home"
        onExit={() => undefined}
      />
    )
    await waitFor(
      () =>
        (document.body.textContent ?? '').includes(
          'Only a coach or assistant of this team can coach it here.'
        ),
      'the refusal'
    )
    expect(document.body.textContent).not.includes('The opponent is TBD')
    expect(held.saved).deep.equals([])
  })
  it('keeps availability switches live while a lineup save is still out (U40)', async () => {
    const held = server()
    const save = held.client.saveLineups.bind(held.client)
    let finish!: () => void
    held.client.saveLineups = async (...args) => {
      await new Promise<void>(resolve => {
        finish = resolve
      })
      return await save(...args)
    }
    await coach(held)
    await stageChange()
    await click('Save Rosters')
    await click('Roster', 'tab')
    const toggle = (): HTMLInputElement =>
      document.querySelector<HTMLInputElement>(
        `[data-testid="Rostered ${userIdOfGumbo(201)}"] input`
      )!
    expect(toggle().disabled).equals(false)
    await act(async () => {
      finish()
    })
    await settle()
    expect(toggle().disabled).equals(false)
  })

  it('keeps a failed switch unchanged, removes a player on success and restores him unplaced', async () => {
    const guest = asRosterEntry({
      ...roster('home')[0],
      userId: userIdOfGumbo(901),
      gumboId: 901,
      shortName: 'Babe Ruth',
      jersey: '99'
    })
    const held = server({
      guests: { away: [], home: [901] },
      guestPlayers: { away: [], home: [guest] }
    })
    let refuse = true
    const calls: Array<{ side: string; userId: string; rostered: boolean }> = []
    held.client.setRostered = async (_id, body) => {
      calls.push(body)
      if (refuse)
        throw new HttpError('conflict', 'Finish the current play first')
      held.game = {
        ...held.game,
        unrostered: {
          away: [],
          home: body.rostered
            ? []
            : [roster('home').find(row => row.userId === body.userId)!.gumboId!]
        }
      }
      return held.game.unrostered
    }
    await coach(held)
    await click('Roster', 'tab')
    const toggle = (): HTMLInputElement =>
      document.querySelector<HTMLInputElement>(
        `[data-testid="Rostered ${userIdOfGumbo(201)}"] input`
      )!
    expect(
      document.querySelectorAll('input[aria-label="Rostered for this game"]')
    ).length(9)
    expect(toggle().checked).equals(true)
    await act(async () => {
      toggle().click()
    })
    await settle()
    expect(toggle().checked).equals(true)
    expect(document.body.textContent).includes('Finish the current play first')
    await click('Lineup', 'tab')
    expect(node('Remove Hawk 1')).not.equals(null)
    await click('Roster', 'tab')
    refuse = false
    await act(async () => {
      toggle().click()
    })
    await settle()
    expect(toggle().checked).equals(false)
    await click('Lineup', 'tab')
    expect(node('Remove Hawk 1')).equals(null)
    expect(node('Add Hawk 1 to Lineup')).equals(null)
    await click('Defense', 'tab')
    expect(
      document.querySelector('[data-testid="Defense roster grid"]')!.textContent
    ).not.includes('Hawk 1')
    await click('Roster', 'tab')
    await act(async () => {
      toggle().click()
    })
    await settle()
    expect(toggle().checked).equals(true)
    await click('Lineup', 'tab')
    expect(node('Add Hawk 1 to Lineup')).not.equals(null)
    expect(node('Remove Hawk 1')).equals(null)
    // His availability is saved already: Save waits for an edit.
    expect(saveDisabled()).equals(true)
    await click('Remove Hawk 2')
    await click('Save Rosters')
    const body = held.saved[0]
    const index = body.players.findIndex(player => player.gumboId === 201)
    expect(index).gte(0)
    expect(body.players.some(player => player.gumboId === 901)).equals(true)
    expect(body.battingOrder).not.includes(index)
    expect(Object.values(body.defense)).not.includes(index)
    expect(calls).deep.equals([
      { side: 'home', userId: userIdOfGumbo(201), rostered: false },
      { side: 'home', userId: userIdOfGumbo(201), rostered: false },
      { side: 'home', userId: userIdOfGumbo(201), rostered: true }
    ])
  })

  it('keeps both of two quick switches when the later one is answered first', async () => {
    const held = server()
    let answerFirst!: () => void
    held.client.setRostered = async (_id, body) => {
      if (body.userId === userIdOfGumbo(201)) {
        await new Promise<void>(resolve => {
          answerFirst = resolve
        })
        return { away: [], home: [201] }
      }
      return { away: [], home: [201, 202] }
    }
    await coach(held)
    await click('Roster', 'tab')
    const toggle = (gumboId: number): HTMLInputElement =>
      document.querySelector<HTMLInputElement>(
        `[data-testid="Rostered ${userIdOfGumbo(gumboId)}"] input`
      )!
    await act(async () => {
      toggle(201).click()
    })
    await settle()
    await act(async () => {
      toggle(202).click()
    })
    await settle()
    // The first change's answer, made before the second, comes last.
    await act(async () => {
      answerFirst()
    })
    await settle()
    expect(toggle(201).checked).equals(false)
    expect(toggle(202).checked).equals(false)
    await click('Lineup', 'tab')
    expect(node('Remove Hawk 2')).equals(null)
  })

  it('undoes only the refused one of two quick switches, keeping the other', async () => {
    const held = server()
    let refuseFirst!: () => void
    held.client.setRostered = async (_id, body) => {
      if (body.userId === userIdOfGumbo(201)) {
        await new Promise<void>(resolve => {
          refuseFirst = resolve
        })
        throw new HttpError('conflict', 'Finish the current play first')
      }
      held.game = {
        ...held.game,
        unrostered: { away: [], home: body.rostered ? [] : [202] }
      }
      return held.game.unrostered
    }
    await coach(held)
    await click('Roster', 'tab')
    const toggle = (gumboId: number): HTMLInputElement =>
      document.querySelector<HTMLInputElement>(
        `[data-testid="Rostered ${userIdOfGumbo(gumboId)}"] input`
      )!
    await act(async () => {
      toggle(201).click()
    })
    await settle()
    await act(async () => {
      toggle(202).click()
    })
    await settle()
    // The second is answered first: the server's lists are shown.
    expect(toggle(202).checked).equals(false)
    await act(async () => {
      refuseFirst()
    })
    await settle()
    expect(document.body.textContent).includes('Finish the current play first')
    // The refused one is back, in his slot; the other stays off.
    expect(toggle(201).checked).equals(true)
    expect(toggle(202).checked).equals(false)
    await click('Lineup', 'tab')
    expect(node('Remove Hawk 1')).not.equals(null)
    expect(node('Remove Hawk 2')).equals(null)
  })

  it("renames a corrected game-only player's account once, before the lineup is saved", async () => {
    const guest = asRosterEntry({
      ...roster('home')[0],
      userId: userIdOfGumbo(901),
      gumboId: 901,
      shortName: 'Babe Ruth',
      nameDetails: {
        firstName: 'Babe',
        lastName: 'Ruth',
        displayName: 'Babe Ruth'
      },
      jersey: '99'
    })
    const held = server({
      guests: { away: [], home: [901] },
      guestPlayers: { away: [], home: [guest] }
    })
    const calls: string[] = []
    const renames: unknown[] = []
    held.client.renameGuestPlayer = async (gameId, userId, name, gumboId) => {
      calls.push('rename')
      renames.push({ gameId, userId, name, gumboId })
      return { ...guest, shortName: `${name.firstName} ${name.lastName}` }
    }
    const answer = held.answer
    held.answer = async body => {
      calls.push('lineups')
      return await answer(body)
    }
    await coach(held)
    await click('Roster', 'tab')
    await act(async () => {
      document
        .querySelector<HTMLElement>('[aria-label*="game-only player"]')!
        .click()
    })
    await settle()
    const input = document.querySelector<HTMLInputElement>(
      '[aria-label="First Name"]'
    )!
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value'
      )!.set!.call(input, 'George')
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    await click('Save Player')
    await click('Save Rosters')
    await settle()
    expect(renames).deep.equals([
      {
        gameId: 'g1',
        userId: userIdOfGumbo(901),
        name: { firstName: 'George', lastName: 'Ruth' },
        gumboId: 901
      }
    ])
    expect(calls.slice(0, 2)).deep.equals(['rename', 'lineups'])
  })

  it('saves no lineup when the rename is refused, and says why', async () => {
    const guest = asRosterEntry({
      ...roster('home')[0],
      userId: userIdOfGumbo(901),
      gumboId: 901,
      shortName: 'Babe Ruth',
      jersey: '99'
    })
    const held = server({
      guests: { away: [], home: [901] },
      guestPlayers: { away: [], home: [guest] }
    })
    held.client.renameGuestPlayer = async () => {
      throw new HttpError('forbidden', 'This player can sign in')
    }
    await coach(held)
    await click('Roster', 'tab')
    await act(async () => {
      document
        .querySelector<HTMLElement>('[aria-label*="game-only player"]')!
        .click()
    })
    await settle()
    const input = document.querySelector<HTMLInputElement>(
      '[aria-label="First Name"]'
    )!
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value'
      )!.set!.call(input, 'George')
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    await click('Save Player')
    await click('Save Rosters')
    await settle()
    expect(held.saved).deep.equals([])
    expect(document.body.textContent).includes('This player can sign in')
  })

  this.timeout(20000)

  it('draws its own chevron and his team’s name on the right, over a Box Score pill on its own row above Roster, Lineup, Defense and Plan', async function () {
    const held = server()
    await coach(held)
    expect(node('Back', 'button')).not.equals(null)
    const header = document.querySelector<HTMLElement>(
      '[data-testid="Coach header"] [role="heading"]'
    )!
    expect(header.textContent).equals('Hawks')
    expect(getComputedStyle(header).textAlign).equals('right')
    for (const tab of ['Box Score', 'Roster', 'Lineup', 'Defense', 'Plan'])
      expect(node(tab, 'tab'), tab).not.equals(null)
    // Box Score is a pill of its own, on the row above the other three, and
    // he opens on it with none of them chosen.
    const pill = document.querySelector<HTMLElement>(
      '[data-testid="Box Score pill"]'
    )!
    expect(pill).equals(node('Box Score', 'tab'))
    const tabs = node('Roster', 'tab')!.parentElement!
    expect(tabs.contains(pill)).equals(false)
    expect(
      [...tabs.querySelectorAll('[role="tab"]')].map(tab =>
        tab.getAttribute('aria-label')
      )
    ).deep.equals(['Roster', 'Lineup', 'Defense', 'Plan'])
    expect(
      pill.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    expect(pill.getAttribute('aria-selected')).equals('true')
    for (const tab of ['Roster', 'Lineup', 'Defense', 'Plan'])
      expect(node(tab, 'tab')!.getAttribute('aria-selected'), tab).equals(
        'false'
      )
    const thumb = (): string =>
      tabs.querySelector<HTMLElement>('[data-testid="Roster selector thumb"]')
        ?.style.opacity ?? '0'
    expect(thumb()).equals('0')
    expect(
      document.querySelector('[data-testid="Roster box score"]')
    ).not.equals(null)
    // His own team alone.
    expect(node('Away Team')).equals(null)
    expect(node('Home Team')).equals(null)
    expect(held.reads.boxScore).equals(1)
    // Nobody has saved his side's lineup, and he has changed nothing.
    expect(saveDisabled()).equals(true)
    // Lineup takes the choice from the pill.
    await click('Lineup', 'tab')
    expect(node('Lineup', 'tab')!.getAttribute('aria-selected')).equals('true')
    expect(pill.getAttribute('aria-selected')).equals('false')
    expect(thumb()).equals('1')
    await click('Box Score', 'tab')
    expect(pill.getAttribute('aria-selected')).equals('true')
    expect(node('Lineup', 'tab')!.getAttribute('aria-selected')).equals('false')
  })

  it('offers Save on his default when a blind save left his side unseen', async function () {
    const held = server()
    const rows = roster('home')
    const person = (
      row: RosterEntry
    ): { gumboId: number; name: string; jersey: string } => ({
      gumboId: row.gumboId!,
      name: row.shortName,
      jersey: row.jersey ?? ''
    })
    const kept: Lineup = {
      batters: [...rows].reverse().map(person),
      defense: Object.fromEntries(
        POSITIONS.map((position, index) => [position, person(rows[index])])
      ) as Lineup['defense']
    }
    held.client.defaultLineup = async () => ({
      lineup: kept,
      fromGameId: 'earlier',
      setAt: '2026-01-01T00:00:00.000Z'
    })
    // The game already holds a lineup, the roster order the other coach stored.
    held.client.gameLineups = async () => {
      held.reads.lineups++
      return lineups('first', true)
    }
    const games = new DevelopmentScoringSource()
    await coach(held, {
      source: {
        open: async (game, away, home) => {
          const session = await games.open(game, away, home)
          const applied = session.apply({
            type: 'lineup',
            kind: 'roster',
            setup: setupOf(session.resumable().state),
            unseen: ['home']
          })
          expect(
            applied.problems,
            JSON.stringify(applied.problems)
          ).deep.equals([])
          await session.flush()
          return session
        }
      }
    })
    // No edit: Save is lit on the default, and saving writes that order.
    expect(saveDisabled()).equals(false)
    await click('Save Rosters')
    expect(held.saved).has.length(1)
    expect(held.saved[0].side).equals('home')
    expect(held.saved[0].players.map(player => player.gumboId)).deep.equals([
      201, 202, 203, 204, 205, 206, 207, 208, 209
    ])
    expect(held.saved[0].battingOrder).deep.equals([8, 7, 6, 5, 4, 3, 2, 1, 0])
  })

  it('shows the lineup being scored after the first pitch, when a blind save left his side unseen', async function () {
    const held = server()
    const rows = roster('home')
    const person = (
      row: RosterEntry
    ): { gumboId: number; name: string; jersey: string } => ({
      gumboId: row.gumboId!,
      name: row.shortName,
      jersey: row.jersey ?? ''
    })
    const kept: Lineup = {
      batters: [...rows].reverse().map(person),
      defense: Object.fromEntries(
        POSITIONS.map((position, index) => [position, person(rows[index])])
      ) as Lineup['defense']
    }
    held.client.defaultLineup = async () => ({
      lineup: kept,
      fromGameId: 'earlier',
      setAt: '2026-01-01T00:00:00.000Z'
    })
    held.client.gameLineups = async () => {
      held.reads.lineups++
      return lineups('first', true)
    }
    const games = new DevelopmentScoringSource()
    await coach(held, {
      source: {
        open: async (game, away, home) => {
          const session = await games.open(game, away, home)
          const applied = session.apply({
            type: 'lineup',
            kind: 'roster',
            setup: setupOf(session.resumable().state),
            unseen: ['home']
          })
          expect(
            applied.problems,
            JSON.stringify(applied.problems)
          ).deep.equals([])
          const pitched = session.apply({ type: 'pitch', call: 'B' })
          expect(
            pitched.problems,
            JSON.stringify(pitched.problems)
          ).deep.equals([])
          await session.flush()
          return session
        }
      }
    })
    const box =
      document.querySelector<HTMLElement>('[data-testid="Coach box score"]')
        ?.textContent ?? ''
    const hawks = box.slice(box.indexOf('Batting — Hawks'))
    expect(hawks.indexOf('Hawk 1'), 'leadoff').greaterThan(-1)
    expect(hawks.indexOf('Hawk 1')).lessThan(hawks.indexOf('Hawk 9'))
    expect(saveDisabled()).equals(true)
    await click('Lineup', 'tab')
    const order =
      document.querySelector<HTMLElement>('[aria-label="Batting lineup"]')
        ?.textContent ?? ''
    expect(order.indexOf('Hawk 1')).lessThan(order.indexOf('Hawk 9'))
    expect(held.saved).deep.equals([])
  })

  it('saves his side’s lineup by who each player is, and stays on the tab', async function () {
    const held = server()
    const games = new DevelopmentScoringSource()
    let session: ScoringSession | undefined
    await coach(held, {
      source: {
        open: async (game, away, home) => {
          session = await games.open(game, away, home)
          return session
        }
      }
    })
    const removed = await stageChange()
    const saveLineups = held.client.saveLineups.bind(held.client)
    // The save is written into the game the screen then reads back, as the
    // server's roster action is.
    held.client.saveLineups = async (gameId, body) => {
      const answer = await saveLineups(gameId, body)
      const live = session!
      const game = copyState(live.resumable().state)
      const team = game.liveData.boxscore.teams[body.side]
      team.battingOrder = body.battingOrder.flatMap(index => {
        const id = team.players[index]
        return id == null ? [] : [id]
      })
      for (const position of POSITIONS) {
        const index = body.defense[position]
        team.defense[position] =
          index == null ? null : (team.players[index] ?? null)
      }
      const applied = live.apply({
        type: 'lineup',
        kind: 'roster',
        setup: setupOf(game)
      })
      expect(applied.problems).deep.equals([])
      await live.flush()
      return answer
    }
    const save = node('Save Rosters')
    await click('Save Rosters')
    await waitFor(() => node(removed) == null, 'the saved lineup')
    // Redrawn in place: the editor is the one that was open.
    expect(node('Save Rosters')).equals(save)
    expect(held.saved).has.length(1)
    const body = held.saved[0]
    expect(body.side).equals('home')
    expect(body.base).equals('first')
    expect(body.players.map(player => player.gumboId)).deep.equals([
      201, 202, 203, 204, 205, 206, 207, 208, 209
    ])
    expect(body.players[0]).deep.include({ jersey: '1' })
    expect(body.battingOrder).deep.equals([1, 2, 3, 4, 5, 6, 7, 8])
    expect(body.defense).deep.include({ P: 0, C: 1, RF: 8 })
    expect(node(removed)).equals(null)
    expect(node('Lineup', 'tab')!.getAttribute('aria-selected')).equals('true')
    expect(node('Save Rosters')).not.equals(null)
  })

  it('keeps a Create Player sheet opened while a save is out, and draws the server’s lineup once it closes', async function () {
    const held = server()
    const games = new DevelopmentScoringSource()
    let session: ScoringSession | undefined
    await coach(held, {
      source: {
        open: async (game, away, home) => {
          session = await games.open(game, away, home)
          return session
        }
      }
    })
    await stageChange()
    let answer!: () => void
    const answered = new Promise<void>(resolve => {
      answer = resolve
    })
    const saveLineups = held.client.saveLineups.bind(held.client)
    // The server keeps the save with its first two batters the other way
    // round, so what the screen reads back differs from what it drew.
    held.client.saveLineups = async (gameId, body) => {
      await answered
      const saved = await saveLineups(gameId, body)
      const live = session!
      const game = copyState(live.resumable().state)
      const team = game.liveData.boxscore.teams[body.side]
      team.battingOrder = body.battingOrder.flatMap(index => {
        const id = team.players[index]
        return id == null ? [] : [id]
      })
      team.battingOrder = [
        team.battingOrder[1],
        team.battingOrder[0],
        ...team.battingOrder.slice(2)
      ]
      expect(
        live.apply({ type: 'lineup', kind: 'roster', setup: setupOf(game) })
          .problems
      ).deep.equals([])
      await live.flush()
      return saved
    }
    const lineup = (): string[] =>
      [...document.querySelectorAll('[aria-label^="Reorder "]')].map(
        n => n.getAttribute('aria-label') ?? ''
      )
    await click('Save Rosters')
    const drawn = lineup()
    await click('Create Player')
    expect(node('First Name')).not.equals(null)
    answer()
    await settle()
    await settle()
    // The coach's sheet stays over the lineup as he saved it.
    expect(node('First Name')).not.equals(null)
    expect(lineup()).deep.equals(drawn)
    const cancels = document.querySelectorAll<HTMLElement>(
      '[aria-label="Cancel"]'
    )
    await act(async () => {
      cancels[cancels.length - 1].click()
    })
    await eased(SHEET_MS)
    expect(node('First Name')).equals(null)
    // Closed with nothing made: the server's lineup is drawn.
    await waitFor(
      () => lineup()[0] === drawn[1] && lineup()[1] === drawn[0],
      'the server’s order'
    )
  })

  it('shows the game’s refusal and keeps the staged change', async function () {
    const held = server()
    held.answer = async () => {
      throw new HttpError('conflict', 'Finish the current play first')
    }
    await coach(held)
    const removed = await stageChange()
    await click('Save Rosters')
    await waitFor(
      () =>
        document.body.textContent!.includes('Finish the current play first'),
      'the refusal'
    )
    expect(node(removed)).equals(null)
    expect(saveDisabled()).equals(false)
    held.answer = async () => {
      throw new Error('offline')
    }
    await click('Save Rosters')
    await waitFor(
      () => document.body.textContent!.includes('Unable to save the lineup'),
      'the failure'
    )
  })

  it('keeps a later save on screen when an earlier one is refused, and reads the server’s lineups', async function () {
    const held = server()
    let refuse!: () => void
    let first = true
    const answer = held.answer
    held.answer = async body => {
      if (first) {
        first = false
        await new Promise<void>(resolve => {
          refuse = resolve
        })
        throw new HttpError('conflict', 'Finish the current play first')
      }
      return await answer(body)
    }
    await coach(held)
    const removed = await stageChange()
    await click('Save Rosters')
    await stageChange()
    await click('Save Rosters')
    await settle()
    const reads = held.reads.events
    await act(async () => {
      refuse()
    })
    await waitFor(
      () =>
        document.body.textContent!.includes('Finish the current play first'),
      'the refusal'
    )
    await settle()
    // The first save's draft is not staged again over the later one: the
    // server's lineups are read in, with the player it removed.
    await waitFor(
      () => held.reads.events > reads && node('Loading game') == null,
      'the game read again'
    )
    await click('Lineup', 'tab')
    await waitFor(() => node(removed) != null, 'the server’s lineups')
  })

  it('saves a staged pinch runner onto a clean draft at once, and stages it again when the save is refused', async function () {
    const held = server({ coachSides: ['away'] })
    // The runner comes off a bench this fake's roster does not hold.
    held.checksLineups = false
    held.client.health = dictatingHealth
    // After the save lands, a later read of the lineups is the saved one.
    let savedLineup = false
    held.client.gameLineups = async () => {
      held.reads.lineups++
      return lineups(savedLineup ? 'saved' : 'first', savedLineup)
    }
    const fake = fakeDictation()
    const screen = await coach(held, {
      teamId: 'away',
      source: {
        open: async () => {
          // Number 2 is up to bat; the runner comes off the coach's bench.
          const game = copyState(gameUnderWay())
          addDevelopmentPlayer(game, 'away', 9000000, 'Owl 10', '10')
          return ScoringSession.start(memoryStore(), 'g1', game)
        }
      },
      dictation: {
        openSocket: fake.openSocket,
        openMicrophone: fake.openMicrophone,
        tapMs: 0,
        tailMs: 0
      }
    })
    await say(fake, 'Number 10 runs for the runner on first', [
      { type: 'pinchRunner', player: { jersey: '10' }, base: '1B' }
    ])
    expect(node('Dictation chat')).not.equals(null)
    const line = document.querySelector('[data-testid="Roster chat line"]')
    expect(line?.textContent ?? '', document.body.textContent ?? '').includes(
      'runs for'
    )
    expect(saveDisabled()).equals(false)
    held.answer = async () => {
      throw new HttpError('conflict', 'Finish the current play first')
    }
    await click('Save Rosters')
    await waitFor(
      () =>
        document.body.textContent!.includes('Finish the current play first'),
      'the refusal'
    )
    expect(held.saved[0].runners).has.length(1)
    // The refused change is staged again over the game as it was.
    expect(saveDisabled()).equals(false)
    held.answer = async () => {
      savedLineup = true
      return lineups('saved', true)
    }
    await click('Save Rosters')
    await waitFor(() => saveDisabled(), 'a clean draft')
    expect(held.saved[1].runners).has.length(1)
    expect(node('Dictation chat')).equals(null)
    await click('Back')
    expect(screen.exits()).equals(1)
    expect(document.body.textContent).not.includes('Save or Discard Changes')
  })

  it('keeps a saved change when the read Cancel sent answers after it', async function () {
    const held = server()
    await coach(held)
    await stageChange()
    const read = held.client.gameEvents.bind(held.client)
    let answerRead: () => void = () => undefined
    held.client.gameEvents = async (...asked) => {
      await new Promise<void>(resolve => {
        answerRead = resolve
      })
      return await read(...asked)
    }
    await click('Cancel')
    const removed = await stageChange()
    held.client.gameEvents = read
    held.answer = async () => await new Promise(() => undefined)
    await click('Save Rosters')
    await waitFor(() => held.saved.length === 1, 'the save')
    expect(node(removed)).equals(null)
    await act(async () => {
      answerRead()
    })
    await settle()
    expect(node(removed)).equals(null)
    expect(saveDisabled()).equals(true)
  })

  it('is not drawn again for each height a notice above the editor eases it past', async function () {
    let draws = 0
    await render(
      <React.Profiler
        id="screen"
        onRender={() => {
          draws++
        }}
      >
        <CoachGameScreen
          client={server().client}
          gameId="g1"
          teamId="home"
          onExit={() => undefined}
        />
      </React.Profiler>
    )
    await waitFor(() => node('Save Rosters') != null, 'the roster screen')
    await eased()
    type Box = HTMLElement & {
      __reactLayoutHandler?: (event: unknown) => void
    }
    // The editor's own box, which the notices leave the rest of the screen.
    let box: Box | null = document.querySelector<Box>(
      '[data-testid="Roster content"]'
    )!.parentElement
    while (box != null && box.__reactLayoutHandler == null)
      box = box.parentElement
    expect(box).not.equals(null)
    const heights = async (all: number[]): Promise<number> => {
      const before = draws
      for (const height of all)
        await act(async () => {
          box!.__reactLayoutHandler!({
            nativeEvent: { layout: { x: 0, y: 0, width: 400, height } }
          })
        })
      return draws - before
    }
    expect(await heights([700])).greaterThan(0)
    await eased()
    // React looks once more before it knows that a state stands.
    await heights([695])
    expect(await heights([690, 670, 650, 640])).equals(0)
    // Short enough to crowd the Defense tab, it is told.
    expect(await heights([430])).greaterThan(0)
  })

  it('discards staged changes on Cancel, reads the game again and stays', async function () {
    const held = server()
    const screen = await coach(held)
    const removed = await stageChange()
    expect(saveDisabled()).equals(false)
    const events = held.reads.events
    await click('Cancel')
    await waitFor(() => held.reads.events > events, 'the game read again')
    expect(node(removed)).not.equals(null)
    expect(screen.exits()).equals(0)
  })

  it('asks before leaving with a staged change: Keep editing stays, Discard leaves', async function () {
    const held = server()
    const screen = await coach(held)
    await stageChange()
    await click('Back')
    expect(document.body.textContent).includes('Save or Discard Changes')
    await click('Keep editing')
    expect(screen.exits()).equals(0)
    await eased(SHEET_MS)
    expect(node('Discard')).equals(null)
    await click('Back')
    await click('Discard')
    expect(screen.exits()).equals(1)
  })

  it('asks on Android’s Back over a staged change, and leaves Back to the shell otherwise', async function () {
    const originalOS = Platform.OS
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Restored below.
    const originalAdd = BackHandler.addEventListener
    const handlers = new Set<() => boolean | null | undefined>()
    Object.defineProperty(Platform, 'OS', {
      value: 'android',
      configurable: true
    })
    BackHandler.addEventListener = (_event, handler) => {
      const each = (): boolean | null | undefined =>
        handler({ type: 'hardwareBackPress', timeStamp: 0 })
      handlers.add(each)
      return {
        remove: () => {
          handlers.delete(each)
        }
      }
    }
    try {
      const held = server()
      const screen = await coach(held)
      expect(handlers.size).equals(0)
      await stageChange()
      expect(handlers.size).equals(1)
      await act(async () => {
        for (const handler of handlers) expect(handler()).equals(true)
      })
      await settle()
      await click('Discard')
      expect(screen.exits()).equals(1)
    } finally {
      BackHandler.addEventListener = originalAdd
      Object.defineProperty(Platform, 'OS', {
        value: originalOS,
        configurable: true
      })
    }
  })

  it('offers no Cancel until something is staged, and none after it is discarded', async function () {
    const held = server()
    await coach(held)
    await eased()
    expect(node('Cancel')).equals(null)
    expect(saveDisabled()).equals(true)
    await stageChange()
    expect(node('Cancel')).not.equals(null)
    await click('Cancel')
    await waitFor(() => node('Cancel') == null, 'a clean screen')
    expect(saveDisabled()).equals(true)
    // The footer never offers a Back of its own beside the chevron.
    expect(document.querySelector('[data-testid="Roster back"]')).equals(null)
  })

  it('leaves at once with nothing staged', async function () {
    const held = server()
    const screen = await coach(held)
    await click('Back')
    expect(screen.exits()).equals(1)
  })

  it('returns the browser’s Back to the game’s Box score tab', async function () {
    const routes: unknown[] = []
    function Observer(): null {
      useBrowserBack(route => {
        routes.push(route)
      })
      return null
    }
    showRoute({ name: 'game', gameId: 'g1', tab: 'boxScore' }, true)
    showRoute({ name: 'coachGame', gameId: 'g1', teamId: 'home' })
    const held = server()
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root?.render(
        <ThemeProvider>
          <Observer />
          <CoachGameScreen
            client={held.client}
            gameId="g1"
            teamId="home"
            onExit={() => undefined}
          />
        </ThemeProvider>
      )
    })
    await waitFor(() => node('Save Rosters') != null, 'the roster screen')
    await act(async () => {
      window.history.back()
      await new Promise(resolve => setTimeout(resolve, 30))
    })
    await settle()
    expect(currentRoute()).include({
      name: 'game',
      gameId: 'g1',
      tab: 'boxScore'
    })
  })

  it('waits for a persisted game guest before adding it to the coach draft', async () => {
    const held = server()
    // The guest is made by a stand-in this fake's guests do not hold.
    held.checksLineups = false
    const requests: unknown[] = []
    held.client.createGuestPlayer = async (gameId, side, player) => {
      requests.push({ gameId, side, player })
      return {
        ...roster('home')[0],
        userId: userIdOfGumbo(9000001),
        gumboId: 9000001,
        shortName: 'HAWKS A'
      }
    }
    await coach(held)
    await click('Create Player')
    await click('Create Placeholder Player')
    await click('Create')
    expect(requests).has.length(1)
    expect(requests[0]).includes({ gameId: 'g1', side: 'home' })
    expect(document.body.textContent).includes('HAWKS A')
    held.client.gameLineups = async () => lineups('mine', true)
    await click('Save Rosters')
    await waitFor(() => held.saved.length === 1, 'the saved guest')
    expect(held.saved[0].players.map(player => player.gumboId)).includes(
      9000001
    )
  })

  it('creates a team roster player from the coach form', async () => {
    const held = server()
    // The player is made by a stand-in this fake's roster does not hold.
    held.checksLineups = false
    const sent: unknown[] = []
    held.client.createRosterPlayer = async (teamId, player) => {
      sent.push({ teamId, player })
      return {
        ...roster('home')[0],
        userId: userIdOfGumbo(300),
        gumboId: 300,
        shortName: 'Mookie B'
      }
    }
    await coach(held)
    await click('Create Player')
    for (const [label, value] of [
      ['First Name', 'Mookie'],
      ['Last Name', 'Betts']
    ])
      await act(async () => {
        const input = node(label) as HTMLInputElement
        Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          'value'
        )!.set!.call(input, value)
        input.dispatchEvent(new window.Event('input', { bubbles: true }))
      })
    await act(async () => {
      const buttons = document.querySelectorAll<HTMLElement>(
        '[aria-label="Add Player"], [aria-label="Create Player"]'
      )
      buttons[buttons.length - 1].click()
    })
    await settle()
    expect(sent).has.length(1)
    expect(
      (sent[0] as { player: { firstName: string } }).player.firstName
    ).equals('Mookie')
    expect(node('First Name')).equals(null)
    await click('Roster', 'tab')
    held.client.gameLineups = async () => lineups('mine', true)
    await click('Save Rosters')
    await waitFor(
      () => held.saved.length === 1 && saveDisabled(),
      'saved and remounted'
    )
    expect(document.body.textContent).includes('Mookie B')
  })

  it("adds an existing player to the coach's roster and as a pool player", async () => {
    const held = server()
    const sent: unknown[] = []
    const betts = {
      ...roster('home')[0],
      userId: userIdOfGumbo(301),
      gumboId: 301,
      shortName: 'Mookie B'
    }
    held.client.rosterCandidates = async ask => {
      sent.push({ search: ask.teamId, game: ask.gameId })
      return [
        candidate('Mookie Betts', { userId: betts.userId }),
        candidate('Aaron Judge', { userId: userIdOfGumbo(302) })
      ]
    }
    held.client.addExistingRosterPlayer = async (teamId, body) => {
      sent.push({ roster: teamId, body })
      return { entry: betts, noticeId: 'req_1' }
    }
    held.client.addExistingGuest = async (gameId, side, body, teamId) => {
      sent.push({ guest: { gameId, side, teamId }, body })
      return { pendingRequestId: 'req_2' }
    }
    const restore = measureBoxes()
    try {
      await coach(held)
      await click('Roster', 'tab')
      await click('Add Existing Player')
      await click('Choose Mookie B')
      await click('Add to Roster')
      expect(document.body.textContent).includes(
        'Mookie B was added. Their guardians were notified.'
      )
      // Both sheets go, one after the other, before the search opens again.
      await waitFor(() => node('Choose Aaron J') == null, 'the search gone')
      await click('Add Existing Player')
      // He is on the roster now: the search no longer lists him.
      await waitFor(() => node('Choose Aaron J') != null, 'the search again')
      expect(node('Choose Mookie B')).equals(null)
      await click('Choose Aaron J')
      await click('Add as Pool Player')
      expect(document.body.textContent).includes('This needs approval first.')
      expect(sent).deep.equals([
        { search: 'home', game: 'g1' },
        {
          roster: 'home',
          body: { userId: betts.userId, jersey: null, positions: [] }
        },
        { search: 'home', game: 'g1' },
        {
          guest: { gameId: 'g1', side: 'home', teamId: 'home' },
          body: { userId: userIdOfGumbo(302), jersey: null, positions: [] }
        }
      ])
      // Back out of Add to Roster, then the search.
      const cancels = (): NodeListOf<HTMLElement> =>
        document.querySelectorAll<HTMLElement>('[aria-label="Cancel"]')
      for (let sheet = 0; sheet < 2; sheet++) {
        const open = cancels().length
        await act(async () => {
          cancels()[open - 1].click()
        })
        await waitFor(() => cancels().length < open, 'the top sheet gone')
      }
      expect(node('Choose Aaron J')).equals(null)
    } finally {
      restore()
    }
  })

  it('edits rostered player settings from coaching and preserves pending lineup changes', async () => {
    const held = server()
    const changed = { ...roster('home')[0], jersey: '42' }
    const writes: unknown[] = []
    held.client.setPlayerSettings = async (teamId, userId, changes) => {
      writes.push({ teamId, userId, changes })
      return changed
    }
    await coach(held)
    const removed = await stageChange()
    await click('Roster', 'tab')
    expect(document.body.textContent).not.includes(
      'Player settings are unavailable'
    )
    const player = document.querySelector<HTMLElement>(
      '[data-testid="Edit roster players"] [aria-label$="edit settings"]'
    )!
    await click(player.getAttribute('aria-label')!)
    // The form grows as it is read, and by "Saved.": a scroll bar that takes
    // room does not narrow it as it comes.
    expect(
      getComputedStyle(
        document.querySelector('[data-testid="Scoring sheet content"]')!
      ).getPropertyValue('scrollbar-gutter')
    ).equals('stable')
    await act(async () => {
      const input = node('Jersey number') as HTMLInputElement
      Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value'
      )!.set!.call(input, '42')
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    await click('Save')
    expect(writes).deep.equals([
      { teamId: 'home', userId: userIdOfGumbo(201), changes: { jersey: '42' } }
    ])
    const cancels = document.querySelectorAll<HTMLElement>(
      '[aria-label="Cancel"]'
    )
    await act(async () => {
      cancels[cancels.length - 1].click()
    })
    await settle()
    expect(document.body.textContent).includes('#42')
    await click('Lineup', 'tab')
    expect(node(removed)).equals(null)
    expect(saveDisabled()).equals(false)
  })

  it('keeps the game writable for a coach: Create Player opens its sheet', async function () {
    const held = server()
    await coach(held)
    await click('Create Player')
    expect(node('First Name')).not.equals(null)
    // The sheet's own Cancel, over the roster screen's.
    const cancels = document.querySelectorAll<HTMLElement>(
      '[aria-label="Cancel"]'
    )
    await act(async () => {
      cancels[cancels.length - 1].click()
    })
    await settle()
    expect(node('First Name')).equals(null)
  })

  it('refreshes coach lineup validation when a peer finishes the pending hit', async function () {
    const held = server()
    const changes = new FakeChanges()
    const store = memoryStore()
    const context = {
      gamePk: 'g1',
      teams: teamsOf(held.game),
      setup: startingSetup(held.game, roster('away'), roster('home'))
    }
    const writer = await ScoringSession.open(store, 'g1', context)
    for (const action of [
      { type: 'lineup', kind: 'roster', setup: context.setup },
      { type: 'ballInPlay', contact: 'swing', fielder: 209 },
      { type: 'result', eventType: 'single' }
    ] as const)
      expect(writer.apply(action).problems).deep.equals([])
    await writer.flush()
    let observer: ScoringSession | undefined
    await coach(held, {
      socket: changes,
      source: {
        open: async () => {
          observer = await ScoringSession.open(store, 'g1', context)
          return observer
        }
      }
    })
    await click('Lineup', 'tab')
    expect(
      writer.apply({ type: 'gameFlow', kind: 'closePlay' }).problems
    ).deep.equals([])
    await writer.flush()
    await changes.change('playEdits')
    await waitFor(
      () =>
        observer!.state.liveData.plays.currentPlay?.matchup.batter.id === 102,
      'the coach to adopt the next batter after the remote hit'
    )
    expect(document.body.textContent).not.includes(
      'Choose a next batter in the lineup who is not already on base.'
    )
    writer.close()
  })

  it('defers play refresh while the coach has a staged edit', async function () {
    const held = server()
    const changes = new FakeChanges()
    await coach(held, { socket: changes })
    const removed = await stageChange()
    const reads = held.reads.events
    await changes.change('playEdits')
    expect(held.reads.events).equals(reads)
    expect(node(removed)).equals(null)
    expect(saveDisabled()).equals(false)
    await click('Cancel')
    await waitFor(() => held.reads.events > reads, 'pending plays after Cancel')
    expect(node(removed)).not.equals(null)
  })

  it('does not adopt a play read that races a coach edit', async function () {
    const held = server()
    const changes = new FakeChanges()
    await coach(held, { socket: changes })
    const original = held.client.gameEvents.bind(held.client)
    let release: (() => void) | undefined
    held.client.gameEvents = async gameId => {
      await new Promise<void>(resolve => {
        release = resolve
      })
      return await original(gameId)
    }
    await changes.change('playEdits')
    await waitFor(() => release != null, 'the delayed play read')
    const removed = await stageChange()
    held.client.gameEvents = original
    await act(async () => {
      release!()
    })
    await settle()
    expect(node(removed)).equals(null)
    expect(saveDisabled()).equals(false)
    await click('Cancel')
    expect(node(removed)).not.equals(null)
  })

  it('retains a play refresh when a coach edit is reversed before its read returns', async function () {
    const held = server()
    const changes = new FakeChanges()
    await coach(held, { socket: changes })
    await click('Lineup', 'tab')
    const original = held.client.gameEvents.bind(held.client)
    let release: (() => void) | undefined
    let reads = 0
    held.client.gameEvents = async gameId => {
      if (++reads === 1)
        await new Promise<void>(resolve => {
          release = resolve
        })
      return await original(gameId)
    }
    await changes.change('playEdits')
    await waitFor(() => release != null, 'the held play read')
    const removals = document.querySelectorAll<HTMLElement>(
      '[aria-label^="Remove "]'
    )
    const label = removals[removals.length - 1].getAttribute('aria-label')!
    await click(label)
    expect(node(label)).equals(null)
    await click(`Add ${label.slice('Remove '.length)} to Lineup`)
    expect(node(label)).not.equals(null)
    await act(async () => {
      release!()
    })
    await waitFor(() => reads >= 2, 'the clean editor to recover its play read')
    expect(held.saved).has.length(0)
  })

  it('retries a failed coach play refresh once the network is back, without another notice', async function () {
    const held = server()
    const changes = new FakeChanges()
    await coach(held, { socket: changes })
    const original = held.client.gameEvents.bind(held.client)
    let attempts = 0
    held.client.gameEvents = async gameId => {
      if (++attempts === 1) throw new Error('Temporary read failure')
      return await original(gameId)
    }
    await changes.change('playEdits')
    await waitFor(() => attempts === 1, 'the failed play read')
    await act(async () => {
      window.dispatchEvent(new window.Event('online'))
    })
    await waitFor(() => attempts === 2, 'the failed play read to retry')
    expect(node('Save Rosters')).not.equals(null)
  })

  it('reads again for play notices received during a coach refresh', async function () {
    const held = server()
    const changes = new FakeChanges()
    await coach(held, { socket: changes })
    const original = held.client.gameEvents.bind(held.client)
    let release: (() => void) | undefined
    let reads = 0
    held.client.gameEvents = async gameId => {
      if (++reads === 1)
        await new Promise<void>(resolve => {
          release = resolve
        })
      return await original(gameId)
    }
    await changes.change('playEdits')
    await waitFor(() => release != null, 'the first read to start')
    await changes.change('playEdits')
    expect(reads).equals(1)
    await act(async () => {
      release!()
    })
    await waitFor(() => reads === 2, 'the later notice to be read')
  })

  it('follows another device’s lineups under a clean draft, and warns over a staged one', async function () {
    const held = server()
    const socket = new FakeChanges()
    await coach(held, { socket })
    await waitFor(() => held.reads.lineups >= 2, 'the digest read')
    let events = held.reads.events
    await socket.change('lineups', 'theirs')
    await waitFor(() => held.reads.events > events, 'the game read again')
    await stageChange()
    await socket.change('lineups', 'again')
    await waitFor(
      () => document.querySelector('[data-testid="Roster conflict"]') != null,
      'the warning'
    )
    events = held.reads.events
    await click('Cancel')
    await waitFor(() => held.reads.events > events, 'the game read again')
    expect(document.querySelector('[data-testid="Roster conflict"]')).equals(
      null
    )
  })

  it('ends the Box Score one card margin above the roster’s actions', async function () {
    await coach(server())
    const box = document.querySelector<HTMLElement>(
      '[data-testid="Coach box score"]'
    )!
    await waitFor(
      () => (box.textContent ?? '').includes('Batting — Hawks'),
      'the box score'
    )
    // The page's own end is not under it here: the pane keeps the card
    // margin below its last line, as a page does above the tab bar.
    const content = box.firstElementChild as HTMLElement
    expect(getComputedStyle(content).paddingBottom).equals(
      `${tsBallpark.rem(edgeMarginRem(tsBallpark, 'phone'))}px`
    )
  })

  it('lists his whole order on the Box Score before the first pitch, and the opponent’s once the game holds it', async function () {
    const boxText = async (): Promise<string> => {
      const box = document.querySelector<HTMLElement>(
        '[data-testid="Coach box score"]'
      )!
      await waitFor(
        () => (box.textContent ?? '').includes('Batting — Hawks'),
        'his order'
      )
      return box.textContent ?? ''
    }
    const inOrder = (text: string, names: string[]): void => {
      let last = -1
      for (const name of names) {
        const index = text.indexOf(name, last + 1)
        expect(index, name).greaterThan(last)
        last = index
      }
    }
    const hawks = Array.from({ length: 9 }, (unused, i) => `Hawk ${i + 1}`)
    const owls = Array.from({ length: 9 }, (unused, i) => `Owl ${i + 1}`)
    const held = server()
    await coach(held)
    const before = await boxText()
    expect(before.indexOf('The game has not started')).lessThan(
      before.indexOf('Batting — Hawks')
    )
    inOrder(before.slice(before.indexOf('Batting — Hawks')), hawks)
    // The opponent's order is only a guess at his roster until it is held.
    expect(before).not.includes('Batting — Owls')
    expect(before).not.includes('Pitching')
    await act(async () => {
      root?.unmount()
    })
    host?.remove()
    held.client.gameLineups = async () => lineups('first', true)
    await coach(held)
    const after = await boxText()
    expect(after.indexOf('Batting — Hawks')).lessThan(
      after.indexOf('Batting — Owls')
    )
    inOrder(after.slice(after.indexOf('Batting — Hawks')), [...hawks, ...owls])
  })

  it('reads the box score again as plays arrive, at most once a period', async function () {
    const held = server()
    // Only the read as the screen opens may answer the phone's copy.
    const asked: string[] = []
    // When each read set out. A timer fires late on a loaded machine, never
    // more than a moment early.
    const sent: number[] = []
    held.client.boxScore = async (_gameId, options) => {
      held.reads.boxScore++
      sent.push(Date.now())
      asked.push(options?.offlineFirst === true ? 'offlineFirst' : 'server')
      return { batting: [], pitching: [], stats: undefined }
    }
    const socket = new FakeChanges()
    await coach(held, { socket, boxScoreEveryMs: 400 })
    expect(held.reads.boxScore).equals(1)
    // Two changes within one period: the first waits it out, and the second
    // joins that wait, however long the machine took to open the screen.
    await socket.change('playEdits', '', 2)
    await waitFor(() => held.reads.boxScore === 2, 'a second read')
    expect(sent[1] - sent[0], 'the period waited out').at.least(400 - 5)
    // The second change is read with the first, once.
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(held.reads.boxScore).equals(2)
    await socket.emit({ type: 'resync', gameId: 'g1' })
    await waitFor(() => held.reads.boxScore === 3, 'a third read')
    expect(sent[2] - sent[1], 'the period waited out again').at.least(400 - 5)
    expect(asked).deep.equals(['offlineFirst', 'server', 'server'])
  })

  it('opens on the server’s plays and defaults, never the phone’s stored copy', async function () {
    const held = server()
    // The server's plays reverse his order; the phone's stored copy, older,
    // has no plays at all.
    const store = memoryStore()
    const scored = await ScoringSession.open(store, held.game.id, {
      gamePk: held.game.id,
      teams: teamsOf(held.game),
      setup: startingSetup(held.game, roster('away'), roster('home'))
    })
    const setup = setupOf(scored.resumable().state)
    setup.sides.home.battingOrder.reverse()
    const applied = scored.apply({ type: 'lineup', kind: 'roster', setup })
    expect(applied.problems, JSON.stringify(applied.problems)).deep.equals([])
    await scored.flush()
    const newer = store.games.get(held.game.id)!
    const reads: string[] = []
    const note = (name: string, options?: { storedFirst?: boolean }): void => {
      reads.push(`${name}${options?.storedFirst === true ? ':stored' : ''}`)
    }
    held.client.gameEvents = async (_gameId, options) => {
      held.reads.events++
      note('events', options)
      return options?.storedFirst === true
        ? { plays: [], currentPlay: null }
        : newer
    }
    held.client.defaultLineup = async (_teamId, options) => {
      note('default', options)
      return { lineup: null, fromGameId: null, setAt: null }
    }
    await coach(held)
    await click('Lineup', 'tab')
    const order =
      document.querySelector<HTMLElement>('[aria-label="Batting lineup"]')
        ?.textContent ?? ''
    expect(order.indexOf('Hawk 9'), 'the server’s order').greaterThan(-1)
    expect(order.indexOf('Hawk 9')).lessThan(order.indexOf('Hawk 1'))
    // Read from the server, as every open but the scoring screen's is.
    expect(reads.filter(read => read.endsWith(':stored'))).deep.equals([])
    expect(reads).includes('events')
  })

  it('says so to somebody who does not coach the team, and when the game cannot be read', async function () {
    const held = server({ coachSides: ['away'] })
    await render(
      <CoachGameScreen
        client={held.client}
        gameId="g1"
        teamId="home"
        onExit={() => undefined}
      />
    )
    await waitFor(
      () =>
        document.body.textContent!.includes(
          'Only a coach or assistant of this team'
        ),
      'the refusal'
    )
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    const broken = server()
    broken.client.gameLineups = async () => {
      throw new Error('offline')
    }
    await render(
      <CoachGameScreen
        client={broken.client}
        gameId="g1"
        teamId="home"
        onExit={() => undefined}
      />
    )
    await waitFor(
      () => document.body.textContent!.includes('Unable to load the game'),
      'the failure'
    )
  })
})

describe('the coach’s game plan', function () {
  const cell = (row: number, inning: number): HTMLElement =>
    document.querySelector<HTMLElement>(
      `[data-testid="Plan cell ${row}-${inning}"]`
    )!
  /**
   * A value typed into a plan cell: a click that highlights it, its keys on
   * the grid that holds the focus, then the focus taken away.
   */
  async function type(
    row: number,
    inning: number,
    keys: string[]
  ): Promise<void> {
    await act(async () => {
      cell(row, inning).click()
    })
    await settle()
    const grid = document.querySelector<HTMLElement>(
      '[data-testid="Plan grid"]'
    )!
    for (const key of keys)
      await act(async () => {
        grid.dispatchEvent(
          new window.KeyboardEvent('keydown', {
            key,
            bubbles: true,
            cancelable: true
          })
        )
      })
    await act(async () => {
      grid.blur()
    })
    await settle()
  }
  /** A server whose game already holds his lineup: Save waits for a change. */
  function accepted(): Server {
    const held = server()
    held.client.gameLineups = async () => {
      held.reads.lineups++
      return lineups('first', true)
    }
    held.answer = async () => lineups('mine', true)
    return held
  }
  async function plan(held: Server): Promise<void> {
    await coach(held)
    await click('Plan', 'tab')
    await waitFor(() => cell(1, 1) != null, 'the plan sheet')
  }

  for (const finish of ['Save Rosters', 'Cancel'])
    it(`reads deferred peer scoring after a plan-only ${finish}`, async () => {
      const held = accepted()
      const changes = new FakeChanges()
      await coach(held, { socket: changes })
      await click('Plan', 'tab')
      await waitFor(() => cell(1, 1) != null, 'the plan sheet')
      await type(1, 1, ['c', 'f'])
      const before = held.reads.events
      await changes.change('playEdits')
      expect(held.reads.events).equals(before)
      expect(cell(1, 1).textContent).equals('CF')
      await click(finish)
      await waitFor(() => saveDisabled(), 'the clean plan')
      await waitFor(
        () => held.reads.events > before,
        'deferred scoring refresh'
      )
      expect(held.writes).deep.equals(finish === 'Save Rosters' ? ['plan'] : [])
    })

  it('puts Plan in the pill after Defense, with its Help and no instruction or Choose Next Batter list', async function () {
    const held = server({ coachSides: ['away'] })
    held.plans = { away: { ...HOME_PLAN, teamId: 'away' }, home: null }
    await coach(held, {
      teamId: 'away',
      source: {
        open: async () => {
          // A batter is awaited: the Lineup tab lists who may be next.
          const game = copyState(gameUnderWay())
          const order = game.liveData.boxscore.teams.away.battingOrder
          game.awaitingBatter = {
            teamId: game.gameData.teams.away.id,
            dueIndex: 1,
            duePlayerId: order[1]
          }
          return ScoringSession.start(memoryStore(), 'g1', game)
        }
      }
    })
    const tabs = node('Roster', 'tab')!.parentElement!
    expect(
      [...tabs.querySelectorAll('[role="tab"]')].map(tab =>
        tab.getAttribute('aria-label')
      )
    ).deep.equals(['Roster', 'Lineup', 'Defense', 'Plan'])
    await click('Lineup', 'tab')
    expect(document.body.textContent).includes('Choose Next Batter')
    await click('Plan', 'tab')
    expect(node('Plan', 'tab')!.getAttribute('aria-selected')).equals('true')
    expect(document.body.textContent)
      .not.includes('Drag a player to change the batting order')
      .and.not.includes('Choose Next Batter')
      .and.not.includes('Tap to add to lineup.')
    expect(document.querySelector('[data-testid="Plan help"]')).not.equals(null)
    expect(document.querySelector('[data-testid="Plan sheet"]')).not.equals(
      null
    )
    // The away side's batting order, name then jersey.
    expect(
      document.querySelector('[data-testid="Plan player 1"]')!.textContent
    ).equals('Owl 1 #1')
  })

  it('closes a phone’s picker, and only that, on a tap on the tabs or the bar around the sheet', async function () {
    const originalOS = Platform.OS
    Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true })
    const backdrop = (): HTMLElement | null =>
      document.querySelector<HTMLElement>(
        '[data-testid="Plan picker screen backdrop"]'
      )
    const picker = (): HTMLElement | null =>
      document.querySelector<HTMLElement>('[data-testid="Plan field picker"]')
    try {
      await plan(accepted())
      expect(backdrop()).equals(null)
      await act(async () => {
        cell(2, 3).click()
      })
      await settle()
      expect(picker()).not.equals(null)
      // Over the tabs and the footer, as the sheet's own backdrop is over
      // the sheet: a tap there closes the picker and stays on Plan.
      expect(backdrop()!.getAttribute('aria-label')).equals('Close the field')
      await act(async () => {
        backdrop()!.click()
      })
      await settle()
      expect(picker()).equals(null)
      expect(backdrop()).equals(null)
      expect(node('Plan', 'tab')!.getAttribute('aria-selected')).equals('true')
      // Gone with the sheet when the tab changes under an open picker.
      await act(async () => {
        cell(2, 3).click()
      })
      await settle()
      expect(backdrop()).not.equals(null)
      await click('Lineup', 'tab')
      expect(backdrop()).equals(null)
    } finally {
      Object.defineProperty(Platform, 'OS', {
        value: originalOS,
        configurable: true
      })
    }
  })

  it('lights Save for an edited plan and saves the plan alone, and the lineup first when both changed', async function () {
    const held = accepted()
    await plan(held)
    expect(saveDisabled()).equals(true)
    await type(1, 1, ['p'])
    expect(cell(1, 1).textContent).equals('P')
    expect(saveDisabled()).equals(false)
    // A cell put back is no change.
    await type(1, 1, ['Delete'])
    expect(saveDisabled()).equals(true)
    await type(1, 1, ['c', 'f'])
    await click('Save Rosters')
    await waitFor(() => held.savedPlans.length === 1, 'the plan saved')
    expect(held.writes).deep.equals(['plan'])
    const sent = held.savedPlans[0]
    // A side with no plan opens with five innings.
    expect(sent.innings).equals(5)
    // A plan holding a position is on.
    expect(sent.enabled).equals(true)
    expect(sent.rows.map(row => row.player.gumboId)).deep.equals([
      201, 202, 203, 204, 205, 206, 207, 208, 209
    ])
    expect(sent.rows[0].cells).deep.equals(['CF', '', '', '', ''])
    await waitFor(() => saveDisabled(), 'a clean plan')
    // Both changed: the lineup is saved, then the plan.
    await type(2, 2, ['p'])
    await stageChange()
    await click('Save Rosters')
    await waitFor(() => held.savedPlans.length === 2, 'the plan saved again')
    expect(held.writes).deep.equals(['plan', 'lineups', 'plan'])
    // The lineup alone: no plan is sent.
    await stageChange()
    await click('Save Rosters')
    await waitFor(() => held.writes.length === 4, 'the lineup saved')
    await settle()
    expect(held.writes).deep.equals(['plan', 'lineups', 'plan', 'lineups'])
  })

  it('saves a stored plan again after a reorder alone, its rows in the new order', async function () {
    const held = accepted()
    const hawk = (n: number): GamePlan['rows'][number]['player'] => ({
      gumboId: 200 + n,
      fullName: `Hawk ${n}`,
      jersey: String(n)
    })
    held.plans = {
      away: null,
      home: {
        ...HOME_PLAN,
        plan: {
          enabled: false,
          innings: 6,
          rows: [1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => ({
            player: hawk(n),
            cells:
              n === 3 ? ['1B', '', '', '', '', ''] : ['', '', '', '', '', '']
          }))
        }
      }
    }
    await plan(held)
    expect(saveDisabled()).equals(true)
    // Grab Hawk 3, up two, drop: he leads off.
    const third = document.querySelector<HTMLElement>(
      '[aria-label="Reorder Hawk 3"]'
    )!
    for (const key of ['Enter', 'ArrowUp', 'ArrowUp', 'Enter'])
      await act(async () => {
        third.dispatchEvent(
          new window.KeyboardEvent('keydown', { key, bubbles: true })
        )
      })
    await settle()
    expect(cell(1, 1).textContent).equals('1B')
    expect(saveDisabled()).equals(false)
    await click('Save Rosters')
    await waitFor(() => held.savedPlans.length === 1, 'the plan saved')
    expect(held.writes).deep.equals(['lineups', 'plan'])
    const sent = held.savedPlans[0]
    expect(sent.rows.map(row => row.player.gumboId)).deep.equals([
      203, 201, 202, 204, 205, 206, 207, 208, 209
    ])
    expect(sent.rows[0].cells).deep.equals(['1B', '', '', '', '', ''])
  })

  /** His plan stored with Hawk 1 to 9 in `order`, a 1B in Hawk 3's row. */
  function storedPlan(held: Server, order: number[]): void {
    held.plans = {
      away: null,
      home: {
        ...HOME_PLAN,
        plan: {
          enabled: false,
          innings: 6,
          rows: order.map(n => ({
            player: { gumboId: 200 + n, fullName: `Hawk ${n}`, jersey: `${n}` },
            cells:
              n === 3 ? ['1B', '', '', '', '', ''] : ['', '', '', '', '', '']
          }))
        }
      }
    }
  }

  it('opens clean over a plan stored before somebody else reordered the lineup, and saves it in order with his next lineup', async function () {
    const held = accepted()
    // Stored with Hawk 3 leading off; the game now bats Hawk 1 first.
    storedPlan(held, [3, 1, 2, 4, 5, 6, 7, 8, 9])
    const screen = await coach(held)
    await click('Plan', 'tab')
    await waitFor(() => cell(3, 1) != null, 'the plan sheet')
    // His plan's rows follow the game's order, Hawk 3's cells with him.
    expect(cell(3, 1).textContent).equals('1B')
    expect(saveDisabled()).equals(true)
    await click('Back')
    expect(document.body.textContent).not.includes('Save or Discard Changes')
    expect(screen.exits()).equals(1)
    expect(held.writes).deep.equals([])
    // A lineup he does save takes the plan with it, in the order saved.
    await stageChange()
    await click('Save Rosters')
    await waitFor(() => held.savedPlans.length === 1, 'the plan saved')
    expect(held.writes).deep.equals(['lineups', 'plan'])
    expect(held.savedPlans[0].rows[1].player.gumboId).equals(203)
    expect(held.savedPlans[0].rows[1].cells[0]).equals('1B')
  })

  it('swaps a player dropped on a row after the first pitch, his plan row with him, and shows no insertion edge', async function () {
    const held = accepted()
    storedPlan(held, [1, 2, 3, 4, 5, 6, 7, 8, 9])
    await coach(held, {
      source: {
        open: async () =>
          ScoringSession.start(memoryStore(), 'g1', gameUnderWay())
      }
    })
    await click('Plan', 'tab')
    await waitFor(() => cell(3, 1) != null, 'the plan sheet')
    // jsdom lays nothing out: each row and the sheet are told where they
    // are drawn.
    const box = (y: number, height: number): DOMRect =>
      // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
      ({
        x: 0,
        y,
        left: 0,
        top: y,
        width: 400,
        height,
        right: 400,
        bottom: y + height
      }) as DOMRect
    const rows = [
      ...document.querySelectorAll<HTMLElement>('[data-roster-target^="plan-"]')
    ]
    rows.forEach((row, at) => {
      row.getBoundingClientRect = () => box(100 + at * 44, 43)
    })
    // A lineup keeps its own words for a screen reader.
    expect(rows[0].getAttribute('aria-roledescription')).equals(
      'draggable lineup row'
    )
    document.querySelector<HTMLElement>(
      '[data-testid="Plan sheet area"]'
    )!.getBoundingClientRect = () => box(0, 600)
    rows[0].setPointerCapture = () => undefined
    rows[0].hasPointerCapture = () => false
    const pointer = async (type: string, y: number): Promise<void> => {
      const event = new window.MouseEvent(type, {
        bubbles: true,
        clientX: 60,
        clientY: y,
        button: 0
      })
      Object.defineProperties(event, {
        pointerType: { value: 'mouse' },
        pointerId: { value: 1 }
      })
      await act(async () => {
        rows[0].dispatchEvent(event)
        await new Promise(resolve => setTimeout(resolve, 0))
      })
    }
    // Hawk 1, held over the lower half of Hawk 3's row.
    await pointer('pointerdown', 120)
    await pointer('pointermove', 160)
    await pointer('pointermove', 225)
    // Long enough for the row to show where a drop would go.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 120))
    })
    expect(
      document.querySelector('[aria-label="Lineup insertion point"]')
    ).equals(null)
    await pointer('pointerup', 225)
    await settle()
    expect(
      [1, 2, 3].map(
        n =>
          document.querySelector(`[data-testid="Plan player ${n}"]`)!
            .textContent
      )
    ).deep.equals(['Hawk 3 #3', 'Hawk 2 #2', 'Hawk 1 #1'])
    expect([cell(1, 1).textContent, cell(3, 1).textContent]).deep.equals([
      '1B',
      ''
    ])
    await click('Save Rosters')
    await waitFor(() => held.savedPlans.length === 1, 'the plan saved')
    expect(held.writes).deep.equals(['lineups', 'plan'])
    const lineup = held.saved[0]
    expect(
      lineup.battingOrder
        .slice(0, 3)
        .map(index => lineup.players[index].gumboId)
    ).deep.equals([203, 202, 201])
    expect(
      held.savedPlans[0].rows.slice(0, 3).map(row => row.player.gumboId)
    ).deep.equals([203, 202, 201])
    expect(held.savedPlans[0].rows[0].cells[0]).equals('1B')
  })

  it('stays clean when somebody else’s reorder arrives while the plan is open', async function () {
    const held = accepted()
    storedPlan(held, [1, 2, 3, 4, 5, 6, 7, 8, 9])
    const changes = new FakeChanges()
    const store = memoryStore()
    const context = (
      game: GameDetail,
      away: RosterEntry[],
      home: RosterEntry[]
    ): Parameters<typeof ScoringSession.open>[2] => ({
      gamePk: 'g1',
      teams: teamsOf(withNamedSides(game)),
      setup: startingSetup(withNamedSides(game), away, home)
    })
    const screen = await coach(held, {
      socket: changes,
      source: {
        open: async (game, away, home) =>
          await ScoringSession.open(store, 'g1', context(game, away, home))
      }
    })
    await click('Plan', 'tab')
    await waitFor(() => cell(1, 1) != null, 'the plan sheet')
    expect(cell(3, 1).textContent).equals('1B')
    expect(saveDisabled()).equals(true)
    await waitFor(() => held.reads.lineups >= 2, 'the digest read')
    // The scorekeeper moves Hawk 3 to lead off, and says so.
    const scorekeeper = await ScoringSession.open(
      store,
      'g1',
      context(held.game, roster('away'), roster('home'))
    )
    const setup = setupOf(scorekeeper.state)
    const order = setup.sides.home.battingOrder
    setup.sides.home.battingOrder = [
      order[2],
      order[0],
      order[1],
      ...order.slice(3)
    ]
    scorekeeper.apply({
      type: 'lineup',
      kind: 'roster',
      setup,
      confirmed: ['away', 'home']
    })
    await scorekeeper.flush()
    await changes.change('lineups', 'theirs')
    await waitFor(() => cell(1, 1)?.textContent === '1B', 'his reorder')
    expect(
      document.querySelector('[data-testid="Plan player 1"]')!.textContent
    ).equals('Hawk 3 #3')
    expect(saveDisabled()).equals(true)
    await click('Back')
    expect(document.body.textContent).not.includes('Save or Discard Changes')
    expect(screen.exits()).equals(1)
    expect(held.writes).deep.equals([])
  })

  it('says how many playing-time warnings a saved plan has', async function () {
    const held = accepted()
    held.plans = {
      away: null,
      home: {
        ...HOME_PLAN,
        rules: {
          ...DEFAULT_PLAYING_TIME_RULES,
          defensivePlayingTime: true,
          measuredIn: 'outs'
        }
      }
    }
    await plan(held)
    expect(document.body.textContent).includes('Not yet 6 defensive outs')
    await type(1, 1, ['p'])
    await type(2, 1, ['p'])
    expect(
      document.querySelector('[data-testid="Plan position duplicate 1"]')
        ?.textContent
    ).equals('Inning 1 has multiple players assigned to P')
    await click('Save Rosters')
    // Its inning 1, two pitchers and the rest blank, benches the Defense
    // tab's other fielders before the first pitch: the notice says so too.
    await waitFor(
      () =>
        document.body.textContent!.includes(
          'Saved. Defense set from the plan’s inning 1. Plan has 1 playing-time warning.'
        ),
      'the warning notice'
    )
    expect(held.savedPlans).has.length(1)
  })

  it('saves an edited plan alone though nobody has saved his lineup', async function () {
    // The server holds no lineup of his side, and he has changed none.
    const held = server()
    await plan(held)
    expect(saveDisabled()).equals(true)
    await type(1, 2, ['p'])
    expect(saveDisabled()).equals(false)
    await click('Save Rosters')
    await waitFor(() => held.savedPlans.length === 1, 'the plan saved')
    expect(held.writes).deep.equals(['plan'])
    expect(held.saved).deep.equals([])
  })

  it('restores the saved plan on Cancel, and asks before leaving an edited one', async function () {
    const held = accepted()
    held.plans = {
      away: null,
      home: {
        ...HOME_PLAN,
        plan: {
          enabled: true,
          innings: 7,
          rows: [
            {
              player: { gumboId: 201, fullName: 'Hawk 1', jersey: '1' },
              cells: ['P', 'P', '', '', '', '', '']
            }
          ]
        }
      }
    }
    await plan(held)
    expect(cell(1, 1).textContent).equals('P')
    expect(cell(1, 7)).not.equals(null)
    await type(1, 1, ['Delete'])
    expect(saveDisabled()).equals(false)
    await click('Back')
    expect(document.body.textContent).includes('Save or Discard Changes')
    await click('Keep editing')
    await click('Cancel')
    await waitFor(() => cell(1, 1)?.textContent === 'P', 'the saved plan')
    expect(saveDisabled()).equals(true)
  })

  describe('a plan saved elsewhere while his is open', function () {
    /** Hawk 1's plan, opening at the cell given. */
    const hawkPlan = (first: PlanCell): GamePlansResponse => ({
      away: null,
      home: {
        ...HOME_PLAN,
        plan: {
          enabled: true,
          innings: 6,
          rows: [
            {
              player: { gumboId: 201, fullName: 'Hawk 1', jersey: '1' },
              cells: [first, '', '', '', '', '']
            }
          ]
        }
      }
    })
    async function opened(
      held: Server
    ): Promise<{ changes: FakeChanges; reads: () => number }> {
      let reads = 0
      held.client.gamePlans = async () => {
        reads++
        return held.plans
      }
      const changes = new FakeChanges()
      await coach(held, { socket: changes })
      await click('Plan', 'tab')
      await waitFor(() => cell(1, 1) != null, 'the plan sheet')
      return { changes, reads: () => reads }
    }

    it('reads it in under a clean plan, for his team and on a resync only', async function () {
      const held = accepted()
      held.plans = hawkPlan('P')
      const { changes, reads } = await opened(held)
      expect(cell(1, 1).textContent).equals('P')
      const before = reads()
      // The other team's save is not his.
      held.plans = hawkPlan('C')
      await changes.plans('away')
      expect(reads()).equals(before)
      expect(cell(1, 1).textContent).equals('P')
      await changes.plans('home')
      await waitFor(() => cell(1, 1)?.textContent === 'C', 'the newer plan')
      expect(saveDisabled()).equals(true)
      held.plans = hawkPlan('SS')
      await changes.emit({ type: 'resync', gameId: 'g1' })
      await waitFor(
        () => cell(1, 1)?.textContent === 'SS',
        'the plan on resync'
      )
      expect(saveDisabled()).equals(true)
      expect(held.writes).deep.equals([])
    })

    it('keeps his edits over it, saves them over it, and Cancel goes back to it', async function () {
      const held = accepted()
      held.plans = hawkPlan('P')
      const { changes } = await opened(held)
      await type(1, 2, ['s'])
      expect(saveDisabled()).equals(false)
      held.plans = hawkPlan('C')
      await changes.plans('home')
      // His draft stands: the first inning as he opened it, his edit kept.
      expect(cell(1, 1).textContent).equals('P')
      expect(cell(1, 2).textContent).equals('SS')
      expect(saveDisabled()).equals(false)
      await click('Cancel')
      await waitFor(
        () => cell(1, 1)?.textContent === 'C',
        'the newer saved plan'
      )
      expect(cell(1, 2).textContent).equals('')
      expect(saveDisabled()).equals(true)
      // Edited again over the newer plan and the plan saved elsewhere once
      // more, his Save is the one stored.
      await type(1, 2, ['l'])
      held.plans = hawkPlan('1B')
      await changes.plans('home')
      expect(cell(1, 1).textContent).equals('C')
      await click('Save Rosters')
      await waitFor(() => held.savedPlans.length === 1, 'the plan save')
      expect(held.savedPlans[0].rows[0].cells.slice(0, 2)).deep.equals([
        'C',
        'LF'
      ])
      expect(held.writes).deep.equals(['plan'])
    })
  })

  describe('his plan’s first inning, before the first pitch', function () {
    /**
     * His plan with Hawk 1 to 9 in batting order, `first` their inning 1
     * column, the rest blank: on when it holds a position, as the server
     * stores it.
     */
    function firstInning(held: Server, first: PlanCell[]): void {
      held.plans = {
        away: null,
        home: {
          ...HOME_PLAN,
          plan: {
            enabled: first.some(isPosition),
            innings: 6,
            rows: [1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => ({
              player: {
                gumboId: 200 + n,
                fullName: `Hawk ${n}`,
                jersey: `${n}`
              },
              cells: [first[n - 1] ?? '', '', '', '', '', '']
            }))
          }
        }
      }
    }
    /**
     * An inning 1 column that keeps Hawk 1 to 9 at P to RF, but for the
     * cells given, by Hawk.
     */
    const column = (changes: Record<number, PlanCell> = {}): PlanCell[] =>
      POSITIONS.map((position, at) => changes[at + 1] ?? position)
    /** Hawk 1 and 2 swapped, P and C: the rest keep their positions. */
    const SWAPPED = column({ 1: 'C', 2: 'P' })
    /**
     * Opens his screen over a game that takes each lineup save, as the
     * server's roster action does, so the game read back holds it.
     */
    async function opened(held: Server): Promise<void> {
      const games = new DevelopmentScoringSource()
      let session: ScoringSession | undefined
      const saveLineups = held.client.saveLineups.bind(held.client)
      held.client.saveLineups = async (gameId, body) => {
        const answer = await saveLineups(gameId, body)
        const game = copyState(session!.resumable().state)
        const team = game.liveData.boxscore.teams[body.side]
        for (const position of POSITIONS) {
          const index = body.defense[position]
          team.defense[position] =
            index == null ? null : (team.players[index] ?? null)
        }
        session!.apply({ type: 'lineup', kind: 'roster', setup: setupOf(game) })
        await session!.flush()
        return answer
      }
      await coach(held, {
        source: {
          open: async (game, away, home) => {
            session = await games.open(game, away, home)
            return session
          }
        }
      })
    }
    /** Who the Defense tab shows at each position, by gumbo id. */
    async function shownDefense(): Promise<Record<string, string | null>> {
      await click('Defense', 'tab')
      return Object.fromEntries(
        POSITIONS.map(position => [
          position,
          document
            .querySelector(`[data-roster-target="defense-${position}"]`)!
            .getAttribute('data-roster-player')
        ])
      )
    }
    /** Hawk 1 to 9 at P to RF, but for the positions given. */
    const fielding = (
      changes: Record<string, number> = {}
    ): Record<string, number> => ({
      ...Object.fromEntries(POSITIONS.map((position, i) => [position, i])),
      ...changes
    })

    it('starts the lineup he saves in it, and Defense shows it', async function () {
      const held = accepted()
      firstInning(held, SWAPPED)
      await opened(held)
      await click('Plan', 'tab')
      await waitFor(() => cell(1, 1) != null, 'the plan sheet')
      // An edit to a later inning, so there is something to save.
      await type(1, 2, ['p'])
      await click('Save Rosters')
      await waitFor(() => held.savedPlans.length === 1, 'the plan saved')
      expect(held.writes).deep.equals(['lineups', 'plan'])
      expect(held.saved[0].defense).deep.equals(fielding({ P: 1, C: 0 }))
      expect(held.savedPlans[0].enabled).equals(true)
      await waitFor(() => saveDisabled(), 'a clean screen')
      const shown = await shownDefense()
      expect([shown.P, shown.C, shown.RF]).deep.equals(['202', '201', '209'])
      expect(document.body.textContent).not.includes('not applied')
      expect(document.body.textContent).includes(
        'Saved. Defense set from the plan’s inning 1.'
      )
    })

    /**
     * Drags the fielder at `from` on the Defense tab onto `to`. jsdom lays
     * nothing out, so only `to` is drawn under the pointer.
     */
    async function moveFielder(from: string, to: string): Promise<void> {
      await click('Defense', 'tab')
      const source = document.querySelector(
        `[data-roster-target="defense-${from}"]`
      )!
      // eslint-disable-next-line @typescript-eslint/unbound-method
      const original = HTMLElement.prototype.getBoundingClientRect
      HTMLElement.prototype.getBoundingClientRect = function () {
        const target = this.getAttribute('data-roster-target')
        const x = target == null ? 0 : target === `defense-${to}` ? 200 : -1000
        // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
        return {
          x,
          y: 0,
          left: x,
          top: 0,
          right: x + 400,
          bottom: 800,
          width: 400,
          height: 800
        } as DOMRect
      }
      try {
        for (const [type, x] of [
          ['pointerdown', 0],
          ['pointermove', 250],
          ['pointerup', 250]
        ] as const)
          await act(async () => {
            const event = new window.MouseEvent(type, {
              bubbles: true,
              button: 0,
              clientX: x,
              clientY: 10
            })
            Object.defineProperty(event, 'pointerId', { value: 1 })
            source.dispatchEvent(event)
            await new Promise(resolve =>
              setTimeout(resolve, type === 'pointerdown' ? 520 : 20)
            )
          })
      } finally {
        HTMLElement.prototype.getBoundingClientRect = original
      }
    }

    it('says when his inning 1 puts someone else where he moved a fielder on Defense', async function () {
      const held = server()
      // Hawk 5 plays shortstop in inning 1; Hawk 4 sits.
      firstInning(held, column({ 4: '', 5: 'SS' }))
      await opened(held)
      // He moves Hawk 4 from second to short, Hawk 5 to second.
      await moveFielder('2B', 'SS')
      const moved = await shownDefense()
      expect([moved['2B'], moved.SS]).deep.equals(['205', '204'])
      await click('Save Rosters')
      await waitFor(() => held.saved.length === 1, 'the lineup saved')
      // Hawk 5 is saved at short, as the plan has him; Hawk 4 leaves it.
      const { '2B': second, ...rest } = fielding()
      expect(second).equals(3)
      expect(held.saved[0].defense).deep.equals(rest)
      await waitFor(
        () =>
          document.body.textContent!.includes(
            'Saved. Defense set from the plan’s inning 1.'
          ),
        'the notice'
      )
    })

    it('says when his inning 1 benches a fielder the Defense tab has, leaving his position empty', async function () {
      const held = server()
      // Hawk 4, at second on Defense, sits inning 1, and nobody takes second.
      firstInning(held, column({ 4: '' }))
      await opened(held)
      await stageChange()
      await click('Save Rosters')
      await waitFor(() => held.saved.length === 1, 'the lineup saved')
      const { '2B': second, ...rest } = fielding()
      expect(second).equals(3)
      expect(held.saved[0].defense).deep.equals(rest)
      await waitFor(
        () =>
          document.body.textContent!.includes(
            'Saved. Defense set from the plan’s inning 1.'
          ),
        'the notice'
      )
    })

    it('says his inning 1 set the defence beside the plan’s warnings', async function () {
      const held = accepted()
      firstInning(held, column({ 4: '', 5: 'SS' }))
      held.plans.home = {
        ...held.plans.home!,
        rules: {
          ...DEFAULT_PLAYING_TIME_RULES,
          defensivePlayingTime: true,
          measuredIn: 'outs'
        }
      }
      await opened(held)
      await moveFielder('2B', 'SS')
      await click('Plan', 'tab')
      await waitFor(() => cell(1, 1) != null, 'the plan sheet')
      await type(9, 2, ['l'])
      await click('Save Rosters')
      await waitFor(() => held.savedPlans.length === 1, 'the plan saved')
      await waitFor(
        () =>
          /Saved\. Defense set from the plan’s inning 1\. Plan has .+ playing-time warnings?\./.test(
            document.body.textContent!
          ),
        'the notice'
      )
    })

    it('says nothing of his inning 1 when it agrees with his Defense edit', async function () {
      const held = server()
      firstInning(held, column({ 4: 'SS', 5: '2B' }))
      await opened(held)
      await moveFielder('2B', 'SS')
      await click('Save Rosters')
      await waitFor(() => held.saved.length === 1, 'the lineup saved')
      expect(held.saved[0].defense).deep.equals(fielding({ '2B': 4, SS: 3 }))
      await settle()
      expect(document.body.textContent).not.includes('Defense set from')
    })

    it('keeps the Defense tab’s defence for a plan with no position in it', async function () {
      const held = server()
      firstInning(
        held,
        column().map((): PlanCell => '')
      )
      await opened(held)
      await stageChange()
      await click('Save Rosters')
      await waitFor(() => held.saved.length === 1, 'the lineup saved')
      expect(held.saved[0].defense).deep.equals(fielding())
      await settle()
      expect(held.writes).deep.equals(['lineups'])
    })

    it('leaves the defence alone once the game is under way', async function () {
      const held = accepted()
      firstInning(held, SWAPPED)
      await coach(held, {
        source: {
          open: async () =>
            ScoringSession.start(memoryStore(), 'g1', gameUnderWay())
        }
      })
      await click('Plan', 'tab')
      await waitFor(() => cell(1, 1) != null, 'the plan sheet')
      await type(1, 2, ['s'])
      await click('Save Rosters')
      await waitFor(() => held.savedPlans.length === 1, 'the plan saved')
      await settle()
      // The plan alone: no lineup with its first inning is saved.
      expect(held.writes).deep.equals(['plan'])
      const shown = await shownDefense()
      expect([shown.P, shown.C]).deep.equals(['201', '202'])
    })

    it('does not start a column that leaves nobody pitching, and says so', async function () {
      const held = server()
      // Hawk 1 leaves the mound to catch, and nobody takes it.
      firstInning(held, column({ 1: 'C', 2: '1B', 3: '' }))
      await opened(held)
      await click('Lineup', 'tab')
      await click('Remove Hawk 9')
      await click('Save Rosters')
      await waitFor(() => held.saved.length === 1, 'the lineup saved')
      expect(held.saved[0].defense).deep.equals(fielding())
      await waitFor(
        () =>
          document.body.textContent!.includes(
            'Saved. Inning 1 plan not applied: needs a pitcher.'
          ),
        'the notice'
      )
      const shown = await shownDefense()
      expect([shown.P, shown.C]).deep.equals(['201', '202'])
    })

    it('says so beside the plan’s warnings', async function () {
      const held = accepted()
      firstInning(held, column({ 1: 'C', 2: '1B', 3: '' }))
      held.plans.home = {
        ...held.plans.home!,
        rules: {
          ...DEFAULT_PLAYING_TIME_RULES,
          defensivePlayingTime: true,
          measuredIn: 'outs'
        }
      }
      await opened(held)
      await click('Plan', 'tab')
      await waitFor(() => cell(1, 1) != null, 'the plan sheet')
      await type(2, 2, ['c'])
      await click('Save Rosters')
      await waitFor(() => held.savedPlans.length === 1, 'the plan saved')
      expect(held.writes).deep.equals(['plan'])
      await waitFor(
        () =>
          /Saved\. Inning 1 plan not applied: needs a pitcher\. Plan has .+ playing-time warnings?\./.test(
            document.body.textContent!
          ),
        'the notice'
      )
    })
  })

  it('drops a reread of his plan sent before his save and answered after it', async function () {
    const held = accepted()
    const older = held.plans
    // The reread is read before his save commits, and answers after it.
    let answer: (() => void) | undefined
    let reads = 0
    held.client.gamePlans = async () => {
      reads++
      if (reads === 1) return held.plans
      return await new Promise(resolve => {
        answer = () => {
          resolve(older)
        }
      })
    }
    const changes = new FakeChanges()
    await coach(held, { socket: changes })
    await click('Plan', 'tab')
    await waitFor(() => cell(1, 1) != null, 'the plan sheet')
    await changes.plans('home')
    expect(answer).not.equals(undefined)
    await type(1, 2, ['s'])
    await click('Save Rosters')
    await waitFor(() => held.savedPlans.length === 1, 'the plan saved')
    await waitFor(() => saveDisabled(), 'a clean plan')
    await act(async () => {
      answer!()
    })
    await settle()
    // The plan he saved stands, clean: the older answer is not his base.
    expect(cell(1, 2).textContent).equals('SS')
    expect(saveDisabled()).equals(true)
  })

  it('comes to the plan it saved when Cancel is pressed while that save is out', async function () {
    const held = accepted()
    const answered = held.client.saveGamePlan.bind(held.client)
    let answer: () => void = () => undefined
    held.client.saveGamePlan = async (...sent) => {
      await new Promise<void>(resolve => {
        answer = resolve
      })
      return await answered(...sent)
    }
    await plan(held)
    await type(3, 2, ['s'])
    await click('Save Rosters')
    await click('Cancel')
    await act(async () => {
      answer()
    })
    await settle()
    expect(held.savedPlans).has.length(1)
    expect(cell(3, 2).textContent).equals('SS')
    expect(saveDisabled()).equals(true)
  })

  it('keeps the edited plan when its save fails, and says so', async function () {
    const held = accepted()
    held.client.saveGamePlan = async () => {
      throw new Error('offline')
    }
    await plan(held)
    await type(3, 2, ['s'])
    await click('Save Rosters')
    await waitFor(
      () => document.body.textContent!.includes('Unable to save the lineup'),
      'the failure'
    )
    expect(cell(3, 2).textContent).equals('SS')
    expect(saveDisabled()).equals(false)
  })

  it('says the plan could not be read, and saves none', async function () {
    const held = accepted()
    held.client.gamePlans = async () => {
      throw new Error('offline')
    }
    await coach(held)
    await click('Plan', 'tab')
    expect(document.body.textContent).includes(
      'Unable to load the game plan. Please try again.'
    )
    expect(cell(1, 1)).equals(null)
    expect(saveDisabled()).equals(true)
  })

  it('tells somebody the server answers no plan, an admin who is neither the team’s coach nor its assistant, that it is the coaches’ and assistants’, and saves none', async function () {
    const held = accepted()
    held.client.gamePlans = async () => ({ away: null, home: null })
    let plansSaved = 0
    held.client.saveGamePlan = async () => {
      plansSaved++
      throw new Error('No plan should be saved')
    }
    await coach(held)
    await click('Plan', 'tab')
    expect(document.body.textContent).includes(
      "Only the team's coaches and assistants can see its game plan."
    )
    expect(document.body.textContent).not.includes(
      'Unable to load the game plan'
    )
    expect(cell(1, 1)).equals(null)
    expect(saveDisabled()).equals(true)
    expect(plansSaved).equals(0)
  })
})

describe('a game swapped under the coach screen', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  /** The game after the swap: the Owls at home, his Hawks away. */
  const swappedGame = (held: Server): NamedGameDetail => ({
    ...held.game,
    homeTeamId: 'away',
    awayTeamId: 'home',
    homeTeamName: 'Owls',
    awayTeamName: 'Hawks',
    coachSides: ['away']
  })
  const swappedLineups = (digest: string): GameLineupsResponse => {
    const read = lineups(digest, true)
    return {
      home: { ...read.away },
      away: { ...read.home },
      digest
    }
  }
  const notice = async (changes: FakeChanges): Promise<void> => {
    await changes.emit({
      type: 'change',
      gameId: 'g1',
      kind: 'game',
      at: '2026-10-23T12:00:00Z',
      data: {
        status: 'scheduled',
        awayScore: null,
        homeScore: null,
        homeTeamId: 'away',
        awayTeamId: 'home'
      }
    })
  }

  for (const recorded of [false, true])
    it(`saves his lineup and adds his guest on his team’s new side, ${recorded ? 'with' : 'without'} a record`, async function () {
      const held = server()
      // His guest is made by a stand-in this fake's guests do not hold.
      held.checksLineups = false
      const changes = new FakeChanges()
      const store = memoryStore()
      const context = (
        game: GameDetail,
        away: RosterEntry[],
        home: RosterEntry[]
      ): Parameters<typeof ScoringSession.open>[2] => ({
        gamePk: 'g1',
        teams: teamsOf(withNamedSides(game)),
        setup: startingSetup(withNamedSides(game), away, home)
      })
      if (recorded) {
        const seed = await ScoringSession.open(
          store,
          'g1',
          context(held.game, roster('away'), roster('home'))
        )
        seed.apply({
          type: 'lineup',
          kind: 'roster',
          setup: setupOf(seed.state),
          confirmed: ['away', 'home']
        })
        await seed.flush()
      }
      let opens = 0
      await coach(held, {
        socket: changes,
        source: {
          open: async (game, away, home) => {
            opens++
            return await ScoringSession.open(
              store,
              'g1',
              context(game, away, home)
            )
          }
        }
      })
      expect(opens).equals(1)

      held.game = swappedGame(held)
      held.client.gameLineups = async () => swappedLineups('swapped')
      if (recorded) {
        const stored = store.games.get('g1')!
        store.games.set('g1', {
          ...stored,
          currentPlay: {
            ...stored.currentPlay!,
            teamStation: (stored.currentPlay as { teamStation?: unknown })
              .teamStation
          }
        })
      }
      // The old editor stays in the page while it fades out, before the new
      // one, so a press by label would land in it and be lost with it.
      const before = node('Save Rosters')!
      await notice(changes)
      await waitFor(() => opens === 2, 'the game read again')
      await waitFor(
        () => !before.isConnected && node('Save Rosters') != null,
        'the new editor alone'
      )

      const guests: unknown[] = []
      held.client.createGuestPlayer = async (gameId, side, player) => {
        guests.push({ gameId, side, player })
        return {
          ...roster('home')[0],
          userId: userIdOfGumbo(9000002),
          gumboId: 9000002,
          shortName: 'Hawks G'
        }
      }
      await click('Create Player')
      await click('Create Placeholder Player')
      await click('Create')
      expect(guests).has.length(1)
      expect(guests[0]).includes({ gameId: 'g1', side: 'away' })

      held.answer = async () => swappedLineups('mine')
      await click('Save Rosters')
      await waitFor(() => held.saved.length === 1, 'the saved lineup')
      expect(held.saved[0].side).equals('away')
      expect(held.saved[0].players.map(player => player.gumboId)).includes(201)
    })

  it('asks before reading the game again over a staged change', async function () {
    const held = server()
    const changes = new FakeChanges()
    let opens = 0
    const games = new DevelopmentScoringSource()
    await coach(held, {
      socket: changes,
      source: {
        open: async (game, away, home) => {
          opens++
          return await games.open(game, away, home)
        }
      }
    })
    await stageChange()
    held.game = swappedGame(held)
    await notice(changes)
    await waitFor(
      () => document.body.textContent!.includes('Home and away were swapped'),
      'the swap notice'
    )
    expect(opens).equals(1)
    await click('Read the game again')
    await waitFor(() => opens === 2, 'the game read again')
    await eased()
    expect(document.body.textContent).not.includes('Home and away were swapped')
  })

  it('follows a reset: a clean screen reads the game again, and a staged change is asked about first (A9)', async function () {
    const held = server()
    const changes = new FakeChanges()
    let opens = 0
    const games = new DevelopmentScoringSource()
    await coach(held, {
      socket: changes,
      source: {
        open: async (game, away, home) => {
          opens++
          return await games.open(game, away, home)
        }
      }
    })
    const reset = async (generation: number): Promise<void> => {
      held.game = { ...held.game, generation }
      await changes.emit({
        type: 'change',
        gameId: 'g1',
        kind: 'game',
        at: '2026-10-24T12:00:00Z',
        data: {
          status: 'scheduled',
          awayScore: null,
          homeScore: null,
          homeTeamId: held.game.homeTeamId,
          awayTeamId: held.game.awayTeamId,
          generation
        }
      })
    }
    // As above: the change is staged once the old editor has faded out.
    const before = node('Save Rosters')!
    await reset(1)
    await waitFor(() => opens === 2, 'the game read again')
    await waitFor(
      () => !before.isConnected && node('Save Rosters') != null,
      'the new editor alone'
    )
    await stageChange()
    await reset(2)
    await waitFor(
      () => document.body.textContent!.includes('This game was reset.'),
      'the reset notice'
    )
    expect(document.body.textContent).includes(
      'Your unsaved changes are for the plays it deleted'
    )
    expect(opens).equals(2)
    await click('Read the game again')
    await waitFor(() => opens === 3, 'the game read again')
    await eased()
    expect(document.body.textContent).not.includes('This game was reset.')
  })

  it('sends the open sheet away, then fades the editor to the spinner and on to the game read again', async function () {
    const restore = preferMotion(false)
    dismissMs = 50
    try {
      const held = server()
      const changes = new FakeChanges()
      const games = new DevelopmentScoringSource()
      let opens = 0
      let open: () => void = () => undefined
      await coach(held, {
        socket: changes,
        source: {
          open: async (game, away, home) => {
            opens++
            if (opens > 1)
              await new Promise<void>(resolve => {
                open = resolve
              })
            return await games.open(game, away, home)
          }
        }
      })
      await eased()
      await stageChange()
      held.game = swappedGame(held)
      await notice(changes)
      await waitFor(
        () => document.body.textContent!.includes('Home and away were swapped'),
        'the swap notice'
      )
      await click('Create Player')
      await eased(SHEET_MS)
      expect(node('First Name')).not.equals(null)
      const editor = node('Save Rosters')!
      await act(async () => {
        node('Read the game again')!.click()
      })
      // The sheet slides out over the editor, which is dead but still there.
      expect(node('First Name')).not.equals(null)
      expect(editor.isConnected).equals(true)
      expect(node('Loading game')).equals(null)
      await act(async () => {
        endModalAnimations()
      })
      await waitFor(() => node('Loading game') != null, 'the spinner')
      expect(node('First Name')).equals(null)
      expect(editor.closest('[aria-hidden="true"]')).not.equals(null)
      await eased()
      expect(editor.isConnected).equals(false)
      await waitFor(() => opens === 2, 'the game read again')
      const spinner = node('Loading game')!
      await act(async () => {
        open()
      })
      await waitFor(() => node('Save Rosters') != null, 'the new editor')
      expect(spinner.closest('[aria-hidden="true"]')).not.equals(null)
      await eased()
      expect(spinner.isConnected).equals(false)
      expect(saveDisabled()).equals(true)
    } finally {
      dismissMs = 0
      restore()
    }
  })

  it(
    'grows the swap banner in over staged edits, and shrinks it out as the game is read again',
    steadily(async () => {
      const restores = [preferMotion(false), layOutAll()]
      try {
        const held = server()
        const changes = new FakeChanges()
        const games = new DevelopmentScoringSource()
        let opens = 0
        await coach(held, {
          socket: changes,
          source: {
            // The second read stays out while the banner goes.
            open: async (game, away, home) =>
              ++opens > 1
                ? await new Promise<never>(() => undefined)
                : await games.open(game, away, home)
          }
        })
        await stageChange()
        held.game = swappedGame(held)
        await expectEases({
          find: () => node('Read the game again'),
          side: 'marginTop',
          gap: 8,
          reduced: false,
          show: async () => {
            await notice(changes)
            await waitFor(
              () => node('Read the game again') != null,
              'the swap notice'
            )
          },
          hide: async () => {
            await act(async () => {
              node('Read the game again')!.click()
            })
          }
        })
      } finally {
        for (const restore of restores) restore()
      }
    })
  )

  /**
   * A source over a game kept in memory with a saved lineup, giving the
   * context for the game's teams as `held` now has them, as the server
   * source does.
   */
  async function recorded(held: Server): Promise<{
    source: NonNullable<React.ComponentProps<typeof CoachGameScreen>['source']>
    opens: () => number
    swap: () => void
  }> {
    const store = memoryStore()
    const context = (
      game: GameDetail,
      away: RosterEntry[],
      home: RosterEntry[]
    ): Parameters<typeof ScoringSession.open>[2] => ({
      gamePk: 'g1',
      teams: teamsOf(withNamedSides(game)),
      setup: startingSetup(withNamedSides(game), away, home)
    })
    const seed = await ScoringSession.open(
      store,
      'g1',
      context(held.game, roster('away'), roster('home'))
    )
    seed.apply({
      type: 'lineup',
      kind: 'roster',
      setup: setupOf(seed.state),
      confirmed: ['away', 'home']
    })
    await seed.flush()
    let opens = 0
    return {
      opens: () => opens,
      source: {
        open: async (game, away, home) => {
          opens++
          return await ScoringSession.open(
            {
              load: async id => ({
                ...(await store.load(id)),
                context: context(
                  held.game,
                  roster(held.game.awayTeamId),
                  roster(held.game.homeTeamId)
                )
              }),
              save: async (id, change) => await store.save(id, change)
            },
            'g1',
            context(game, away, home)
          )
        }
      },
      swap: () => {
        held.game = swappedGame(held)
        held.client.gameLineups = async () => swappedLineups('swapped')
        const stored = store.games.get('g1')!
        store.games.set('g1', {
          ...stored,
          currentPlay: {
            ...stored.currentPlay!,
            teamStation: (stored.currentPlay as { teamStation?: unknown })
              .teamStation
          }
        })
      }
    }
  }

  it('reads the game again when a swap made while the socket was down comes to light on resync', async function () {
    const held = server()
    const changes = new FakeChanges()
    const game = await recorded(held)
    await coach(held, { socket: changes, source: game.source })
    expect(game.opens()).equals(1)
    game.swap()
    await changes.emit({ type: 'resync', gameId: 'g1' })
    await waitFor(() => game.opens() === 2, 'the game read again')
    // Once, though the resync's read and its lineup reload both found it.
    await settle()
    expect(game.opens()).equals(2)
  })

  it('reads the game again when a lineup reload finds another generation, the sides as they were (A9)', async function () {
    const held = server()
    const changes = new FakeChanges()
    const game = await recorded(held)
    await coach(held, { socket: changes, source: game.source })
    await waitFor(() => held.reads.lineups >= 2, 'the digest read')
    expect(game.opens()).equals(1)
    // A reset's lineups notice, before its game notice: the lineups read
    // names the next generation.
    const read = held.client.gameLineups.bind(held.client)
    held.client.gameLineups = async gameId => ({
      ...(await read(gameId)),
      generation: (held.game.generation ?? 0) + 1
    })
    await changes.change('lineups', 'reset')
    await waitFor(() => game.opens() === 2, 'the game read again')
  })

  it('hands a lineup change read after a swap to the swap, never his old side', async function () {
    const held = server()
    const changes = new FakeChanges()
    const game = await recorded(held)
    await coach(held, { socket: changes, source: game.source })
    await waitFor(() => held.reads.lineups >= 2, 'the digest read')
    await stageChange()
    game.swap()
    // The lineups notice arrives before the game's: the staged change is
    // warned over, and Cancel reads the game again.
    await changes.change('lineups', 'swapped')
    await waitFor(
      () => document.querySelector('[data-testid="Roster conflict"]') != null,
      'the warning'
    )
    await click('Cancel')
    await waitFor(
      () =>
        game.opens() === 2 ||
        document.body.textContent!.includes('Home and away were swapped'),
      'the swap taken up'
    )
    expect(held.saved).deep.equals([])
  })
})

describe('a coach’s lineup save', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  const game = createDevelopmentSession(
    gameFixture,
    roster('away'),
    roster('home')
  )

  it('names each player by who he is, and indexes into them', function () {
    const draft = copyState(game)
    const team = draft.liveData.boxscore.teams.away
    const [first, second] = team.battingOrder
    const body = lineupsBody(draft, 'away', 'd1', second, [
      { base: '2B', player: first },
      // Not his side's: left out.
      { base: '1B', player: draft.liveData.boxscore.teams.home.players[0] }
    ])
    expect(body.side).equals('away')
    expect(body.base).equals('d1')
    expect(body.players[0]).deep.equals({
      gumboId: 101,
      fullName: draft.gameData.players[team.players[0]].fullName,
      jersey: '1'
    })
    expect(body.nextBatter).equals(team.players.indexOf(second))
    expect(body.runners).deep.equals([
      { base: '2B', player: team.players.indexOf(first) }
    ])
    // The other side's batter due is not this side's to name.
    const other = lineupsBody(
      draft,
      'home',
      'd1',
      draft.liveData.boxscore.teams.away.battingOrder[0]
    )
    expect(other.nextBatter).equals(undefined)
    expect(other.runners).equals(undefined)
  })

  it('lists each side’s batting order by who bats, for the box score', function () {
    const draft = copyState(game)
    const made = addDevelopmentPlayer(draft, 'home', 9000000, 'Made Up')
    draft.liveData.boxscore.teams.home.battingOrder.push(made)
    const accounts = [...roster('away'), ...roster('home')].map(row => ({
      ...row,
      userId: userIdOfGumbo(row.gumboId! + 1000)
    }))
    const orders = battingOrders(draft, ['away', 'home'], accounts)
    expect(orders.away!.map(batter => batter.userId)).deep.equals([
      ...[1101, 1102, 1103, 1104, 1105, 1106, 1107, 1108, 1109].map(
        userIdOfGumbo
      )
    ])
    expect(orders.away![0]).deep.equals({
      userId: userIdOfGumbo(1101),
      shortName: 'Owl 1',
      gumboId: 101
    })
    expect(orders.home).has.length(10)
    expect(orders.home![9]).deep.equals({
      userId: null,
      shortName: 'Made Up',
      gumboId: made
    })
    // One side's alone.
    expect(Object.keys(battingOrders(draft, ['home']))).deep.equals(['home'])
  })
})

describe('the Coach Game pill', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  this.timeout(20000)

  async function gameScreen(
    coachSides: Array<'away' | 'home'>
  ): Promise<string[]> {
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    client.game = async () => ({
      ...gameFixture,
      canScore: false,
      coachSides,
      assignedRoles: { away: ['coach'], home: ['coach'] }
    })
    client.teams = async () => []
    client.boxScore = async () => ({
      batting: [],
      pitching: [],
      stats: undefined
    })
    const opened: string[] = []
    await render(
      <GameScreen
        signedIn
        client={client}
        gameId="g1"
        initialTab="boxScore"
        onCoachGame={teamId => {
          opened.push(teamId)
        }}
      />
    )
    return opened
  }

  it('opens a head coach’s one team straight away', async function () {
    const opened = await gameScreen(['away'])
    await click('Coach')
    expect(opened).deep.equals(['away'])
  })

  it('asks a head coach of both teams which to coach', async function () {
    const opened = await gameScreen(['away', 'home'])
    await click('Coach')
    expect(opened).deep.equals([])
    expect(document.body.textContent).includes('Coach which team?')
    await click('Hawks')
    expect(opened).deep.equals(['home'])
  })
})

describe('Coach Game in the app', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  this.timeout(30000)

  function fixtureFetch(): void {
    globalThis.fetch = async input => {
      const path = (
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url
      ).split('?')[0]
      const data = path.endsWith('/auth/me')
        ? { id: userIdOfGumbo(100), displayName: 'Coach', isAdmin: false }
        : path.endsWith('/games/g1/events')
          ? { plays: [], currentPlay: null }
          : path.endsWith('/games/g1/lineups')
            ? lineups('first', false)
            : path.endsWith('/games/g1/box-score')
              ? { batting: [], pitching: [] }
              : path.endsWith('/games/g1')
                ? {
                    ...gameFixture,
                    canScore: false,
                    coachSides: ['home'],
                    assignedRoles: { away: [], home: ['coach'] }
                  }
                : path.endsWith('/default-lineup')
                  ? { lineup: null, fromGameId: null, setAt: null }
                  : path.endsWith('/health')
                    ? NO_DICTATION
                    : path.endsWith('/roster')
                      ? roster(path.includes('/away/') ? 'away' : 'home')
                      : path.endsWith('/live-streams')
                        ? { streams: [] }
                        : []
      return new Response(JSON.stringify(data), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }
  }

  it('opens full screen from the game’s pill, and Back returns to its Box score tab', async function () {
    fixtureFetch()
    showRoute({ name: 'game', gameId: 'g1' }, true)
    await render(<App />)
    await waitFor(() => node('Coach') != null, 'the button')
    await click('Coach')
    expect(currentRoute()).include({
      name: 'coachGame',
      gameId: 'g1',
      teamId: 'home'
    })
    await waitFor(() => node('Save Rosters') != null, 'the roster screen')
    // Its own header, not the app's: no app navigation either.
    expect(node('Schedule')).equals(null)
    await click('Back')
    await settle()
    expect(currentRoute()).include({
      name: 'game',
      gameId: 'g1',
      tab: 'boxScore'
    })
    expect(node('Box score', 'tab')?.getAttribute('aria-selected')).equals(
      'true'
    )
  })

  it('opens from its own address over the game’s Box score', async function () {
    fixtureFetch()
    showRoute({ name: 'coachGame', gameId: 'g1', teamId: 'home' }, true)
    await render(<App />)
    await waitFor(() => node('Save Rosters') != null, 'the roster screen')
    await click('Back')
    await settle()
    expect(currentRoute()).include({ name: 'game', tab: 'boxScore' })
  })
})

describe('the coach’s Defense tab under a notice', function () {
  onSteadyClock()
  it('draws the field at one height while the notice over the editor eases in, and at one as it goes', async function () {
    // Little room: the field is what gives way.
    const whole = 300
    const putBack = layOutAll(24)
    const restoreMotion = preferMotion(false)
    try {
      const held = server()
      let refuse = true
      held.answer = async () => {
        if (refuse)
          throw new HttpError('conflict', 'That lineup cannot be saved')
        return await new Promise<GameLineupsResponse>(() => undefined)
      }
      await coach(held)
      await stageChange()
      await click('Defense', 'tab')
      const lay = async (height: number): Promise<void> => {
        const box = document.querySelector(
          '[data-testid="Defensive field viewport"]'
        ) as unknown as { __reactLayoutHandler: (event: unknown) => void }
        await act(async () => {
          box.__reactLayoutHandler({
            nativeEvent: { layout: { x: 0, y: 0, width: 400, height } }
          })
        })
      }
      await lay(whole)
      const notice = (): number => {
        const words = [...document.querySelectorAll('[role="alert"]')].find(
          each => each.textContent === 'That lineup cannot be saved'
        )
        if (words == null) return 0
        const { height } = revealOf(words, 'marginTop', 8).style
        return height === 'auto' ? 24 : parseFloat(height)
      }
      for (const coming of [true, false]) {
        refuse = coming
        await act(async () => {
          node('Save Rosters')!.click()
        })
        const notices = new Set<number>()
        const fields = new Set<string>()
        for (let frame = 0; frame < 25; frame++) {
          const now = notice()
          notices.add(now)
          // Told whole, as a browser tells it, while the notice is not.
          await lay(Math.round(whole - now))
          fields.add(
            document.querySelector<HTMLElement>(
              '[data-testid="Defense P card"]'
            )!.style.height
          )
          await act(async () => {
            await new Promise(resolve => setTimeout(resolve, 16))
          })
        }
        expect(notices.size, 'heights on the way').greaterThan(4)
        expect([...fields]).has.length(1)
      }
    } finally {
      restoreMotion()
      putBack()
    }
  })
})

describe('leaving Coach Game with changes not saved', function () {
  onSteadyClock()
  const asking = (): boolean =>
    [...document.querySelectorAll<HTMLElement>('[aria-label="Discard"]')].some(
      each => {
        for (
          let at: HTMLElement | null = each;
          at != null && at !== document.body;
          at = at.parentElement
        )
          if (getComputedStyle(at).pointerEvents === 'none') return false
        return true
      }
    )
  /** A promise settled by hand. */
  function byHand<T>(): {
    promise: Promise<T>
    resolve: (value: T) => Promise<void>
    reject: (error: Error) => Promise<void>
  } {
    let resolve: (value: T) => void = () => undefined
    let reject: (error: Error) => void = () => undefined
    const promise = new Promise<T>((_resolve, _reject) => {
      resolve = _resolve
      reject = _reject
    })
    return {
      promise,
      resolve: async value => {
        await act(async () => {
          resolve(value)
        })
        await settle()
      },
      reject: async error => {
        await act(async () => {
          reject(error)
        })
        await settle()
      }
    }
  }
  /** A server whose game already holds his lineup: Save waits for a change. */
  function accepted(): Server {
    const held = server()
    held.client.gameLineups = async () => {
      held.reads.lineups++
      return lineups('first', true)
    }
    return held
  }
  /**
   * The read behind a save stays out: this server's game would not hold what
   * was saved, and the editor would tell his lineup from it as a new change.
   */
  function holdReads(held: Server): void {
    held.client.gameLineups = async () =>
      await new Promise<GameLineupsResponse>(() => undefined)
  }
  const cell = (row: number, inning: number): HTMLElement =>
    document.querySelector<HTMLElement>(
      `[data-testid="Plan cell ${row}-${inning}"]`
    )!
  async function editPlan(row: number, inning: number): Promise<void> {
    await click('Plan', 'tab')
    await waitFor(() => cell(row, inning) != null, 'the plan sheet')
    await act(async () => {
      cell(row, inning).click()
    })
    await settle()
    const grid = document.querySelector<HTMLElement>(
      '[data-testid="Plan grid"]'
    )!
    for (const key of ['c', 'f'])
      await act(async () => {
        grid.dispatchEvent(
          new window.KeyboardEvent('keydown', {
            key,
            bubbles: true,
            cancelable: true
          })
        )
      })
    await act(async () => {
      grid.blur()
    })
    await settle()
  }
  /** Leaves by the chevron, and saves from the question. */
  async function saveFromTheQuestion(): Promise<void> {
    await click('Back')
    expect(asking(), 'asked').equals(true)
    await click('Save')
  }

  it('leaves on Save only once the server has answered', async function () {
    const held = accepted()
    const answer = byHand<GameLineupsResponse>()
    held.answer = async () => await answer.promise
    const screen = await coach(held)
    await stageChange()
    await saveFromTheQuestion()
    await eased(SHEET_MS)
    expect(held.saved).has.length(1)
    expect(asking()).equals(false)
    expect(screen.exits()).equals(0)
    await answer.resolve(lineups('mine', true))
    expect(screen.exits()).equals(1)
  })

  it('leaves by browser Back too, though the draft turns clean while the save is out', async function () {
    const routes: string[] = []
    function Observer(): null {
      useBrowserBack(route => {
        routes.push(route.name)
      })
      return null
    }
    showRoute({ name: 'game', gameId: 'g1', tab: 'boxScore' }, true)
    showRoute({ name: 'coachGame', gameId: 'g1', teamId: 'home' })
    const held = accepted()
    const answer = byHand<GameLineupsResponse>()
    held.answer = async () => await answer.promise
    await render(
      <>
        <Observer />
        <CoachGameScreen
          client={held.client}
          gameId="g1"
          teamId="home"
          onExit={() => undefined}
        />
      </>
    )
    await waitFor(() => node('Save Rosters') != null, 'the roster screen')
    await stageChange()
    await act(async () => {
      const popped = new Promise(resolve => {
        window.addEventListener('popstate', resolve, { once: true })
      })
      window.history.back()
      await popped
    })
    await settle()
    expect(asking()).equals(true)
    expect(routes).deep.equals([])
    await click('Save')
    expect(saveDisabled(), 'drawn saved').equals(true)
    expect(routes).deep.equals([])
    await answer.resolve(lineups('mine', true))
    await waitFor(() => routes.length > 0, 'the box score')
    expect(routes).deep.equals(['game'])
  })

  it('stays when the save is refused, saying why, the change still staged', async function () {
    const held = accepted()
    held.answer = async () => {
      throw new HttpError('conflict', 'That lineup cannot be saved')
    }
    const screen = await coach(held)
    const removed = await stageChange()
    await saveFromTheQuestion()
    await eased(SHEET_MS)
    expect(screen.exits()).equals(0)
    expect(document.body.textContent).includes('That lineup cannot be saved')
    expect(node(removed)).equals(null)
    expect(saveDisabled()).equals(false)
    // It asks again.
    await click('Back')
    expect(asking()).equals(true)
  })

  it('stays when something is edited while the save is out', async function () {
    const held = accepted()
    const answer = byHand<GameLineupsResponse>()
    held.answer = async () => await answer.promise
    const screen = await coach(held)
    await stageChange()
    await saveFromTheQuestion()
    await eased(SHEET_MS)
    const removed = await stageChange()
    await answer.resolve(lineups('mine', true))
    await eased()
    expect(screen.exits()).equals(0)
    expect(node(removed)).equals(null)
    expect(saveDisabled()).equals(false)
  })

  it('leaves once a plan saved alone is answered, and after both when both changed', async function () {
    for (const both of [false, true]) {
      const held = accepted()
      const stored = byHand<undefined>()
      const saveGamePlan = held.client.saveGamePlan.bind(held.client)
      held.client.saveGamePlan = async (...sent) => {
        const side = await saveGamePlan(...sent)
        await stored.promise
        return side
      }
      const screen = await coach(held)
      holdReads(held)
      await editPlan(3, 2)
      if (both) await stageChange()
      await saveFromTheQuestion()
      await eased(SHEET_MS)
      expect(held.writes).deep.equals(both ? ['lineups', 'plan'] : ['plan'])
      expect(screen.exits(), 'before the plan’s answer').equals(0)
      await stored.resolve(undefined)
      await eased()
      expect(screen.exits(), both ? 'both' : 'the plan alone').equals(1)
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      host?.remove()
    }
  })

  it('stays with the plan staged when only an edited plan is refused', async function () {
    const held = accepted()
    held.client.saveGamePlan = async () => {
      throw new Error('offline')
    }
    const screen = await coach(held)
    await editPlan(3, 2)
    await stageChange()
    await saveFromTheQuestion()
    await eased(SHEET_MS)
    expect(held.writes).deep.equals(['lineups'])
    expect(screen.exits()).equals(0)
    expect(document.body.textContent).includes('Unable to save the lineup')
    await click('Plan', 'tab')
    // His leadoff batter is out: the row he edited has moved up one.
    expect(cell(2, 2).textContent).equals('CF')
    expect(saveDisabled()).equals(false)
  })

  it('says so and stays, the plan staged, when the save of an edited plan is never answered', async function () {
    const held = accepted()
    const stalled = new TeamStationClient({
      baseUrl: '/api/v1',
      fetch: async () => await new Promise<Response>(() => undefined),
      requestDeadlineMs: 200
    })
    held.client.saveGamePlan = stalled.saveGamePlan.bind(stalled)
    const screen = await coach(held)
    await editPlan(3, 2)
    await saveFromTheQuestion()
    await eased(SHEET_MS)
    expect(screen.exits()).equals(0)
    expect(document.body.textContent).includes('Unable to save the lineup')
    expect(cell(3, 2).textContent).equals('CF')
    expect(saveDisabled()).equals(false)
    // It asks again.
    await click('Back')
    expect(asking()).equals(true)
  })

  it('leaves though a plan sent only to follow the order is refused or never answered, and the next lineup sends it again', async function () {
    const held = accepted()
    held.plans = {
      away: null,
      home: {
        ...HOME_PLAN,
        plan: {
          enabled: false,
          innings: 6,
          rows: [1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => ({
            player: { gumboId: 200 + n, fullName: `Hawk ${n}`, jersey: `${n}` },
            cells: ['', '', '', '', '', '']
          }))
        }
      }
    }
    const saveGamePlan = held.client.saveGamePlan.bind(held.client)
    let sent = 0
    const refused = byHand<undefined>()
    held.client.saveGamePlan = async (...body) => {
      if (++sent === 1) await refused.promise
      return await saveGamePlan(...body)
    }
    const screen = await coach(held)
    holdReads(held)
    await click('Lineup', 'tab')
    // Grab Hawk 3, up two, drop: he leads off.
    const third = document.querySelector<HTMLElement>(
      '[aria-label="Reorder Hawk 3"]'
    )!
    for (const key of ['Enter', 'ArrowUp', 'ArrowUp', 'Enter'])
      await act(async () => {
        third.dispatchEvent(
          new window.KeyboardEvent('keydown', { key, bubbles: true })
        )
      })
    await settle()
    await saveFromTheQuestion()
    await eased(SHEET_MS)
    expect(sent).equals(1)
    expect(screen.exits(), 'before its answer').equals(1)
    await refused.reject(new Error('offline'))
    // The screen is still drawn here: his next lineup takes the plan along.
    await click('Remove Hawk 9')
    await eased()
    await click('Save Rosters')
    await waitFor(() => sent === 2, 'the plan sent again')
    await settle()
    expect(held.savedPlans[0].rows[0].player.gumboId).equals(203)
  })

  for (const out of [false, true])
    it(`answers no and hides the question when the game is read again ${out ? 'while its Save is out' : 'under it'}`, async function () {
      const held = accepted()
      const answer = byHand<GameLineupsResponse>()
      held.answer = async () => await answer.promise
      let exits = 0
      const draw = async (teamId: string): Promise<void> => {
        await act(async () => {
          root?.render(
            <ThemeProvider>
              <ModalPresenceProvider presence={presence}>
                <GestureHandlerRootView>
                  <CoachGameScreen
                    client={held.client}
                    gameId="g1"
                    teamId={teamId}
                    source={source}
                    onExit={() => {
                      exits++
                    }}
                  />
                </GestureHandlerRootView>
              </ModalPresenceProvider>
            </ThemeProvider>
          )
        })
        await settle()
      }
      const presence = createModalPresence(0)
      let source = new DevelopmentScoringSource()
      host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await draw('home')
      await waitFor(() => node('Save Rosters') != null, 'the roster screen')
      const removed = await stageChange()
      await click('Back')
      expect(asking()).equals(true)
      if (out) await click('Save')
      // A new source opens the game again, as a swap or a reset does.
      source = new DevelopmentScoringSource()
      await draw('home')
      await eased(SHEET_MS)
      expect(asking()).equals(false)
      await click('Lineup', 'tab')
      await waitFor(() => node(removed) != null, 'the game read again')
      await answer.resolve(lineups('mine', true))
      await eased(SHEET_MS)
      expect(exits).equals(0)
      // Nothing is staged now: it leaves without asking.
      await click('Back')
      expect(asking()).equals(false)
      expect(exits).equals(1)
    })

  it('darkens Save while a sentence is worked out, and lights it when that stages nothing', async function () {
    const held = accepted()
    held.client.health = dictatingHealth
    const fake = fakeDictation()
    await coach(held, {
      dictation: {
        openSocket: fake.openSocket,
        openMicrophone: fake.openMicrophone,
        tapMs: 0,
        tailMs: 0
      }
    })
    await stageChange()
    await waitFor(() => node('Dictation') != null, 'the microphone')
    const pointer = async (
      type: 'pointerdown' | 'pointerup'
    ): Promise<void> => {
      await act(async () => {
        node('Dictation')!.dispatchEvent(
          new window.MouseEvent(type, { bubbles: true })
        )
      })
    }
    await pointer('pointerdown')
    await pointer('pointerup')
    await waitFor(() => fake.sockets.length > 0, 'the dictation socket')
    await act(async () => {
      fake.socket().open()
    })
    await waitFor(
      () => document.body.textContent!.includes('Push to talk'),
      'dictation ready'
    )
    await pointer('pointerdown')
    const start = fake.socket().frames.at(-1)!
    expect(start.kind).equals('start')
    await act(async () => {
      fake.socket().reply({ kind: 'transcript', id: start.id, text: '…' })
    })
    await pointer('pointerup')
    await settle()
    await click('Back')
    expect(asking()).equals(true)
    const save = (): HTMLElement => node('Save')!
    expect(save().getAttribute('aria-disabled')).equals('true')
    expect(
      document.querySelector('[data-testid="Unsaved changes"]')!.textContent
    ).includes(lstrings.dictation_working)
    await act(async () => {
      fake.socket().reply({
        kind: 'actions',
        id: start.id,
        transcript: '',
        actions: [],
        roster: [],
        dropped: []
      })
    })
    await eased()
    expect(save().getAttribute('aria-disabled')).not.equals('true')
    expect(
      document.querySelector('[data-testid="Unsaved changes"]')!.textContent
    ).not.includes(lstrings.dictation_working)
  })
})
