import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { GameLineupsResponse } from '../../common/api'
import {
  BASEBALL_GAME_RULES,
  type GameRulesForGame,
  rulesForGame
} from '../../common/gameRules/forGame'
import type { HomeRunAnswer } from '../../common/gameRules/stored'
import { rulesSummary } from '../../common/gameRules/summary'
import { carriedScore } from '../../common/scoring/reopenEffect'
import {
  ScoringSession as GameSession,
  type SessionContext
} from '../../common/scoring/session'
import { COALESCE_MS } from '../../common/screenScope'
import type { GameRulesAnswer } from '../../common/servedGameRules'
import { fadeDone } from '../../test/drawnFade'
import { FakeScopeSocket, testClock } from '../../test/fakeScreenScope'
import { scoringRoster } from '../../test/scoringSession'
import { ipride } from '../../test/softballRules'
import { testCachingClient } from '../../test/testCachingClient'
import { ScreenScopeProvider } from '../hooks/useScreenScope'
import { ThemeProvider } from '../theme/ThemeContext'
import { startingSetup, teamsOf } from './developmentSession'
import { gameFixture } from './isUnscoredGame.test'
import { homeRunRows, RuleChoicesSheet } from './RuleChoicesSheet'
import { ScoringScreen } from './ScoringScreen'
import { memoryStore, ServerScoringSource } from './scoringSource'
import { ServerClock } from './serverClock'

const MESSAGE = 'Select game rule choices'
const TEAMS = { home: 'Bees', away: 'Visitors A' }

/** A game between divisions with these limits, whose league asks at game start. */
const pending = (
  homeLimit: number | null,
  awayLimit: number | null,
  answer: HomeRunAnswer | null = null
): GameRulesForGame =>
  rulesForGame({
    homeRules: ipride({ homeRunLimit: homeLimit, fielders: 9 }),
    awayRules: ipride({ homeRunLimit: awayLimit, fielders: 9 }),
    between: 'choose',
    answer
  })

const answerOf = (rules: GameRulesForGame): GameRulesAnswer => ({
  locked: false,
  rules,
  summary: rulesSummary(rules.rules)
})

// eslint-disable-next-line @typescript-eslint/unbound-method
const getContext = HTMLCanvasElement.prototype.getContext
let root: Root | undefined
afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.replaceChildren()
  HTMLCanvasElement.prototype.getContext = getContext
})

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

/** Whether the message stands: not one on its way out, which nobody reads. */
const asks = (): boolean =>
  [...document.querySelectorAll('div, span')].some(
    node =>
      node.childElementCount === 0 &&
      node.textContent === MESSAGE &&
      node.closest('[aria-hidden="true"]') == null
  )

const radios = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('[role="radio"]')
]
const checked = (): Array<string | null> =>
  radios()
    .filter(each => each.getAttribute('aria-checked') === 'true')
    .map(each => each.getAttribute('aria-label'))
const start = (): HTMLElement => byLabel('Start with these rules')!

describe('the home-run rows', function () {
  it('offers each team its own first, then the home team’s and the lower, leaving out a row whose limits an earlier one gives', function () {
    expect(homeRunRows(pending(5, 3), TEAMS)).deep.equals([
      { value: 'own', label: 'Each team its own — Bees 5, Visitors A 3' },
      { value: 'home', label: "Home team's limit — 5 each" },
      { value: 'lower', label: 'Lower limit — 3 each' }
    ])
    // The home team's 3 is the lower: that row is left out.
    expect(homeRunRows(pending(3, 5), TEAMS).map(row => row.value)).deep.equals(
      ['own', 'home', 'higher']
    )
    expect(homeRunRows(pending(3, null), TEAMS)).deep.equals([
      {
        value: 'own',
        label: 'Each team its own — Bees 3, Visitors A no limit'
      },
      { value: 'home', label: "Home team's limit — 3 each" },
      { value: 'higher', label: 'Higher limit — no limit each' }
    ])
  })
})

describe('the rule choices sheet', function () {
  async function sheet(
    rules: GameRulesForGame,
    post: (answer: HomeRunAnswer) => Promise<GameRulesAnswer>
  ): Promise<{ answered: GameRulesAnswer[]; closed: () => number }> {
    const answered: GameRulesAnswer[] = []
    let closed = 0
    await mount(
      <RuleChoicesSheet
        rules={rules}
        teams={TEAMS}
        client={{
          answerHomeRunRule: async (_gameId, answer) => await post(answer)
        }}
        gameId="g1"
        onClose={() => {
          closed++
        }}
        onAnswered={answer => answered.push(answer)}
      />
    )
    return { answered, closed: () => closed }
  }

  it('heads the question, marks a tap without posting, posts the answer once, and keeps it on a refusal', async function () {
    const posts: HomeRunAnswer[] = []
    let settleAnswer: (answer: GameRulesAnswer) => void = () => undefined
    let refuse: (error: Error) => void = () => undefined
    const rules = pending(5, 3)
    expect(rules.pending).deep.equals(['homeRuns'])
    const { answered } = await sheet(rules, async answer => {
      posts.push(answer)
      return await new Promise((resolve, reject) => {
        settleAnswer = resolve
        refuse = reject
      })
    })
    const headers = [...document.querySelectorAll('[role="heading"]')].map(
      each => each.textContent
    )
    expect(headers).includes('Home-run limit')
    expect(radios().map(each => each.getAttribute('aria-label'))).deep.equals([
      'Each team its own — Bees 5, Visitors A 3',
      "Home team's limit — 5 each",
      'Lower limit — 3 each'
    ])
    expect(start().getAttribute('aria-disabled')).equals('true')
    await click('Lower limit — 3 each')
    expect(checked()).deep.equals(['Lower limit — 3 each'])
    expect(posts).deep.equals([])
    expect(start().getAttribute('aria-disabled')).not.equals('true')
    await click('Start with these rules')
    expect(posts).deep.equals(['lower'])
    expect(start().getAttribute('aria-disabled')).equals('true')
    expect(
      radios().every(each => each.getAttribute('aria-disabled') === 'true')
    ).equals(true)
    await click('Start with these rules')
    expect(posts).has.length(1)
    await act(async () => {
      refuse(new Error('The game has begun'))
    })
    await settle()
    expect(document.querySelector('[role="alert"]')?.textContent).equals(
      'The game has begun'
    )
    expect(checked()).deep.equals(['Lower limit — 3 each'])
    expect(start().getAttribute('aria-disabled')).not.equals('true')
    await click('Each team its own — Bees 5, Visitors A 3')
    await click('Start with these rules')
    expect(posts.at(-1)).equals('own')
    const done = answerOf(pending(5, 3, 'own'))
    await act(async () => {
      settleAnswer(done)
    })
    await settle()
    expect(answered).deep.equals([done])
  })

  it('keeps its button 16 points under the last row', async function () {
    await sheet(pending(5, 3), async () => answerOf(pending(5, 3, 'own')))
    const rows = document.querySelector('[data-testid="ruleChoiceHomeRuns"]')!
    expect(getComputedStyle(rows).marginBottom).equals('16px')
    expect(
      rows.nextElementSibling!.contains(byLabel('Start with these rules'))
    ).equals(true)
  })

  it('posts nothing on Cancel', async function () {
    const posts: HomeRunAnswer[] = []
    const rules = pending(5, 3)
    const { closed } = await sheet(rules, async answer => {
      posts.push(answer)
      return answerOf(rules)
    })
    await click('Lower limit — 3 each')
    await click('Cancel')
    expect(closed()).equals(1)
    expect(posts).deep.equals([])
  })
})

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })

describe('the rule choices on the scoring screen', function () {
  it('says to select the choices, opens its sheet only from Select, and takes the answer at once, the game’s read still to come', async function () {
    const asked = pending(5, 3)
    const chosen = pending(5, 3, 'home')
    const store = memoryStore()
    let served = asked
    const setup = startingSetup(
      gameFixture,
      scoringRoster(1),
      scoringRoster(10)
    )
    const context = (): SessionContext => ({
      gamePk: 'g1',
      teams: teamsOf(gameFixture),
      setup,
      rules: served
    })
    // The game's read after the answer is held, as a slow one is, until
    // the test lets it go.
    let release: () => void = () => undefined
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    const reading = {
      ...store,
      load: async (gameId: string) => {
        if (served === chosen) await held
        return { ...(await store.load(gameId)), context: context() }
      }
    }
    const posts: unknown[] = []
    const client = testCachingClient({
      baseUrl: 'http://x/api/v1',
      fetch: async (url: unknown, init?: RequestInit) => {
        const path = String(url).replace('http://x/api/v1', '')
        if (path === '/games/g1/rules/choices') {
          posts.push(JSON.parse(init?.body as string))
          served = chosen
          return json(200, answerOf(chosen))
        }
        return json(404, { code: 'notFound', message: 'Not found' })
      }
    })
    client.game = async () => gameFixture
    client.roster = async teamId =>
      scoringRoster(teamId === gameFixture.awayTeamId ? 1 : 10)
    client.gameLineups = async () =>
      ({ digest: 'd1' }) as unknown as GameLineupsResponse
    await mount(
      <ScoringScreen
        client={client}
        gameId="g1"
        userId="scorer"
        onExit={() => undefined}
        source={{
          persistent: true,
          open: async () => await GameSession.open(reading, 'g1', context())
        }}
      />
    )
    expect(asks()).equals(true)
    expect(byLabel('Start with these rules')).equals(null)
    expect(byLabel('Called Strike')?.getAttribute('aria-disabled')).equals(
      'true'
    )
    await click('Select')
    expect(byLabel('Start with these rules')).not.equals(null)
    await click('Cancel')
    await fadeDone(act)
    expect(byLabel('Start with these rules')).equals(null)
    expect(posts).deep.equals([])
    expect(asks()).equals(true)
    await click('Select')
    await click("Home team's limit — 5 each")
    await click('Start with these rules')
    await settle()
    await fadeDone(act)
    expect(posts).deep.equals([{ homeRuns: 'home' }])
    expect(byLabel('Start with these rules')).equals(null)
    // Answered, though the read of the game has yet to end: the toast is
    // gone and the first pitch is taken.
    expect(asks()).equals(false)
    expect(byLabel('Called Strike')?.getAttribute('aria-disabled')).not.equals(
      'true'
    )
    await click('Called Strike')
    expect(byLabel('Undo Called Strike')).not.equals(null)
    release()
    await settle()
    await fadeDone(act)
    // The read takes nothing back: the pitch is there, and saved.
    expect(asks()).equals(false)
    expect(byLabel('Undo Called Strike')).not.equals(null)
    const saved = (await store.load('g1')).currentPlay as unknown as {
      playEvents: Array<{ isPitch?: boolean }>
    }
    expect(saved.playEvents.filter(event => event.isPitch === true)).has.length(
      1
    )
  })

  it('asks the questions of a held answer the session has not taken yet', async function () {
    // The session holds rules with nothing left to choose; the game's rules
    // read answers a league changed since, which asks for the home runs, and
    // the game's read again never brings it in (as when offline).
    const asked = pending(5, 3)
    const taken = pending(5, 3, 'own')
    const store = memoryStore()
    const setup = startingSetup(
      gameFixture,
      scoringRoster(1),
      scoringRoster(10)
    )
    const context = (): SessionContext => ({
      gamePk: 'g1',
      teams: teamsOf(gameFixture),
      setup,
      rules: taken
    })
    const reading = {
      ...store,
      load: async (gameId: string) => ({
        ...(await store.load(gameId)),
        context: context()
      })
    }
    const posts: unknown[] = []
    const client = testCachingClient({
      baseUrl: 'http://x/api/v1',
      fetch: async (url: unknown, init?: RequestInit) => {
        const path = String(url).replace('http://x/api/v1', '')
        if (path === '/games/g1/rules') return json(200, answerOf(asked))
        if (path === '/games/g1/rules/choices') {
          posts.push(JSON.parse(init?.body as string))
          return json(200, answerOf(taken))
        }
        return json(404, { code: 'notFound', message: 'Not found' })
      }
    })
    client.game = async () => gameFixture
    client.roster = async teamId =>
      scoringRoster(teamId === gameFixture.awayTeamId ? 1 : 10)
    client.gameLineups = async () =>
      ({ digest: 'd1' }) as unknown as GameLineupsResponse
    await mount(
      <ScoringScreen
        client={client}
        gameId="g1"
        userId="scorer"
        onExit={() => undefined}
        source={{
          persistent: true,
          open: async () => await GameSession.open(reading, 'g1', context())
        }}
      />
    )
    expect(byLabel('Start with these rules')).equals(null)
    // While it asks, no pitch is taken.
    expect(byLabel('Called Strike')?.getAttribute('aria-disabled')).equals(
      'true'
    )
    await click('Select')
    const offered = radios().map(each => each.getAttribute('aria-label'))
    expect(offered).has.length(3)
    expect(offered.slice(1)).deep.equals([
      "Home team's limit — 5 each",
      'Lower limit — 3 each'
    ])
    expect(start().getAttribute('aria-disabled')).equals('true')
    await click('Start with these rules')
    expect(posts).deep.equals([])
    await click("Home team's limit — 5 each")
    await click('Start with these rules')
    expect(posts).deep.equals([{ homeRuns: 'home' }])
  })

  it('stays closed on a game already begun', async function () {
    const asked = pending(5, 3)
    const begun = pending(5, 3, 'own')
    const store = memoryStore()
    let served = begun
    const setup = startingSetup(
      gameFixture,
      scoringRoster(1),
      scoringRoster(10)
    )
    const context = (): SessionContext => ({
      gamePk: 'g1',
      teams: teamsOf(gameFixture),
      setup,
      rules: served
    })
    const reading = {
      ...store,
      load: async (gameId: string) => ({
        ...(await store.load(gameId)),
        context: context()
      })
    }
    // A pitch thrown under the rules as they were.
    const first = await GameSession.open(reading, 'g1', context())
    first.apply({ type: 'pitch', call: 'B' })
    await first.flush()
    expect(first.actions).has.length(1)
    served = asked
    const client = testCachingClient({
      baseUrl: 'http://x/api/v1',
      fetch: async () => json(404, { code: 'notFound', message: 'Not found' })
    })
    client.game = async () => gameFixture
    client.roster = async teamId =>
      scoringRoster(teamId === gameFixture.awayTeamId ? 1 : 10)
    client.gameLineups = async () =>
      ({ digest: 'd1' }) as unknown as GameLineupsResponse
    await mount(
      <ScoringScreen
        client={client}
        gameId="g1"
        userId="scorer"
        onExit={() => undefined}
        source={{
          persistent: true,
          open: async () => await GameSession.open(reading, 'g1', context())
        }}
      />
    )
    expect(byLabel('Start with these rules')).equals(null)
    expect(byLabel('Select')).equals(null)
    expect(asks()).equals(false)
  })

  /** The scoring screen on a game not begun, whose rules the test changes. */
  async function open(
    first: GameRulesForGame,
    {
      pitcher = true,
      readOnly = false
    }: { pitcher?: boolean; readOnly?: boolean } = {}
  ): Promise<{
    posts: unknown[]
    /** Another device answers: the server tells every open screen. */
    elsewhere: (rules: GameRulesForGame) => Promise<void>
    /** From here the game's read never ends, or ends as the test says. */
    hold: () => () => Promise<void>
  }> {
    const store = memoryStore()
    let served = first
    const setup = startingSetup(
      gameFixture,
      scoringRoster(1),
      scoringRoster(10)
    )
    if (!pitcher) setup.sides.home.defense.P = null
    const context = (): SessionContext => ({
      gamePk: 'g1',
      teams: teamsOf(gameFixture),
      setup,
      rules: served
    })
    let held = Promise.resolve()
    const reading = {
      ...store,
      load: async (gameId: string) => {
        await held
        return { ...(await store.load(gameId)), context: context() }
      }
    }
    const posts: unknown[] = []
    const client = testCachingClient({
      baseUrl: 'http://x/api/v1',
      fetch: async (url: unknown, init?: RequestInit) => {
        const path = String(url).replace('http://x/api/v1', '')
        if (path === '/games/g1/rules') return json(200, answerOf(served))
        if (init?.method === 'PUT') posts.push(path)
        return json(404, { code: 'notFound', message: 'Not found' })
      }
    })
    client.game = async () => gameFixture
    client.roster = async teamId =>
      scoringRoster(teamId === gameFixture.awayTeamId ? 1 : 10)
    client.gameLineups = async () =>
      ({ digest: 'd1' }) as unknown as GameLineupsResponse
    const socket = new FakeScopeSocket()
    const clock = testClock()
    await mount(
      <ScreenScopeProvider
        socket={socket}
        timers={clock}
        scope={{ scope: 'event', gameId: 'g1' }}
      >
        <ScoringScreen
          client={client}
          gameId="g1"
          userId="scorer"
          onExit={() => undefined}
          source={{
            persistent: true,
            open: async () => {
              const session = await GameSession.open(reading, 'g1', context())
              if (readOnly)
                Object.defineProperty(session, 'readOnly', { value: true })
              return session
            }
          }}
        />
      </ScreenScopeProvider>
    )
    await act(async () => {
      socket.ack()
    })
    await settle()
    return {
      posts,
      hold: () => {
        let release: () => void = () => undefined
        held = new Promise(resolve => {
          release = resolve
        })
        return async () => {
          release()
          await settle()
          await fadeDone(act)
        }
      },
      elsewhere: async rules => {
        served = rules
        await act(async () => {
          socket.changed('g1')
          // A read within the scope's coalescing time waits it out.
          clock.advance(COALESCE_MS)
        })
        await settle()
        await fadeDone(act)
      }
    }
  }

  it('loses the message, and the open sheet with a row chosen, when another device answers, sending nothing', async function () {
    const game = await open(pending(5, 3))
    expect(asks()).equals(true)
    await click('Select')
    await click('Lower limit — 3 each')
    await game.elsewhere(pending(5, 3, 'own'))
    expect(byLabel('Start with these rules')).equals(null)
    expect(asks()).equals(false)
    expect(game.posts).deep.equals([])
  })

  it('keeps the message for as long as the pitch buttons wait, the game’s read after another device’s answer never ending', async function () {
    const game = await open(pending(5, 3))
    const dead = (): boolean =>
      byLabel('Called Strike')?.getAttribute('aria-disabled') === 'true'
    const release = game.hold()
    await game.elsewhere(pending(5, 3, 'own'))
    expect(asks()).equals(true)
    expect(dead()).equals(true)
    await release()
    expect(asks()).equals(false)
    expect(dead()).equals(false)
  })

  it('gives way to the next message, a pitcher still missing', async function () {
    const game = await open(pending(5, 3), { pitcher: false })
    expect(asks()).equals(true)
    expect(document.body.textContent).not.includes('Assign a pitcher')
    await game.elsewhere(pending(5, 3, 'own'))
    expect(document.body.textContent).includes('Assign a pitcher')
    // The two cross-fade.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 400))
    })
    expect(asks()).equals(false)
    expect(document.body.textContent).includes('Assign a pitcher')
  })

  const reopened = carriedScore({
    linescore: null,
    awayScore: 2,
    homeScore: 6
  }).map((gumbo, index) => ({ id: `play-${index}`, gameId: 'g1', gumbo }))
  for (const [game, plays, connected] of [
    ['', [], false],
    [' on the score a game was reopened with', reopened, false],
    [' on the score a game was reopened with', reopened, true]
  ] as const)
    it(`takes the answer with ${connected ? 'a' : 'no'} connection${game}: the sheet closes, the message goes, and the first pitch is taken`, async function () {
      let online = true
      let served = pending(5, 3)
      const wrote: string[] = []
      const empty = {
        plays,
        currentPlay: null,
        playsDigest: 'plays-0',
        lineupsDigest: 'D0',
        generation: 1,
        scoringMutation: null
      }
      const client = testCachingClient({
        baseUrl: 'http://x/api/v1',
        userId: 'scorer',
        fetch: async (url: unknown, init?: RequestInit) => {
          if (!online) throw new TypeError('Load failed')
          const path = String(url).replace('http://x/api/v1', '')
          if ((init?.method ?? 'GET') !== 'GET') wrote.push(path)
          if (path === '/games/g1/rules/choices') {
            served = pending(5, 3, 'lower')
            return json(200, answerOf(served))
          }
          if (path === '/games/g1')
            return json(200, {
              ...gameFixture,
              id: 'g1',
              generation: 1,
              rules: served
            })
          if (path === '/games/g1/events') return json(200, empty)
          // Keeps score for both, so the phone holds their full-name rosters
          // alone: a plain one read with no connection is not there.
          if (path === '/me/roles')
            return json(200, {
              teams: {
                [gameFixture.awayTeamId]: ['scorekeeper'],
                [gameFixture.homeTeamId]: ['scorekeeper']
              },
              guardianOf: []
            })
          for (const [teamId, firstId] of [
            [gameFixture.awayTeamId, 1],
            [gameFixture.homeTeamId, 10]
          ] as const) {
            // The plain one is read behind the answer.
            if (
              path === `/teams/${teamId}/roster?includeFullNames=true` ||
              (connected && path === `/teams/${teamId}/roster`)
            )
              return json(200, scoringRoster(firstId))
          }
          return json(404, { code: 'notFound', message: 'Not found' })
        }
      })
      client.gameLineups = async () =>
        ({ digest: 'D0' }) as unknown as GameLineupsResponse
      const kept = new Map<string, string>()
      await mount(
        <ScoringScreen
          client={client}
          gameId="g1"
          userId="scorer"
          onExit={() => undefined}
          source={
            new ServerScoringSource(
              client,
              new ServerClock(async () => Date.now(), {
                getItem: async key => kept.get(key) ?? null,
                setItem: async (key, value) => {
                  kept.set(key, value)
                },
                removeItem: async key => {
                  kept.delete(key)
                }
              })
            )
          }
        />
      )
      await settle()
      expect(asks()).equals(true)
      online = connected
      await click('Select')
      await click('Lower limit — 3 each')
      await click('Start with these rules')
      // On carried plays the message goes once the game's read is in.
      for (let i = 0; i < 50 && asks(); i++) await settle()
      await fadeDone(act)
      expect(document.querySelector('[role="alert"]')).equals(null)
      expect(byLabel('Start with these rules')).equals(null)
      expect(asks()).equals(false)
      expect((await client.game('g1')).rules).deep.equals(
        pending(5, 3, 'lower')
      )
      expect(
        byLabel('Called Strike')?.getAttribute('aria-disabled')
      ).not.equals('true')
      await click('Called Strike')
      await settle()
      // Sent under the answer, or kept on the device with it.
      expect(wrote).deep.equals(
        connected ? ['/games/g1/rules/choices', '/games/g1/events'] : []
      )
      if (!connected)
        expect((await client.scoredRules('g1'))?.answer).equals('lower')
    })

  const two = (
    between: 'own' | 'home' | 'lower' | 'higher' | 'choose' | null,
    home: number | null = 5,
    away: number | null = 3
  ): GameRulesForGame =>
    rulesForGame({
      homeRules: ipride({ homeRunLimit: home, fielders: 9 }),
      awayRules: ipride({ homeRunLimit: away, fielders: 9 }),
      between
    })
  for (const [name, rules, options] of [
    ['a Baseball game', BASEBALL_GAME_RULES, {}],
    // One division, two leagues, or a team in none: no setting applies.
    ['a game no such setting applies to', two(null), {}],
    ['a league that says each team its own', two('own'), {}],
    ['a league that says the home team’s', two('home'), {}],
    ['a league that says the lower', two('lower'), {}],
    ['a league that says the higher', two('higher'), {}],
    ['equal limits', two('choose', 4, 4), {}],
    ['no limits', two('choose', null, null), {}],
    ['a question already answered', pending(5, 3, 'lower'), {}],
    ['a reader who cannot score', pending(5, 3), { readOnly: true }]
  ] as const)
    it(`says nothing about rules with ${name}`, async function () {
      await open(rules, options)
      expect(asks()).equals(false)
      expect(byLabel('Select')).equals(null)
      expect(byLabel('Start with these rules')).equals(null)
      expect(document.body.textContent).not.match(/All rules|Rule choices/)
    })
})
