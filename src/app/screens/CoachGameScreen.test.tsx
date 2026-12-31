import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { BackHandler, Platform } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import {
  asPitchingRow,
  asRosterEntry,
  type BoxScore,
  type GameDetail,
  type GameLineupsResponse,
  type GamePlansResponse,
  type Health,
  type Lineup,
  type LineupChange,
  type RosterEntry,
  type SaveLineupsBody,
  type SidePlan,
  TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import type { GamePlan, PlanCell } from '../../common/gamePlan'
import { fieldersOf } from '../../common/gameRules/play'
import type { GameSocketEvent } from '../../common/gameSocket'
import { EMPTY_PLAN_SAME_DAY } from '../../common/planWarnings'
import { DEFAULT_PLAYING_TIME_RULES } from '../../common/playingTimeRules'
import { BASEBALL_GAME_RULES } from '../../common/scoring/gameRules'
import {} from '../../common/scoring/gumbo'
import { validateRoster } from '../../common/scoring/lineup'
import {
  confirmedSides,
  placeholderSidesOf,
  readLineups
} from '../../common/scoring/lineupHistory'
import { ScoringSession } from '../../common/scoring/session'
import {
  lineupIn,
  withVisibleDefaults
} from '../../common/scoring/startingSetup'
import {
  copyState,
  EMPTY_SPOT,
  type GameSetup,
  type GameState,
  isPosition,
  POSITIONS,
  SELF_PITCH_ID,
  setupOf,
  type Side
} from '../../common/scoring/state'
import { userIdOfGumbo } from '../../common/userId'
import { confirmedChatAgeHooks } from '../../test/chatAgeTesting'
import {
  dictatingHealth,
  type FakeDictation,
  fakeDictation
} from '../../test/dictationFakes'
import { expectEases, layOutAll, revealOf } from '../../test/easedIn'
import { candidate } from '../../test/fakeCandidateClient'
import { preferMotion } from '../../test/gameFormDom'
import { endModalAnimations } from '../../test/heldSheets'
import { measureBoxes } from '../../test/measureBoxes'
import { rememberMotion, restoreMotion } from '../../test/motionPreference'
import { completeMotions } from '../../test/scoringHelpers'
import { softballGame } from '../../test/softballRules'
import { onSteadyClock, steadily } from '../../test/steadyClock'
import { App } from '../App'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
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
import { DevelopmentScoringSource, memoryStore } from '../scoring/scoringSource'
import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import {
  battingOrders,
  CoachGameScreen,
  lineupsBody,
  onlyOtherSideChanged,
  planContextOf,
  withOnly
} from './CoachGameScreen'
import { GameScreen } from './GameScreen'

let root: Root | undefined
let host: HTMLElement | undefined
const originalFetch = globalThis.fetch

afterEach(restoreMotion)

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
  defense: Object.fromEntries(POSITIONS.map(position => [position, null]))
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
  game: GameDetail
  answer: (body: SaveLineupsBody) => Promise<GameLineupsResponse>
}
function server(game: Partial<GameDetail> = {}): Server {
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
    answer: async () => lineups('mine', true)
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
      )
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
      )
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

  it('keeps a team pitching to itself through a refused save, and saves it again', async function () {
    const rules = softballGame({ homeRunLimit: 1 })
    const held = server({ rules })
    const store = memoryStore()
    const scored = await ScoringSession.open(store, held.game.id, {
      gamePk: held.game.id,
      teams: teamsOf(held.game),
      setup: startingSetup(held.game, roster('away'), roster('home')),
      rules
    })
    const setup = setupOf(scored.resumable().state)
    setup.sides.home.defense.P = SELF_PITCH_ID
    const applied = scored.apply({ type: 'lineup', kind: 'roster', setup })
    expect(applied.problems, JSON.stringify(applied.problems)).deep.equals([])
    await scored.flush()
    held.client.gameEvents = async () => {
      held.reads.events++
      return store.games.get(held.game.id)!
    }
    held.answer = async () => {
      throw new HttpError('conflict', 'Finish the current play first')
    }
    await coach(held)
    const atP = async (): Promise<string | null> => {
      await click('Defense', 'tab')
      return document
        .querySelector('[data-roster-target="defense-P"]')!
        .getAttribute('aria-description')
    }
    expect(await atP()).equals('Team')
    await stageChange()
    for (const saves of [1, 2]) {
      await click('Save Rosters')
      await waitFor(
        () =>
          held.saved.length === saves &&
          document.body.textContent!.includes('Finish the current play first'),
        'the refusal'
      )
      expect(held.saved.at(-1)!.selfPitch).equals(true)
      expect(held.saved.at(-1)!.defense).not.have.property('P')
      expect(await atP()).equals('Team')
      expect(saveDisabled()).equals(false)
    }
  })

  it('keeps an empty spot in the order through a refused save, and saves it again', async function () {
    const rules = softballGame({ missingBatter: 'out' })
    const held = server({ rules })
    const store = memoryStore()
    const scored = await ScoringSession.open(store, held.game.id, {
      gamePk: held.game.id,
      teams: teamsOf(held.game),
      setup: startingSetup(held.game, roster('away'), roster('home')),
      rules
    })
    const setup = setupOf(scored.resumable().state)
    setup.sides.home.battingOrder[1] = EMPTY_SPOT
    const applied = scored.apply({ type: 'lineup', kind: 'roster', setup })
    expect(applied.problems, JSON.stringify(applied.problems)).deep.equals([])
    await scored.flush()
    held.client.gameEvents = async () => {
      held.reads.events++
      return store.games.get(held.game.id)!
    }
    held.answer = async () => {
      throw new HttpError('conflict', 'Finish the current play first')
    }
    await coach(held)
    await stageChange()
    for (const saves of [1, 2]) {
      await click('Save Rosters')
      await waitFor(
        () =>
          held.saved.length === saves &&
          document.body.textContent!.includes('Finish the current play first'),
        'the refusal'
      )
      expect(held.saved.at(-1)!.battingOrder).includes(EMPTY_SPOT)
    }
  })

  it('empties an order whose last batter is off, though an empty spot is left, so the defence alone still saves', function () {
    const game = createDevelopmentSession(
      gameFixture,
      roster('away'),
      roster('home')
    )
    const { home } = game.liveData.boxscore.teams
    home.battingOrder = [201, EMPTY_SPOT, 202]
    const one = withOnly(game, 'home', id => id !== 202)
    expect(one.liveData.boxscore.teams.home.battingOrder).deep.equals([
      201,
      EMPTY_SPOT
    ])
    const none = withOnly(one, 'home', id => id !== 201 && id !== 202)
    expect(none.liveData.boxscore.teams.home.battingOrder).deep.equals([])
    expect(validateRoster(none, true)).equals(undefined)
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
      setup: startingSetup(held.game, roster('away'), roster('home')),
      rules: BASEBALL_GAME_RULES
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

  it('draws his box where it stands as plays arrive: LBFP, a new inning’s line score, a reliever’s row', async function () {
    await rememberMotion(false)
    const held = server({
      linescore: {
        away: { runs: [1], r: 1, h: 1, e: 0, bb: 0, k: 0, hr: 0, hbp: 0 },
        home: { runs: [0], r: 0, h: 0, e: 0, bb: 0, k: 1, hr: 0, hbp: 0 }
      }
    })
    const pitcher = (
      gumboId: number,
      shortName: string,
      lbfp: number | null
    ): BoxScore['pitching'][number] =>
      asPitchingRow({
        userId: userIdOfGumbo(gumboId),
        gumboId,
        shortName,
        teamId: gameFixture.homeTeamId,
        ip: '1.0',
        outs: 3,
        bf: 4,
        h: 1,
        hr: 0,
        hbp: 0,
        r: 1,
        er: 1,
        bb: 0,
        k: 1,
        lbfp,
        rates: {}
      })
    let pitching = [pitcher(71, 'Blair', 14)]
    held.client.boxScore = async () => ({
      batting: [],
      pitching,
      stats: undefined
    })
    const socket = new FakeChanges()
    await coach(held, { socket, boxScoreEveryMs: 20 })
    const box = document.querySelector<HTMLElement>(
      '[data-testid="Coach box score"]'
    )!
    const at = (id: string): Element =>
      box.querySelector(`[data-testid="${id}"]`)!
    await waitFor(() => (box.textContent ?? '').includes('Blair'), 'his box')
    expect(at('box-side-home').textContent).includes('#PLBFPS')
    expect(at('box-side-home').textContent).includes('14')
    const stands = (): Element[] =>
      [
        'box-score',
        'box-line-score',
        'box-side-home',
        'box-side-away',
        'box-stats-key'
      ].map(at)
    const before = stands()
    const innings = (): Element =>
      at('box-line-score').querySelector('[data-testid="frozen-names"]')!
    const first = innings()
    pitching = [...pitching, pitcher(72, 'Remy', null)]
    held.game = {
      ...held.game,
      linescore: {
        ...held.game.linescore!,
        away: { ...held.game.linescore!.away, runs: [1, 0] }
      }
    }
    await socket.change('playEdits')
    await waitFor(
      () => (box.textContent ?? '').includes('Remy'),
      'the reliever'
    )
    expect(box.querySelector('[role="progressbar"]')).equals(null)
    // A new copy of the line score, for its new column; the rest is as it was.
    expect(innings()).not.equals(first)
    expect(stands()).deep.equals(before)
    expect(at('box-side-home').textContent).includes('Remy')
  })

  /**
   * Opens his page on a scored game whose order `first` sets, on a box with
   * one inning. `change` saves another order and has a play say so: the box
   * read after it has a second inning, and the editor's own read waits for
   * `letGo`.
   */
  async function scored(first: (setup: GameSetup) => void): Promise<{
    change: (order: (setup: GameSetup) => void) => Promise<void>
    lineScore: () => Element
    columns: () => string
    letGo: () => (() => void) | undefined
    close: () => void
  }> {
    await rememberMotion(false)
    const innings = (runs: number[]): GameDetail['linescore'] => ({
      away: { runs, r: 1, h: 1, e: 0, bb: 0, k: 0, hr: 0, hbp: 0 },
      home: { runs: [0], r: 0, h: 0, e: 0, bb: 0, k: 1, hr: 0, hbp: 0 }
    })
    const held = server({ linescore: innings([1]) })
    const socket = new FakeChanges()
    const store = memoryStore()
    const setup = startingSetup(held.game, roster('away'), roster('home'))
    const context = {
      gamePk: 'g1',
      teams: teamsOf(held.game),
      setup,
      rules: BASEBALL_GAME_RULES
    }
    const writer = await ScoringSession.open(store, 'g1', context)
    const saveOrder = async (
      order: (setup: GameSetup) => void
    ): Promise<void> => {
      const next = structuredClone(setup)
      order(next)
      expect(
        writer.apply({ type: 'lineup', kind: 'roster', setup: next }).problems
      ).deep.equals([])
      await writer.flush()
    }
    await saveOrder(first)
    let letGo: (() => void) | undefined
    await coach(held, {
      socket,
      boxScoreEveryMs: 20,
      source: {
        open: async () => {
          const session = await ScoringSession.open(store, 'g1', context)
          const reload = session.reload.bind(session)
          session.reload = async canAdopt => {
            await new Promise<void>(resolve => {
              letGo = resolve
            })
            return await reload(canAdopt)
          }
          return session
        }
      }
    })
    const lineScore = (): Element =>
      document.querySelector('[data-testid="box-line-score"]')!
    await waitFor(() => lineScore() != null, 'his box')
    expect(letGo).equals(undefined)
    return {
      change: async order => {
        await saveOrder(order)
        held.game = { ...held.game, linescore: innings([1, 0]) }
        await socket.change('playEdits')
      },
      lineScore,
      columns: () =>
        lineScore().querySelector('[data-testid="frozen-figures"]')!
          .textContent!,
      letGo: () => letGo,
      close: () => {
        writer.close()
      }
    }
  }

  it('brings a batter new to his order into the box where it stands', async function () {
    const NEW = 'Hawk 9'
    const { change, lineScore, columns, letGo, close } = await scored(setup => {
      setup.sides.home.battingOrder.pop()
    })
    const side = (): Element =>
      document.querySelector('[data-testid="box-side-home"]')!
    const [box, home, before] = [lineScore(), side(), columns()]
    expect(home.textContent).includes('Hawk 8').and.not.includes(NEW)
    await change(() => undefined)
    await waitFor(() => letGo() != null && columns() !== before, 'the inning')
    await act(async () => {
      letGo()!()
    })
    await waitFor(() => side().textContent!.includes(NEW), 'the batter')
    expect(lineScore()).equals(box)
    expect(side()).equals(home)
    close()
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
      setup: startingSetup(held.game, roster('away'), roster('home')),
      rules: BASEBALL_GAME_RULES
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
      teams: teamsOf(game),
      setup: startingSetup(game, away, home),
      rules: BASEBALL_GAME_RULES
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
  const swappedGame = (held: Server): GameDetail => ({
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
      const changes = new FakeChanges()
      const store = memoryStore()
      const context = (
        game: GameDetail,
        away: RosterEntry[],
        home: RosterEntry[]
      ): Parameters<typeof ScoringSession.open>[2] => ({
        gamePk: 'g1',
        teams: teamsOf(game),
        setup: startingSetup(game, away, home),
        rules: BASEBALL_GAME_RULES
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
      teams: teamsOf(game),
      setup: startingSetup(game, away, home),
      rules: BASEBALL_GAME_RULES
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

describe('another device’s lineups under a coach’s staged change', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  const GENERATION = 3
  const HAWKS = [201, 202, 203, 204, 205, 206, 207, 208, 209]
  const OWLS = [101, 102, 103, 104, 105, 106, 107, 108, 109]
  const moved = (order: number[]): number[] => [
    order[1],
    order[0],
    ...order.slice(2)
  ]

  /** A side as the game holds it: who bats, each fielding where he lists. */
  interface Held {
    order: number[]
    changes?: LineupChange[]
    /** How his team words each name, and the jersey of the first batter. */
    named?: string
    jersey?: string
    /** The server's word that a save put the side in this order. */
    arranged?: boolean
    /** The server's digest of what the lineup does not show. */
    unshown?: string | null
  }
  const lineupOfIds = ({ order, named, jersey }: Held): Lineup => {
    const person = (id: number): Lineup['batters'][number] => ({
      gumboId: id,
      name: `${named ?? (id > 200 ? 'Hawk' : 'Owl')} ${id % 100}`,
      jersey: id === order[0] && jersey != null ? jersey : String(id % 100)
    })
    return {
      batters: order.map(person),
      defense: Object.fromEntries(
        POSITIONS.map((position, index) => {
          const id = (order[0] > 200 ? 201 : 101) + index
          return [position, order.includes(id) ? person(id) : null]
        })
      )
    }
  }
  /** Both sides as a change or a read gives them; one not saved is null. */
  function frame(
    digest: string,
    {
      away = { order: OWLS },
      home = { order: HAWKS },
      started = false
    }: { away?: Held | null; home?: Held | null; started?: boolean } = {}
  ): GameLineupsResponse {
    const side = (
      teamId: string,
      teamName: string,
      held: Held | null
    ): GameLineupsResponse['home'] => ({
      teamId,
      teamName,
      start: started && held != null ? lineupOfIds(held) : null,
      changes: held?.changes ?? [],
      current: held == null ? null : lineupOfIds(held),
      ...(held?.arranged == null ? {} : { arranged: held.arranged }),
      ...(held?.unshown === undefined ? {} : { unshown: held.unshown })
    })
    return {
      away: side('away', 'Owls', away),
      home: side('home', 'Hawks', home),
      digest,
      generation: GENERATION
    }
  }
  const UNSAVED = { away: null, home: null }
  const pinchHitter = (description: string): LineupChange => ({
    atBatIndex: 4,
    inning: 2,
    half: 'bottom',
    side: 'home',
    eventType: 'offensive_substitution',
    player: { gumboId: 202, name: 'Hawk 2', jersey: '2' },
    position: 'PH',
    battingOrder: '101',
    replaced: { gumboId: 201, name: 'Hawk 1', jersey: '1' },
    description
  })
  const warned = (): boolean =>
    document.querySelector('[data-testid="Roster conflict"]') != null

  /** His screen open over `first`, and what the server holds from then on. */
  async function open(
    first: GameLineupsResponse,
    prepare: (held: Server) => void = () => undefined,
    props: Partial<React.ComponentProps<typeof CoachGameScreen>> = {}
  ): Promise<{
    held: Server
    socket: FakeChanges
    tell: (lineups: GameLineupsResponse) => Promise<void>
    holds: (lineups: GameLineupsResponse) => void
  }> {
    const held = server({ generation: GENERATION })
    let now = first
    held.client.gameLineups = async () => {
      held.reads.lineups++
      return now
    }
    prepare(held)
    const socket = new FakeChanges()
    await coach(held, { socket, ...props })
    await waitFor(() => held.reads.lineups >= 2, 'the digest read')
    const holds = (lineups: GameLineupsResponse): void => {
      now = lineups
    }
    return {
      held,
      socket,
      holds,
      tell: async lineups => {
        holds(lineups)
        await socket.emit({
          type: 'change',
          gameId: 'g1',
          kind: 'lineups',
          at: '2026-10-12T12:00:00Z',
          data: lineups
        })
        await eased()
      }
    }
  }
  /** His ninth batter out of the lineup, and, by hand, back in his place. */
  const stageLast = async (): Promise<void> => {
    await click('Lineup', 'tab')
    await click('Remove Hawk 9')
    expect(saveDisabled()).equals(false)
  }
  const putBack = async (): Promise<void> => {
    await act(async () => {
      document
        .querySelector<HTMLElement>(
          '[aria-label^="Add "][aria-label$=" to Lineup"]'
        )!
        .click()
    })
    await eased()
    expect(saveDisabled()).equals(true)
  }
  /** Saves what is staged, and answers the digest the save was made on. */
  const savedOn = async (held: Server): Promise<string> => {
    await click('Save Rosters')
    expect(held.saved).has.length(1)
    expect(held.saved[0].battingOrder).deep.equals([0, 1, 2, 3, 4, 5, 6, 7])
    return held.saved[0].base
  }

  it('says nothing of the opponent’s change, asks the server nothing, and saves on it', async function () {
    const { held, tell } = await open(frame('first'))
    await stageLast()
    const { lineups: reads, events } = held.reads
    await tell(frame('theirs', { away: { order: moved(OWLS) } }))
    expect(warned()).equals(false)
    // Told apart from the one before it, not from what he opened.
    await tell(frame('again', { away: { order: OWLS } }))
    expect(warned()).equals(false)
    expect(node('Remove Hawk 9')).equals(null)
    expect(held.reads.lineups).equals(reads)
    expect(held.reads.events).equals(events)
    expect(await savedOn(held)).equals('again')
  })

  it('warns of his own team’s change after the opponent’s, and keeps the base of his save', async function () {
    const { held, tell } = await open(frame('first'))
    await stageLast()
    const theirs = { order: moved(OWLS) }
    await tell(frame('theirs', { away: theirs }))
    await tell(frame('his', { away: theirs, home: { order: moved(HAWKS) } }))
    expect(warned()).equals(true)
    expect(await savedOn(held)).equals('theirs')
  })

  // A lineup held until the play ends, a runner who keeps the order, a batter
  // chosen or the bench: the server says that one of them changed for a side.
  for (const [what, before, after, warns] of [
    ['his team alone', [null, null], [null, 'u'], true],
    ['his team again', [null, 'u'], [null, 'v'], true],
    ['the opponent alone', [null, null], ['u', null], false],
    [
      'his team, as told by a newer server',
      [undefined, undefined],
      [null, 'u'],
      false
    ]
  ] as Array<
    [
      string,
      Array<string | null | undefined>,
      Array<string | null | undefined>,
      boolean
    ]
  >)
    it(`${warns ? 'warns' : 'says nothing'} when a change no lineup shows, to ${what}, comes with the opponent’s`, async function () {
      const sides = (
        order: number[],
        [away, home]: Array<string | null | undefined>
      ): Parameters<typeof frame>[1] => ({
        away: { order, unshown: away },
        home: { order: HAWKS, unshown: home }
      })
      const { held, tell } = await open(frame('first', sides(OWLS, before)))
      await stageLast()
      await tell(frame('theirs', sides(moved(OWLS), after)))
      expect(warned()).equals(warns)
      expect(await savedOn(held)).equals(warns ? 'first' : 'theirs')
    })

  it('still warns when a change no lineup shows, to the opponent, comes alone', async function () {
    const { held, tell } = await open(
      frame('first', {
        away: { order: OWLS, unshown: null },
        home: { order: HAWKS, unshown: null }
      })
    )
    await stageLast()
    await tell(
      frame('theirs', {
        away: { order: OWLS, unshown: 'u' },
        home: { order: HAWKS, unshown: null }
      })
    )
    expect(warned()).equals(true)
    expect(await savedOn(held)).equals('first')
  })

  it('leaves players out of a side without copying the plays', function () {
    const game = createDevelopmentSession(
      gameFixture,
      roster('away'),
      roster('home')
    )
    const before = JSON.stringify(game)
    const [first, ...rest] = game.liveData.boxscore.teams.home.battingOrder
    const kept = withOnly(game, 'home', id => id !== first)
    expect(kept.liveData.plays).equals(game.liveData.plays)
    expect(kept.liveData.boxscore.teams.home.battingOrder).deep.equals(rest)
    expect(JSON.stringify(game)).equals(before)
  })

  const swapped = frame('swapped', { away: { order: moved(OWLS) } })
  for (const [what, lineups] of Object.entries({
    'both teams’ orders': frame('both', {
      away: { order: moved(OWLS) },
      home: { order: moved(HAWKS) }
    }),
    'a jersey on his team': frame('jersey', {
      away: { order: moved(OWLS) },
      home: { order: HAWKS, jersey: '42' }
    }),
    'a substitution on his team': frame('substitution', {
      away: { order: moved(OWLS) },
      home: { order: HAWKS, changes: [pinchHitter('')] }
    }),
    'a change neither lineup shows, as to a bench': frame('bench'),
    'home and away swapped': {
      ...swapped,
      home: swapped.away,
      away: swapped.home
    },
    'a reset game': {
      ...frame('reset', { away: { order: moved(OWLS) } }),
      generation: GENERATION + 1
    },
    'an older server’s change, which names no generation': {
      ...frame('older', { away: { order: moved(OWLS) } }),
      generation: undefined
    },
    'a side the server no longer reads': frame('unread', {
      away: { order: moved(OWLS) },
      home: null
    })
  }))
    it(`warns of ${what}`, async function () {
      const { held, tell } = await open(frame('first'))
      await stageLast()
      await tell(lineups)
      expect(warned()).equals(true)
      expect(await savedOn(held)).equals('first')
    })

  it('counts neither a new wording of his team’s names nor of its substitutions', async function () {
    const { held, tell } = await open(
      frame('first', {
        home: { order: HAWKS, changes: [pinchHitter('Hawk 2 bats for him')] }
      })
    )
    await stageLast()
    await tell(
      frame('theirs', {
        away: { order: moved(OWLS) },
        home: {
          order: HAWKS,
          named: 'Kestrel',
          changes: [pinchHitter('Kestrel 2 bats for him')]
        }
      })
    )
    expect(warned()).equals(false)
    expect(await savedOn(held)).equals('theirs')
  })

  for (const started of [false, true]) {
    const when = started ? 'that the first pitch followed' : 'before the game'
    it(`says nothing of the game’s first save ${when}, when it changed the opponent`, async function () {
      const { held, tell } = await open(frame('first', UNSAVED))
      await stageLast()
      await tell(frame('theirs', { away: { order: moved(OWLS) }, started }))
      expect(warned()).equals(false)
      expect(await savedOn(held)).equals('theirs')
    })

    it(`warns of the game’s first save ${when}, when it changed his team`, async function () {
      const { held, tell } = await open(frame('first', UNSAVED))
      await stageLast()
      await tell(frame('his', { home: { order: moved(HAWKS) }, started }))
      expect(warned()).equals(true)
      expect(await savedOn(held)).equals('first')
    })
  }

  it('says nothing of the first pitch’s fill of both starting lineups with the opponent’s change', async function () {
    const { tell } = await open(frame('first'))
    await stageLast()
    await tell(frame('theirs', { away: { order: moved(OWLS) }, started: true }))
    expect(warned()).equals(false)
  })

  /** His team's default, its roster order the other way round. */
  const withOwnDefault = (held: Server): void => {
    held.client.defaultLineup = async teamId => ({
      lineup:
        teamId === 'home'
          ? {
              ...lineupOfIds({ order: HAWKS }),
              batters: lineupOfIds({ order: [...HAWKS].reverse() }).batters
            }
          : null,
      fromGameId: null,
      setAt: null
    })
  }

  // The first save leaves his team as its default has it, or, saved by
  // somebody who may not read that default, in roster order. Somebody who may
  // can choose the roster order too, which the server then says.
  for (const [left, order, arranged, warns] of [
    ['his default', [...HAWKS].reverse(), undefined, false],
    ['roster order', HAWKS, undefined, false],
    ['the roster order its saver chose', HAWKS, true, true],
    ['another order', moved(HAWKS), undefined, true],
    ['another order, as the server says', moved(HAWKS), true, true]
  ] as const)
    it(`${warns ? 'warns' : 'says nothing'} when the first save left his team, shown in his own default, in ${left}`, async function () {
      const { tell } = await open(frame('first', UNSAVED), withOwnDefault)
      await click('Lineup', 'tab')
      await click('Remove Hawk 1')
      await tell(
        frame('theirs', {
          away: { order: moved(OWLS) },
          home: { order: [...order], arranged }
        })
      )
      expect(warned()).equals(warns)
    })

  it('says nothing when the opponent’s second save puts his team back as he opened it', async function () {
    const { held, tell } = await open(frame('first', UNSAVED), withOwnDefault)
    await click('Lineup', 'tab')
    await click('Remove Hawk 1')
    // Their coach, who may not read his default, leaves him in roster order.
    await tell(frame('blind', { away: { order: moved(OWLS) } }))
    expect(warned()).equals(false)
    // A scorekeeper, shown that default, changes them again.
    const back = { order: [...HAWKS].reverse() }
    await tell(frame('seen', { away: { order: OWLS }, home: back }))
    expect(warned()).equals(false)
    await click('Save Rosters')
    expect(held.saved.map(({ base }) => base)).deep.equals(['seen'])
  })

  it('says nothing of a first save that put the opponent in its roster order', async function () {
    const { held, tell } = await open(frame('first', UNSAVED))
    await stageLast()
    await tell(frame('theirs', { away: { order: OWLS, arranged: true } }))
    expect(warned()).equals(false)
    expect(await savedOn(held)).equals('theirs')
  })

  it('warns of a first save that shows in neither lineup', async function () {
    const { held, tell } = await open(frame('first', UNSAVED))
    await stageLast()
    await tell(frame('bench'))
    expect(warned()).equals(true)
    expect(await savedOn(held)).equals('first')
  })

  it('warns when his own save is undone to what he first opened, before the game is read again', async function () {
    const { held, tell } = await open(frame('first'))
    await stageLast()
    held.answer = async () =>
      frame('mine', { home: { order: HAWKS.slice(0, 8) } })
    // The read behind his save does not land.
    held.client.gameLineups = async () =>
      await new Promise<GameLineupsResponse>(() => undefined)
    expect(await savedOn(held)).equals('first')
    await click('Remove Hawk 8')
    await tell(frame('undone', { away: { order: moved(OWLS) } }))
    expect(warned()).equals(true)
    await click('Save Rosters')
    expect(held.saved[1].base).equals('mine')
  })

  it('says nothing of the first save when he had left a player out of the game', async function () {
    const { tell } = await open(frame('first', UNSAVED), held => {
      held.client.setRostered = async () => ({ away: [], home: [201] })
    })
    await click('Roster', 'tab')
    await act(async () => {
      document
        .querySelector<HTMLInputElement>(
          `[data-testid="Rostered ${userIdOfGumbo(201)}"] input`
        )!
        .click()
    })
    await settle()
    await stageLast()
    await tell(
      frame('theirs', {
        away: { order: moved(OWLS) },
        home: { order: HAWKS.slice(1) }
      })
    )
    expect(warned()).equals(false)
  })

  for (const own of [false, true])
    it(`judges what a reconnect reads: ${own ? 'warns of his own team’s change, and keeps the base' : 'says nothing of the opponent’s, and saves on it'}`, async function () {
      const { held, socket, holds } = await open(frame('first'))
      await stageLast()
      const reads = held.reads.lineups
      holds(
        frame('read', {
          [own ? 'home' : 'away']: { order: moved(own ? HAWKS : OWLS) }
        })
      )
      await socket.emit({ type: 'resync', gameId: 'g1' })
      await eased()
      expect(held.reads.lineups).equals(reads + 1)
      expect(warned()).equals(own)
      expect(await savedOn(held)).equals(own ? 'first' : 'read')
    })

  /** A game kept in memory that the coach's screen and a scorekeeper share. */
  async function shared(): Promise<{
    source: NonNullable<React.ComponentProps<typeof CoachGameScreen>['source']>
    reads: () => number
    scorekeeperSaves: (side: 'away' | 'home', order: number[]) => Promise<void>
  }> {
    const store = memoryStore()
    let reads = 0
    const context = {
      gamePk: 'g1',
      teams: teamsOf(gameFixture),
      setup: startingSetup(gameFixture, roster('away'), roster('home')),
      rules: BASEBALL_GAME_RULES
    }
    return {
      reads: () => reads,
      source: {
        open: async () =>
          await ScoringSession.open(
            {
              load: async id => {
                reads++
                return await store.load(id)
              },
              save: async (id, change) => await store.save(id, change)
            },
            'g1',
            context
          )
      },
      scorekeeperSaves: async (side, order) => {
        const session = await ScoringSession.open(store, 'g1', context)
        const { problems } = session.apply({
          type: 'lineup',
          kind: 'battingOrder',
          side,
          order
        })
        expect(problems).deep.equals([])
        await session.flush()
      }
    }
  }

  it('warns when a lineup he took with Cancel is undone to what he first opened', async function () {
    const game = await shared()
    const { tell } = await open(frame('first'), undefined, {
      source: game.source
    })
    await stageLast()
    const his = [...HAWKS.slice(0, 8).reverse(), 209]
    await game.scorekeeperSaves('home', his)
    await tell(frame('his', { home: { order: his } }))
    expect(warned()).equals(true)
    await click('Cancel')
    await waitFor(() => node('Remove Hawk 9') != null, 'the lineup taken')
    await eased()
    await click('Remove Hawk 9')
    await tell(frame('undone', { away: { order: moved(OWLS) } }))
    expect(warned()).equals(true)
  })

  it('keeps the Box Score as it was under the opponent’s first save, and lists their order once his change is put back', async function () {
    const game = await shared()
    const { tell } = await open(frame('first', UNSAVED), undefined, {
      source: game.source
    })
    const box = (): string =>
      document.querySelector('[data-testid="Coach box score"]')?.textContent ??
      ''
    await stageLast()
    const reads = game.reads()
    await game.scorekeeperSaves('away', moved(OWLS))
    await tell(frame('theirs', { away: { order: moved(OWLS) } }))
    expect(warned()).equals(false)
    await click('Box Score', 'tab')
    expect(box()).includes('Batting — Hawks')
    expect(box()).not.includes('Batting — Owls')
    expect(game.reads()).equals(reads)
    await click('Lineup', 'tab')
    await putBack()
    await waitFor(() => game.reads() > reads, 'the game read again')
    await eased()
    expect(game.reads()).equals(reads + 1)
    await click('Box Score', 'tab')
    const owls = box().slice(box().indexOf('Batting — Owls'))
    expect(owls.indexOf('Owl 2')).greaterThan(-1)
    expect(owls.indexOf('Owl 2')).lessThan(owls.indexOf('Owl 1'))
  })

  it('tells changes apart from a read that landed under his change once the editor is drawn from it', async function () {
    const game = await shared()
    const { held, tell, holds } = await open(frame('first'), undefined, {
      source: game.source
    })
    // His assistant's order is read in, and he stages a change meanwhile.
    const his = [...HAWKS.slice(0, 8).reverse(), 209]
    await game.scorekeeperSaves('home', his)
    let answer = (): void => undefined
    const read = held.client.gameLineups.bind(held.client)
    held.client.gameLineups = async id => {
      await new Promise<void>(resolve => {
        answer = resolve
      })
      return await read(id)
    }
    await tell(frame('his', { home: { order: his } }))
    await stageLast()
    held.client.gameLineups = read
    await act(async () => {
      answer()
    })
    await eased()
    // It changed his team, and he does not see it yet.
    expect(warned()).equals(true)
    holds(frame('his', { home: { order: his } }))
    await putBack()
    expect(warned()).equals(false)
    expect(shownLineup()).deep.equals(reorderedBy(his))
    await click('Remove Hawk 9')
    await tell(
      frame('theirs', { home: { order: his }, away: { order: moved(OWLS) } })
    )
    expect(warned()).equals(false)
    expect(node('Remove Hawk 8')).not.equals(null)
    await click('Save Rosters')
    expect(held.saved[0].base).equals('theirs')
  })

  it('tells changes apart from a read that landed under his change and left his lineup as it was', async function () {
    const game = await shared()
    const { held, tell } = await open(frame('first'), undefined, {
      source: game.source
    })
    // The same lineup, now with the substitution announced that made it.
    const his = { order: HAWKS, changes: [pinchHitter('')] }
    let answer = (): void => undefined
    const read = held.client.gameLineups.bind(held.client)
    held.client.gameLineups = async id => {
      await new Promise<void>(resolve => {
        answer = resolve
      })
      return await read(id)
    }
    await tell(frame('announced', { home: his }))
    await stageLast()
    held.client.gameLineups = read
    await act(async () => {
      answer()
    })
    await eased()
    const theirs = { order: moved(OWLS) }
    await tell(frame('theirs', { home: his, away: theirs }))
    expect(warned()).equals(false)
    // His own team's is still told apart from it.
    await tell(
      frame('again', { home: { ...his, order: moved(HAWKS) }, away: theirs })
    )
    expect(warned()).equals(true)
    expect(await savedOn(held)).equals('theirs')
  })

  it('draws no older read once a sheet closes over a lineup put back since', async function () {
    const game = await shared()
    const { tell } = await open(frame('first'), undefined, {
      source: game.source
    })
    const lineup = (): string[] =>
      [...document.querySelectorAll('[aria-label^="Reorder "]')].map(
        row => row.getAttribute('aria-label') ?? ''
      )
    await click('Lineup', 'tab')
    const opened = lineup()
    expect(opened).has.length(9)
    await click('Roster', 'tab')
    await click('Create Player')
    expect(node('First Name')).not.equals(null)
    for (const [digest, order] of [
      ['moved', moved(HAWKS)],
      ['back', HAWKS]
    ] as const) {
      const reads = game.reads()
      await game.scorekeeperSaves('home', [...order])
      await tell(frame(digest, { home: { order: [...order] } }))
      expect(game.reads()).greaterThan(reads)
    }
    const cancels = document.querySelectorAll<HTMLElement>(
      '[aria-label="Cancel"]'
    )
    await act(async () => {
      cancels[cancels.length - 1].click()
    })
    await eased(SHEET_MS)
    expect(node('First Name')).equals(null)
    await click('Lineup', 'tab')
    expect(lineup()).deep.equals(opened)
  })

  /** The names in his Lineup tab, top to bottom. */
  const shownLineup = (): string[] =>
    [...document.querySelectorAll('[aria-label^="Reorder "]')].map(
      row => row.getAttribute('aria-label') ?? ''
    )
  const reorderedBy = (order: number[]): string[] =>
    order.map(id => `Reorder Hawk ${id % 100}`)
  /** Create Player filled in and sent: he is on the draft as it closes. */
  const addPlayer = async (): Promise<void> => {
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
    const buttons = document.querySelectorAll<HTMLElement>(
      '[aria-label="Add Player"], [aria-label="Create Player"]'
    )
    await act(async () => {
      buttons[buttons.length - 1].click()
    })
    await eased(SHEET_MS)
    expect(node('First Name')).equals(null)
    expect(saveDisabled()).equals(false)
  }
  const creates = (held: Server): void => {
    held.client.createRosterPlayer = async () => ({
      ...roster('home')[0],
      userId: userIdOfGumbo(300),
      gumboId: 300,
      shortName: 'Mookie B'
    })
  }

  for (const own of [true, false])
    it(`${own ? 'warns of his own team’s change' : 'says nothing of the opponent’s change'}, read under an open Create Player, once the player is added`, async function () {
      const game = await shared()
      const { held, tell } = await open(frame('first'), creates, {
        source: game.source
      })
      await click('Roster', 'tab')
      await click('Create Player')
      const order = moved(own ? HAWKS : OWLS)
      const side = own ? 'home' : 'away'
      const reads = game.reads()
      await game.scorekeeperSaves(side, order)
      await tell(frame('read', { [side]: { order } }))
      expect(game.reads()).greaterThan(reads)
      expect(warned()).equals(false)
      await addPlayer()
      expect(warned()).equals(own)
      // Nothing drawn over what he staged.
      await click('Lineup', 'tab')
      expect(shownLineup()).deep.equals(reorderedBy(HAWKS))
      if (own) {
        // Cancel takes theirs, put off until now.
        await click('Cancel')
        await waitFor(
          () => shownLineup()[0] === 'Reorder Hawk 2',
          'the order put off'
        )
        expect(warned()).equals(false)
        expect(shownLineup()).deep.equals(reorderedBy(order))
        return
      }
      await click('Save Rosters')
      expect(held.saved.map(({ base }) => base)).deep.equals(['read'])
    })

  it('warns again when the save he made over such a change is refused, on the base he saw', async function () {
    const game = await shared()
    const { held, tell } = await open(frame('first'), creates, {
      source: game.source
    })
    await click('Roster', 'tab')
    await click('Create Player')
    const order = moved(HAWKS)
    await game.scorekeeperSaves('home', order)
    await tell(frame('his', { home: { order } }))
    await addPlayer()
    expect(warned()).equals(true)
    // No read lands behind the refusal.
    held.client.gameLineups = async () =>
      await new Promise<GameLineupsResponse>(() => undefined)
    held.answer = async () => {
      throw new HttpError('conflict', 'Finish the current play first')
    }
    await click('Save Rosters')
    await eased()
    expect(held.saved.map(({ base }) => base)).deep.equals(['first'])
    expect(saveDisabled()).equals(false)
    expect(warned()).equals(true)
    // The read put off before the save is still there for Cancel to draw.
    await click('Lineup', 'tab')
    expect(shownLineup()).deep.equals(reorderedBy(HAWKS))
    await click('Cancel')
    await eased()
    expect(shownLineup()).deep.equals(reorderedBy(order))
  })

  it('says nothing of lineups his editor is drawn from already, heard late', async function () {
    const game = await shared()
    const { held, tell, holds, socket } = await open(
      frame('first'),
      undefined,
      { source: game.source }
    )
    const his = { order: HAWKS.slice(0, 8) }
    await stageLast()
    held.answer = async () => {
      await game.scorekeeperSaves('home', his.order)
      // The opponent's save lands once his is answered, and its notice is lost.
      await game.scorekeeperSaves('away', moved(OWLS))
      holds(frame('both', { home: his, away: { order: moved(OWLS) } }))
      return frame('mine', { home: his })
    }
    const reads = held.reads.lineups
    await click('Save Rosters')
    await waitFor(() => held.reads.lineups > reads, 'the read behind his save')
    await eased()
    await click('Remove Hawk 8')
    await socket.emit({ type: 'resync', gameId: 'g1' })
    await eased()
    expect(warned()).equals(false)
    await tell(frame('both', { home: his, away: { order: moved(OWLS) } }))
    expect(warned()).equals(false)
    // His own team's is still told.
    await tell(
      frame('other', {
        home: { order: moved(his.order) },
        away: { order: moved(OWLS) }
      })
    )
    expect(warned()).equals(true)
    await click('Save Rosters')
    expect(held.saved.map(({ base }) => base)).deep.equals(['first', 'both'])
  })

  for (const own of [true, false])
    it(`${own ? 'warns of his own team’s change' : 'says nothing of the opponent’s change'} whose read failed, once he stages one`, async function () {
      const { held, tell } = await open(frame('first'))
      held.client.gameLineups = async () => {
        throw new HttpError('offline', 'Cannot reach TeamStation.')
      }
      await tell(
        frame('unread', {
          [own ? 'home' : 'away']: { order: moved(own ? HAWKS : OWLS) }
        })
      )
      expect(warned()).equals(false)
      await stageLast()
      expect(warned()).equals(own)
      expect(await savedOn(held)).equals(own ? 'first' : 'unread')
    })

  const noSignal = async (): Promise<never> => {
    throw new HttpError('offline', 'Cannot reach TeamStation.')
  }
  /** Every read answers the phone's stored copy, as the signal is gone. */
  const answersStored = (held: Server, stored: GameLineupsResponse): void => {
    held.client.gameLineups = async () => stored
    held.client.answeredFromStore = () => true
  }
  const answersAgain = (held: Server, now: GameLineupsResponse): void => {
    held.client.gameLineups = async () => now
    held.client.answeredFromStore = () => false
  }

  for (const how of ['with Cancel', 'by hand'])
    it(`warns again of a change he gave way to ${how}, whose read then failed`, async function () {
      const { held, tell } = await open(frame('first'))
      await stageLast()
      await tell(frame('his', { home: { order: moved(HAWKS) } }))
      expect(warned()).equals(true)
      held.client.gameLineups = noSignal
      if (how === 'by hand') await putBack()
      else await click('Cancel')
      await eased()
      expect(warned()).equals(false)
      await stageLast()
      expect(warned()).equals(true)
      expect(await savedOn(held)).equals('first')
    })

  for (const own of [true, false])
    it(`${own ? 'warns of his own team’s change' : 'says nothing of the opponent’s change'} whose read the phone’s copy answered, once he stages one`, async function () {
      const { held, tell, socket } = await open(frame('first'))
      answersStored(held, frame('first'))
      await tell(
        frame('unread', {
          [own ? 'home' : 'away']: { order: moved(own ? HAWKS : OWLS) }
        })
      )
      // Nor does a reconnect the phone answers make it forgotten.
      await socket.emit({ type: 'resync', gameId: 'g1' })
      await eased()
      expect(warned()).equals(false)
      await stageLast()
      expect(warned()).equals(own)
      expect(await savedOn(held)).equals(own ? 'first' : 'unread')
    })

  it('forgets a change the phone’s copy hid once the server’s newer answer is drawn', async function () {
    const { held, tell, socket } = await open(frame('first'))
    answersStored(held, frame('first'))
    await tell(frame('his', { home: { order: moved(HAWKS) } }))
    answersAgain(held, frame('undone'))
    await socket.change('playEdits')
    await eased()
    await stageLast()
    expect(warned()).equals(false)
    expect(await savedOn(held)).equals('undone')
  })

  it('warns of a change the phone’s copy hid under an open Create Player', async function () {
    const { held, tell } = await open(frame('first'), creates)
    await click('Roster', 'tab')
    await click('Create Player')
    answersStored(held, frame('first'))
    await tell(frame('his', { home: { order: moved(HAWKS) } }))
    await addPlayer()
    expect(warned()).equals(true)
  })

  it('draws the server’s read it put off, and not the phone’s copy read since', async function () {
    const game = await shared()
    const { held, tell, socket } = await open(frame('first'), undefined, {
      source: game.source
    })
    await click('Roster', 'tab')
    await click('Create Player')
    const order = moved(HAWKS)
    await game.scorekeeperSaves('home', order)
    const his = frame('his', { home: { order } })
    await tell(his)
    answersStored(held, his)
    const reads = game.reads()
    await socket.change('playEdits')
    await eased()
    expect(game.reads()).greaterThan(reads)
    const cancels = document.querySelectorAll<HTMLElement>(
      '[aria-label="Cancel"]'
    )
    await act(async () => {
      cancels[cancels.length - 1].click()
    })
    await eased(SHEET_MS)
    await click('Lineup', 'tab')
    expect(shownLineup()).deep.equals(reorderedBy(order))
    // He is compared with what he sees: their change is his base.
    await click('Remove Hawk 9')
    expect(warned()).equals(false)
    await click('Save Rosters')
    expect(held.saved.map(({ base }) => base)).deep.equals(['his'])
  })

  it('warns of a change whose read failed though an older one was drawn since', async function () {
    const game = await shared()
    const { held, tell } = await open(frame('first'), undefined, {
      source: game.source
    })
    await click('Roster', 'tab')
    await click('Create Player')
    await game.scorekeeperSaves('home', moved(HAWKS))
    await tell(frame('older', { home: { order: moved(HAWKS) } }))
    held.client.gameLineups = noSignal
    await tell(frame('newer', { home: { order: [...HAWKS].reverse() } }))
    const cancels = document.querySelectorAll<HTMLElement>(
      '[aria-label="Cancel"]'
    )
    await act(async () => {
      cancels[cancels.length - 1].click()
    })
    await eased(SHEET_MS)
    await click('Lineup', 'tab')
    expect(shownLineup()).deep.equals(reorderedBy(moved(HAWKS)))
    await click('Remove Hawk 9')
    expect(warned()).equals(true)
  })

  it('warns of a change heard while the game was still opening', async function () {
    const socket = new FakeChanges()
    await open(
      frame('first'),
      held => {
        held.client.gameLineups = async () => {
          held.reads.lineups++
          // The screen's own read, answered as the game was before the change.
          if (held.reads.lineups === 2) {
            const wait = async (): Promise<void> => {
              await new Promise(resolve => setTimeout(resolve, 20))
            }
            await wait()
            for (const listener of [...socket.listeners])
              listener({
                type: 'change',
                gameId: 'g1',
                kind: 'lineups',
                at: '2026-10-12T12:00:00Z',
                data: frame('his', { home: { order: moved(HAWKS) } })
              })
            await wait()
          }
          return frame('first')
        }
      },
      { socket }
    )
    await stageLast()
    expect(warned()).equals(true)
  })

  it('warns once his save is refused of a change whose read was still out as he saved', async function () {
    const { held, tell } = await open(frame('first'))
    held.client.gameLineups = async () =>
      await new Promise<GameLineupsResponse>(() => undefined)
    await tell(frame('his', { home: { order: moved(HAWKS) } }))
    await stageLast()
    expect(warned()).equals(false)
    held.answer = async () => {
      throw new HttpError('conflict', 'Finish the current play first')
    }
    await click('Save Rosters')
    await eased()
    expect(saveDisabled()).equals(false)
    expect(warned()).equals(true)
  })

  /** Switches Hawk 1 off for the game, as the server then has it. */
  const switchOff = async (): Promise<void> => {
    await click('Roster', 'tab')
    await act(async () => {
      document
        .querySelector<HTMLInputElement>(
          `[data-testid="Rostered ${userIdOfGumbo(201)}"] input`
        )!
        .click()
    })
    await eased()
  }

  it('keeps the warning, and the base of his save, when he switches a player off', async function () {
    const { held, tell, holds } = await open(frame('first'), held => {
      held.client.setRostered = async () => ({ away: [], home: [201] })
    })
    await stageLast()
    await tell(frame('his', { home: { order: [...HAWKS].reverse() } }))
    expect(warned()).equals(true)
    holds(frame('off', { home: { order: [...HAWKS].reverse().slice(0, 8) } }))
    await switchOff()
    expect(warned()).equals(true)
    await click('Save Rosters')
    expect(held.saved.map(({ base }) => base)).deep.equals(['first'])
  })

  it('takes his own switch for no change of somebody else’s', async function () {
    const { held, tell, holds } = await open(frame('first'), held => {
      held.client.setRostered = async () => ({ away: [], home: [201] })
    })
    await stageLast()
    const off = frame('off', { home: { order: HAWKS.slice(1), unshown: 'u' } })
    holds(off)
    await switchOff()
    expect(warned()).equals(false)
    await tell(off)
    expect(warned()).equals(false)
    await click('Save Rosters')
    expect(held.saved.map(({ base }) => base)).deep.equals(['off'])
  })

  it('draws somebody else’s change that the read behind his switch finds', async function () {
    const game = await shared()
    const { holds } = await open(
      frame('first'),
      held => {
        held.client.setRostered = async () => ({ away: [], home: [201] })
      },
      { source: game.source }
    )
    const order = [...HAWKS.slice(1)].reverse()
    await game.scorekeeperSaves('home', order)
    holds(frame('his', { home: { order } }))
    await switchOff()
    await click('Lineup', 'tab')
    await waitFor(
      () => shownLineup()[0] === 'Reorder Hawk 9',
      'their order drawn'
    )
    expect(shownLineup()).deep.equals(reorderedBy(order))
  })

  it('hears what came while a switch was out once it is refused', async function () {
    let refuse = (): void => undefined
    const { tell } = await open(frame('first'), held => {
      held.client.setRostered = async () =>
        await new Promise((_resolve, reject) => {
          refuse = () => {
            reject(new HttpError('conflict', 'Finish the current play first'))
          }
        })
    })
    await stageLast()
    await switchOff()
    await tell(frame('his', { home: { order: moved(HAWKS) } }))
    expect(warned()).equals(false)
    await act(async () => {
      refuse()
    })
    await eased()
    expect(warned()).equals(true)
  })

  for (const [whose, order] of [
    ['somebody else’s change', [...HAWKS].reverse()],
    ['no more than his own switch', HAWKS.slice(1)]
  ] as const)
    for (const stored of [false, true])
      it(`hears ${whose} while a switch was out whose read ${stored ? 'the phone’s copy answered' : 'failed'}`, async function () {
        let land = (): void => undefined
        const { held, tell } = await open(frame('first'), held => {
          held.client.setRostered = async () =>
            await new Promise(resolve => {
              land = () => {
                resolve({ away: [], home: [201] })
              }
            })
        })
        await stageLast()
        await switchOff()
        await tell(
          frame('heard', { home: { order: [...order], unshown: 'u' } })
        )
        expect(warned()).equals(false)
        if (stored) answersStored(held, frame('first'))
        else held.client.gameLineups = noSignal
        await act(async () => {
          land()
        })
        await eased()
        expect(warned()).equals(whose === 'somebody else’s change')
      })

  it('draws no read put off for the editor before once the game is opened again', async function () {
    const game = await shared()
    const { held, tell, socket } = await open(frame('first'), undefined, {
      source: game.source
    })
    await click('Roster', 'tab')
    await click('Create Player')
    await game.scorekeeperSaves('home', moved(HAWKS))
    await tell(frame('moved', { home: { order: moved(HAWKS) } }))
    // The game is reset under the sheet: read again, in its first order.
    await game.scorekeeperSaves('home', HAWKS)
    held.game = { ...held.game, generation: GENERATION + 1 }
    const now = { ...frame('reset'), generation: GENERATION + 1 }
    held.client.gameLineups = async () => now
    const reads = game.reads()
    await socket.emit({ type: 'resync', gameId: 'g1' })
    await waitFor(() => game.reads() > reads, 'the game opened again')
    await eased(SHEET_MS)
    await waitFor(() => node('Save Rosters') != null, 'the editor again')
    await click('Lineup', 'tab')
    await eased()
    expect(shownLineup()).deep.equals(reorderedBy(HAWKS))
  })
})

/**
 * Every run of one or two saves others make under a coach's staged change,
 * from a game nobody has saved, or one only he has. Each goes into a stored
 * game as the server or the scoring screen writes it, and the lineups are read
 * back from there, so what they say of a side is what the server would.
 */
describe('whose team others’ first saves changed', function () {
  type Target = 'another order' | 'roster order' | 'its default'
  interface Saver {
    who: string
    sees: Side[]
    side: Side
    /** The scoring screen stores both sides as shown; a coach's save, one. */
    scores?: boolean
  }
  interface Step extends Saver {
    to: Target
  }
  const SAVERS: Saver[] = [
    {
      who: 'scorekeeper',
      sees: ['away', 'home'],
      side: 'home',
      scores: true
    },
    {
      who: 'scorekeeper',
      sees: ['away', 'home'],
      side: 'away',
      scores: true
    },
    { who: 'visitors’ coach', sees: ['away'], side: 'away' },
    { who: 'hosts’ assistant', sees: ['home'], side: 'home' }
  ]
  const STEPS = SAVERS.flatMap(saver =>
    (['another order', 'roster order', 'its default'] as const).map(
      (to): Step => ({ ...saver, to })
    )
  )
  const swap = (order: number[], at: number): number[] => {
    const next = [...order]
    next[at] = order[at + 1]
    next[at + 1] = order[at]
    return next
  }
  const inRoster = (side: Side): number[] =>
    roster(side).map(({ gumboId }) => Number(gumboId))
  const teams = teamsOf(gameFixture)
  const setupFor = (
    defaults: Partial<Record<Side, Lineup>>
  ): ReturnType<typeof startingSetup> =>
    startingSetup(gameFixture, roster('away'), roster('home'), defaults)
  const DEFAULTS = Object.fromEntries(
    (['away', 'home'] as const).map(side => {
      const session = createDevelopmentSession(
        gameFixture,
        roster('away'),
        roster('home')
      )
      const team = session.liveData.boxscore.teams[side]
      team.battingOrder = swap(team.battingOrder, 0)
      return [side, lineupIn(session, side)]
    })
  ) as Record<Side, Lineup>
  type Games = ReturnType<typeof memoryStore>['games']

  for (const own of [[], ['home'], ['away'], ['away', 'home']] as Side[][])
    for (const savedFirst of [false, true])
      it(`warns of his own alone, ${own.length === 0 ? 'no team' : `the ${own.join(' and ')} team`} having a default${savedFirst ? ', after a save of his own' : ''}`, async function () {
        this.timeout(60000)
        const seenBy = (sees: Side[]): Partial<Record<Side, Lineup>> =>
          Object.fromEntries(
            own
              .filter(side => sees.includes(side))
              .map(side => [side, DEFAULTS[side]])
          )
        const read = async (games: Games): Promise<GameLineupsResponse> => {
          const { sides, unshown } = readLineups(
            await memoryStore(games).load('g1'),
            {
              gamePk: 'g1',
              teams,
              rules: BASEBALL_GAME_RULES
            }
          )
          return {
            away: {
              ...sides.away,
              unshown: unshown?.away,
              teamId: 'away',
              teamName: 'Owls'
            },
            home: {
              ...sides.home,
              unshown: unshown?.home,
              teamId: 'home',
              teamName: 'Hawks'
            },
            digest: JSON.stringify([sides.away.current, sides.home.current])
          }
        }
        /** The games once `step` is saved, or nothing when it changes none. */
        const saved = async (
          before: Games,
          { sees, side, scores = false, to }: Step,
          nth: number
        ): Promise<{ games: Games; shown: GameState } | undefined> => {
          const games: Games = new Map(before)
          const session = await ScoringSession.open(memoryStore(games), 'g1', {
            gamePk: 'g1',
            teams,
            setup: setupFor(seenBy(sees)),
            rules: BASEBALL_GAME_RULES
          })
          const prior = session.actions
          const shown = withVisibleDefaults(session.state, prior, seenBy(sees))
          const order = shown.liveData.boxscore.teams[side].battingOrder
          const next =
            to === 'another order'
              ? swap(order, 2 + 2 * nth)
              : to === 'roster order'
                ? inRoster(side)
                : own.includes(side)
                  ? swap(inRoster(side), 0)
                  : order
          if (next.join() === order.join()) return undefined
          const draft = copyState(scores ? shown : session.state)
          const team = copyState(shown.liveData.boxscore.teams[side])
          draft.liveData.boxscore.teams[side] = { ...team, battingOrder: next }
          const setup = setupOf(draft)
          const unseen = (['away', 'home'] as const).filter(
            each => !scores && prior.length === 0 && !sees.includes(each)
          )
          const confirmed = scores
            ? confirmedSides(prior, setup)
            : placeholderSidesOf(prior).has(side)
              ? []
              : [side]
          const { problems } = session.apply({
            type: 'lineup',
            kind: 'roster',
            setup,
            ...(unseen.length === 0 ? {} : { unseen }),
            ...(confirmed.length === 0 ? {} : { confirmed })
          })
          expect(problems).deep.equals([])
          await session.flush()
          return { games, shown: draft }
        }

        let games: Games = new Map()
        let opened = (
          await ScoringSession.open(memoryStore(new Map()), 'g1', {
            gamePk: 'g1',
            teams,
            setup: setupFor(seenBy(['home'])),
            rules: BASEBALL_GAME_RULES
          })
        ).state
        if (savedFirst) {
          const mine = await saved(
            games,
            { ...SAVERS[3], to: 'another order' },
            2
          )
          games = mine!.games
          opened = mine!.shown
        }
        const start = await read(games)
        expect(start.home.current == null).equals(!savedFirst)

        const wrong: string[] = []
        const judged = { warned: 0, quiet: 0 }
        const walk = async (
          before: Games,
          held: GameLineupsResponse,
          path: string[]
        ): Promise<void> => {
          for (const step of STEPS) {
            const after = await saved(before, step, path.length)
            if (after == null) continue
            const heard = await read(after.games)
            const name = [...path, `${step.who}: ${step.side} to ${step.to}`]
            // Roster order chosen over the one a blind save left is stored as
            // it was: nobody hears of it.
            if (heard.digest === held.digest) {
              if (step.to !== 'roster order')
                wrong.push(`${name.join(', then ')}: not heard`)
              continue
            }
            const warns = !onlyOtherSideChanged(heard, held, opened, 'home')
            judged[warns ? 'warned' : 'quiet']++
            if (warns !== (step.side === 'home'))
              wrong.push(
                `${name.join(', then ')}: ${warns ? 'warns' : 'quiet'}`
              )
            else if (!warns && path.length === 0)
              await walk(after.games, heard, name)
          }
        }
        await walk(games, start, [])
        expect(wrong).deep.equals([])
        expect(judged.warned).greaterThan(2)
        expect(judged.quiet).greaterThan(2)
      })

  for (const [what, off, warns] of [
    ['a player who joined his team', false, false],
    ['a player who joined his team and was taken off it since', true, true]
  ] as const)
    it(`${warns ? 'warns' : 'says nothing'} when a save of the opponent carries ${what}`, async function () {
      const games: Games = new Map()
      const open = async (): Promise<ScoringSession> =>
        await ScoringSession.open(memoryStore(games), 'g1', {
          gamePk: 'g1',
          teams,
          setup: setupFor({}),
          rules: BASEBALL_GAME_RULES
        })
      /** Saves the visitors with two batters swapped, and the hosts' list. */
      const saves = async (at: number, joined: boolean): Promise<void> => {
        const session = await open()
        const draft = copyState(session.state)
        const { away, home } = draft.liveData.boxscore.teams
        away.battingOrder = swap(away.battingOrder, at)
        home.players = home.players.filter(id => id !== 250)
        if (joined) {
          const [first] = home.players
          draft.gameData.players[250] = {
            ...draft.gameData.players[first],
            id: 250,
            fullName: 'Mookie Betts',
            jersey: '50'
          }
          home.players.push(250)
          if (!draft.meta.tagOrder.includes(250)) draft.meta.tagOrder.push(250)
        }
        const { problems } = session.apply({
          type: 'lineup',
          kind: 'roster',
          setup: setupOf(draft)
        })
        expect(problems).deep.equals([])
        await session.flush()
      }
      const read = async (): Promise<GameLineupsResponse> => {
        const { sides, unshown } = readLineups(
          await memoryStore(games).load('g1'),
          { gamePk: 'g1', teams, rules: BASEBALL_GAME_RULES }
        )
        const side = (which: Side): GameLineupsResponse['home'] => ({
          ...sides[which],
          unshown: unshown?.[which],
          teamId: which,
          teamName: which
        })
        return { away: side('away'), home: side('home'), digest: 'd' }
      }
      await saves(0, off)
      const held = await read()
      const opened = (await open()).state
      await saves(2, !off)
      const heard = await read()
      expect(heard.home.current).deep.equals(held.home.current)
      expect(onlyOtherSideChanged(heard, held, opened, 'home')).equals(!warns)
    })

  it('counts an empty spot put in, moved or taken out, a short fielder, and a team pitching to itself', function () {
    const opened = createDevelopmentSession(
      gameFixture,
      roster('away'),
      roster('home')
    )
    type Team = GameState['liveData']['boxscore']['teams'][Side]
    const lineups = (
      away: (team: Team) => void,
      home: (team: Team) => void = () => undefined
    ): GameLineupsResponse => {
      const state = copyState(opened)
      away(state.liveData.boxscore.teams.away)
      home(state.liveData.boxscore.teams.home)
      const side = (which: Side): GameLineupsResponse['home'] => ({
        start: null,
        changes: [],
        current: lineupIn(state, which),
        unshown: null,
        teamId: which,
        teamName: which
      })
      return { away: side('away'), home: side('home'), digest: 'd' }
    }
    const spots =
      (...at: number[]) =>
      (team: Team): void => {
        for (const slot of at) team.battingOrder.splice(slot, 0, EMPTY_SPOT)
      }
    const as = (): void => undefined
    const changes: Array<[string, (team: Team) => void, (team: Team) => void]> =
      [
        ['put in', spots(), spots(9)],
        ['moved', spots(9), spots(3)],
        ['taken out', spots(3, 9), spots(3)],
        [
          'a short fielder',
          as,
          team => {
            team.defense.SF = team.players[0]
          }
        ],
        [
          'pitching to itself',
          as,
          team => {
            team.defense.P = SELF_PITCH_ID
          }
        ]
      ]
    for (const [what, before, after] of changes) {
      // The opponent's, his own side as it was: an empty tenth position, which
      // one of the two lineups does not name, is none of it.
      const empty = (team: Team): void => {
        team.defense.SF = null
      }
      expect(
        onlyOtherSideChanged(
          lineups(after, empty),
          lineups(before),
          opened,
          'home'
        ),
        `theirs: ${what}`
      ).equals(true)
      expect(
        onlyOtherSideChanged(
          lineups(as, after),
          lineups(as, before),
          opened,
          'home'
        ),
        `his: ${what}`
      ).equals(false)
    }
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

  it('says whether the team pitches to itself, with nobody at P', function () {
    const draft = copyState(game)
    const team = draft.liveData.boxscore.teams.away
    const pitcher = team.defense.P!
    const body = lineupsBody(draft, 'away', 'd1')
    expect(body.selfPitch).equals(false)
    expect(body.defense.P).equals(team.players.indexOf(pitcher))
    team.defense.P = SELF_PITCH_ID
    const itself = lineupsBody(draft, 'away', 'd1')
    expect(itself.selfPitch).equals(true)
    expect(itself.defense).not.have.property('P')
    expect(itself.defense.C).equals(body.defense.C)
    // Clear ends it.
    team.defense.P = null
    const cleared = lineupsBody(draft, 'away', 'd1')
    expect(cleared.selfPitch).equals(false)
    expect(cleared.defense).not.have.property('P')
  })

  it('saves an empty spot in its place in the order', function () {
    const draft = copyState(game)
    const team = draft.liveData.boxscore.teams.away
    const [first, , third] = team.battingOrder
    team.battingOrder = [first, EMPTY_SPOT, third]
    const body = lineupsBody(draft, 'away', 'd1')
    expect(body.battingOrder).deep.equals([
      team.players.indexOf(first),
      EMPTY_SPOT,
      team.players.indexOf(third)
    ])
    expect(body.players).has.length(team.players.length)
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

describe('the Plan tab’s context', function () {
  it('carries how many the team fields under the game’s rules', function () {
    const session = createDevelopmentSession(
      gameFixture,
      roster('away'),
      roster('home')
    )
    expect(fieldersOf(planContextOf(HOME_PLAN, session).gameRules)).equals(9)
    const softball: GameState = {
      ...session,
      gameData: {
        ...session.gameData,
        rules: softballGame()
      }
    }
    const context = planContextOf(HOME_PLAN, softball)
    expect(fieldersOf(context.gameRules)).equals(10)
    expect(context.status).equals('scheduled')
  })
})
