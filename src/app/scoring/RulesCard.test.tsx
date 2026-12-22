/* eslint-disable @typescript-eslint/unbound-method -- Retain accessibility functions for restoration. */
import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo } from 'react-native'

import type { GameLineupsResponse, TeamStationClient } from '../../common/api'
import {
  type GameRulesForGame,
  rulesForGame
} from '../../common/gameRules/forGame'
import { PRESET_IDS, PRESETS } from '../../common/gameRules/presets'
import type { StoredGameRules } from '../../common/gameRules/stored'
import { rulesSummary } from '../../common/gameRules/summary'
import type { GameSocketEvent } from '../../common/gameSocket'
import {
  ScoringSession as GameSession,
  type SessionContext
} from '../../common/scoring/session'
import { COALESCE_MS } from '../../common/screenScope'
import type { GameRulesAnswer } from '../../common/servedGameRules'
import { drawnFade, fadeDone, fadingIn } from '../../test/drawnFade'
import { FakeScopeSocket, testClock } from '../../test/fakeScreenScope'
import { scoringRoster } from '../../test/scoringSession'
import { testCachingClient } from '../../test/testCachingClient'
import { useMotionPreference } from '../components/useMotionPreference'
import { ScreenScopeProvider } from '../hooks/useScreenScope'
import { ThemeProvider } from '../theme/ThemeContext'
import { startingSetup, teamsOf } from './developmentSession'
import { gameFixture } from './isUnscoredGame.test'
import type { GameChanges } from './rosterLive'
import { RulesCard, rulesCardLines } from './RulesCard'
import { ScoringScreen } from './ScoringScreen'
import { memoryStore } from './scoringSource'

const preset = (
  id: 'ipride.C' | 'ipride.A' | 'baseball',
  change: Partial<GameRulesForGame['rules']> = {}
): { presetId: typeof id; rules: GameRulesForGame['rules'] } => ({
  presetId: id,
  rules: { ...PRESETS[id].rules, ...change }
})

/** iPride C on both sides of one division: ten fielders, one courtesy foul. */
const IPRIDE_C = rulesForGame({
  homeRules: preset('ipride.C'),
  awayRules: preset('ipride.C'),
  divisions: { home: { id: 'd1', class: 'C' }, away: { id: 'd1', class: 'C' } }
})

/** A game between divisions: the home team's limit, a 5-run limit, an exhibition. */
const CROSS = rulesForGame({
  homeRules: preset('ipride.C'),
  awayRules: preset('ipride.A'),
  pair: {
    a: 'd1',
    b: 'd2',
    homeRuns: 'home',
    runLimit: { runs: 5 },
    exhibition: true
  },
  divisions: { home: { id: 'd1', class: 'C' }, away: { id: 'd2', class: 'A' } }
})

/** iPride's count on Baseball's nine, so a full lineup needs no SF. */
const NINE = (id: 'ipride.C' | 'ipride.A' = 'ipride.C'): GameRulesForGame =>
  rulesForGame({
    homeRules: preset(id, { fielders: 9, fullLineup: 9 }),
    awayRules: preset(id, { fielders: 9, fullLineup: 9 }),
    divisions: {
      home: { id: 'd1', class: 'C' },
      away: { id: 'd1', class: 'C' }
    }
  })

const answerOf = (
  rules: GameRulesForGame,
  mayEdit = true,
  own: StoredGameRules | null = null
): GameRulesAnswer => ({
  locked: false,
  rules,
  summary: rulesSummary(rules.rules),
  divisions: rules.divisions,
  mayEdit,
  own
})

const getContext = HTMLCanvasElement.prototype.getContext
const query = AccessibilityInfo.isReduceMotionEnabled
const subscribe = AccessibilityInfo.addEventListener
let root: Root | undefined
afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.replaceChildren()
  HTMLCanvasElement.prototype.getContext = getContext
  if (AccessibilityInfo.isReduceMotionEnabled !== query) {
    // The setting each view remembers goes back to the page's own.
    AccessibilityInfo.isReduceMotionEnabled = query
    AccessibilityInfo.addEventListener = subscribe
    await mount(<Heard />)
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()
  }
})

/** A view that hears the Reduce Motion setting, which every view then remembers. */
function Heard(): null {
  useMotionPreference()
  return null
}

/** Reduce Motion off, as every view hears it. */
async function moving(): Promise<void> {
  AccessibilityInfo.isReduceMotionEnabled = async () => false
  AccessibilityInfo.addEventListener = () => ({ remove: () => undefined })
  await mount(<Heard />)
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.replaceChildren()
}

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 5))
    })
}

async function mount(element: React.ReactElement): Promise<void> {
  HTMLCanvasElement.prototype.getContext = (() => null) as typeof getContext
  const node = document.createElement('div')
  document.body.appendChild(node)
  root = createRoot(node)
  await act(async () => {
    root?.render(<ThemeProvider>{element}</ThemeProvider>)
  })
  await settle()
}

const byLabel = (label: string): HTMLElement | null => {
  const nodes = document.querySelectorAll<HTMLElement>(
    `[aria-label="${label}"]`
  )
  return nodes.length === 0 ? null : nodes.item(nodes.length - 1)
}

async function click(label: string): Promise<void> {
  const node = byLabel(label)
  expect(node, label).not.equals(null)
  await act(async () => {
    node!.click()
  })
  await settle()
}

const card = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[data-testid="rulesCard"]')

const TEAMS = { home: 'Hosts C', away: 'Visitors C' }

/** Sets the window React Native Web reads (the root's client size) until the test ends. */
async function windowOf(width: number, height: number): Promise<void> {
  for (const [name, value] of [
    ['clientWidth', width],
    ['clientHeight', height]
  ] as const)
    Object.defineProperty(document.documentElement, name, {
      configurable: true,
      get: () => value
    })
  await act(async () => {
    window.dispatchEvent(new window.Event('resize'))
  })
}

afterEach(async function () {
  const root = document.documentElement as unknown as Record<string, unknown>
  if (!Object.prototype.hasOwnProperty.call(root, 'clientHeight')) return
  delete root.clientWidth
  delete root.clientHeight
  await act(async () => {
    window.dispatchEvent(new window.Event('resize'))
  })
})

describe('the rules card', function () {
  it('says the summary and "Rules: iPride · Division C · Hosts C (C) vs Visitors C (C)", and a cross-division game’s pair', function () {
    expect(rulesCardLines(IPRIDE_C, TEAMS)).deep.equals([
      rulesSummary(PRESETS['ipride.C'].rules),
      'Rules: iPride · Division C · Hosts C (C) vs Visitors C (C)'
    ])
    expect(rulesCardLines(CROSS, TEAMS).slice(1)).deep.equals([
      'Rules: iPride · Division C · Hosts C (C) vs Visitors C (A)',
      "HR limit: home team's · Run limit 5 · Exhibition"
    ])
    const own = rulesForGame({
      homeRules: preset('ipride.C'),
      awayRules: preset('ipride.A'),
      pair: {
        a: 'd1',
        b: 'd2',
        homeRuns: 'own',
        runLimit: 'off',
        exhibition: false
      },
      divisions: {
        home: { id: 'd1', class: 'C' },
        away: { id: 'd2', class: 'A' }
      }
    })
    // Each team's own limit, named side by side in the summary, and not
    // again on a third line; a chosen rule still says what it chose.
    expect(rulesCardLines(own, TEAMS)).deep.equals([
      'Count starts 1-1 · 1 courtesy foul · No stealing · HR limit 1 home, 5 away, extra HR ends the inning · 10 fielders',
      'Rules: iPride · Division C · Hosts C (C) vs Visitors C (A)'
    ])
    for (const [homeRuns, words] of [
      ['own', "HR limit: each team's own"],
      ['lower', 'HR limit: the lower'],
      ['higher', 'HR limit: the higher']
    ] as const)
      expect(
        rulesCardLines({ ...own, choices: { homeRuns } }, TEAMS)[2]
      ).equals(words)
    expect(
      rulesCardLines(
        { ...IPRIDE_C, divisions: { home: null, away: null } },
        TEAMS
      )[1]
    ).equals('Rules: iPride · Division C · Hosts C vs Visitors C')
  })

  it('draws Dismiss and All rules as text and Game rules as the filled button of one action row, in the instruction colours', async function () {
    const pressed: string[] = []
    await mount(
      <RulesCard
        rules={IPRIDE_C}
        teams={TEAMS}
        editable
        own={null}
        client={{} as unknown as TeamStationClient}
        gameId="g1"
        onDismiss={() => pressed.push('dismiss')}
        onAnswered={() => undefined}
      />
    )
    const row = document.querySelector('[data-testid="rulesCardActions"]')!
    const buttons = [...row.querySelectorAll<HTMLElement>('[role="button"]')]
    expect(buttons.map(each => each.getAttribute('aria-label'))).deep.equals([
      'Dismiss',
      'All rules',
      'Game rules'
    ])
    expect(buttons[0].style.backgroundColor).equals('')
    expect(buttons[1].style.backgroundColor).equals('')
    expect(buttons[2].style.backgroundColor).not.equals('')
    expect(getComputedStyle(card()!).borderTopWidth).equals('2px')
    await click('Dismiss')
    expect(pressed).deep.equals(['dismiss'])
  })

  for (const [what, width, height] of [
    ['a short window (a phone held sideways, a zoomed page)', 390, 400],
    ['a phone held upright', 393, 852]
  ] as const)
    it(`stays inside ${what}: its height is the window's less its top and the room below, its lines scroll, and its actions, outside the scroll, wrap and stay whole`, async function () {
      await windowOf(width, height)
      await mount(
        <RulesCard
          rules={CROSS}
          teams={TEAMS}
          editable
          own={null}
          client={{} as unknown as TeamStationClient}
          gameId="g1"
          onDismiss={() => undefined}
          onAnswered={() => undefined}
          top={100}
        />
      )
      const box = card()!
      expect(parseFloat(getComputedStyle(box).maxHeight)).equals(
        height - 100 - 12
      )
      const lines = box.querySelector<HTMLElement>(
        '[data-testid="rulesCardLines"]'
      )!
      const row = box.querySelector<HTMLElement>(
        '[data-testid="rulesCardActions"]'
      )!
      expect(lines.textContent).contains(
        rulesSummary(CROSS.rules, CROSS.homeRunLimit)
      )
      // The actions are the card's own, below the scroller, never in it.
      expect(lines.contains(row)).equals(false)
      expect(lines.querySelector('[role="button"]')).equals(null)
      expect(getComputedStyle(lines).overflowY).not.equals('visible')
      expect(getComputedStyle(lines).flexGrow).equals('0')
      expect(getComputedStyle(lines).flexShrink).equals('1')
      expect(getComputedStyle(row).flexWrap).equals('wrap')
      expect(getComputedStyle(row).justifyContent).equals('flex-end')
      expect(getComputedStyle(row).rowGap).equals('8px')
      expect(getComputedStyle(row).columnGap).equals('12px')
    })

  it('sets no height limit while the window’s height is not known', async function () {
    await windowOf(390, 0)
    await mount(
      <RulesCard
        rules={IPRIDE_C}
        teams={TEAMS}
        editable
        own={null}
        client={{} as unknown as TeamStationClient}
        gameId="g1"
        onDismiss={() => undefined}
        onAnswered={() => undefined}
      />
    )
    expect(getComputedStyle(card()!).maxHeight).to.be.oneOf(['', 'none'])
  })

  it('cross-fades each line the rules change where it stands, and stands at once as it is first drawn', async function () {
    const B = rulesForGame({
      homeRules: {
        presetId: 'ipride.B',
        rules: { ...PRESETS['ipride.B'].rules }
      },
      awayRules: {
        presetId: 'ipride.B',
        rules: { ...PRESETS['ipride.B'].rules }
      },
      divisions: {
        home: { id: 'd2', class: 'B' },
        away: { id: 'd2', class: 'B' }
      }
    })
    const view = (rules: GameRulesForGame): React.ReactElement => (
      <RulesCard
        rules={rules}
        teams={TEAMS}
        editable={false}
        own={null}
        client={{} as unknown as TeamStationClient}
        gameId="g1"
        onDismiss={() => undefined}
        onAnswered={() => undefined}
      />
    )
    await mount(view(IPRIDE_C))
    const line = (words: string): HTMLElement | undefined =>
      [...card()!.querySelectorAll<HTMLElement>('[dir]')].find(
        each => each.textContent === words
      )
    const [summary, named] = rulesCardLines(IPRIDE_C, TEAMS)
    // The card comes as a whole; its lines do not fade of their own.
    expect(fadingIn(line(summary), card())).equals(false)
    expect(fadingIn(line(named), card())).equals(false)
    await act(async () => {
      root?.render(<ThemeProvider>{view(B)}</ThemeProvider>)
    })
    await settle()
    const [nextSummary, nextNamed] = rulesCardLines(B, TEAMS)
    expect(nextSummary).not.equals(summary)
    expect(nextNamed).equals(
      'Rules: iPride · Division B · Hosts C (B) vs Visitors C (B)'
    )
    // Each changed line is drawn anew, fading in where the old fades out.
    expect(fadingIn(line(nextSummary), card())).equals(true)
    expect(fadingIn(line(nextNamed), card())).equals(true)
    // What stays, stays.
    expect(fadingIn(byLabel('Dismiss'), card())).equals(false)
  })

  it('lists every rule under the eight bold group headers in a full-screen sheet with Done, as rows with no button role', async function () {
    await mount(
      <RulesCard
        rules={IPRIDE_C}
        teams={TEAMS}
        editable={false}
        own={null}
        client={{} as unknown as TeamStationClient}
        gameId="g1"
        onDismiss={() => undefined}
        onAnswered={() => undefined}
      />
    )
    expect(byLabel('Game rules')).equals(null)
    await click('All rules')
    const headers = [...document.querySelectorAll('[role="heading"]')]
      .map(each => each.textContent)
      .filter(header => header !== 'All rules')
    expect(headers).deep.equals([
      'Game length',
      'Home runs',
      'Extra innings',
      'Count',
      'Pitching',
      'Running',
      'Lineup',
      'Stats'
    ])
    const rows = [
      ...document.querySelectorAll<HTMLElement>('[data-testid="ruleRow"]')
    ]
    expect(rows).has.length(42)
    for (const row of rows) {
      expect(row.getAttribute('role')).not.equals('button')
      expect(parseFloat(getComputedStyle(row).minHeight)).at.least(48)
      // A long value never crushes its label: both grow from no basis, so
      // each takes half the row.
      for (const side of row.children) {
        const style = getComputedStyle(side)
        expect([style.flexGrow, parseFloat(style.flexBasis)]).deep.equals([
          '1',
          0
        ])
      }
    }
    expect(
      rows.some(row => row.getAttribute('aria-label') === 'Stealing: No')
    ).equals(true)
    expect(
      rows.some(row => row.getAttribute('aria-label') === 'Fielders: 10')
    ).equals(true)
    await click('Done')
    // It slides away, then is gone.
    await fadeDone(act)
    expect(document.querySelectorAll('[data-testid="ruleRow"]')).has.length(0)
  })

  it('picks the game’s preset keeping its own overrides, disabled in flight, and keeps a refusal in the sheet’s footer', async function () {
    const posts: unknown[] = []
    let answer: (value: GameRulesAnswer) => void = () => undefined
    let refuse: (error: Error) => void = () => undefined
    const client = {
      setGameRules: async (_gameId: string, body: unknown) => {
        posts.push(body)
        return await new Promise<GameRulesAnswer>((resolve, reject) => {
          answer = resolve
          refuse = reject
        })
      }
    } as unknown as TeamStationClient
    const answered: GameRulesAnswer[] = []
    await mount(
      <RulesCard
        rules={IPRIDE_C}
        teams={TEAMS}
        editable
        own={{ preset: 'ipride.C', overrides: { ballsForWalk: 3 } }}
        client={client}
        gameId="g1"
        onDismiss={() => undefined}
        onAnswered={value => answered.push(value)}
      />
    )
    await click('Game rules')
    const radios = (): HTMLElement[] => [
      ...document.querySelectorAll<HTMLElement>('[role="radio"]')
    ]
    expect(radios()).has.length(PRESET_IDS.length)
    expect(
      radios()
        .filter(each => each.getAttribute('aria-checked') === 'true')
        .map(each => each.getAttribute('aria-label'))
    ).deep.equals(['iPride · Division C'])
    await click('iPride · Division A')
    expect(posts).deep.equals([
      { preset: 'ipride.A', overrides: { ballsForWalk: 3 } }
    ])
    expect(
      radios().every(each => each.getAttribute('aria-disabled') === 'true')
    ).equals(true)
    await click('iPride · Division B')
    expect(posts).has.length(1)
    await act(async () => {
      refuse(new Error('Only a schedule admin may change these rules'))
    })
    await settle()
    const footer = document.querySelector(
      '[data-testid="Scoring sheet footer"]'
    )
    expect(footer?.textContent).equals(
      'Only a schedule admin may change these rules'
    )
    expect(footer?.querySelector('[role="alert"]')).not.equals(null)
    expect(radios()).has.length(PRESET_IDS.length)
    expect(
      radios().some(each => each.getAttribute('aria-disabled') === 'true')
    ).equals(false)
    await click('iPride · Division A')
    const done = answerOf(
      rulesForGame({
        homeRules: preset('ipride.A'),
        awayRules: preset('ipride.A')
      })
    )
    await act(async () => {
      answer(done)
    })
    await settle()
    expect(answered).deep.equals([done])
    await fadeDone(act)
    expect(radios()).has.length(0)
    expect(card()).not.equals(null)
  })
})

/** The game socket, as the screen hears it: the test says what arrives. */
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
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })

interface Scoring {
  reads: () => number
  socket: FakeScopeSocket
  changes: FakeChanges
  clock: ReturnType<typeof testClock>
  /** The rules the server serves the game with from now on. */
  serve: (rules: GameRulesForGame) => void
  /** Another device saves a pregame roster: one more lineup action. */
  peerRoster: () => Promise<void>
}

/**
 * A scoring screen on a saved game served with `rules`, under the screen
 * scope of the game; its rules route answers `rulesAnswer` for each read.
 */
async function scoring(
  rules: GameRulesForGame,
  rulesAnswer: () => Response,
  shape: (setup: SessionContext['setup']) => void = () => undefined,
  other: (path: string) => Response = () =>
    json(404, { code: 'notFound', message: 'Not found' })
): Promise<Scoring> {
  const store = memoryStore()
  let served = rules
  const setup = startingSetup(gameFixture, scoringRoster(1), scoringRoster(10))
  shape(setup)
  const context = (): SessionContext => ({
    gamePk: 'g1',
    teams: teamsOf(gameFixture),
    setup,
    rules: served
  })
  // A read of the game, as the server's: with the rules it serves now.
  const servedStore = {
    ...store,
    load: async (gameId: string) => ({
      ...(await store.load(gameId)),
      context: context()
    })
  }
  const open = async (): Promise<GameSession> =>
    await GameSession.open(servedStore, 'g1', context())
  let reads = 0
  const client = testCachingClient({
    baseUrl: 'http://x/api/v1',
    fetch: async (url: unknown, init?: RequestInit) => {
      const path = String(url).replace('http://x/api/v1', '')
      if (path === '/games/g1/rules' && (init?.method ?? 'GET') === 'GET') {
        reads++
        return rulesAnswer()
      }
      return other(path)
    }
  })
  client.game = async () => gameFixture
  client.roster = async teamId =>
    scoringRoster(teamId === gameFixture.awayTeamId ? 1 : 10)
  client.gameLineups = async () =>
    ({ digest: 'd1' }) as unknown as GameLineupsResponse
  const socket = new FakeScopeSocket()
  const changes = new FakeChanges()
  const clock = testClock(0)
  await mount(
    <ScreenScopeProvider
      socket={socket}
      scope={{ scope: 'event', gameId: 'g1' }}
      timers={clock}
    >
      <ScoringScreen
        client={client}
        gameId="g1"
        userId="scorer"
        onExit={() => undefined}
        source={{ persistent: true, open }}
        socket={changes}
      />
    </ScreenScopeProvider>
  )
  return {
    reads: () => reads,
    socket,
    changes,
    clock,
    serve: next => {
      served = next
    },
    peerRoster: async () => {
      const peer = await open()
      const roster = peer.state.liveData.boxscore.teams.home.battingOrder
      const moved = startingSetup(
        gameFixture,
        scoringRoster(1),
        scoringRoster(10)
      )
      moved.sides.home.battingOrder = [...roster].reverse()
      peer.apply({ type: 'lineup', kind: 'roster', setup: moved })
      await peer.flush()
      await changes.emit({
        type: 'change',
        gameId: 'g1',
        kind: 'lineups',
        at: '2026-12-16T12:00:00Z',
        // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
        data: {} as never
      })
    }
  }
}

async function scope(step: () => void): Promise<void> {
  await act(async () => {
    step()
  })
  await settle()
}

const foulFace = (): string | null | undefined =>
  byLabel('Foul Ball')?.textContent

describe('the rules card on the scoring screen', function () {
  it('is not drawn for a Baseball game', async function () {
    await scoring(
      rulesForGame({
        homeRules: preset('baseball'),
        awayRules: preset('baseball')
      }),
      () => json(404, { code: 'notFound', message: 'Not found' })
    )
    expect(card()).equals(null)
  })

  it('reads the rules once on opening, again only for a rules write’s notice (coalesced), never for a save’s or a post’s, and none after the first pitch', async function () {
    let next = answerOf(NINE())
    const game = await scoring(NINE(), () => json(200, next))
    await scope(() => {
      game.socket.ack()
    })
    expect(game.reads()).equals(1)
    expect(card()?.textContent).includes('iPride · Division C')
    // A save's notice on the game channel reads no rules.
    await game.changes.emit({
      type: 'change',
      gameId: 'g1',
      kind: 'game',
      at: '2026-12-16T12:00:00Z',
      data: { status: 'scheduled', awayScore: null, homeScore: null }
    })
    // Nor does a post's own notice in the screen scope.
    await scope(() => {
      game.socket.changed('g1', true)
      game.clock.advance(COALESCE_MS)
    })
    expect(game.reads()).equals(1)
    // A rules write's notice reads once, and the screen takes the new rules.
    next = answerOf(NINE('ipride.A'))
    game.serve(NINE('ipride.A'))
    await scope(() => {
      game.socket.changed('g1')
    })
    await settle()
    expect(game.reads()).equals(2)
    expect(card()?.textContent).includes('iPride · Division A')
    // Two more within 3 s of that read: one read, once the 3 s are up.
    await scope(() => {
      game.socket.changed('g1')
      game.socket.changed('g1')
    })
    expect(game.reads(), 'within 3 s').equals(2)
    await scope(() => {
      game.clock.advance(COALESCE_MS)
    })
    expect(game.reads(), 'two notices').equals(3)
    // After the first pitch, nothing reads.
    await click('Ball')
    await scope(() => {
      game.socket.changed('g1')
      game.clock.advance(COALESCE_MS)
    })
    expect(game.reads(), 'after the pitch').equals(3)
  })

  it('makes no further read for a pregame roster save followed from another device, nor for the rules answer’s own replace', async function () {
    const game = await scoring(NINE(), () =>
      json(200, answerOf(NINE('ipride.A')))
    )
    game.serve(NINE('ipride.A'))
    await scope(() => {
      game.socket.ack()
    })
    await settle()
    // The answer's rules replaced the session's: one read.
    expect(card()?.textContent).includes('iPride · Division A')
    expect(game.reads()).equals(1)
    await game.peerRoster()
    await settle()
    expect(game.reads()).equals(1)
  })

  for (const [failure, fails] of [
    ['a 404', () => json(404, { code: 'notFound', message: 'Not found' })],
    [
      'a network failure',
      () => {
        throw new TypeError('Load failed')
      }
    ]
  ] as const)
    it(`keeps the rules the screen was given after ${failure} on the opening read, and shows no error`, async function () {
      const game = await scoring(IPRIDE_C, fails)
      await scope(() => {
        game.socket.ack()
      })
      expect(game.reads()).equals(1)
      expect(card()?.textContent).includes(
        rulesSummary(PRESETS['ipride.C'].rules)
      )
      expect(foulFace()).includes('FOUL\nBALL')
      expect(document.querySelector('[role="alert"]')).equals(null)
      expect(byLabel('Game rules')).equals(null)
    })

  it('offers Game rules before the first pitch only to whoever may edit them', async function () {
    let mayEdit = false
    const game = await scoring(NINE(), () =>
      json(200, answerOf(NINE(), mayEdit))
    )
    await scope(() => {
      game.socket.ack()
    })
    expect(card()).not.equals(null)
    expect(byLabel('Game rules')).equals(null)
    await act(async () => {
      root?.unmount()
    })
    document.body.replaceChildren()
    mayEdit = true
    const editor = await scoring(NINE(), () =>
      json(200, answerOf(NINE(), mayEdit))
    )
    await scope(() => {
      editor.socket.ack()
    })
    expect(byLabel('Game rules')).not.equals(null)
    await click('Ball')
    expect(card()).not.equals(null)
    expect(byLabel('Game rules')).equals(null)
  })

  it('holds the setup toast while it is up, and draws the lineup toast with Set Lineup once dismissed', async function () {
    await scoring(
      NINE(),
      () => json(404, { code: 'notFound', message: 'Not found' }),
      setup => {
        setup.sides.away.battingOrder.pop()
      }
    )
    expect(card()).not.equals(null)
    expect(document.body.textContent).not.includes(
      'Insufficient batting lineup.'
    )
    expect(document.body.textContent).not.includes('Assign a pitcher')
    expect(byLabel('Set Lineup')).equals(null)
    await click('Dismiss')
    await fadeDone(act)
    expect(card()).equals(null)
    expect(document.body.textContent).includes('Insufficient batting lineup.')
    expect(byLabel('Set Lineup')).not.equals(null)
  })

  for (const motion of [true, false])
    it(`fades out where it stands on Dismiss${motion ? '' : ' with Reduce Motion on'}, its lines in it, read by nobody and untouched, then leaves nothing behind`, async function () {
      if (motion) await moving()
      await scoring(NINE(), () =>
        json(404, { code: 'notFound', message: 'Not found' })
      )
      await fadeDone(act)
      const [summary] = rulesCardLines(NINE(), TEAMS)
      const lines = (): HTMLElement[] =>
        [...document.querySelectorAll<HTMLElement>('[dir]')].filter(
          each =>
            each.textContent === summary ||
            each.textContent?.startsWith('Rules: iPride') === true
        )
      expect(lines()).has.length(2)
      await click('Dismiss')
      // Still drawn as it goes, as it was: the same card, its lines in it.
      expect(card()?.textContent).includes('iPride · Division C')
      expect(lines()).has.length(2)
      for (const line of lines())
        expect(line.closest('[data-testid="rulesCard"]')).equals(card())
      const going = card()!.parentElement!
      expect(going.getAttribute('aria-hidden')).equals('true')
      expect(getComputedStyle(going.parentElement!).pointerEvents).equals(
        'none'
      )
      // Its size and place stay: only its opacity moves, in a CSS fade out
      // the platform runs from the first frame it draws.
      expect([going.style.height, going.style.position]).deep.equals(['', ''])
      expect(drawnFade(going)).deep.include({ from: 1, to: 0, duration: 120 })
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 60))
      })
      expect(card(), 'drawn until its fade ends').not.equals(null)
      await fadeDone(act)
      expect(card()).equals(null)
      // Not a word of it is left to fade on its own.
      expect(lines()).has.length(0)
    })

  it('is not mounted while a plan-sync card is up, and comes back once it is answered', async function () {
    await scoring(
      NINE(),
      () => json(404, { code: 'notFound', message: 'Not found' }),
      undefined,
      path =>
        path.includes('/innings/')
          ? json(500, { code: 'internal', message: 'Down' })
          : json(404, { code: 'notFound', message: 'Not found' })
    )
    expect(card()).not.equals(null)
    for (let half = 0; half < 2; half++) {
      await click('Open scoring menu')
      await click('End Half Inning')
      await click('Confirm End Half Inning')
    }
    expect(document.querySelector('[data-testid="planSyncNotice"]')).not.equals(
      null
    )
    await fadeDone(act)
    expect(card(), 'under the plan card').equals(null)
    // Each side's card in turn.
    await click('Accept')
    expect(card(), 'under the second plan card').equals(null)
    await click('Accept')
    expect(document.querySelector('[data-testid="planSyncNotice"]')).equals(
      null
    )
    expect(card()).not.equals(null)
  })
})
