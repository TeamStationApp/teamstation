import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { useCallback } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { BackHandler, Linking, Platform } from 'react-native'

import type { RosterCandidate } from '../../common/api'
import type { ScoringAction } from '../../common/scoring/actions'
import type { SaidRosterCommand } from '../../common/scoring/rosterCommands'
import { ScoringSession } from '../../common/scoring/session'
import type { GameState } from '../../common/scoring/state'
import { dictatingHealth, FakeDictationSocket } from '../../test/dictationFakes'
import { candidate } from '../../test/fakeCandidateClient'
import { measureBoxes } from '../../test/measureBoxes'
import {
  assignPitcher,
  click,
  menu,
  node,
  pitch,
  pitcher,
  press,
  ready,
  screen,
  setLineup,
  step,
  wait
} from '../../test/practiceGameDom'
import { scoringRoster, scoringSession } from '../../test/scoringSession'
import { act } from '../../test/settledAct'
import { testCachingClient } from '../../test/testCachingClient'
import { lstrings } from '../locales/strings'
import type { Route } from '../navigation/routes'
import {
  currentRoute,
  showRoute,
  useBrowserBack
} from '../navigation/useAddressBar'
import * as nativeBack from '../navigation/useAddressBar.native'
import { gameFixture } from '../scoring/isUnscoredGame.test'
import { ScoringScreen } from '../scoring/ScoringScreen'
import {
  DevelopmentScoringSource,
  memoryStore,
  type ScoringSource
} from '../scoring/scoringSource'
import { ThemeProvider } from '../theme/ThemeContext'
import { useUmpireLeaveGuard } from '../umpires/useUmpireLeaveGuard'
import {
  FREE_AGENTS,
  PLACEHOLDER_AWAY,
  PLACEHOLDER_HOME
} from './placeholderTeams'
import { PracticeClient } from './practiceClient'
import { PRACTICE_GAME_ID, type PracticeTeam } from './practiceGame'
import { PracticeScoringSource } from './practiceSource'

type ScoringProps = Parameters<typeof ScoringScreen>[0]

const RETURN_TO = { name: 'home' } as const
const APP = { baseUrl: 'https://api.example.test/api/v1', token: 'session' }
/** A real team with the placeholder visitors' players. */
const REAL: PracticeTeam = {
  ...PLACEHOLDER_AWAY,
  id: 'team-real',
  name: 'Ridgeview Dodgers',
  placeholder: false
}

let root: Root | undefined
let restoreRects: () => void
// eslint-disable-next-line @typescript-eslint/unbound-method
const getContext = HTMLCanvasElement.prototype.getContext

const starting = (label: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[aria-label^="${label}"]`)
const text = (): string => document.body.textContent ?? ''
async function input(label: string, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(node(label), value)
    node(label)!.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}

async function render(element: React.ReactElement): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
  })
  await wait()
}

interface Practice {
  /** The game as it stands. */
  state: () => GameState
  /** Every request that reached the network. */
  asked: string[]
  exits: () => number
}

/** The scoring screen over a new practice game. */
async function practise({
  app = APP,
  away = PLACEHOLDER_AWAY,
  dictation = false,
  found = [],
  within = scoring => scoring
}: {
  /** The app's own client, which practice is opened from. */
  app?: ConstructorParameters<typeof PracticeClient>[0]
  away?: PracticeTeam
  dictation?: boolean
  found?: RosterCandidate[]
  /** Draws the scoring screen in what holds it. */
  within?: (scoring: React.ReactElement<ScoringProps>) => React.ReactElement
} = {}): Promise<Practice> {
  const asked: string[] = []
  let exits = 0
  let session: ScoringSession | undefined
  const client = new PracticeClient(app, away, PLACEHOLDER_HOME, {
    fetch: async (request, init) => {
      const { pathname } = new URL(request as string)
      asked.push(`${init?.method ?? 'GET'} ${pathname}`)
      return new Response(
        JSON.stringify(
          pathname.endsWith('/health')
            ? { ...(await dictatingHealth()), dictation }
            : found
        ),
        { headers: { 'content-type': 'application/json' } }
      )
    }
  })
  const source = new PracticeScoringSource()
  const open = source.open.bind(source)
  source.open = async (...args) => {
    session = await open(...args)
    return session
  }
  await render(
    within(
      <ScoringScreen
        client={client}
        gameId={PRACTICE_GAME_ID}
        userId="scorer"
        onExit={() => {
          exits++
        }}
        source={source}
        practice={{ returnTo: RETURN_TO }}
      />
    )
  )
  return { state: () => session!.state, asked, exits: () => exits }
}

/** Ends every runner's movement, as the field does once it has drawn it. */
async function settle(): Promise<void> {
  for (let round = 0; round < 10; round++) {
    const moving = screen().field.players.find(player => player.motion != null)
    if (moving?.motion == null) return
    const { id, generation } = moving.motion
    await step(() => screen().field.onMovementComplete?.(id, generation))
  }
}
/** The player so named in the game. */
const playerNamed = (
  state: GameState,
  name: string
): GameState['gameData']['players'][number] | undefined =>
  Object.values(state.gameData.players).find(player => player.fullName === name)
const drawn = (id: number): string => {
  const player = screen().field.players.find(each => each.playerId === id)
  return player == null ? '' : `${player.name} #${player.jersey}`
}
const boxScore = (): string =>
  document.querySelector('[data-testid="replay-box-score"]')?.textContent ?? ''
const wide = async (): Promise<void> => {
  await step(() => {
    screen().onRootSize!({ width: 1133, height: 744 })
  })
}

beforeEach(function () {
  restoreRects = measureBoxes()
  HTMLCanvasElement.prototype.getContext = (() => null) as typeof getContext
})
afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.innerHTML = ''
  restoreRects()
  HTMLCanvasElement.prototype.getContext = getContext
})

describe('Practice Scoring on the scoring screen', function () {
  this.timeout(90000)

  it('asks for a pitcher, then a lineup, and scores once both are set, with a box score to match', async function () {
    const writes: string[] = []
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const setItem = window.Storage.prototype.setItem
    window.Storage.prototype.setItem = function (key: string, value: string) {
      writes.push(key)
      setItem.call(this, key, value)
    }
    try {
      const { state, asked, exits } = await practise({ dictation: true })
      await wide()
      expect(screen().instruction).equals('Assign a pitcher')
      await pitch('ball')
      expect(screen().summary).includes('0 balls')

      await assignPitcher()
      expect(screen().instruction).equals('Insufficient batting lineup.')
      expect(screen().canPitch).equals(false)
      await pitch('ball')
      expect(screen().summary).includes('0 balls')

      await setLineup()
      expect(screen().instruction).equals(undefined)
      expect(screen().canPitch).equals(true)
      for (let ball = 0; ball < 4; ball++) await pitch('ball')
      const { plays } = state().liveData
      // The walk stands as the current play until the next batter's first pitch.
      expect(plays.currentPlay?.result.eventType).equals('walk')
      // It counts from the next batter's first pitch, the pitcher's fifth.
      await settle()
      await pitch('ball')
      expect(boxScore()).includes(
        `${PLACEHOLDER_AWAY.roster[0].shortName}000010`
      )
      expect(boxScore()).includes(`${pitcher.shortName}0.000010050`)

      await click('Open scoring menu')
      await click('Exit Current Game')
      await click('Discard and Exit')
      expect(exits()).equals(1)
      expect(asked.every(each => each === 'GET /api/v1/health')).equals(true)
      expect(
        writes.filter(key => !key.toLowerCase().includes('scoring'))
      ).deep.equals([])
      expect(new Set(writes).size).lessThan(2)
    } finally {
      window.Storage.prototype.setItem = setItem
    }
  })

  it('gives the pitcher his line in the box score once his half inning is over', async function () {
    const { state } = await practise()
    await wide()
    await ready()
    // Four walks force a run in, and three strikeouts end the half.
    for (let walk = 0; walk < 4; walk++) {
      for (let ball = 0; ball < 4; ball++) await pitch('ball')
      await settle()
    }
    for (let out = 0; out < 3; out++) {
      for (let strike = 0; strike < 3; strike++) await pitch('called')
      await settle()
      // With runners on, the play waits for them until the scorer is done.
      if (out < 2) await step(() => screen().onFinish?.())
    }
    expect(state().liveData.linescore.isTopInning).equals(false)

    const line = '1.0011430259'
    // IP, H, R, ER, BB, SO, HBP, pitches and strikes; then the same, added up.
    expect(boxScore().split(`${PLACEHOLDER_HOME.name} pitching`)[1]).includes(
      `${pitcher.shortName}${line}Totals${line}`
    )
    // The visitors have pitched to nobody.
    expect(
      boxScore()
        .split(`${PLACEHOLDER_AWAY.name} pitching`)[1]
        .split(`${PLACEHOLDER_HOME.name} batting`)[0]
    ).not.includes('Totals')
  })

  it('edits a copied player, and keeps everybody added editable when the sheet opens again', async function () {
    const judge = candidate('Aaron Judge', { bats: 'right', throws: 'right' })
    const { state } = await practise({ away: REAL, found: [judge] })
    await wide()
    const copied = PLACEHOLDER_AWAY.roster[0]
    const agent = FREE_AGENTS[0]
    await menu('Set Team Rosters')
    await click('Away Team')
    await click('Roster')
    await press(starting(`${copied.shortName}, jersey`), copied.shortName)
    await input('First Name', 'Shohei')
    await input('Last Name', 'Ohtani')
    await input('Jersey Number', '17')
    await click('Save Player')

    await click('Create Player')
    await input('First Name', 'Ichiro')
    await input('Last Name', 'Suzuki')
    await input('Jersey Number', '51')
    await click('Create Player')

    await click('Add Existing Player')
    await wait(400)
    const agentRow = starting(`Choose ${agent.shortName}`)
    await press(agentRow, agent.shortName)
    // A cancelled add leaves him to be found again.
    await click('Cancel')
    await press(starting(`Choose ${agent.shortName}`), agent.shortName)
    await click('Add to Roster')
    await click('Add Existing Player')
    await wait(400)
    expect(starting(`Choose ${agent.shortName}`)).equals(null)
    await press(starting(`Choose ${judge.shortName}`), judge.shortName)
    await input('Jersey Number', '99')
    await click('Add as Pool Player')
    await click('Save Rosters')

    await step(() => screen().field.onPlayerTap?.('empty-P'))
    await click('Create Player')
    await input('First Name', 'Shota')
    await input('Last Name', 'Imanaga')
    await input('Jersey Number', '18')
    await click('Create Player')
    const created = playerNamed(state(), 'Shota Imanaga')!.id
    await press(
      document.querySelector<HTMLElement>(
        `[data-testid="Defensive player ${created}"]`
      ),
      'Shota Imanaga'
    )
    expect(drawn(created)).equals('Shota Imanaga #18')
    const names = [
      'Shohei Ohtani',
      'Ichiro Suzuki',
      agent.shortName,
      judge.shortName,
      'Shota Imanaga'
    ]
    for (const name of names)
      expect(playerNamed(state(), name)?.local, name).equals(true)

    // Nobody in the game, on either side, is offered again.
    await menu('Set Team Rosters')
    await click('Away Team')
    await click('Roster')
    await click('Add Existing Player')
    await wait(400)
    expect(starting(`Choose ${FREE_AGENTS[1].shortName}`)).not.equals(null)
    expect(starting(`Choose ${agent.shortName}`)).equals(null)
    expect(starting(`Choose ${judge.shortName}`)).equals(null)
    await click('Cancel')

    // Each is listed again, and takes a new name, jersey and hands.
    const ids = names.map(name => playerNamed(state(), name)!.id)
    for (const [index, name] of names.entries()) {
      await click(name === 'Shota Imanaga' ? 'Home Team' : 'Away Team')
      await press(starting(`${name}, `), name)
      await input('First Name', 'Player')
      await input('Last Name', `Number${index}`)
      await input('Jersey Number', String(60 + index))
      await click('Throws L')
      await click('Bats S')
      await click('Save Player')
    }
    await click('Away Team')
    await click('Lineup')
    for (let index = 0; index < 4; index++)
      await click(`Add Player Number${index} to Lineup`)
    await click('Save Rosters')
    for (const [index, id] of ids.entries()) {
      expect(state().gameData.players[id]).to.include({
        fullName: `Player Number${index}`,
        jersey: String(60 + index),
        bats: 'switch',
        throws: 'left'
      })
      // The person found by search keeps the built-in public format.
      expect(boxScore()).includes(
        index === 3 ? 'Player N0' : `Player Number${index}`
      )
    }
    expect(drawn(ids[0])).equals('Player Number0 #60')
    expect(drawn(ids[4])).equals('Player Number4 #64')
  })

  it('moves, edits and takes out whoever was added to a team, and sends nothing of them', async function () {
    const sent: string[] = []
    const app = testCachingClient({
      baseUrl: APP.baseUrl,
      fetch: async request => {
        sent.push(request as string)
        return new Response('{}', { status: 404 })
      }
    })
    const { state, asked } = await practise({ app, away: REAL })
    const agent = FREE_AGENTS[0].shortName
    const roster = async (tab: string): Promise<void> => {
      await menu('Set Team Rosters')
      await click('Away Team')
      await click(tab)
    }
    const order = (): string[] =>
      state().liveData.boxscore.teams.away.battingOrder.map(
        id => state().gameData.players[id].fullName
      )
    await roster('Roster')
    await click('Create Player')
    await input('First Name', 'Ichiro')
    await input('Last Name', 'Suzuki')
    await input('Jersey Number', '51')
    await click('Create Player')
    await click('Add Existing Player')
    await wait(400)
    await press(starting(`Choose ${agent}`), agent)
    await click('Add to Roster')

    // Each opens at once, before the rosters are saved.
    expect(text()).not.includes(lstrings.scoring_roster_edit_unavailable)
    await press(starting(`${agent}, `), agent)
    expect(node('Save Player')).not.equals(null)
    await click('Cancel')
    await press(starting('Ichiro Suzuki, '), 'Ichiro Suzuki')
    await input('Jersey Number', '15')
    await click('Save Player')
    await click('Lineup')
    await click('Add Ichiro Suzuki to Lineup')
    await click(`Add ${agent} to Lineup`)
    await click('Save Rosters')
    expect(order()).deep.equals(['Ichiro Suzuki', agent])
    expect(playerNamed(state(), 'Ichiro Suzuki')?.jersey).equals('15')

    await roster('Lineup')
    for (const key of ['Enter', 'ArrowUp', 'Enter'])
      await step(() => {
        node(`Reorder ${agent}`)!.dispatchEvent(
          new window.KeyboardEvent('keydown', { key, bubbles: true })
        )
      })
    await click('Save Rosters')
    expect(order()).deep.equals([agent, 'Ichiro Suzuki'])

    await roster('Lineup')
    await click('Remove Ichiro Suzuki')
    await click('Save Rosters')
    expect(order()).deep.equals([agent])

    // The search of a real team, and whether the server takes dictation.
    expect(['GET /api/v1/health', 'GET /api/v1/users']).to.include.members(
      asked
    )
    expect(sent).deep.equals([])
    const { count, chains, teams } = await app.outboxSummary()
    expect({ count, chains, teams }).deep.equals({
      count: 0,
      chains: {},
      teams: {}
    })
  })

  it('leaves at once with no plays, and asks once for each run of plays', async function () {
    const { exits } = await practise()
    await ready()
    await menu('Exit Current Game')
    expect(exits()).equals(1)

    await pitch('ball')
    await menu('Exit Current Game')
    expect(text()).includes(lstrings.practice_exit)
    await click('Cancel')
    expect(exits()).equals(1)
    await pitch('ball')
    await menu('Exit Current Game')
    expect(text()).includes(lstrings.practice_exit)
    await click('Discard and Exit')
    expect(exits()).equals(2)
    // Discarding holds for the plays it was said of, and no others.
    await menu('Exit Current Game')
    expect(exits()).equals(3)
    await pitch('ball')
    await menu('Exit Current Game')
    expect(exits()).equals(3)
    expect(text()).includes(lstrings.practice_exit)
  })

  it('returns to where it was opened from on the browser’s Back', async function () {
    const routes: string[] = []
    function Back(): null {
      useBrowserBack(route => {
        routes.push(route.name)
      })
      return null
    }
    showRoute({ name: 'account' }, true)
    showRoute({ name: 'scoreGame', gameId: PRACTICE_GAME_ID })
    await practise()
    const observer = createRoot(document.createElement('div'))
    await act(async () => {
      observer.render(<Back />)
    })
    try {
      await act(async () => {
        window.history.back()
      })
      await wait(60)
      expect(routes).deep.equals([RETURN_TO.name])
      expect(currentRoute().name).equals(RETURN_TO.name)
    } finally {
      await act(async () => {
        observer.unmount()
      })
    }
  })

  it('holds Android’s Back and an opened link until the question is answered', async function () {
    const os = Platform.OS
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Restored below.
    const addBack = BackHandler.addEventListener
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Restored below.
    const addLink = Linking.addEventListener
    let back: (() => boolean | null | undefined) | undefined
    let open: ((event: { url: string }) => void) | undefined
    const routes: string[] = []
    Object.defineProperty(Platform, 'OS', {
      value: 'android',
      configurable: true
    })
    BackHandler.addEventListener = (_event, handler) => {
      back = () => handler({ type: 'hardwareBackPress', timeStamp: 0 })
      return { remove: () => undefined }
    }
    Linking.addEventListener = (
      _event: string,
      handler: (event: { url: string }) => void
    ) => {
      open = handler
      return { remove: () => undefined }
    }
    /** The app's own joining of the two: a move waits for the leave guard. */
    function Shell({
      children
    }: {
      children: React.ReactElement<ScoringProps>
    }): React.ReactElement {
      const { guard, registerQuestion } = useUmpireLeaveGuard()
      const go = useCallback(
        (route: Route, handled?: (accepted: boolean) => void): void => {
          if (
            guard(
              () => {
                go(route, handled)
              },
              () => handled?.(false)
            )
          )
            return
          routes.push(route.name)
          handled?.(true)
        },
        [guard]
      )
      nativeBack.useBrowserBack(go)
      return React.cloneElement(children, { onBeforeLeave: registerQuestion })
    }
    const pressBack = async (): Promise<void> => {
      await step(() => {
        expect(back?.()).equals(true)
      })
    }
    const start = (): void => {
      nativeBack.seedRoute(null)
      nativeBack.showRoute({ name: 'practiceSetup' })
      nativeBack.showRoute({ name: 'practiceGame' })
    }
    try {
      start()
      await practise({ within: scoring => <Shell>{scoring}</Shell> })
      await ready()
      // No plays yet: nothing to ask.
      await pressBack()
      expect(routes).deep.equals(['practiceSetup'])
      routes.length = 0
      start()

      await pitch('ball')
      await pressBack()
      expect(text()).includes(lstrings.practice_exit)
      // Another Back meanwhile is swallowed, and Cancel puts the step back.
      await pressBack()
      expect(routes).deep.equals([])
      await click('Cancel')
      expect(routes).deep.equals([])
      expect(nativeBack.currentRoute().name).equals('practiceGame')
      expect(nativeBack.previousRoute()?.name).equals('practiceSetup')

      await step(() => open?.({ url: 'teamstation://games/game_demo' }))
      expect(text()).includes(lstrings.practice_exit)
      await click('Cancel')
      expect(routes).deep.equals([])
      expect(nativeBack.currentRoute().name).equals('practiceGame')

      await step(() => open?.({ url: 'teamstation://games/game_demo' }))
      await click('Discard and Exit')
      expect(routes).deep.equals(['game'])
      expect(nativeBack.currentRoute().name).equals('game')

      routes.length = 0
      start()
      await pitch('ball')
      await pressBack()
      await click('Discard and Exit')
      expect(routes).deep.equals(['practiceSetup'])
      expect(nativeBack.currentRoute().name).equals('practiceSetup')
    } finally {
      BackHandler.addEventListener = addBack
      Linking.addEventListener = addLink
      Object.defineProperty(Platform, 'OS', { value: os, configurable: true })
      nativeBack.seedRoute(null)
    }
  })
})

describe('Practice Scoring by voice', function () {
  this.timeout(90000)
  const NativeSocket = globalThis.WebSocket
  const devices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
  let sockets: FakeDictationSocket[] = []
  beforeEach(function () {
    sockets = []
    globalThis.WebSocket = class extends FakeDictationSocket {
      constructor(url: string) {
        super(url)
        sockets.push(this)
      }
    } as unknown as typeof WebSocket
    // A microphone that never opens: the sentences come from the server.
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => await new Promise(() => {}) }
    })
  })
  afterEach(function () {
    globalThis.WebSocket = NativeSocket
    if (devices == null)
      delete (navigator as { mediaDevices?: unknown }).mediaDevices
    else Object.defineProperty(navigator, 'mediaDevices', devices)
  })

  const touch = async (type: 'pointerdown' | 'pointerup'): Promise<void> => {
    const microphones = document.querySelectorAll('[aria-label="Dictation"]')
    await act(async () => {
      microphones[microphones.length - 1].dispatchEvent(
        new window.MouseEvent(type, { bubbles: true })
      )
    })
  }
  const switchOn = async (): Promise<void> => {
    await touch('pointerdown')
    await touch('pointerup')
    await wait()
    await act(async () => {
      sockets.at(-1)!.open()
    })
  }
  /** Says a sentence the server hears so, and gives what was asked with it. */
  const say = async (
    transcript: string,
    actions: ScoringAction[],
    roster: SaidRosterCommand[] = []
  ): Promise<Record<string, any>> => {
    await touch('pointerdown')
    await wait(350)
    const start = sockets.at(-1)!.frames.at(-1)!
    expect(start.kind).equals('start')
    await touch('pointerup')
    await act(async () => {
      sockets.at(-1)!.reply({
        kind: 'actions',
        id: start.id,
        transcript,
        actions,
        roster,
        dropped: []
      })
    })
    await wait()
    return start
  }

  /** Every player of both teams is told, bench and all. */
  const expectBothRosters = (context: string): void => {
    for (const team of [PLACEHOLDER_AWAY, PLACEHOLDER_HOME]) {
      const [, listed] = context.split(` — ${team.name}\n`)
      const lines = listed.split('\n').slice(0, team.roster.length)
      expect(lines.map(line => /#(\d+) — /.exec(line)?.[1])).to.have.members(
        team.roster.map(entry => entry.jersey)
      )
    }
  }

  it('scores a spoken pitch and stages a spoken new player, about the practice game', async function () {
    const { state } = await practise({ dictation: true })
    await ready()
    await switchOn()
    expect(sockets.at(-1)!.url).equals(
      'wss://api.example.test/api/v1/dictation'
    )
    const spoken = await say('Ball one', [{ type: 'pitch', call: 'B' }])
    expect(spoken.target).deep.equals({ practice: true })
    expectBothRosters(spoken.context)
    expect(screen().summary).includes('1 balls')

    await menu('Set Team Rosters')
    await act(async () => {
      sockets.at(-1)!.open()
    })
    const added = await say(
      'Add Shohei Ohtani, number 17, to the Foxes',
      [],
      [{ type: 'addPlayer', side: 'away', name: 'Shohei Ohtani', jersey: '17' }]
    )
    expect(added).to.deep.include({
      scope: 'roster',
      target: { practice: true }
    })
    expectBothRosters(added.context)
    await click('Save Rosters')
    expect(playerNamed(state(), 'Shohei Ohtani')).includes({
      jersey: '17',
      local: true
    })
    await menu('Set Team Rosters')
    await click('Away Team')
    await click('Roster')
    await press(starting('Shohei Ohtani, jersey 17'), 'Shohei Ohtani')
    expect((node('Jersey Number') as HTMLInputElement).value).equals('17')
    expect(node('Save Player')).not.equals(null)
  })

  it('has no microphone when the server takes no dictation', async function () {
    await practise({ dictation: false })
    expect(node('Dictation')).equals(null)
    await menu('Set Team Rosters')
    expect(node('Dictation')).equals(null)
  })

  /** The scoring screen over a game that is not practice. */
  const other = async (source: ScoringSource): Promise<void> => {
    const client = testCachingClient()
    client.game = async () => gameFixture
    client.roster = async teamId => scoringRoster(teamId === 'away' ? 1 : 10)
    client.health = dictatingHealth
    await render(
      <ScoringScreen
        client={client}
        gameId="g1"
        userId="scorer"
        onExit={() => undefined}
        source={source}
      />
    )
  }
  it('still speaks about a saved game by its id', async function () {
    const store = memoryStore()
    await other({
      persistent: true,
      open: async game =>
        ScoringSession.start(store, game.id, scoringSession(game))
    })
    if (node('OK') != null) await click('OK')
    await switchOn()
    const start = await say('Ball one', [{ type: 'pitch', call: 'B' }])
    expect(start.target).deep.equals({ gameId: 'g1' })
  })
  it('still has no microphone in another unsaved game', async function () {
    await other(new DevelopmentScoringSource())
    expect(screen()).not.equals(undefined)
    expect(node('Dictation')).equals(null)
  })
})
