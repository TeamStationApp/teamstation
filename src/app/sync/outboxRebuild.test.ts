import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { parseStoredGame } from '../../common/api'
import {
  BASEBALL_GAME_RULES,
  type GameRulesForGame
} from '../../common/gameRules/forGame'
import {
  scoringFingerprintInput,
  type ScoringMutation
} from '../../common/scoring/scoringMutation'
import {
  type EventStore,
  ScoringSession,
  type SessionContext
} from '../../common/scoring/session'
import { setupOf } from '../../common/scoring/state'
import { foldsAlike } from '../../common/servedGameRules'
import { gameFixture } from '../../test/gameFixture'
import { nodeSqliteExecutor } from '../../test/nodeSqliteExecutor'
import { scoringRoster } from '../../test/scoringSession'
import { softballGame } from '../../test/softballRules'
import { startingSetup, teamsOf } from '../scoring/developmentSession'
import { rebuildGameEvents } from '../scoring/scoringSource'
import { openCacheStore } from './cacheStore'
import { CachingClient } from './cachingClient'
import { appliedEvents } from './optimistic'
import {
  type OutboxNotice,
  type OutboxOptions,
  preparedWithoutStore,
  queuedCallOf
} from './outbox'

/**
 * Pitches scored around a rebuild of the phone's waiting saves. The session,
 * the queue, its file and the rebuild are the app's own; the server is a
 * stand-in that answers in `postPlays`' order.
 */

/** Their home-run limits differ, so the two fold otherwise. */
const SOFTBALL = softballGame({
  homeRunLimit: 1,
  fielders: 9,
  startCount: '0-0'
})
const LOCKED = softballGame({
  homeRunLimit: 5,
  fielders: 9,
  startCount: '0-0'
})
const away = scoringRoster(1)
const home = scoringRoster(10)

/** How the waiting saves were queued, which says what rebuilds them. */
type Queued =
  /** Under other rules than the game locked since: `recoverRules`. */
  | 'refused'
  /** By a build before saves named rules: `judgeOlder`. */
  | 'older'
  /** By a build before saves had a scoring identity: `judgeOlder`. */
  | 'bare'

/** What a save leaves out, as the build that queued it did. */
type LeftOut = 'nothing' | 'rules' | 'identity'

type Call = 'B' | 'C' | 'F'
type Body = Record<string, unknown>
type Row = Record<string, unknown>

/** One post of plays, and what the server made of it. */
interface Post {
  key: string
  body: Body
  outcome:
    | 'taken'
    | 'repeat'
    | 'superseded'
    | 'rules'
    | 'generation'
    | 'identity reused'
    | 'key reused'
}

/** The server's side of a game. */
interface Server {
  rules: GameRulesForGame
  held: Body
  posts: Post[]
  /** The pitches of the game after each save it took. */
  games: string[]
  /** The pitches of the game as each swap of its sides came. */
  swaps: string[]
  /** How many of the next saves it takes are not answered. */
  lose: number
}

/** A phone with one game's scoring screen open. */
interface Phone {
  server: Server
  online: { value: boolean }
  /** What happens as the phone does this, each time it does. */
  on: {
    /** The rebuild has read the server's plays. */
    rebuild?: () => Promise<void>
    /** A save is on its way, and not yet with the server. */
    post?: (body: Body) => Promise<void>
    /** The server took a save, and its answer does not come. */
    lost?: () => void
  }
  notices: OutboxNotice[]
  rows: () => Row[]
  setBody: (row: Row, body: string) => void
  sql: (text: string) => void
  /** How often a rebuild read the server's plays. */
  rebuilds: () => number
  client: () => CachingClient
  /** Puts the phone's copy of the plays on this identity, or on none. */
  copyOn: (identity: ScoringMutation | null) => void
  /** Leaves every waiting save as the build that queued it left it. */
  asQueued: () => void
  /** Scores on the open screen, its save as a build that left out `left`. */
  score: (call: Call, left?: LeftOut) => Promise<void>
  /** Takes back the last play of the open screen. */
  undo: () => Promise<void>
  /** Turns the home batting order round, saved with no identity. */
  reorder: () => Promise<void>
  reopenScreen: () => Promise<void>
  /** The app closed, and opened on the same file. */
  reopenApp: () => Promise<void>
  /** Scores one save of another scorer's, straight to the server. */
  rival: (call: Call) => Promise<void>
  /** Lets the queue try, `passes` times. */
  drain: (passes?: number) => Promise<void>
  /** The pitches the server has. */
  calls: () => Promise<string>
  homeOrder: () => Promise<number[]>
}

const sameIdentity = (left: unknown, right: unknown): boolean => {
  const [a, b] = [left, right].map(
    each => each as ScoringMutation | null | undefined
  )
  return a?.at === b?.at && a?.id === b?.id && a?.revision === b?.revision
}

const copied = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

const without = (body: string, left: LeftOut): string => {
  const kept = JSON.parse(body) as Body
  if (left !== 'nothing') delete kept.rules
  if (left === 'identity') {
    delete kept.scoringBase
    delete kept.scoringMutation
    delete kept.scoringHistory
  }
  return JSON.stringify(kept)
}

describe('a pitch scored around a rebuild of the waiting saves', () => {
  let dir: string
  let files = 0
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'teamstation-rebuild-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  /** A phone, offline, with no play yet, and the server it will reach. */
  async function phoneFor(
    queued: Queued,
    rules: GameRulesForGame = SOFTBALL
  ): Promise<Phone> {
    const game = { ...gameFixture, generation: 1, rules }
    const server: Server = {
      rules: queued === 'refused' ? LOCKED : rules,
      held: {
        plays: [],
        currentPlay: null,
        playsDigest: 'plays-0',
        lineupsDigest: 'D0',
        generation: 1,
        scoringMutation: null
      },
      posts: [],
      games: [],
      swaps: [],
      lose: 0
    }
    const online = { value: false }
    const on: Phone['on'] = {}
    let rebuilds = 0
    let print = ''
    const answers = new Map<string, { text: string; answer: Body }>()

    const pitchesOf = async (): Promise<ScoringSession> =>
      await ScoringSession.open(
        {
          load: async () => parseStoredGame(copied(server.held)),
          save: async () => {
            throw new Error('Reads only')
          }
        },
        game.id,
        context(server.rules)
      )
    const context = (under: GameRulesForGame): SessionContext => ({
      gamePk: game.id,
      teams: teamsOf(game),
      setup: startingSetup(game, away, home),
      rules: under
    })

    const judge = async (
      body: Body,
      key: string,
      text: string
    ): Promise<[Body, number, Post['outcome']]> => {
      const claimed = answers.get(key)
      if (claimed != null)
        return claimed.text === text
          ? [claimed.answer, 200, 'repeat']
          : [
              { code: 'idempotencyKeyReused', message: 'Reused' },
              409,
              'key reused'
            ]
      const { held } = server
      if (body.generation != null && body.generation !== held.generation)
        return [
          {
            code: 'conflict',
            message: 'The game was cleared',
            details: { stale: true, generation: held.generation }
          },
          409,
          'generation'
        ]
      if (
        held.scoringMutation != null &&
        sameIdentity(body.scoringMutation, held.scoringMutation)
      )
        return scoringFingerprintInput(body) === print
          ? [held, 200, 'repeat']
          : [
              {
                code: 'conflict',
                message:
                  'Scoring mutation identity was reused for different content'
              },
              409,
              'identity reused'
            ]
      if (!sameIdentity(body.scoringBase, held.scoringMutation))
        return [{ ...held, superseded: true }, 200, 'superseded']
      const folded = (body.rules ?? BASEBALL_GAME_RULES) as GameRulesForGame
      if (!foldsAlike(folded, server.rules))
        return [
          {
            code: 'conflict',
            message: 'Rules changed',
            details: {
              stale: true,
              reason: 'rulesChanged',
              rules: server.rules
            }
          },
          409,
          'rules'
        ]
      print = scoringFingerprintInput(body)
      let id = 0
      server.held = {
        ...held,
        ...appliedEvents(held, body, {
          gameId: game.id,
          plays: `plays-${server.games.length + 1}`,
          lineups: null,
          newPlayId: () => `evt_${id++}`
        }),
        lineupsDigest: 'D0'
      }
      server.games.push(callsOf(await pitchesOf()))
      answers.set(key, { text, answer: server.held })
      return [server.held, 200, 'taken']
    }

    const answer = (body: unknown, status = 200): Response =>
      new Response(JSON.stringify(body), { status })
    const fetch = (async (url: unknown, init: RequestInit) => {
      const route = String(url).replace('http://x/api/v1', '').split('?')[0]
      if (init.method === 'GET') {
        if (route === `/games/${game.id}`)
          return answer({ ...game, rules: server.rules })
        if (route === `/games/${game.id}/events`) return answer(server.held)
        return answer({ code: 'notFound', message: 'Not found' }, 404)
      }
      if (!online.value) throw new TypeError('Load failed')
      if (route.endsWith('/swap-sides')) {
        server.swaps.push(callsOf(await pitchesOf()))
        return answer({ code: 'unavailable', message: 'Busy' }, 503)
      }
      const text = init.body as string
      const body = JSON.parse(text) as Body
      const key = String(new Headers(init.headers).get('idempotency-key'))
      await on.post?.(body)
      if (!online.value) throw new TypeError('Load failed')
      const [said, status, outcome] = await judge(body, key, text)
      server.posts.push({ key, body, outcome })
      if (outcome === 'taken' && server.lose > 0) {
        server.lose--
        on.lost?.()
        throw new TypeError('Load failed')
      }
      return answer(said, status)
    }) as unknown as typeof globalThis.fetch

    const clock = { now: 1_000_000 }
    const notices: OutboxNotice[] = []
    const path = join(dir, `phone-${++files}.db`)
    let file = nodeSqliteExecutor(path)
    /** The app's own rebuild, its read of the server's plays held open. */
    const rebuild: Pick<OutboxOptions, 'rebuildEvents'> = {
      rebuildEvents: async (gameId, log, _signal, under, _home, scoredOn) =>
        await rebuildGameEvents(
          gameId,
          log,
          {
            game: async () => game,
            roster: async id => (id === game.awayTeamId ? away : home),
            defaults: async () => ({}),
            server: async () => {
              rebuilds++
              const read = copied(server.held)
              await on.rebuild?.()
              return parseStoredGame(read)
            }
          },
          under,
          scoredOn
        )
    }
    const openClient = async (): Promise<CachingClient> => {
      const made = new CachingClient({
        baseUrl: 'http://x/api/v1',
        token: 'token-1',
        fetch,
        openCache: async () => await openCacheStore(file),
        outbox: {
          now: () => clock.now,
          random: () => 0.5,
          setTimer: () => 1,
          clearTimer: () => undefined,
          ...rebuild
        }
      })
      made.openFor('usr_1')
      made.subscribeOutboxNotices(notice => notices.push(notice))
      await made.game(game.id)
      await made.gameEvents(game.id)
      return made
    }
    let client = await openClient()
    let time = Date.parse('2026-11-09T18:00:00Z')
    const openOn = async (
      store: EventStore,
      under: GameRulesForGame
    ): Promise<ScoringSession> =>
      await ScoringSession.open(store, game.id, context(under), {
        now: () => new Date((time += 1000)),
        setTimer: () => null,
        clearTimer: () => undefined
      })
    const openScreen = async (): Promise<ScoringSession> =>
      await openOn(
        {
          load: async id => await client.gameEvents(id),
          save: async (id, change) => await client.saveGameEvents(id, change)
        },
        rules
      )
    let screen = await openScreen()

    const rows = (): Row[] =>
      file.db.prepare('SELECT * FROM outbox ORDER BY seq').all()
    const setBody = (row: Row, body: string): void => {
      file.db
        .prepare('UPDATE outbox SET body = ? WHERE id = ?')
        .run(body, String(row.id))
    }
    const asQueued = (): void => {
      if (queued === 'refused') return
      for (const row of rows())
        setBody(
          row,
          without(String(row.body), queued === 'bare' ? 'identity' : 'rules')
        )
    }
    const copyOn = (identity: ScoringMutation | null): void => {
      const documents = file.db
        .prepare("SELECT key, body FROM documents WHERE key LIKE '%events%'")
        .all() as Array<{ key: string; body: string }>
      for (const { key, body } of documents) {
        const { scoringMutation: _identity, ...kept } = JSON.parse(body) as Body
        file.db.prepare('UPDATE documents SET body = ? WHERE key = ?').run(
          JSON.stringify({
            ...kept,
            ...(identity == null ? {} : { scoringMutation: identity })
          }),
          key
        )
      }
    }

    return {
      server,
      online,
      on,
      notices,
      rows,
      setBody,
      sql: (text: string): void => {
        file.db.exec(text)
      },
      rebuilds: () => rebuilds,
      client: () => client,
      copyOn,
      asQueued,
      async score(call: Call, left: LeftOut = 'nothing'): Promise<void> {
        expect(screen.apply({ type: 'pitch', call }).problems).deep.equals([])
        await screen.flush()
        const last = rows().at(-1)
        if (left !== 'nothing' && last != null)
          setBody(last, without(String(last.body), left))
      },
      async undo(): Promise<void> {
        expect(screen.undo().problems).deep.equals([])
        await screen.flush()
      },
      async reorder(): Promise<void> {
        const setup = setupOf(screen.state)
        setup.sides.home.battingOrder.reverse()
        expect(
          screen.apply({ type: 'lineup', kind: 'roster', setup }).problems
        ).deep.equals([])
        await screen.flush()
        expect(JSON.parse(String(rows().at(-1)!.body)).scoringMutation).equals(
          undefined
        )
      },
      async reopenScreen(): Promise<void> {
        screen = await openScreen()
      },
      async reopenApp(): Promise<void> {
        file = nodeSqliteExecutor(path)
        client = await openClient()
      },
      async rival(call: Call): Promise<void> {
        const other = await openOn(
          {
            load: async () => parseStoredGame(copied(server.held)),
            save: async (_id, change) => {
              const body = copied(change) as unknown as Body
              const [said, status] = await judge(
                body,
                `rival-${server.games.length}`,
                JSON.stringify(body)
              )
              expect(status).equals(200)
              return parseStoredGame(copied(said))
            }
          },
          server.rules
        )
        expect(other.apply({ type: 'pitch', call }).problems).deep.equals([])
        await other.flush()
      },
      async drain(passes = 6): Promise<void> {
        for (let pass = 0; pass < passes; pass++) {
          clock.now += 10 * 60_000
          client.wakeOutbox(true)
          await client.drainOutbox()
        }
      },
      calls: async (): Promise<string> => callsOf(await pitchesOf()),
      homeOrder: async (): Promise<number[]> =>
        setupOf((await pitchesOf()).state).sides.home.battingOrder
    }
  }
  const callsOf = (session: ScoringSession): string =>
    session.actions
      .flatMap(action => (action.type === 'pitch' ? [action.call] : []))
      .join('')

  /** Runs `work` once, the first time a hook that `fits` is called. */
  const once = <Args extends unknown[]>(
    work: () => Promise<void>,
    fits: (...args: Args) => boolean = () => true
  ): ((...args: Args) => Promise<void>) => {
    let done = false
    return async (...args) => {
      if (done || !fits(...args)) return
      done = true
      await work()
    }
  }

  type Moment = 'rebuild' | 'send'

  /** Has `work` run as the saves are rebuilt, or as the rebuilt one is sent. */
  const at = (
    phone: Phone,
    queued: Queued,
    moment: Moment,
    work: () => Promise<void>
  ): void => {
    if (moment === 'rebuild') phone.on.rebuild = once(work)
    else
      phone.on.post = once(
        work,
        (body: Body) =>
          queued !== 'refused' ||
          foldsAlike(body.rules as GameRulesForGame, LOCKED)
      )
  }

  /** A phone with B and C waiting, offline, as `queued` says they were. */
  const waiting = async (
    queued: Queued,
    {
      rules = SOFTBALL,
      lineup = false,
      copy = null
    }: {
      rules?: GameRulesForGame
      /** Ends the waiting saves with a batting order, queued the same way. */
      lineup?: boolean
      /** The identity an older build's copy of the game is on. */
      copy?: ScoringMutation | null
    } = {}
  ): Promise<Phone> => {
    const phone = await phoneFor(queued, rules)
    await phone.score('B')
    await phone.score('C')
    expect(phone.rows()).length(2)
    phone.asQueued()
    if (queued === 'bare') {
      phone.copyOn(copy)
      await phone.reopenScreen()
    }
    if (lineup) {
      await phone.reorder()
      phone.asQueued()
      expect(phone.rows()).length(3)
    }
    return phone
  }

  /** The server has these pitches, each once, and the phone has no more. */
  const expectKept = async (phone: Phone, calls: string): Promise<void> => {
    expect(await phone.calls()).equals(calls)
    expect(phone.rows()).deep.equals([])
    const bad = phone.server.posts.filter(
      ({ outcome }) => !['taken', 'repeat', 'rules'].includes(outcome)
    )
    expect(bad.map(({ outcome }) => outcome)).deep.equals([])
    // What only the phone keeps in a save stays on it.
    for (const { body } of phone.server.posts)
      expect(body).not.have.any.keys('replaces', 'merged')
  }
  const taken = (phone: Phone): Post[] =>
    phone.server.posts.filter(({ outcome }) => outcome === 'taken')

  const reversed = startingSetup(
    gameFixture,
    away,
    home
  ).sides.home.battingOrder.toReversed()

  const MOMENTS: Array<[Moment, string]> = [
    ['rebuild', 'while they are rebuilt'],
    ['send', 'while the rebuilt save is sent']
  ]
  const NAMES: Record<Queued, string> = {
    refused: 'saves refused for changed rules',
    older: 'an older build’s saves',
    bare: 'saves with no scoring identity'
  }
  const ALL: Queued[] = ['refused', 'older', 'bare']
  const WITH_IDENTITY: Queued[] = ['refused', 'older']

  describe('reaches the server once, in order', () => {
    for (const [moment, when] of MOMENTS) {
      it(`${NAMES.refused}, ${when}`, async () => {
        const phone = await waiting('refused')
        at(phone, 'refused', moment, async () => {
          await phone.score('B')
        })
        phone.online.value = true
        await phone.drain()
        await expectKept(phone, 'BCB')
      })

      for (const left of ['rules', 'nothing'] as const)
        it(`${NAMES.older}, ${when}, its save naming ${left === 'rules' ? 'no rules' : 'its rules'}`, async () => {
          const phone = await waiting('older')
          at(phone, 'older', moment, async () => {
            await phone.score('B', left)
          })
          phone.online.value = true
          await phone.drain()
          await expectKept(phone, 'BCB')
          // No screen is told a play of its own was refused.
          expect(
            phone.notices.filter(notice => notice.rejectedScoring != null)
          ).deep.equals([])
        })

      for (const queued of WITH_IDENTITY)
        it(`${NAMES[queued]}, a lineup change the last of them, ${when}`, async () => {
          const phone = await waiting(queued, { lineup: true })
          at(phone, queued, moment, async () => {
            await phone.score('B')
          })
          phone.online.value = true
          await phone.drain()
          await expectKept(phone, 'BCB')
          expect(await phone.homeOrder()).deep.equals(reversed)
        })

      for (const [what, rules] of [
        ['a softball game', SOFTBALL],
        ['a game with baseball’s rules', BASEBALL_GAME_RULES]
      ] as const)
        for (const left of ['nothing', 'identity'] as const)
          it(`${NAMES.bare} in ${what}, ${when}, its save ${left === 'nothing' ? 'with one' : 'with none'}`, async () => {
            const phone = await waiting('bare', { rules })
            at(phone, 'bare', moment, async () => {
              await phone.score('B', left)
            })
            phone.online.value = true
            await phone.drain()
            await expectKept(phone, 'BCB')
          })

      it(`${NAMES.bare}, one of them a lineup change, ${when}`, async () => {
        const phone = await waiting('bare', { lineup: true })
        at(phone, 'bare', moment, async () => {
          await phone.score('B')
        })
        phone.online.value = true
        await phone.drain()
        await expectKept(phone, 'BCB')
        expect(await phone.homeOrder()).deep.equals(reversed)
      })
    }

    for (const queued of ALL)
      it(`${NAMES[queued]}, while the rebuilt save is sent, the app closed before the signal is back`, async () => {
        const phone = await waiting(queued)
        at(phone, queued, 'send', async () => {
          await phone.score('B')
          phone.online.value = false
        })
        phone.online.value = true
        await phone.drain(1)
        expect(phone.online.value).equals(false)
        expect(await phone.calls()).equals('')
        expect(phone.rows()).length(2)
        await phone.reopenApp()
        phone.online.value = true
        await phone.drain()
        await expectKept(phone, 'BCB')
      })

    it('each of two scored during two rebuilds in a row, each rebuild made again and nothing sent between', async () => {
      for (const queued of WITH_IDENTITY) {
        const phone = await waiting(queued)
        const next: Call[] = ['B', 'C']
        let under = 0
        phone.on.rebuild = async () => {
          // `recoverRules` rebuilds twice at once, under both rules.
          if (queued === 'refused' && under++ % 2 === 1) return
          const call = next.shift()
          if (call != null) await phone.score(call)
        }
        phone.online.value = true
        await phone.drain()
        await expectKept(phone, 'BCBC')
        expect(phone.rebuilds(), queued).equals(queued === 'refused' ? 6 : 3)
        // A send refused for its rules is posted twice, the second time with its
        // whole history: one more such send for each further rebuild.
        expect(
          phone.server.posts.map(({ outcome }) => outcome),
          queued
        ).deep.equals(
          queued === 'refused'
            ? [...Array<string>(8).fill('rules'), 'taken']
            : ['taken']
        )
      }
    })
  })

  it('rebuilds and sends no more than it must when nothing is scored meanwhile', async () => {
    const refused = await waiting('refused')
    refused.online.value = true
    await refused.drain()
    await expectKept(refused, 'BC')
    expect(refused.rebuilds()).equals(2)
    expect(refused.server.posts.map(({ outcome }) => outcome)).deep.equals([
      'rules',
      'rules',
      'rules',
      'rules',
      'taken'
    ])
    const older = await waiting('older')
    older.online.value = true
    await older.drain()
    await expectKept(older, 'BC')
    expect(older.rebuilds()).equals(1)
    expect(older.server.posts.map(({ outcome }) => outcome)).deep.equals([
      'taken'
    ])
  })

  describe('when the server had taken the older saves, their answer lost', () => {
    for (const [how, calls] of [
      ['sent together', 'BC'],
      ['sent alone', 'B']
    ] as const)
      it(`${how}: the rebuilt save goes under a key of its own, and a pitch scored as it is sent builds on it`, async () => {
        const phone = await phoneFor('older')
        for (const call of calls) await phone.score(call as Call)
        phone.online.value = true
        phone.server.lose = 1
        phone.on.lost = () => {
          phone.online.value = false
        }
        await phone.drain(1)
        expect(await phone.calls()).equals(calls)
        expect(phone.rows().length).greaterThan(0)
        const used = new Set([
          ...phone.server.posts.map(({ key }) => key),
          ...phone.rows().map(row => String(row.idempotency_key))
        ])
        // The app updated since.
        phone.sql('UPDATE outbox SET fold_version = 1')
        let sent: Body | undefined
        phone.on.post = once(async () => {
          sent = JSON.parse(String(phone.rows()[0].body)) as Body
          await phone.score('C')
        })
        phone.online.value = true
        await phone.drain()
        expect(sent).has.property('replaces')
        await expectKept(phone, `${calls}C`)
        const [, rebuilt] = phone.server.posts
        expect(used.has(rebuilt.key)).equals(false)
      })

    it('a pitch behind them waiting too: every pitch is there once', async () => {
      const phone = await phoneFor('older')
      await phone.score('B')
      await phone.score('C')
      phone.online.value = true
      phone.server.lose = 1
      phone.on.lost = () => {
        phone.online.value = false
      }
      await phone.drain(1)
      await phone.score('B')
      phone.sql('UPDATE outbox SET fold_version = 1')
      phone.on.post = once(async () => {
        await phone.score('B')
      })
      phone.online.value = true
      await phone.drain()
      await expectKept(phone, 'BCBB')
    })
  })

  it('goes ahead of a swap of sides queued during the rebuild', async () => {
    const phone = await waiting('bare')
    phone.on.rebuild = once(async () => {
      await phone.score('B')
      await phone.client().queueSwap(gameFixture.id, 'swap')
    })
    phone.online.value = true
    await phone.drain()
    expect(await phone.calls()).equals('BCB')
    expect(phone.server.swaps.length).greaterThan(0)
    expect(new Set(phone.server.swaps)).deep.equals(new Set(['BCB']))
    expect(
      phone.server.posts.filter(({ outcome }) => outcome === 'superseded')
    ).deep.equals([])
  })

  it('sends a save without what only the phone keeps in it, and any other as it is', () => {
    const call = queuedCallOf('POST', '/games/g1/events', { mode: 'live' })!
    const plain = { plays: [], lineupsBase: 'D0' }
    expect(preparedWithoutStore(call, plain)).equals(plain)
    expect(
      preparedWithoutStore(call, { ...plain, replaces: null, merged: [] })
    ).deep.equals(plain)
  })

  describe('scored after the rebuilt save landed, on a screen that has not read it', () => {
    for (const queued of ALL)
      for (const lineup of [false, true])
        for (const signal of [true, false]) {
          // The stand-in refuses a direct save for its rules, as the real
          // server's run of this case does not (`outboxRulesChoice`).
          if (queued === 'refused' && signal) continue
          it(`${NAMES[queued]}${lineup ? ', a lineup change the last of them' : ''}, ${signal ? 'with a signal' : 'with none'}`, async () => {
            const phone = await waiting(queued, { lineup })
            phone.online.value = true
            await phone.drain()
            expect(phone.rows()).deep.equals([])
            phone.online.value = signal
            await phone.score('B')
            phone.online.value = true
            await phone.drain()
            await expectKept(phone, 'BCB')
            if (lineup) expect(await phone.homeOrder()).deep.equals(reversed)
          })
        }

    for (const since of ['another scorer’s play', 'a reset'] as const)
      it(`is judged on the game it was scored on once the phone has read ${since}`, async () => {
        const phone = await waiting('bare')
        phone.online.value = true
        await phone.drain()
        expect(await phone.calls()).equals('BC')
        if (since === 'a reset')
          phone.server.held = {
            ...phone.server.held,
            plays: [],
            currentPlay: null,
            playsDigest: 'plays-cleared',
            generation: 2,
            scoringMutation: null
          }
        else await phone.rival('F')
        await phone.client().gameEvents(gameFixture.id)
        const stands = await phone.calls()
        const before = phone.server.posts.length
        phone.online.value = false
        await phone.score('B')
        const [row] = phone.rows()
        // Still the identity its screen was read on: none.
        expect(JSON.parse(String(row.body)).scoringBase).equals(null)
        phone.online.value = true
        await phone.drain(1)
        expect(phone.server.posts[before].outcome).equals(
          since === 'a reset' ? 'generation' : 'superseded'
        )
        expect(await phone.calls()).equals(stands)
      })
  })

  it('reaches the server when saves with no identity are rebuilt again, for rules locked since', async () => {
    const phone = await waiting('bare')
    // Refused once for the rules, so the save that was rebuilt is again.
    phone.on.post = once(async () => {
      phone.server.rules = LOCKED
      phone.on.post = once(
        async () => {
          await phone.score('B')
        },
        (body: Body) => foldsAlike(body.rules as GameRulesForGame, LOCKED)
      )
    })
    phone.online.value = true
    await phone.drain()
    expect(phone.server.posts[0].outcome).equals('rules')
    await expectKept(phone, 'BCB')
  })

  describe('an Undo, and a pitch after it', () => {
    for (const queued of ALL)
      for (const moment of ['rebuild', 'send', 'landed'] as const)
        for (const lineup of [false, true])
          it(`${NAMES[queued]}${lineup ? ', a lineup change the last of them' : ''}, ${moment === 'landed' ? 'after the rebuilt save landed' : moment === 'send' ? 'while the rebuilt save is sent' : 'while they are rebuilt'}`, async () => {
            const phone = await waiting(queued, { lineup })
            const act = async (): Promise<void> => {
              await phone.undo()
              await phone.score('F')
            }
            if (moment !== 'landed') at(phone, queued, moment, act)
            phone.online.value = true
            await phone.drain()
            if (moment === 'landed') {
              expect(await phone.calls()).equals('BC')
              phone.online.value = false
              await act()
              phone.online.value = true
              await phone.drain()
            }
            await expectKept(phone, 'BF')
            // With a signal the stand-in refuses it for its rules (see below).
            phone.online.value = false
            await phone.score('B')
            phone.online.value = true
            await phone.drain()
            await expectKept(phone, 'BFB')
          })

    it('takes every pitch off where nothing is scored after it', async () => {
      const phone = await waiting('refused')
      at(phone, 'refused', 'send', async () => {
        await phone.undo()
        await phone.undo()
      })
      phone.online.value = true
      await phone.drain()
      await expectKept(phone, '')
    })

    it('a lineup change queued after them too', async () => {
      const phone = await waiting('refused')
      phone.online.value = true
      await phone.drain()
      phone.online.value = false
      await phone.undo()
      await phone.score('F')
      const saves = phone.rows().length
      await phone.reorder()
      expect(phone.rows()).length(saves + 1)
      phone.online.value = true
      await phone.drain()
      await expectKept(phone, 'BF')
      expect(await phone.homeOrder()).deep.equals(reversed)
    })

    it('leaves another scorer’s pitch that came first', async () => {
      const phone = await waiting('refused')
      phone.online.value = true
      await phone.drain()
      phone.online.value = false
      await phone.undo()
      await phone.score('F')
      await phone.rival('B')
      phone.online.value = true
      await phone.drain()
      expect(await phone.calls()).equals('BCB')
      expect(phone.rows()).deep.equals([])
    })

    it('holds the game where a save behind it was scored on another', async () => {
      const phone = await waiting('refused')
      phone.online.value = true
      await phone.drain()
      phone.online.value = false
      await phone.undo()
      await phone.score('F')
      const last = phone.rows().at(-1)!
      phone.setBody(
        last,
        JSON.stringify({
          ...JSON.parse(String(last.body)),
          scoringBase: { at: 9, id: 'another', revision: 0, frontier: 0 }
        })
      )
      phone.online.value = true
      await phone.drain()
      expect(await phone.calls()).equals('BC')
      expect(phone.rows()).length(2)
    })
  })

  it('sends one save for those with the locked rules and those without, and no game on the way lacks a play an earlier one had', async () => {
    for (const queued of WITH_IDENTITY) {
      const phone = await phoneFor(queued)
      await phone.score('B')
      await phone.score('C')
      phone.asQueued()
      await phone.score('B')
      if (queued === 'refused') {
        const last = phone.rows().at(-1)!
        phone.setBody(
          last,
          JSON.stringify({ ...JSON.parse(String(last.body)), rules: LOCKED })
        )
      }
      phone.online.value = true
      await phone.drain()
      await expectKept(phone, 'BCB')
      expect(taken(phone), queued).length(1)
      expect(phone.server.games, queued).deep.equals(['BCB'])
    }
  })

  describe('saves with no identity, another scorer having pitched and undone it', () => {
    for (const [copy, what] of [
      [null, 'no identity'],
      [{ at: 3, id: 'earlier', revision: 0, frontier: 0 }, 'an earlier one']
    ] as const)
      for (const moment of ['rebuild', 'send', 'landed'] as const)
        it(`the phone’s copy on ${what}, the pitch scored ${moment === 'landed' ? 'after the rebuilt save landed' : moment === 'send' ? 'while it is sent' : 'during the rebuild'}`, async () => {
          const phone = await waiting('bare', { copy })
          // The same plays, under a later identity.
          phone.server.held = {
            ...phone.server.held,
            scoringMutation: { at: 5, id: 'undone', revision: 0, frontier: 0 }
          }
          if (moment !== 'landed')
            at(phone, 'bare', moment, async () => {
              await phone.score('B')
            })
          phone.online.value = true
          await phone.drain()
          if (moment === 'landed') {
            expect(await phone.calls()).equals('BC')
            await phone.score('B')
            await phone.drain()
          }
          await expectKept(phone, 'BCB')
        })
  })

  describe('rebuilt twice, the server having taken the first with its answer lost', () => {
    for (const queued of ['older', 'bare'] as const)
      for (const moment of ['send', 'landed'] as const)
        it(`${NAMES[queued]}, the pitch scored ${moment === 'landed' ? 'after the second landed' : 'while the second is sent'}`, async () => {
          const phone = await waiting(queued)
          phone.server.lose = 1
          phone.on.lost = () => {
            // The app updated again.
            phone.sql('UPDATE outbox SET fold_version = 1')
            if (moment === 'send')
              phone.on.post = once(async () => {
                await phone.score('B')
              })
          }
          phone.online.value = true
          await phone.drain()
          expect(phone.rebuilds()).equals(2)
          if (moment === 'landed') {
            expect(phone.rows()).deep.equals([])
            await phone.score('B')
            await phone.drain()
          }
          await expectKept(phone, 'BCB')
        })
  })
})
