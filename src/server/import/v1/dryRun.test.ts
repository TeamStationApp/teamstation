import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { HttpError } from '../../../common/errors'
import type { GumboPlay, PostEventsBody } from '../../../common/gumboPlay'
import { recordOf } from '../../../common/scoring/gumbo'
import {
  importBodyOf,
  type ImportBodyV1
} from '../../../common/scoring/importBody'
import {
  type EventStore,
  ScoringSession
} from '../../../common/scoring/session'
import { asGumboId, userIdOfGumbo } from '../../../common/userId'
import {
  IMPORT_ACTIONS,
  IMPORT_TEAMS,
  importContext,
  importRoster,
  importTime,
  scoredImportGame
} from '../../../test/importV1Fixture'
import { PREGAME_ABOUT } from '../../events/atBatInProgress'
import type { PostOptions } from '../../events/postPlays'
import { peopleOf } from './actions'
import { IMPORT_MAX } from './limits'
import { type ImportDeps, importPlays, ImportRefusal } from './replay'

const people = peopleOf([...importRoster('away'), ...importRoster('home')])
const FROM = { system: 'demo', eventId: 'event-7' }

/** Deps over memory: the game, its people, and each post kept, not written. */
function memoryDeps(): ImportDeps & {
  posts: Array<{ body: PostEventsBody; options: PostOptions }>
} {
  const posts: Array<{ body: PostEventsBody; options: PostOptions }> = []
  return {
    posts,
    game: async () => ({
      id: 'g',
      home_team_id: IMPORT_TEAMS.home.id,
      away_team_id: IMPORT_TEAMS.away.id,
      status: 'scheduled'
    }),
    people: async () => people,
    starting: async () => importContext(),
    stored: async () => ({
      loaded: { plays: [], currentPlay: null },
      context: null
    }),
    post: (async (
      _db: unknown,
      _gameId: string,
      body: PostEventsBody,
      _authorize: unknown,
      _written: unknown,
      options: PostOptions
    ) => {
      posts.push({ body, options })
      return { removed: [] }
    }) as never
  }
}

async function scoredBody(): Promise<ImportBodyV1> {
  const { plays } = await scoredImportGame()
  return importBodyOf(
    plays,
    id => userIdOfGumbo(asGumboId(id)),
    FROM,
    IMPORT_TEAMS
  )
}

describe('import v1 replay', function () {
  // Every save any session makes while a test runs.
  let saves = 0
  const open = ScoringSession.open.bind(ScoringSession)
  beforeEach(function () {
    saves = 0
    ScoringSession.open = async (
      store: EventStore,
      ...rest: Parameters<typeof ScoringSession.open> extends [
        unknown,
        ...infer R
      ]
        ? R
        : never
    ) =>
      await open(
        {
          load: store.load,
          save: async (...args) => {
            saves += 1
            return await store.save(...args)
          }
        },
        ...rest
      )
  })
  afterEach(function () {
    ScoringSession.open = open
  })

  it("never calls the store's save on a PUT, and posts the whole game once as the import's replace", async function () {
    const deps = memoryDeps()
    const answer = await importPlays(
      null as never,
      'g',
      await scoredBody(),
      {
        userId: 'usr_importer'
      },
      deps
    )
    expect(saves).equals(0)
    expect(deps.posts).length(1)
    expect(deps.posts[0].options).to.deep.include({
      importReplace: true,
      importedFrom: FROM,
      scoringUserId: 'usr_importer'
    })
    expect(deps.posts[0].body).to.deep.include({
      mode: 'live',
      source: { system: 'teamstation' }
    })
    expect(answer.dryRun).equals(false)
    expect(answer.removed).deep.equals([])
  })

  it("makes no post on a dry run, and answers each play's outs, score, bases and count from the session", async function () {
    const deps = memoryDeps()
    const body = await scoredBody()
    const answer = await importPlays(
      null as never,
      'g',
      body,
      { dryRun: true },
      deps
    )
    expect(deps.posts).length(0)
    expect(saves).equals(0)
    expect(answer.dryRun).equals(true)
    // The session the app scores with, a play at a time.
    const { session } = await scoredImportGame([])
    let offset = 0
    const expected = body.plays.map((play, i) => {
      const count = play.actions.length - (i === 0 ? 1 : 0)
      for (const action of IMPORT_ACTIONS.slice(offset, offset + count))
        session.apply(action)
      offset += count
      const line = session.state.liveData.linescore
      const ref = (runner: { id: number } | null): unknown =>
        runner == null ? null : { userId: userIdOfGumbo(asGumboId(runner.id)) }
      return {
        index: play.index,
        inning: line.currentInning,
        half: line.isTopInning ? 'top' : 'bottom',
        outs: line.outs,
        balls: line.balls,
        strikes: line.strikes,
        awayScore: line.teams.away.runs,
        homeScore: line.teams.home.runs,
        bases: {
          first: ref(line.offense.first),
          second: ref(line.offense.second),
          third: ref(line.offense.third)
        },
        final: session.state.final
      }
    })
    expect(answer.plays).deep.equals(expected)
    expect(answer.plays.map(play => play.outs)).deep.equals([1, 1, 1])
  })

  it('answers a refused action with its problem code, and posts nothing', async function () {
    const deps = memoryDeps()
    const body = await scoredBody()
    // A runner who is not on base, whom the session refuses to move.
    body.plays[1].actions.splice(2, 0, {
      type: 'runnerMovement',
      runner: { userId: userIdOfGumbo(asGumboId(105)) },
      to: '2B'
    })
    body.plays[1].actionTimes.splice(2, 0, importTime(5))
    const { session } = await scoredImportGame(IMPORT_ACTIONS.slice(0, 6))
    const problem = session.apply({
      type: 'runnerMovement',
      runner: 105,
      to: '2B'
    }).problems[0]
    expect(problem).not.equals(undefined)
    const refused = await importPlays(null as never, 'g', body, {}, deps).catch(
      (error: unknown) => error
    )
    expect(refused).instanceOf(ImportRefusal)
    expect((refused as ImportRefusal).toJSON()).deep.equals({
      play: 1,
      action: 2,
      code: problem.code,
      message: problem.message
    })
    expect(deps.posts).length(0)
  })

  it("stores every record's times as the body's, with no playback times, each play timed by its own actions", async function () {
    const deps = memoryDeps()
    const body = await scoredBody()
    await importPlays(null as never, 'g', body, {}, deps)
    const posted = deps.posts[0].body
    const records = posted.plays.map(play => recordOf(play, IMPORT_TEAMS)!)
    const times = body.plays.map((play, i) =>
      i === 0 ? play.actionTimes.slice(1) : play.actionTimes
    )
    const all = new Set(times.flat())
    records.forEach((record, i) => {
      expect(record.actionTimes, `play ${i}`).deep.equals(times[i])
      expect(record).not.to.have.property('playbackTimes')
      expect(posted.plays[i].teamStation).not.to.have.property('playbackTimes')
      // A play starts at its first action and ends at the one that closed
      // it, the next record's first: the source's moments, never now.
      expect(posted.plays[i].about.startTime).equals(times[i][0])
      expect(all.has(posted.plays[i].about.endTime!)).equals(true)
      if (i + 1 < times.length)
        expect(posted.plays[i].about.endTime).equals(times[i + 1][0])
    })
    // The last play, its closing action not yet sent, is the at-bat in
    // progress, from its first action's time.
    expect(
      (posted.currentPlay as unknown as { about: { startTime: string } }).about
        .startTime
    ).equals(times.at(-1)![0])
  })

  it('refuses a body that is not one, and plays out of order', async function () {
    const deps = memoryDeps()
    const body = await scoredBody()
    const shuffled = {
      ...body,
      plays: [body.plays[0], { ...body.plays[1], index: 5 }]
    }
    const refused = await importPlays(
      null as never,
      'g',
      shuffled,
      {},
      deps
    ).catch((error: unknown) => error)
    expect((refused as ImportRefusal).code).equals('malformed')
    const untimed = {
      ...body,
      plays: [
        { ...body.plays[0], actionTimes: body.plays[0].actionTimes.slice(1) }
      ]
    }
    expect(
      (
        (await importPlays(null as never, 'g', untimed, {}, deps).catch(
          (error: unknown) => error
        )) as ImportRefusal
      ).code
    ).equals('malformed')
    expect(
      await importPlays(null as never, 'g', { plays: [] }, {}, deps).catch(
        (error: unknown) => (error as { code?: string }).code
      )
    ).equals('badRequest')
    expect(deps.posts).length(0)
  })

  it('takes the largest import it says it takes, and refuses one past it before replaying it', async function () {
    const deps = memoryDeps()
    const body = await scoredBody()
    const answer = async (
      plays: ImportBodyV1['plays']
    ): Promise<ImportRefusal & { code?: string }> =>
      await importPlays(null as never, 'g', { ...body, plays }, {}, deps).then(
        () => {
          throw new Error('The import was taken')
        },
        (error: unknown) => error as ImportRefusal
      )
    const play = (
      index: number,
      count: number
    ): ImportBodyV1['plays'][number] => ({
      index,
      // No action has this type: one that is reached is refused by its name.
      actions: Array.from({ length: count }, () => ({ type: 'none' })),
      actionTimes: Array.from({ length: count }, () => importTime(0))
    })
    const list = (plays: number, count: number): ImportBodyV1['plays'] =>
      Array.from({ length: plays }, (_, i) => play(i, count))

    expect((await answer(list(IMPORT_MAX.plays + 1, 0))).message).equals(
      'An import takes at most 500 plays'
    )
    const long = await answer([play(0, 1), play(1, IMPORT_MAX.playActions + 1)])
    expect(long.toJSON()).deep.equals({
      play: 1,
      action: IMPORT_MAX.playActions,
      code: 'malformed',
      message: 'Play 1: a play takes at most 150 actions'
    })
    const full = IMPORT_MAX.actions / IMPORT_MAX.playActions
    const many = await answer([
      ...list(full, IMPORT_MAX.playActions),
      play(full, 1)
    ])
    expect(many.toJSON()).deep.equals({
      play: full,
      action: 0,
      code: 'malformed',
      message: 'An import takes at most 3000 actions'
    })
    // At each limit the size is no reason: the replay is what refuses it.
    for (const plays of [
      list(IMPORT_MAX.plays, 1),
      list(full, IMPORT_MAX.playActions)
    ])
      expect((await answer(plays)).message).includes("A PUT's first action")
    expect(deps.posts).length(0)
  })

  it('refuses a lineup of more players than it takes, and takes one of as many', async function () {
    const deps = memoryDeps()
    const body = await scoredBody()
    const [player] = (
      body.plays[0].actions[0] as unknown as { setup: { players: unknown[] } }
    ).setup.players
    const withPlayers = async (count: number): Promise<ImportRefusal> => {
      const sent = structuredClone(body)
      const opening = sent.plays[0].actions[0] as unknown as {
        setup: { players: unknown[]; sides: unknown }
      }
      opening.setup.players = Array.from({ length: count }, () => player)
      opening.setup.sides = {}
      return await importPlays(null as never, 'g', sent, {}, deps).then(
        () => {
          throw new Error('The import was taken')
        },
        (error: unknown) => error as ImportRefusal
      )
    }
    expect((await withPlayers(IMPORT_MAX.people + 1)).toJSON()).deep.equals({
      play: 0,
      action: 0,
      code: 'malformed',
      message: 'A lineup takes at most 200 players'
    })
    // As many as it takes: what is wrong is the side it leaves out.
    expect((await withPlayers(IMPORT_MAX.people)).message).includes('away')
  })

  it('refuses one action too large to be a lineup, or nested past reading', async function () {
    const deps = memoryDeps()
    const body = await scoredBody()
    const deep: unknown[] = []
    let inner = deep
    for (let i = 0; i < 100_000; i++) {
      const next: unknown[] = []
      inner.push(next)
      inner = next
    }
    for (const extra of ['x'.repeat(IMPORT_MAX.actionBytes), deep]) {
      const sent = structuredClone({ ...body, plays: body.plays.slice(0, 2) })
      const { actions } = sent.plays[1]
      actions[0] = { ...actions[0], extra }
      const refused = await importPlays(
        null as never,
        'g',
        sent,
        {},
        deps
      ).then(
        () => undefined,
        (error: unknown) => error as ImportRefusal
      )
      expect(refused?.toJSON()).deep.equals({
        play: 1,
        action: 0,
        code: 'malformed',
        message: 'Play 1: an action takes at most 100 KB'
      })
    }
  })

  it('adds to a game up to the length one may reach, and says why a game scored elsewhere takes none', async function () {
    const { plays } = await scoredImportGame()
    const body = await scoredBody()
    const append = async (
      held: GumboPlay[],
      scored: boolean
    ): Promise<string> => {
      const deps = memoryDeps()
      deps.stored = async () => ({
        loaded: { plays: held, currentPlay: null },
        context: scored ? importContext() : null
      })
      return await importPlays(
        null as never,
        'g',
        { ...body, plays: [{ index: 0, actions: [], actionTimes: [] }] },
        { mode: 'append', dryRun: true },
        deps
      ).then(
        () => 'taken',
        (error: unknown) => (error as ImportRefusal).message
      )
    }
    const said =
      'A game that a POST adds to holds at most 1000 plays and 6000 actions'
    const many = (count: number): GumboPlay[] =>
      Array.from({ length: count }, () => plays[0])
    expect(await append(many(IMPORT_MAX.gamePlays), true)).equals(said)
    const long = structuredClone(plays[0])
    const { actions } = recordOf(plays[0], IMPORT_TEAMS)!
    ;(long.teamStation as { actions: unknown[] }).actions = Array.from(
      { length: IMPORT_MAX.gameActions + 1 },
      () => actions[0]
    )
    expect(await append([long], true)).equals(said)
    // Within both, the next play's number is all that is wrong.
    expect(await append(plays.slice(0, 1), true)).includes('next play is')
    expect(await append(plays.slice(0, 1), false)).includes(
      'not scored in TeamStation'
    )
  })

  it('lets the server answer others while it replays a long game', async function () {
    const body = await scoredBody()
    const last = body.plays.length - 1
    const foul = { type: 'pitch', call: 'F' }
    const plays = [
      ...body.plays,
      ...Array.from({ length: 10 }, (_, i) => {
        const actions = [
          { type: 'gameFlow', kind: 'closePlay' },
          ...Array.from({ length: IMPORT_MAX.playActions - 2 }, () => foul),
          { type: 'pitch', call: 'S' }
        ]
        return {
          index: last + 1 + i,
          actions: i === 0 ? actions.slice(1) : actions,
          actionTimes: (i === 0 ? actions.slice(1) : actions).map((_, j) =>
            importTime(1000 + i * 200 + j)
          )
        }
      })
    ] as ImportBodyV1['plays']
    let turns = 0
    let running = true
    const others = (): void => {
      turns += 1
      if (running) setImmediate(others)
    }
    setImmediate(others)
    const answer = await importPlays(
      null as never,
      'g',
      { ...body, plays },
      { dryRun: true },
      memoryDeps()
    )
    running = false
    expect(answer.plays).length(plays.length)
    expect(turns).greaterThan(3)
  })

  it('adds plays only to a game that holds some, never opening one on lineups nobody sent', async function () {
    const { plays } = await scoredImportGame()
    const body = await scoredBody()
    const pregame = {
      about: { ...PREGAME_ABOUT },
      teamStation: {
        ...recordOf(plays[0], IMPORT_TEAMS)!,
        actions: [
          { type: 'lineup', kind: 'roster', setup: importContext().setup }
        ]
      }
    }
    for (const [name, held] of [
      ['nothing stored', { currentPlay: null, context: null }],
      [
        "a coach's lineups saved",
        { currentPlay: pregame, context: importContext() }
      ]
    ] as const) {
      const deps = memoryDeps()
      deps.stored = async () => ({
        loaded: { plays: [], currentPlay: held.currentPlay },
        context: held.context
      })
      const refused = await importPlays(
        null as never,
        'g',
        body,
        { mode: 'append' },
        deps
      ).catch((error: unknown) => error)
      expect(refused, name).instanceOf(ImportRefusal)
      expect((refused as ImportRefusal).toJSON(), name).deep.include({
        play: 0,
        action: 0,
        code: 'malformed'
      })
      expect((refused as ImportRefusal).message, name).includes('PUT')
      expect(deps.posts, name).length(0)
    }
  })

  it('ends an append another write overtook with the stale 409 after its one post, never posting again on the base it read', async function () {
    const deps = memoryDeps()
    // A coach's write moves the game's scoring between the append's read
    // and its post: the post is superseded, and every read after it holds
    // the coach's mutation.
    const coach = {
      at: Date.parse(importTime(0)),
      id: 'coach',
      revision: 4,
      frontier: 0
    }
    const { plays } = await scoredImportGame()
    const body = await scoredBody()
    let reads = 0
    deps.stored = async () => {
      reads += 1
      return {
        loaded: {
          plays: plays.slice(0, 1),
          currentPlay: null,
          ...(reads === 1 ? {} : { scoringMutation: coach })
        },
        context: importContext()
      }
    }
    deps.post = (async (
      _db: unknown,
      _gameId: string,
      body: PostEventsBody,
      _authorize: unknown,
      _written: unknown,
      options: PostOptions
    ) => {
      deps.posts.push({ body, options })
      // Past a handful, the append would post on that base forever.
      if (deps.posts.length > 5)
        throw new Error('The append kept posting on the base it read')
      return {
        plays: [],
        currentPlay: null,
        superseded: true,
        scoringMutation: coach,
        lineupsDigest: null,
        playsDigest: 'theirs',
        priorPlaysDigest: 'theirs',
        generation: 0
      }
    }) as never
    const refused = await importPlays(
      null as never,
      'g',
      { ...body, plays: body.plays.slice(1) },
      { mode: 'append', userId: 'usr_importer' },
      deps
    ).then(
      () => undefined,
      (error: unknown) => error
    )
    expect(refused).instanceOf(HttpError)
    expect((refused as HttpError).code).equals('conflict')
    expect((refused as HttpError).details).deep.equals({ stale: true })
    expect(deps.posts).length(1)
    expect(deps.posts[0].options).to.deep.include({
      scoringAuthor: true,
      scoringUserId: 'usr_importer'
    })
  })
})
