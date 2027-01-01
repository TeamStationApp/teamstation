import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'
import { createRoot, type Root } from 'react-dom/client'

import {
  asGameDetail,
  asRosterEntry,
  type Lineup,
  type StoredChange,
  type TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import { BASEBALL_GAME_RULES } from '../../common/scoring/gameRules'
import {} from '../../common/scoring/gumbo'
import { playsLost } from '../../common/scoring/playsLost'
import {
  applyAction,
  ScoringSession as GameSession,
  type StoredGame
} from '../../common/scoring/session'
import { POSITIONS, setupOf } from '../../common/scoring/state'
import { userIdOfGumbo } from '../../common/userId'
import { expectEases, layOutAll, pass, untilGone } from '../../test/easedIn'
import { preferMotion } from '../../test/gameFormDom'
import { leaveRosters } from '../../test/rosterSheet'
import { scoringRoster, scoringSession } from '../../test/scoringSession'
import { act } from '../../test/settledAct'
import { steadily } from '../../test/steadyClock'
import { testCachingClient } from '../../test/testCachingClient'
import { CachingClient } from '../sync/cachingClient'
import { ThemeProvider } from '../theme/ThemeContext'
import { startingSetup, teamsOf } from './developmentSession'
import { CORRECTION_INSTRUCTION } from './InstructionToast'
import { gameFixture } from './isUnscoredGame.test'
import { scoringPreferences } from './scoringPreferences'
import { scoringPreferences as nativePreferences } from './scoringPreferences.native'
import type { PreferenceStorage } from './scoringPreferenceStore'
import { ScoringScreen } from './ScoringScreen'
import {
  DevelopmentScoringSource,
  memoryStore,
  type ScoringSource,
  ServerScoringSource
} from './scoringSource'
import { ServerClock } from './serverClock'

let root: Root | undefined
/** The action times on a stored play's record. */
function actionTimesOf(play: unknown): string[] | undefined {
  return (play as { teamStation?: { actionTimes?: string[] } } | null)
    ?.teamStation?.actionTimes
}
function memoryStorage(): PreferenceStorage {
  const held = new Map<string, string>()
  return {
    getItem: async key => held.get(key) ?? null,
    setItem: async (key, value) => {
      held.set(key, value)
    }
  }
}
// Host replacement is limited to WebGL; controls, state and preferences are real.
// eslint-disable-next-line @typescript-eslint/unbound-method
const getContext = HTMLCanvasElement.prototype.getContext
async function unmount(): Promise<void> {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
}
async function mount(
  client: TeamStationClient,
  source?: ScoringSource
): Promise<void> {
  await unmount()
  HTMLCanvasElement.prototype.getContext = (() => null) as typeof getContext
  const node = document.createElement('div')
  document.body.appendChild(node)
  root = createRoot(node)
  await act(async () => {
    root?.render(
      <ThemeProvider>
        <ScoringScreen
          client={client}
          gameId="g1"
          userId="scorer"
          onExit={() => undefined}
          source={source}
        />
      </ThemeProvider>
    )
  })
}
async function click(label: string): Promise<void> {
  const element = document.querySelector<HTMLElement>(`[aria-label="${label}"]`)
  expect(element, label).not.equals(null)
  await act(async () => {
    element?.click()
  })
}
function clientForSwitchHitter(
  bats: 'switch' | 'left' | 'right' = 'switch'
): TeamStationClient {
  const client = testCachingClient()
  client.game = async () => gameFixture
  client.roster = async team =>
    team === 'away'
      ? [
          asRosterEntry({
            userId: userIdOfGumbo(1),
            gumboId: 1,
            shortName: 'Jason K.',
            jersey: '00',
            positions: ['P'],
            isPlayer: true,
            role: 'member',
            section: 'player',
            staffRoles: [],
            inheritedFrom: null,
            bats
          }),
          ...scoringRoster(1).slice(1)
        ]
      : scoringRoster(10)
  return client
}
afterEach(async function () {
  await unmount()
  HTMLCanvasElement.prototype.getContext = getContext
})
describe('local scoring controls', function () {
  it('uses the game identity, records pitches and rewinds count and pitch count', async function () {
    await mount(clientForSwitchHitter())
    expect(document.body.textContent).includes('Owls 0 · Hawks 0 · Top 1st')
    await click('OK')
    await click('Ball')
    await click('Called Strike')
    await click('Foul Ball')
    expect(document.body.textContent).includes(
      '1 balls 2 strikes 0 outs · Pitches 3'
    )
    await click('Undo Foul Ball')
    await click('Undo Called Strike')
    await click('Undo Ball')
    expect(document.body.textContent).includes(
      '0 balls 0 strikes 0 outs · Pitches 0'
    )
  })
  it('shows help three times per user/device, counts when shown, and honors disable/reset', async function () {
    const client = clientForSwitchHitter()
    for (let appearance = 1; appearance <= 3; appearance++) {
      await mount(client)
      expect(document.body.textContent).includes('Drag hitter to other box')
      expect((await scoringPreferences.read('scorer')).shown).equals(appearance)
      await click('OK')
      expect((await scoringPreferences.read('scorer')).shown).equals(appearance)
      await untilGone('OK')
    }
    await mount(client)
    expect(document.querySelector('[aria-label="OK"]')).equals(null)
    await scoringPreferences.write('scorer', { help: false, shown: 0 })
    await mount(client)
    expect(document.querySelector('[aria-label="OK"]')).equals(null)
    await scoringPreferences.write('scorer', { help: true, shown: 0 })
    await mount(client)
    expect(document.querySelector('[aria-label="OK"]')).not.equals(null)
    await click('Ball')
    expect(document.body.textContent).includes(
      '1 balls 0 strikes 0 outs · Pitches 1'
    )
    await untilGone('OK')
  })
  it(
    'takes one press on the help, and none while it fades out',
    steadily(async () => {
      await mount(clientForSwitchHitter())
      // Faded in, so that it has a way out.
      await pass(200)
      const shown = async (): Promise<number> =>
        (await scoringPreferences.read('scorer')).shown
      const score = (): string | null => document.body.textContent
      const before = score()
      await click('OK')
      const leaving = document.querySelector('[aria-label="OK"]')!
      const fading = leaving.closest('[aria-hidden="true"]')
      expect(fading, 'fading').not.equals(null)
      // A finger passes through it; `click` here would reach it all the same.
      expect(window.getComputedStyle(fading!).pointerEvents).equals('none')
      // And through the OK in it: under `box-none` the box alone lets it by.
      expect(window.getComputedStyle(leaving).pointerEvents).equals('none')
      await click('OK')
      expect(await shown()).equals(1)
      expect(score()).equals(before)
      await untilGone('OK')
      expect(await shown()).equals(1)
      expect(document.body.textContent).includes(
        '0 balls 0 strikes 0 outs · Pitches 0'
      )
    })
  )
  it('reserves the limited batting-side tutorial for switch profiles', async function () {
    for (const side of ['left', 'right'] as const) {
      await scoringPreferences.write('scorer', { help: true, shown: 0 })
      await mount(clientForSwitchHitter(side))
      expect(document.querySelector('[aria-label="OK"]')).equals(null)
      expect((await scoringPreferences.read('scorer')).shown).equals(0)
    }
  })
  it('retries failed roster reads before opening a replaceable source and retains save recovery', async function () {
    const client = clientForSwitchHitter()
    const roster = client.roster.bind(client)
    client.roster = async () => {
      throw new Error('unavailable')
    }
    let fail = true
    const store = memoryStore()
    const save = store.save
    store.save = async (gameId, change) => {
      if (fail) throw new HttpError('offline', 'The request never left')
      return await save(gameId, change)
    }
    const source: ScoringSource = {
      open: async (game, away, home) => {
        expect(away).length(9)
        expect(home).length(9)
        return GameSession.start(store, game.id, scoringSession(game))
      }
    }
    await mount(client, source)
    expect(document.body.textContent).includes('Unable to load scoring.')
    client.roster = roster
    await click('Retry loading scoring')
    expect(document.body.textContent).includes('Owls 0 · Hawks 0')
    expect(document.querySelector('[data-testid="scoringNotice"]')).equals(null)
    await click('Ball')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 5))
    })
    expect(
      document.querySelector('[data-testid="scoringNotice"]')?.textContent
    ).equals('Offline — 1 play waiting')
    fail = false
    await click('Ball')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 5))
    })
    expect(document.querySelector('[data-testid="scoringNotice"]')).equals(null)
    expect(store.games.get('g1')?.currentPlay).not.equals(null)
    await mount(client, {
      open: async () => {
        throw new Error('bad state')
      }
    })
    expect(document.body.textContent).includes('Unable to load scoring.')
  })
  it('leaves a saved game untouched when one roster fails and scores with its original lineup after retry', async function () {
    const store = memoryStore()
    const first = GameSession.start(
      store,
      gameFixture.id,
      scoringSession(gameFixture)
    )
    first.apply({ type: 'pitch', call: 'B' })
    await first.flush()
    const before = structuredClone(store.games.get(gameFixture.id))
    const client = clientForSwitchHitter('right')
    const roster = client.roster.bind(client)
    let fail = true
    let reads = 0
    let writes = 0
    client.roster = async teamId => {
      if (fail && teamId === gameFixture.homeTeamId)
        throw new HttpError('offline', 'Temporary roster failure')
      return await roster(teamId)
    }
    client.gameEvents = async gameId => {
      reads++
      return await store.load(gameId)
    }
    client.saveGameEvents = async (gameId, change) => {
      writes++
      return await store.save(gameId, change)
    }
    const source = new ServerScoringSource(client)
    await mount(client, source)
    expect(document.body.textContent).includes('Unable to load scoring.')
    expect(document.querySelector('[aria-label="Ball"]')).equals(null)
    expect(reads).equals(0)
    expect(writes).equals(0)
    expect(store.games.get(gameFixture.id)).deep.equals(before)
    fail = false
    await click('Retry loading scoring')
    expect(document.body.textContent).includes('1 balls')
    await click('Ball')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10))
    })
    expect(document.body.textContent).includes('2 balls')
    expect(writes).equals(1)
    const reopened = await source.open(
      gameFixture,
      await roster(gameFixture.awayTeamId),
      await roster(gameFixture.homeTeamId)
    )
    for (const side of ['away', 'home'] as const) {
      const expected = first.state.liveData.boxscore.teams[side]
      const actual = reopened.state.liveData.boxscore.teams[side]
      expect(actual.players).deep.equals(expected.players)
      expect(actual.battingOrder).deep.equals(expected.battingOrder)
      expect(actual.defense).deep.equals(expected.defense)
    }
  })
  it('runs the native preference adapter through its platform storage implementation', async function () {
    await nativePreferences.write('native-test', { help: false, shown: 2 })
    expect(await nativePreferences.read('native-test')).deep.equals({
      help: false,
      shown: 2
    })
  })
})

describe('saving from the scoring screen', function () {
  it('says nothing while a tap’s own save is on its way', async function () {
    const store = memoryStore()
    const save = store.save
    let release: () => void = () => undefined
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    store.save = async (gameId, change) => {
      await held
      return await save(gameId, change)
    }
    const source: ScoringSource = {
      open: async game =>
        GameSession.start(store, game.id, scoringSession(game))
    }
    await mount(clientForSwitchHitter(), source)
    await click('Ball')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 5))
    })
    // The save is still out, and the line says nothing of it.
    expect(document.querySelector('[data-testid="scoringNotice"]')).equals(null)
    expect(document.body.textContent).not.includes('Saving…')
    release()
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 5))
    })
    expect(document.querySelector('[data-testid="scoringNotice"]')).equals(null)
    expect(store.games.get('g1')?.currentPlay).not.equals(null)
  })

  it('goes read-only with the server’s reason when a save is refused', async function () {
    const store = memoryStore()
    store.save = async () => {
      throw new HttpError(
        'forbidden',
        'Only someone who can score this game may change its plays'
      )
    }
    const source: ScoringSource = {
      open: async game =>
        GameSession.start(store, game.id, scoringSession(game))
    }
    await mount(clientForSwitchHitter('right'), source)
    await click('Ball')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 5))
    })
    const overlay = document.querySelector(
      '[aria-label="Scoring is read-only"]'
    )
    expect(overlay?.textContent).includes(
      'Only someone who can score this game may change its plays'
    )
    // The refused ball is not shown as scored, and nothing more can be.
    expect(document.body.textContent).includes('0 balls')
    expect(document.body.textContent).not.includes('1 balls')
    for (const label of ['Ball', 'Called Strike', 'Swing in Play']) {
      const control = document.querySelector(`[aria-label="${label}"]`)
      expect(
        control?.getAttribute('aria-disabled') === 'true' ||
          (control as { disabled?: boolean } | null)?.disabled === true,
        label
      ).equals(true)
    }
    expect(document.querySelector('[aria-label="Undo Last play"]')).equals(null)
    // The game menu still leaves, but changes nothing.
    await click('Open scoring menu')
    for (const label of [
      'Overrides',
      'End Half Inning',
      'Set Team Rosters',
      'End Game'
    ])
      expect(
        document
          .querySelector(`[aria-label="${label}"]`)
          ?.getAttribute('aria-disabled'),
        label
      ).equals('true')
    expect(
      document
        .querySelector('[aria-label="Exit Current Game"]')
        ?.getAttribute('aria-disabled')
    ).not.equals('true')
  })

  it('offers nothing to finish once a refused Done makes the screen read-only', async function () {
    const store = memoryStore()
    store.save = async () => {
      throw new HttpError('forbidden', 'Not yours')
    }
    const source: ScoringSource = {
      open: async game => {
        let decided = scoringSession(game)
        for (const action of [
          { type: 'ballInPlay', contact: 'swing' },
          { type: 'result', eventType: 'single' }
        ] as const)
          decided = applyAction(decided, action).state
        return GameSession.start(store, game.id, decided)
      }
    }
    await mount(clientForSwitchHitter('right'), source)
    expect(document.body.textContent).includes(CORRECTION_INSTRUCTION)
    await click('Finish at-bat')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 5))
    })
    expect(
      document.querySelector('[aria-label="Scoring is read-only"]')
    ).not.equals(null)
    await untilGone('Finish at-bat')
    expect(document.body.textContent).not.includes(CORRECTION_INSTRUCTION)
  })

  it('reads the game from the server on the way into the rosters', async function () {
    const store = memoryStore()
    const client = clientForSwitchHitter('right')
    const source: ScoringSource = {
      persistent: true,
      open: async (game, away, home) =>
        await GameSession.open(store, game.id, {
          gamePk: game.id,
          teams: teamsOf(game),
          setup: startingSetup(game, away, home),
          rules: BASEBALL_GAME_RULES
        })
    }
    await mount(client, source)
    expect(document.body.textContent).includes('0 balls')
    // Another scorer saves two balls while this screen is open.
    const [away, home] = await Promise.all([
      client.roster(gameFixture.awayTeamId),
      client.roster(gameFixture.homeTeamId)
    ])
    const other = await source.open(gameFixture, away, home)
    other.apply({ type: 'pitch', call: 'B' })
    other.apply({ type: 'pitch', call: 'B' })
    await other.flush()
    expect(document.body.textContent).includes('0 balls')
    await click('Open scoring menu')
    await click('Set Team Rosters')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 5))
    })
    expect(document.querySelector('[aria-label="Save Rosters"]')).not.equals(
      null
    )
    await leaveRosters()
    expect(document.body.textContent).includes('2 balls')
  })

  it('keeps the Undo history through opening and cancelling the rosters', async function () {
    const store = memoryStore()
    const source: ScoringSource = {
      persistent: true,
      open: async (game, away, home) => {
        const session = await GameSession.open(store, game.id, {
          gamePk: game.id,
          teams: teamsOf(game),
          setup: startingSetup(game, away, home),
          rules: BASEBALL_GAME_RULES
        })
        // The server's copy of a new game reads back with its players in
        // another order, so the first read after a save finds the game
        // changed although its plays are the same.
        const reload = session.reload.bind(session)
        session.reload = async () => {
          await reload()
          return true
        }
        return session
      }
    }
    await mount(clientForSwitchHitter('right'), source)
    const settle = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 5))
      })
    }
    await click('Ball')
    await click('Called Strike')
    await settle()
    await click('Open scoring menu')
    await click('Set Team Rosters')
    await settle()
    await leaveRosters()
    await settle()
    await click('Undo Called Strike')
    expect(document.body.textContent).includes('1 balls 0 strikes')
    await click('Undo Ball')
    expect(document.body.textContent).includes('0 balls 0 strikes')
  })

  it('undoes a play scored before the screen opened', async function () {
    const source = new DevelopmentScoringSource()
    const client = clientForSwitchHitter('right')
    const first = await source.open(
      gameFixture,
      scoringRoster(1),
      scoringRoster(10)
    )
    first.apply({ type: 'pitch', call: 'B' })
    first.apply({ type: 'pitch', call: 'B' })
    await first.flush()
    await mount(client, source)
    expect(document.body.textContent).includes('2 balls')
    await click('Undo Last play')
    expect(document.body.textContent).includes('1 balls')
    await click('Undo Last play')
    expect(document.body.textContent).includes('0 balls')
    expect(document.querySelector('[aria-label="Undo Last play"]')).equals(null)
  })

  it('takes every Undo tap one step back, in order, though the taps come before the screen redraws', async function () {
    const source = new DevelopmentScoringSource()
    const first = await source.open(
      gameFixture,
      scoringRoster(1),
      scoringRoster(10)
    )
    for (let i = 0; i < 3; i++) first.apply({ type: 'pitch', call: 'B' })
    await first.flush()
    await mount(clientForSwitchHitter('right'), source)
    await click('Called Strike')
    await click('Foul Ball')
    await click('Foul Ball')
    expect(document.body.textContent).includes('3 balls 2 strikes')
    // Taps landing together, as they do while an Undo is still being
    // rebuilt: nothing is drawn between them.
    const taps = async (label: string, times: number): Promise<void> => {
      const element = document.querySelector<HTMLElement>(
        `[aria-label="${label}"]`
      )
      expect(element, label).not.equals(null)
      await act(async () => {
        for (let i = 0; i < times; i++) element?.click()
      })
    }
    await taps('Undo Foul Ball', 2)
    expect(document.body.textContent).includes('3 balls 1 strikes')
    // One step left on this screen, then two into the saved game.
    await taps('Undo Called Strike', 3)
    expect(document.body.textContent).includes('1 balls 0 strikes')
    // The last saved pitch, and a tap with nothing left, which does nothing.
    await taps('Undo Last play', 2)
    expect(document.body.textContent).includes('0 balls 0 strikes')
    expect(document.querySelector('[aria-label="Undo Last play"]')).equals(null)
  })

  it('opens a game saved with a ball in play and no result at the pitch before it', async function () {
    const source = new DevelopmentScoringSource()
    const first = await source.open(
      gameFixture,
      scoringRoster(1),
      scoringRoster(10)
    )
    first.apply({ type: 'pitch', call: 'B' })
    first.apply({ type: 'ballInPlay', contact: 'swing' })
    await first.flush()
    await mount(clientForSwitchHitter('right'), source)
    expect(document.body.textContent).includes('1 balls')
    expect(document.body.textContent).includes('Pitches 1')
    // Opening it saved nothing…
    const kinds = async (): Promise<string[]> =>
      (
        await source.open(gameFixture, scoringRoster(1), scoringRoster(10))
      ).actions.map(action => action.type)
    expect(await kinds()).deep.equals(['pitch', 'ballInPlay'])
    // …and the scorer's next pitch saves the game from the pitch before.
    await click('Ball')
    expect(document.body.textContent).includes('2 balls')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 5))
    })
    expect(await kinds()).deep.equals(['pitch', 'pitch'])
  })

  async function mountSavedGame(
    source: DevelopmentScoringSource
  ): Promise<GameSession> {
    let session!: GameSession
    await mount(clientForSwitchHitter('right'), {
      persistent: source.persistent,
      open: async (game, away, home) => {
        session = await source.open(game, away, home)
        return session
      }
    })
    return session
  }

  for (const reopenFinal of [false, true])
    it(`End Game restores the saved batted ball in one Undo after opening the ${reopenFinal ? 'final' : 'unfinished'} game`, async function () {
      const source = new DevelopmentScoringSource()
      const first = await source.open(
        gameFixture,
        scoringRoster(1),
        scoringRoster(10)
      )
      first.apply({ type: 'pitch', call: 'B' })
      first.apply({ type: 'ballInPlay', contact: 'swing' })
      if (reopenFinal)
        expect(
          first.apply({ type: 'gameFlow', kind: 'endGame' }).problems
        ).deep.equals([])
      await first.flush()
      const mounted = await mountSavedGame(source)
      if (!reopenFinal) {
        await click('Open scoring menu')
        await click('End Game')
        expect(document.body.textContent).includes(
          'The pitch in play is left out of the book.'
        )
        await click('Confirm End Game')
      }
      await click(reopenFinal ? 'Undo Last play' : 'Undo End game')
      expect(document.body.textContent).includes('Pitches 2')
      await act(async () => {
        await mounted.flush()
      })
      const reopened = await source.open(
        gameFixture,
        scoringRoster(1),
        scoringRoster(10)
      )
      expect(reopened.actions.map(action => action.type)).deep.equals([
        'pitch',
        'ballInPlay'
      ])
    })

  for (const reopenFinal of [false, true])
    it(`undoes End Game to the decided award after opening the ${reopenFinal ? 'final' : 'unfinished'} game`, async function () {
      const source = new DevelopmentScoringSource()
      const first = await source.open(
        gameFixture,
        scoringRoster(1),
        scoringRoster(10)
      )
      const award = { type: 'result', eventType: 'hit_by_pitch' } as const
      first.apply(award)
      if (reopenFinal)
        expect(
          first.apply({ type: 'gameFlow', kind: 'endGame' }).problems
        ).deep.equals([])
      await first.flush()
      const mounted = await mountSavedGame(source)
      if (!reopenFinal) {
        await click('Open scoring menu')
        await click('End Game')
        await click('Confirm End Game')
        expect(mounted.actions).deep.equals([
          award,
          { type: 'gameFlow', kind: 'endGame' }
        ])
      }
      await click(reopenFinal ? 'Undo Last play' : 'Undo End game')
      await act(async () => {
        await mounted.flush()
      })
      const reopened = await source.open(
        gameFixture,
        scoringRoster(1),
        scoringRoster(10)
      )
      expect(reopened.actions).deep.equals([award])
      expect(reopened.state.liveData.plays.allPlays).has.length(0)
      expect(
        reopened.state.liveData.plays.currentPlay?.result.eventType
      ).equals('hit_by_pitch')
    })

  it('undoes a saved ball in play back to the pitch before it, not to a ball without a result', async function () {
    const source = new DevelopmentScoringSource()
    const first = await source.open(
      gameFixture,
      scoringRoster(1),
      scoringRoster(10)
    )
    for (const action of [
      { type: 'pitch', call: 'B' },
      { type: 'ballInPlay', contact: 'swing' },
      {
        type: 'ballInPlay',
        contact: 'swing',
        launchAngle: 15,
        location: { x: 5, z: -80 },
        fielder: 17
      },
      { type: 'result', eventType: 'single' },
      { type: 'gameFlow', kind: 'closePlay' }
    ] as const)
      expect(first.apply(action).problems).deep.equals([])
    await first.flush()
    await mount(clientForSwitchHitter('right'), source)
    await click('Undo Last play')
    await click('Undo Last play')
    expect(document.body.textContent).includes('1 balls')
    await click('Ball')
    expect(document.body.textContent).includes('2 balls')
  })

  it('takes a saved hit by pitch back in one Undo tap', async function () {
    const source = new DevelopmentScoringSource()
    const client = clientForSwitchHitter('right')
    const screenPitches = (): string =>
      /Pitches \d+/.exec(document.body.textContent ?? '')?.[0] ?? ''
    // The saved game ends with a hit by pitch and the next batter's empty
    // appearance.
    const first = await source.open(
      gameFixture,
      scoringRoster(1),
      scoringRoster(10)
    )
    first.apply({ type: 'pitch', call: 'B' })
    expect(
      first.apply({ type: 'result', eventType: 'hit_by_pitch' }).problems
    ).deep.equals([])
    expect(
      first.apply({ type: 'gameFlow', kind: 'closePlay' }).problems
    ).deep.equals([])
    await first.flush()
    await mount(client, source)
    expect(screenPitches()).equals('Pitches 2')
    const up = document.body.textContent
    await click('Undo Last play')
    // One tap: the hit by pitch is taken back, and its pitch with it.
    expect(document.body.textContent).not.equals(up)
    expect(screenPitches()).equals('Pitches 1')
    expect(document.body.textContent).includes('1 balls')
  })

  it('logs the close of a saved hit by pitch the screen closes as it opens', async function () {
    const source = new DevelopmentScoringSource()
    const first = await source.open(
      gameFixture,
      scoringRoster(1),
      scoringRoster(10)
    )
    first.apply({ type: 'result', eventType: 'hit_by_pitch' })
    await first.flush()
    await mount(clientForSwitchHitter('right'), source)
    await click('Ball')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 5))
    })
    const saved = await source.open(
      gameFixture,
      scoringRoster(1),
      scoringRoster(10)
    )
    expect(saved.actions.map(action => action.type)).deep.equals([
      'result',
      'gameFlow',
      'pitch'
    ])
    expect(saved.state.liveData.plays.allPlays.length).equals(1)
  })

  it('keeps the server clock while it is open, stamps each action on it, and stops when it closes (U43)', async function () {
    const client = clientForSwitchHitter('right')
    const store = memoryStore()
    const timers = new Set<unknown>()
    // The server's clock is 90 s ahead of this device's.
    const clock = new ServerClock(
      async () => Date.now() + 90_000,
      memoryStorage(),
      {
        whenBack: () => {
          const timer = {}
          timers.add(timer)
          return () => timers.delete(timer)
        }
      }
    )
    const source: ScoringSource = {
      persistent: true,
      keepTime: () => clock.keepTime(),
      open: async (game, away, home) =>
        await GameSession.open(
          store,
          game.id,
          {
            gamePk: game.id,
            teams: teamsOf(game),
            setup: startingSetup(game, away, home),
            rules: BASEBALL_GAME_RULES
          },
          { now: () => clock.now() }
        )
    }
    await mount(client, source)
    expect(timers.size).equals(1)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(clock.offset).within(89_000, 91_000)
    await click('Ball')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    const [time] = actionTimesOf(store.games.get('g1')?.currentPlay) ?? []
    expect(Date.parse(time) - Date.now()).within(88_000, 91_000)
    await unmount()
    expect(timers.size).equals(0)
  })

  it('plays the game to the fence the server gives it, 200 feet when it gives none', async function () {
    const fieldOf = (session: {
      state: { gameData: { venue?: { fieldInfo: object } } }
    }): object | undefined => session.state.gameData.venue?.fieldInfo
    const sized = asGameDetail({ ...gameFixture, fenceDistanceFt: 250 })
    const older = asGameDetail({ ...gameFixture, fenceDistanceFt: undefined })
    expect(older.fenceDistanceFt).equals(200)

    const development = new DevelopmentScoringSource()
    expect(fieldOf(await development.open(sized, [], []))).deep.equals({
      leftLine: 250,
      center: 250,
      rightLine: 250
    })
    expect(scoringSession(sized).gameData.venue?.fieldInfo.center).equals(250)

    const client = testCachingClient()
    client.gameEvents = async () => ({ plays: [], currentPlay: null })
    const server = new ServerScoringSource(client)
    expect(
      fieldOf(await server.open({ ...sized, id: 'g2' }, [], [])),
      'server'
    ).deep.equals({ leftLine: 250, center: 250, rightLine: 250 })
    expect(fieldOf(await server.open(older, [], []))).deep.equals({
      leftLine: 200,
      center: 200,
      rightLine: 200
    })
  })
})

describe('swapping from the scoring menu', function () {
  const MENU = 'Open scoring menu'
  const SWAP = 'Swap Home and Away'
  async function settle(): Promise<void> {
    for (let i = 0; i < 4; i++)
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 5))
      })
  }
  const menuLabels = (): string[] =>
    [...document.querySelectorAll('[aria-label]')]
      .map(node => node.getAttribute('aria-label') ?? '')
      .filter(label =>
        [
          'Exit Current Game',
          'Settings',
          'Overrides',
          'End Half Inning',
          'Set Team Rosters',
          SWAP,
          'End Game'
        ].includes(label)
      )
  const disabled = (label: string): boolean =>
    document
      .querySelector(`[aria-label="${label}"]`)
      ?.getAttribute('aria-disabled') === 'true'

  /**
   * A saved game with its lineups, on a server the test swaps when asked,
   * through `client` (a phone's `CachingClient` when `phone` is given).
   */
  async function swappable(
    options: {
      persistent?: boolean
      phone?: { chains: Record<string, number>; games: Record<string, unknown> }
      pendingAfterFlush?: boolean
      /** The session's own notice, as a rebase that dropped a change leaves. */
      dropped?: string
      /**
       * What `GET /events` answers, from what the store holds and the
       * server's play generation, one on after each reset.
       */
      events?: (stored: StoredGame, generation: number) => StoredGame
      /** The game was ended once its lineups were saved. */
      final?: boolean
      /** An override was saved before the first pitch, and nothing more. */
      override?: boolean
      /** What the read the screen opens on says a swap does. */
      openedSwap?: StoredGame['swap']
      /** The game's first plate appearance was imported from outside. */
      imported?: boolean
      /** Saves wait for `release` before the store answers them. */
      holdSaves?: boolean
    } = {}
  ): Promise<{
    opens: () => number
    /** Reads of the plays a session took, its first on opening among them. */
    loads: () => number
    swaps: () => number
    drains: () => number
    /** Reads of the plays from the client, which a swap never takes. */
    reads: () => number
    /** The effects a phone queued its swaps with. */
    queued: () => string[]
    /** What reached the store and the server, in order. */
    order: () => string[]
    release: () => void
    session: () => GameSession
    /** The client the screen was given, for a test to answer its own way. */
    client: () => CachingClient
  }> {
    const store = memoryStore()
    let game = gameFixture
    const context = (
      detail: typeof gameFixture
    ): Parameters<typeof GameSession.open>[2] => ({
      gamePk: 'g1',
      teams: teamsOf(detail),
      setup: startingSetup(
        detail,
        scoringRoster(detail.awayTeamId === 'away' ? 1 : 10),
        scoringRoster(detail.homeTeamId === 'home' ? 10 : 1)
      ),
      rules: BASEBALL_GAME_RULES
    })
    const seed = await GameSession.open(store, 'g1', context(game))
    seed.apply({
      type: 'lineup',
      kind: 'roster',
      setup: setupOf(seed.state),
      confirmed: ['away', 'home']
    })
    await seed.flush()
    // The lineups at the first pitch, which a reset goes back to.
    const pregame = store.games.get('g1')!
    if (options.override === true) {
      expect(
        seed.apply({ type: 'gameFlow', kind: 'override', balls: 1 }).problems
      ).deep.equals([])
      await seed.flush()
    }
    if (options.final === true) {
      // A strikeout, then the end of the game between at-bats.
      for (const action of [
        { type: 'pitch', call: 'C' },
        { type: 'pitch', call: 'C' },
        { type: 'pitch', call: 'C' },
        { type: 'gameFlow', kind: 'endGame' }
      ] as const)
        expect(seed.apply(action).problems).deep.equals([])
      await seed.flush()
    }
    if (options.imported === true) {
      // A strikeout, then the next batter's first pitch: the strikeout is
      // stored, the next at-bat the one in progress.
      for (const call of ['C', 'C', 'C', 'B'] as const)
        expect(seed.apply({ type: 'pitch', call }).problems).deep.equals([])
      await seed.flush()
      // Scored somewhere else: the play holds no TeamStation record.
      const stored = store.games.get('g1')!
      store.games.set('g1', {
        ...stored,
        plays: stored.plays.map(play => {
          if (play.about.atBatIndex !== 0) return play
          const { teamStation: _record, ...document } = play as typeof play & {
            teamStation?: unknown
          }
          return document
        })
      })
    }
    let generation = 0
    let opens = 0
    let loads = 0
    let swaps = 0
    let drains = 0
    let reads = 0
    const queued: string[] = []
    const order: string[] = []
    let opened: GameSession | undefined
    let releaseHeld: () => void = () => undefined
    const held = new Promise<void>(resolve => {
      releaseHeld = resolve
    })
    const source: ScoringSource = {
      persistent: options.persistent ?? true,
      // As `ServerScoringSource` opens a game a swap of its own left: on
      // the documents the queue wrote swapped, read from nothing.
      open: async (detail, _away, _home, heldSwap) => {
        opens++
        let first = true
        const read = {
          load: async (id: string) => {
            loads++
            const opening = first ? heldSwap?.events : undefined
            first = false
            if (opening != null) return opening
            const stored = await store.load(id)
            const shown = options.events?.(stored, generation) ?? stored
            return options.openedSwap == null
              ? shown
              : { ...shown, swap: options.openedSwap }
          },
          save: async (
            id: string,
            change: Parameters<typeof store.save>[1]
          ) => {
            if (options.holdSaves === true) await held
            order.push('save')
            return await store.save(id, change)
          }
        }
        const session = await GameSession.open(read, 'g1', context(detail))
        if (options.pendingAfterFlush === true) {
          session.flush = async () => undefined
          Object.defineProperty(session, 'pending', { get: () => 1 })
        }
        const dropped = options.dropped
        if (dropped != null && opens === 1)
          Object.defineProperty(session, 'problem', { get: () => dropped })
        opened = session
        return session
      }
    }
    // The queued client the web and the phone both score on; its queue is
    // this test's, answered from the store.
    const phone = options.phone ?? { chains: {}, games: {} }
    const client: TeamStationClient = Object.assign(
      new CachingClient({
        baseUrl: '/api/v1',
        openCache: async () => {
          throw new Error('No cache in this test')
        },
        outbox: { setTimer: () => 0, clearTimer: () => undefined }
      }),
      {
        drainOutbox: async () => {
          drains++
        },
        outboxSummary: async () => ({
          count: Object.values(phone.chains).reduce((sum, n) => sum + n, 0),
          chains: phone.chains,
          games: phone.games,
          teams: {}
        }),
        // The phone's queue: answered from its own copy, the server's
        // swap made on it as the queue's local answer is.
        queueSwap: async (_gameId: string, effect: 'swap' | 'reset') => {
          queued.push(effect)
          order.push('swap')
          const answer = await swapStored()
          // With the swapped copy it wrote, which the screen opens on.
          return {
            answer,
            swapped: { game, events: await store.load('g1') }
          }
        }
      }
    )
    client.game = async () => game
    client.roster = async teamId => scoringRoster(teamId === 'away' ? 1 : 10)
    client.gameEvents = async () => {
      reads++
      const stored = await store.load('g1')
      return options.events?.(stored, generation) ?? stored
    }
    // Never asked: the swap goes on the queue.
    client.swapGameSides = async () => {
      swaps++
      return await swapStored()
    }
    async function swapStored(): ReturnType<
      TeamStationClient['swapGameSides']
    > {
      const lost = playsLost(await store.load('g1'))
      if (lost.atBats > 0) {
        store.games.set('g1', pregame)
        generation++
      }
      game = {
        ...gameFixture,
        homeTeamId: gameFixture.awayTeamId,
        awayTeamId: gameFixture.homeTeamId,
        homeTeamName: gameFixture.awayTeamName,
        awayTeamName: gameFixture.homeTeamName,
        generation
      }
      const stored = store.games.get('g1')!
      store.games.set('g1', {
        ...stored,
        currentPlay: {
          ...stored.currentPlay!,
          teamStation: (stored.currentPlay as { teamStation?: unknown })
            .teamStation
        }
      })
      return {
        homeTeamId: game.homeTeamId,
        awayTeamId: game.awayTeamId,
        generation,
        reset: lost
      }
    }
    await mount(client, source)
    await settle()
    if (document.querySelector('[aria-label="OK"]') != null) await click('OK')
    return {
      opens: () => opens,
      loads: () => loads,
      swaps: () => swaps,
      drains: () => drains,
      reads: () => reads,
      queued: () => queued,
      order: () => order,
      release: () => {
        releaseHeld()
      },
      session: () => opened!,
      client: () => client as CachingClient
    }
  }
  /** The menu row's text, its subtext included. */
  const rowText = (label: string): string =>
    document.querySelector(`[aria-label="${label}"]`)?.textContent ?? ''

  it('sits right above End Game, swaps before the first pitch, and opens the game again', async function () {
    const screen = await swappable()
    await click(MENU)
    expect(menuLabels().slice(-2)).deep.equals([SWAP, 'End Game'])
    expect(disabled(SWAP)).equals(false)
    await click(SWAP)
    await settle()
    expect(document.body.textContent).includes(
      'Hawks will bat first, and Owls will be at home.'
    )
    await click('Confirm Swap')
    await settle()
    expect(screen.queued().length).equals(1)
    expect(screen.opens()).equals(2)
    const state = screen.session().state
    expect(state.gameData.teams.home.id).equals('away')
    expect(state.liveData.linescore.offense.batter?.id).equals(10)
    expect(document.body.textContent).includes('Home and away were swapped.')
  })

  it('has no subtext before the first pitch, and says it resets all game plays after one (A1)', async function () {
    await swappable()
    await click(MENU)
    expect(rowText(SWAP)).equals(SWAP)
    await unmount()
    await swappable()
    await click('Ball')
    await settle()
    await click(MENU)
    expect(menuLabels().slice(-2)).deep.equals([SWAP, 'End Game'])
    expect(rowText(SWAP)).equals(`${SWAP}\nresets all game plays`)
  })

  it('is offered after a pitch and on a final game, and off while nothing is kept on the server (A2)', async function () {
    const pitched = await swappable()
    await click('Ball')
    await settle()
    await click(MENU)
    expect(disabled(SWAP)).equals(false)
    await unmount()
    const final = await swappable({ final: true })
    await click(MENU)
    expect(final.session().state.final).equals(true)
    expect(disabled(SWAP)).equals(false)
    await unmount()
    await swappable({ persistent: false })
    await click(MENU)
    expect(disabled(SWAP)).equals(true)
    expect(pitched.swaps()).equals(0)
  })

  it('names the at-bats and innings lost, resets and swaps on Reset and Swap at once, and says so (A4)', async function () {
    const screen = await swappable({
      events: (stored, generation) => ({
        ...stored,
        playsDigest: 'server',
        generation
      })
    })
    await click('Ball')
    await settle()
    await click(MENU)
    await click(SWAP)
    await settle()
    expect(document.body.textContent).includes(
      'Resets all game plays: 1 at-bat in 1 inning will be lost. Hawks will bat first, and Owls will be at home.'
    )
    expect(document.body.textContent).includes(
      'Lineups go back to how they were at the first pitch.'
    )
    expect(document.querySelector('[aria-label="Confirm Swap"]')).equals(null)
    expect(disabled('Reset and Swap')).equals(false)
    await click('Reset and Swap')
    // The sheet is gone at once; the swap goes behind it.
    expect(document.querySelector('[aria-label="Reset and Swap"]')).equals(null)
    await settle()
    expect(screen.queued().length).equals(1)
    // Confirmed with the session's last plays digest and generation, read
    // as it opened: the plays themselves are never read again.
    expect(screen.reads()).equals(0)
    expect(screen.order()).deep.equals(['save', 'swap'])
    expect(screen.opens()).equals(2)
    const state = screen.session().state
    expect(state.gameData.teams.home.id).equals('away')
    expect(state.liveData.linescore.offense.batter?.id).equals(10)
    expect(state.liveData.plays.allPlays).deep.equals([])
    expect(document.body.textContent).includes(
      'Home and away were swapped and the game was reset.'
    )
  })

  it('resets on the first confirmation after an undo reopened an at-bat', async function () {
    const screen = await swappable()
    for (const label of ['Called Strike', 'Called Strike', 'Called Strike'])
      await click(label)
    await click('Ball')
    await settle()
    // Undone back into the strikeout: its row stays stored beside it.
    for (let i = 0; i < 2; i++) {
      const undo = document.querySelector('[aria-label^="Undo "]')
      expect(undo, 'the undo button').not.equals(null)
      await click(undo!.getAttribute('aria-label')!)
      await settle()
    }
    expect(screen.session().state.liveData.plays.allPlays).deep.equals([])
    await click(MENU)
    await click(SWAP)
    await settle()
    expect(document.body.textContent).includes(
      'Resets all game plays: 1 at-bat in 1 inning will be lost.'
    )
    await click('Reset and Swap')
    await settle()
    expect(screen.queued().length).equals(1)
    expect(document.body.textContent).not.includes(
      'The game changed since this opened.'
    )
  })

  it('warns of the reset when nothing but an override was saved, no at-bat lost', async function () {
    const screen = await swappable({ override: true })
    await click(MENU)
    expect(rowText(SWAP)).equals(`${SWAP}\nresets all game plays`)
    await click(SWAP)
    await settle()
    expect(document.body.textContent).includes(
      'Resets all game plays. Hawks will bat first, and Owls will be at home.'
    )
    await click('Reset and Swap')
    await settle()
    expect(screen.queued().length).equals(1)
  })

  it('on a phone, queues the swap behind the game’s last change, never drains, reads the plays or sends it, and opens on the swapped sides', async function () {
    const screen = await swappable({ phone: { chains: {}, games: {} } })
    await click('Ball')
    await click(MENU)
    await click(SWAP)
    await click('Reset and Swap')
    expect(document.querySelector('[aria-label="Reset and Swap"]')).equals(null)
    await settle()
    expect(screen.queued()).deep.equals(['reset'])
    // The pitch went on the queue first, then the swap.
    expect(screen.order()).deep.equals(['save', 'swap'])
    expect(screen.drains()).equals(0)
    expect(screen.reads()).equals(0)
    expect(screen.swaps()).equals(0)
    expect(screen.opens()).equals(2)
    expect(screen.session().state.gameData.teams.home.id).equals('away')
    expect(document.body.textContent).includes(
      'Home and away were swapped and the game was reset.'
    )
  })

  it('refuses a game the last read calls scored elsewhere or withdrawn from the sheet, with no request', async function () {
    for (const [effect, message] of [
      [
        'scoredElsewhere',
        "This game's result was not scored play by play in TeamStation, so home and away cannot be swapped here."
      ],
      ['withdrawn', 'This canceled game cannot be changed.']
    ] as const) {
      const screen = await swappable()
      await click(MENU)
      await click(SWAP)
      // A notice the session read once the sheet was open.
      const session = screen.session()
      Object.defineProperty(session, 'serverSwap', { get: () => effect })
      await act(async () => {
        ;(session as unknown as { notify: () => void }).notify()
      })
      await click('Confirm Swap')
      await settle()
      expect(screen.swaps(), effect).equals(0)
      expect(screen.opens()).equals(1)
      expect(document.querySelector('[role="alert"]')?.textContent).equals(
        message
      )
      await click('Cancel')
      await unmount()
    }
  })

  it('offers no swap of a game not scored play by play in TeamStation or withdrawn, and says why', async function () {
    for (const [openedSwap, subtext] of [
      ['scoredElsewhere', 'not scored play by play in TeamStation'],
      ['withdrawn', 'game was withdrawn']
    ] as const) {
      const screen = await swappable({ openedSwap })
      expect(screen.session().serverSwap).equals(openedSwap)
      await click(MENU)
      expect(disabled(SWAP), openedSwap).equals(true)
      expect(rowText(SWAP)).equals(`${SWAP}\n${subtext}`)
      await unmount()
    }
  })

  it('keeps refusing a game with imported plays, though this screen scores on top of them', async function () {
    const screen = await swappable({
      openedSwap: 'scoredElsewhere',
      imported: true
    })
    expect(screen.session().holdsImported).equals(true)
    await click('Ball')
    await settle()
    await click(MENU)
    expect(disabled(SWAP)).equals(true)
    expect(rowText(SWAP)).equals(`${SWAP}\nscored outside TeamStation`)
  })

  it('offers the reset once this screen scores a game called scored elsewhere for its status alone', async function () {
    await swappable({ openedSwap: 'scoredElsewhere' })
    await click('Ball')
    await settle()
    await click(MENU)
    expect(disabled(SWAP)).equals(false)
    expect(rowText(SWAP)).equals(`${SWAP}\nresets all game plays`)
  })

  it('swaps past the notice of a change a rebase dropped, with nothing left to save', async function () {
    const screen = await swappable({
      dropped:
        'A change could not follow another device’s lineup change: the player left the lineup.'
    })
    expect(screen.session().pending).equals(0)
    await click(MENU)
    await click(SWAP)
    await click('Confirm Swap')
    await settle()
    expect(screen.queued().length).equals(1)
    expect(screen.opens()).equals(2)
    expect(document.body.textContent).includes('Home and away were swapped.')
  })

  it('on a phone, swaps with the game’s writes still queued, and never asks the queue', async function () {
    const queued = await swappable({
      phone: {
        chains: { 'game:g1': 2 },
        games: { g1: { state: 'parked', message: 'stale' } }
      }
    })
    await click(MENU)
    await click(SWAP)
    await click('Confirm Swap')
    await settle()
    expect(queued.drains()).equals(0)
    expect(queued.queued()).deep.equals(['swap'])
    expect(queued.swaps()).equals(0)
    expect(queued.opens()).equals(2)
  })

  it('on a phone, takes no input from the tap while the session’s last save is still being written, then queues the swap behind it and draws the swapped game as the sheet goes', async function () {
    const queued = await swappable({
      holdSaves: true,
      phone: { chains: {}, games: {} }
    })
    await click('Ball')
    await click(MENU)
    await click(SWAP)
    await click('Reset and Swap')
    // The last change goes first: until it is written the old scorer takes
    // nothing, the sheet's buttons included, and nothing is queued yet.
    await settle()
    expect(
      document.querySelector('[data-testid="scoringPanelHeld"]')
    ).not.equals(null)
    expect(queued.queued()).deep.equals([])
    const actions = queued.session().actions.length
    await click('Ball')
    await click('Reset and Swap')
    await settle()
    expect(queued.session().actions.length).equals(actions)
    queued.release()
    await settle()
    expect(document.querySelector('[aria-label="Reset and Swap"]')).equals(null)
    expect(document.querySelector('[data-testid="scoringPanelHeld"]')).equals(
      null
    )
    expect(queued.order()).deep.equals(['save', 'swap'])
    expect(queued.queued()).deep.equals(['reset'])
    expect(queued.opens()).equals(2)
    expect(queued.session().state.gameData.teams.home.id).equals('away')
  })

  it(
    'on a phone, opens the sheet again to say why a swap could not be queued',
    steadily(async () => {
      const restoreMotion = preferMotion(false)
      const queued = await swappable({ phone: { chains: {}, games: {} } })
      const client = queued.client()
      let refuse: () => void = () => undefined
      client.queueSwap = async () =>
        await new Promise<never>((_resolve, reject) => {
          refuse = () => {
            reject(
              new Error(
                'This game is not on the phone yet. Try again in a moment.'
              )
            )
          }
        })
      await click(MENU)
      await click(SWAP)
      const putLayoutBack = layOutAll()
      try {
        await click('Confirm Swap')
        await settle()
        const reason = (): Element | null =>
          [...document.querySelectorAll('[role="alert"]')].find(
            node =>
              node.textContent ===
              'This game is not on the phone yet. Try again in a moment.'
          ) ?? null
        // The reason grows in under the question, and shrinks out as the swap
        // is confirmed again.
        await expectEases({
          find: reason,
          side: 'marginTop',
          gap: 12,
          show: async () => {
            await act(async () => {
              refuse()
            })
          },
          hide: async () => {
            await click('Confirm Swap')
          }
        })
        await act(async () => {
          refuse()
        })
        await settle()
        expect(reason()).not.equals(null)
      } finally {
        putLayoutBack()
        restoreMotion()
      }
      expect(document.querySelector('[aria-label="Confirm Swap"]')).not.equals(
        null
      )
      expect(queued.opens()).equals(1)
    })
  )

  it('leaves room for all seven rows in a window a phone held sideways is', async function () {
    // react-native-web measures the window by its root element.
    const root = document.documentElement
    Object.defineProperty(root, 'clientHeight', {
      value: 412,
      configurable: true
    })
    window.dispatchEvent(new window.Event('resize'))
    const room = (): number => {
      const row = document.querySelector<HTMLElement>(`[aria-label="${SWAP}"]`)
      let menu: HTMLElement | null = row
      while (menu?.style.maxHeight === '') menu = menu.parentElement
      expect(menu, 'the menu').not.equals(null)
      return Number.parseFloat(menu!.style.maxHeight)
    }
    try {
      await swappable()
      await click(MENU)
      expect(room()).at.least(7 * 44)
      await unmount()
      // After a pitch the swap's row has a second line: 9 + 18 + 18 + 9,
      // and its divider.
      await swappable()
      await click('Ball')
      await settle()
      await click(MENU)
      expect(rowText(SWAP)).includes('resets all game plays')
      expect(room()).at.least(6 * 44 + 55)
    } finally {
      delete (root as { clientHeight?: number }).clientHeight
      window.dispatchEvent(new window.Event('resize'))
    }
  })
})

describe('the scoring open, from what the phone stored', function () {
  /** A new game opened before the visitors' roster is read; `land` reads it. */
  async function openedLate(): Promise<{
    land: () => Promise<void>
    ballDisabled: () => boolean
  }> {
    const lineupFrom = (first: number): Lineup => {
      const people = scoringRoster(first).map(entry => ({
        gumboId: entry.gumboId,
        name: entry.shortName,
        jersey: entry.jersey ?? ''
      }))
      return {
        batters: people,
        defense: Object.fromEntries(
          POSITIONS.map((position, index) => [position, people[index]])
        )
      }
    }
    let told: ((change: StoredChange) => void) | undefined
    let late = true
    const client = testCachingClient()
    client.game = async () => gameFixture
    client.myRoles = async () => ({ teams: {}, guardianOf: [] })
    client.roster = async teamId => {
      if (teamId === 'away' && late)
        throw new HttpError('notStored', 'Not on this device yet')
      return scoringRoster(teamId === 'away' ? 1 : 10)
    }
    client.defaultLineup = async teamId => ({
      lineup: lineupFrom(teamId === 'away' ? 1 : 10),
      fromGameId: null,
      setAt: null
    })
    const store = memoryStore()
    client.gameEvents = async gameId => await store.load(gameId)
    client.saveGameEvents = async (gameId, change) =>
      await store.save(gameId, change)
    client.onStoredChanged = (_gameId, listener) => {
      told = listener
      return () => undefined
    }
    const ballDisabled = (): boolean => {
      const ball = document.querySelector('[role="button"][aria-label="Ball"]')
      expect(ball, 'Ball').not.equals(null)
      return ball!.getAttribute('aria-disabled') === 'true'
    }
    await mount(
      client,
      new ServerScoringSource(
        client,
        new ServerClock(async () => Date.now(), memoryStorage())
      )
    )
    await pass(20)
    return {
      ballDisabled,
      land: async () => {
        late = false
        await act(async () => {
          told!('details')
        })
      }
    }
  }

  it('takes up a new game’s lineup once the roster it opened without is read, with nothing to undo (U5)', async function () {
    const shown = (label: string): boolean =>
      document.querySelector(`[aria-label="${label}"]`) != null
    const { land, ballDisabled } = await openedLate()
    const asked = 'Insufficient batting lineup.'
    expect(document.body.textContent).includes(asked)
    expect(ballDisabled()).equals(true)
    await land()
    // Ball is lit, and takes a press, while the prompt is still fading out.
    for (let turn = 0; turn < 200 && ballDisabled(); turn++) await pass(4)
    expect(ballDisabled()).equals(false)
    expect(shown('Nothing to undo')).equals(true)
    const prompt = document.querySelector('[data-testid="scoring-prompt"]')
    expect(prompt?.getAttribute('aria-hidden')).equals('true')
    expect(prompt?.textContent).includes(asked)
    await click('Ball')
    for (
      let turn = 0;
      turn < 200 && document.body.textContent?.includes(asked) === true;
      turn++
    )
      await pass(20)
    expect(document.body.textContent).not.includes(asked)
    expect(document.body.textContent).not.includes('Assign a pitcher')
    await pass(20)
    expect(shown('Undo Ball')).equals(true)
    expect(document.body.textContent).includes('1 balls')
  })

  async function openHomeLineup(): Promise<void> {
    await click('Open scoring menu')
    await click('Set Team Rosters')
    await pass(20)
    await click('Home Team')
    await click('Lineup')
    await pass(20)
  }

  async function moveLastBatterUp(): Promise<void> {
    const last = [
      ...document.querySelectorAll<HTMLElement>('[aria-label^="Reorder "]')
    ].at(-1)!
    for (const key of ['Enter', 'ArrowUp', 'Enter'])
      await act(async () => {
        last.dispatchEvent(
          new window.KeyboardEvent('keydown', { key, bubbles: true })
        )
      })
  }

  it('keeps the late lineup when a change to the other side, begun before it came, is saved', async function () {
    const { land, ballDisabled } = await openedLate()
    await openHomeLineup()
    const batters = (): string[] =>
      [...document.querySelectorAll('[aria-label^="Reorder "]')].map(
        node => node.getAttribute('aria-label') ?? ''
      )
    const before = batters()
    expect(before.length).equals(9)
    await moveLastBatterUp()
    const edited = batters()
    expect(edited).not.deep.equals(before)
    await land()
    await pass(100)
    expect(batters(), 'the change stays staged').deep.equals(edited)
    await click('Save Rosters')
    for (let turn = 0; turn < 50 && ballDisabled(); turn++) await pass(20)
    expect(ballDisabled()).equals(false)
    await click('Ball')
    await pass(20)
    expect(document.body.textContent).includes('1 balls')
    // And the change was saved.
    await openHomeLineup()
    expect(batters()).deep.equals(edited)
  })

  it('opens on stored-first reads, reads the game again when one came back different, and a reload reads the server', async function () {
    const reads: string[] = []
    // What the phone stored, read first or alone (#358): either waits on
    // the network for nothing.
    const note = (
      name: string,
      options?: { storedFirst?: boolean; storedOrNothing?: unknown }
    ): void => {
      const stored =
        options?.storedFirst === true || options?.storedOrNothing != null
      reads.push(`${name}${stored ? ':stored' : ''}`)
    }
    let told: ((change: StoredChange) => void) | undefined
    const client = testCachingClient()
    client.game = async (_gameId, options) => {
      note('game', options)
      return gameFixture
    }
    client.myRoles = async options => {
      note('roles', options)
      return { teams: {}, guardianOf: [] }
    }
    client.roster = async (teamId, options) => {
      note('roster', options)
      return scoringRoster(teamId === 'away' ? 1 : 10)
    }
    client.defaultLineup = async (_teamId, options) => {
      note('default', options)
      return { lineup: null, fromGameId: null, setAt: null }
    }
    client.gameEvents = async (_gameId, options) => {
      note('events', options)
      return { plays: [], currentPlay: null }
    }
    client.onStoredChanged = (gameId, listener) => {
      expect(gameId).equals('g1')
      told = listener
      return () => {
        told = undefined
      }
    }
    const source = new ServerScoringSource(
      client,
      new ServerClock(async () => Date.now(), memoryStorage())
    )
    await mount(client, source)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    // Every read the open waits on asks for the phone's stored copy; only
    // the check of its sides, once it is open, reads the game as it is.
    expect(reads.filter(read => !read.endsWith(':stored'))).deep.equals([
      'game'
    ])
    expect(new Set(reads.filter(read => read.endsWith(':stored')))).deep.equals(
      new Set([
        'game:stored',
        'roles:stored',
        'roster:stored',
        'default:stored',
        'events:stored'
      ])
    )
    expect(told).to.be.a('function')
    reads.length = 0
    await act(async () => {
      told!('game')
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    // Read again as a socket notice reads it: from the server.
    expect(reads).includes('events')
    expect(reads.filter(read => read.endsWith(':stored'))).deep.equals([])
    // The game's own documents leave the roles as read.
    expect(reads).not.includes('roles')
    reads.length = 0
    // A roster or the roles that came back different are read again from
    // the server, with the game.
    await act(async () => {
      told!('details')
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(reads).includes('roles')
    expect(reads.filter(read => read === 'roster').length).at.least(2)
    expect(reads).includes('events')
    expect(reads.filter(read => read.endsWith(':stored'))).deep.equals([])
    await unmount()
    expect(told).equals(undefined)
  })
})
