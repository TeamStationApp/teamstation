import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { GameLineupsResponse } from '../../common/api'
import {
  type GameRulesForGame,
  rulesForGame
} from '../../common/gameRules/forGame'
import type { DivisionPair } from '../../common/gameRules/pairs'
import { PRESETS } from '../../common/gameRules/presets'
import { rulesSummary } from '../../common/gameRules/summary'
import type { GameRules } from '../../common/gameRules/types'
import {
  ScoringSession as GameSession,
  type SessionContext
} from '../../common/scoring/session'
import type { GameRulesAnswer } from '../../common/servedGameRules'
import { fadeDone } from '../../test/drawnFade'
import { scoringRoster } from '../../test/scoringSession'
import { testCachingClient } from '../../test/testCachingClient'
import { ThemeProvider } from '../theme/ThemeContext'
import { startingSetup, teamsOf } from './developmentSession'
import { gameFixture } from './isUnscoredGame.test'
import { homeRunRows, RuleChoicesSheet } from './RuleChoicesSheet'
import { ScoringScreen } from './ScoringScreen'
import { memoryStore } from './scoringSource'

const TEAMS = { home: 'Bees', away: 'Visitors A' }

/** A pair between divisions C (home) and A, with what it leaves to game start. */
function pending(
  homeLimit: number | null,
  awayLimit: number | null,
  pair: Partial<DivisionPair> = {},
  change: Partial<GameRules> = {}
): GameRulesForGame {
  const side = (
    id: 'ipride.C' | 'ipride.A',
    limit: number | null
  ): { presetId: typeof id; rules: GameRules } => ({
    presetId: id,
    rules: {
      ...PRESETS[id].rules,
      fielders: 9,
      fullLineup: 9,
      homeRunLimit: limit,
      ...change
    }
  })
  return rulesForGame({
    homeRules: side('ipride.C', homeLimit),
    awayRules: side('ipride.A', awayLimit),
    pair: {
      a: 'd1',
      b: 'd2',
      homeRuns: 'choose',
      runLimit: 'off',
      exhibition: false,
      ...pair
    },
    divisions: {
      home: { id: 'd1', class: 'C' },
      away: { id: 'd2', class: 'A' }
    }
  })
}

const answerOf = (rules: GameRulesForGame): GameRulesAnswer => ({
  locked: false,
  rules,
  summary: rulesSummary(rules.rules),
  divisions: rules.divisions,
  mayEdit: false,
  own: null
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
    expect(homeRunRows(pending(3, 3), TEAMS)).deep.equals([
      { value: 'own', label: 'Both teams — 3' }
    ])
    expect(homeRunRows(pending(null, null), TEAMS)).deep.equals([
      { value: 'own', label: 'Both teams — no limit' }
    ])
  })
})

describe('the rule choices sheet', function () {
  async function sheet(
    rules: GameRulesForGame,
    post: (choices: unknown) => Promise<GameRulesAnswer>
  ): Promise<{ answered: GameRulesAnswer[]; closed: () => number }> {
    const answered: GameRulesAnswer[] = []
    let closed = 0
    await mount(
      <RuleChoicesSheet
        rules={rules}
        teams={TEAMS}
        client={{
          setGameRuleChoices: async (_gameId: string, choices: unknown) =>
            await post(choices)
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

  it('heads the home-run question, marks a tap without posting, posts once every question is answered, and keeps the picks on a refusal', async function () {
    const posts: unknown[] = []
    let settleAnswer: (answer: GameRulesAnswer) => void = () => undefined
    let refuse: (error: Error) => void = () => undefined
    const rules = pending(
      5,
      3,
      { runLimit: 'choose' },
      {
        runsPerHalfInning: {
          runs: 5,
          innings: 'all',
          exemptLastAndExtra: false
        }
      }
    )
    expect(rules.pending).deep.equals(['homeRuns', 'runLimit'])
    const { answered } = await sheet(rules, async choices => {
      posts.push(choices)
      return await new Promise((resolve, reject) => {
        settleAnswer = resolve
        refuse = reject
      })
    })
    const headers = [...document.querySelectorAll('[role="heading"]')].map(
      each => each.textContent
    )
    expect(headers).includes('Home-run limit')
    expect(headers).includes('Run limit')
    expect(radios().map(each => each.getAttribute('aria-label'))).deep.equals([
      'Each team its own — Bees 5, Visitors A 3',
      "Home team's limit — 5 each",
      'Lower limit — 3 each',
      'Run limit 5',
      'No run limit'
    ])
    expect(start().getAttribute('aria-disabled')).equals('true')
    await click('Lower limit — 3 each')
    expect(checked()).deep.equals(['Lower limit — 3 each'])
    expect(posts).deep.equals([])
    expect(start().getAttribute('aria-disabled')).equals('true')
    await click('Run limit 5')
    expect(start().getAttribute('aria-disabled')).not.equals('true')
    await click('Start with these rules')
    expect(posts).deep.equals([{ homeRuns: 'lower', runLimit: true }])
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
    expect(checked()).deep.equals(['Lower limit — 3 each', 'Run limit 5'])
    expect(start().getAttribute('aria-disabled')).not.equals('true')
    await click('No run limit')
    await click('Start with these rules')
    expect(posts.at(-1)).deep.equals({ homeRuns: 'lower', runLimit: false })
    const done = answerOf(pending(3, 3))
    await act(async () => {
      settleAnswer(done)
    })
    await settle()
    expect(answered).deep.equals([done])
  })

  it('posts a single pending question with the game’s other choices, and Cancel posts nothing', async function () {
    const posts: unknown[] = []
    const rules = {
      ...pending(
        5,
        3,
        { runLimit: 'choose' },
        {
          runsPerHalfInning: {
            runs: 5,
            innings: 'all',
            exemptLastAndExtra: false
          }
        }
      ),
      pending: ['runLimit' as const],
      choices: { homeRuns: 'home' as const }
    }
    const { closed } = await sheet(rules, async choices => {
      posts.push(choices)
      return answerOf(rules)
    })
    expect(
      [...document.querySelectorAll('[role="heading"]')].map(
        each => each.textContent
      )
    ).not.includes('Home-run limit')
    await click('Run limit 5')
    await click('Start with these rules')
    expect(posts).deep.equals([{ homeRuns: 'home', runLimit: true }])
    await click('Cancel')
    expect(closed()).equals(1)
    expect(posts).has.length(1)
  })
})

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })

describe('the rule choices on the scoring screen', function () {
  it('asks before any card, and after Cancel the setup toast reads "Answer the game’s rule choices" with an Answer button that asks again; answered, the game takes the rules', async function () {
    const asked = pending(5, 3)
    const chosen = pending(5, 3)
    chosen.pending = []
    chosen.choices = { homeRuns: 'home' }
    chosen.homeRunLimit = { home: 5, away: 5 }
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
    const card = (): Element | null =>
      document.querySelector('[data-testid="rulesCard"]')
    expect(byLabel('Start with these rules')).not.equals(null)
    expect(card()).equals(null)
    // The setup toast waits for the sheet too: it never stands behind it,
    // only to go as the card takes the sheet's place.
    expect(document.body.textContent).not.includes(
      "Answer the game's rule choices"
    )
    expect(byLabel('Answer')).equals(null)
    await click('Cancel')
    await fadeDone(act)
    expect(byLabel('Start with these rules')).equals(null)
    expect(posts).deep.equals([])
    // The rules card first; the toast waits for it.
    expect(card()).not.equals(null)
    expect(byLabel('Answer')).equals(null)
    await click('Dismiss')
    await fadeDone(act)
    expect(document.body.textContent).includes("Answer the game's rule choices")
    const chips = (): Element | null =>
      document.querySelector('[data-testid="ruleChipsRow"]')
    expect(chips()).equals(null)
    await click('Answer')
    expect(byLabel('Start with these rules')).not.equals(null)
    // The sheet its Answer opened lies over the toast, which stays, and the
    // chips stay away under it: nothing behind the sheet comes or goes.
    expect(document.body.textContent).includes("Answer the game's rule choices")
    expect(chips()).equals(null)
    await click("Home team's limit — 5 each")
    await click('Start with these rules')
    await settle()
    await fadeDone(act)
    expect(posts).deep.equals([{ homeRuns: 'home' }])
    expect(byLabel('Start with these rules')).equals(null)
    // Answered, though the game has not read its new rules yet: the toast
    // does not come back to ask again in between.
    expect(document.body.textContent).not.includes(
      "Answer the game's rule choices"
    )
    release()
    await settle()
    await fadeDone(act)
    expect(document.body.textContent).not.includes(
      "Answer the game's rule choices"
    )
  })

  it('asks the questions of a held answer the session has not taken yet', async function () {
    // The session holds rules with nothing left to choose; the game's rules
    // read answers a preset changed since, which asks for the home runs, and
    // the game's read again never brings it in (as when offline).
    const asked = pending(5, 3)
    const taken = pending(5, 3)
    taken.pending = []
    taken.choices = { homeRuns: 'own' }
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
    expect(byLabel('Start with these rules')).not.equals(null)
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
    const begun = pending(5, 3)
    begun.pending = []
    begun.choices = { homeRuns: 'own' }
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
    expect(document.body.textContent).not.includes(
      "Answer the game's rule choices"
    )
  })
})
