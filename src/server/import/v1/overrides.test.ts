import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { PostEventsBody } from '../../../common/gumboPlay'
import type { ScoringAction } from '../../../common/scoring/actions'
import { recordOf } from '../../../common/scoring/gumbo'
import { importBodyOf } from '../../../common/scoring/importBody'
import { asGumboId, userIdOfGumbo } from '../../../common/userId'
import {
  IMPORT_ACTIONS,
  IMPORT_TEAMS,
  importContext,
  importRoster,
  scoredImportGame
} from '../../../test/importV1Fixture'
import { peopleOf } from './actions'
import { type ImportDeps, importPlays } from './replay'

const people = peopleOf([...importRoster('away'), ...importRoster('home')])

function deps(posts: PostEventsBody[]): ImportDeps {
  return {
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
    post: (async (_db: unknown, _id: string, body: PostEventsBody) => {
      posts.push(body)
      return { removed: [] }
    }) as never
  }
}

// After the fly out and the single, the scorer sets the outs to two and puts
// the runner on second by hand, as the app's override does.
const OVERRIDE: ScoringAction = {
  type: 'gameFlow',
  kind: 'override',
  outs: 2,
  bases: [null, 101, null]
}
const ACTIONS: ScoringAction[] = [
  ...IMPORT_ACTIONS.slice(0, 9),
  OVERRIDE,
  { type: 'pitch', call: 'S' }
]

/** The dry run of `actions` scored live, as an importing tool sends them. */
async function dryRun(
  actions: ScoringAction[]
): Promise<Awaited<ReturnType<typeof importPlays>>> {
  const live = await scoredImportGame(actions)
  const body = importBodyOf(
    [...live.plays, live.session.picture().current],
    id => userIdOfGumbo(asGumboId(id)),
    { system: 'demo', eventId: 'override' },
    IMPORT_TEAMS
  )
  return await importPlays(null as never, 'g', body, { dryRun: true }, deps([]))
}

describe('scorer overrides in import v1', function () {
  // After the single the runner is on first; the scorer sets only the outs.
  it('keeps the runners on an override with keepBases and no bases', async function () {
    const answer = await dryRun([
      ...IMPORT_ACTIONS.slice(0, 9),
      { type: 'gameFlow', kind: 'override', outs: 2, keepBases: true },
      { type: 'pitch', call: 'S' }
    ])
    const single = answer.plays.at(-2)!
    const last = answer.plays.at(-1)!
    expect(single.bases.first).not.equals(null)
    expect(last.outs).equals(2)
    expect(last.bases).deep.equals(single.bases)
  })

  it('still empties the bases on an override without keepBases', async function () {
    const answer = await dryRun([
      ...IMPORT_ACTIONS.slice(0, 9),
      { type: 'gameFlow', kind: 'override', outs: 2 },
      { type: 'pitch', call: 'S' }
    ])
    expect(answer.plays.at(-2)!.bases.first).not.equals(null)
    const last = answer.plays.at(-1)!
    expect(last.outs).equals(2)
    expect(last.bases).deep.equals({ first: null, second: null, third: null })
  })

  it("changes the state as the app's override does", async function () {
    const live = await scoredImportGame(ACTIONS)
    const body = importBodyOf(
      [...live.plays, live.session.picture().current],
      id => userIdOfGumbo(asGumboId(id)),
      { system: 'demo', eventId: 'override' },
      IMPORT_TEAMS
    )
    const answer = await importPlays(
      null as never,
      'g',
      body,
      { dryRun: true },
      deps([])
    )
    const line = live.session.state.liveData.linescore
    const last = answer.plays.at(-1)!
    expect(last.outs).equals(2).and.equals(line.outs)
    expect(last.bases).deep.equals({
      first: null,
      second: { userId: userIdOfGumbo(asGumboId(101)) },
      third: null
    })
    expect(last.strikes).equals(line.strikes)
  })

  it('never adds one: the stored records hold exactly the body’s actions', async function () {
    const live = await scoredImportGame(ACTIONS)
    const posts: PostEventsBody[] = []
    const body = importBodyOf(
      [...live.plays, live.session.picture().current],
      id => userIdOfGumbo(asGumboId(id)),
      { system: 'demo', eventId: 'override' },
      IMPORT_TEAMS
    )
    await importPlays(null as never, 'g', body, {}, deps(posts))
    const stored = [...posts[0].plays, posts[0].currentPlay].flatMap(
      play => recordOf(play, IMPORT_TEAMS)?.actions ?? []
    )
    expect(stored).deep.equals(ACTIONS)
    expect(
      stored.filter(
        action => action.type === 'gameFlow' && action.kind === 'override'
      )
    ).length(1)
  })
})
