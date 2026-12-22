import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import type { CompiledQuery } from 'kysely'
import { afterEach, beforeEach, describe, it } from 'mocha'

import {
  division,
  field,
  input
} from '../../common/autoScheduler/fixtures.test'
import type { CrossGroup } from '../../common/divisionScheduling'
import type { PreviewRun } from '../../common/schedulePreviews'
import { TEAM_TINTS } from '../../common/teamTints'
import { withQueryReplies } from '../../test/queryReplies'
import * as access from '../access'
import * as locks from '../db/advisoryLocks'
import * as rights from '../groups/rights'
import { preparePreview, requireRunAdmin } from './previews'
import * as reschedules from './reschedule'
import type { Snapshot } from './snapshot'
import * as snapshots from './snapshot'

const actor = { userId: 'usr_admin', scopes: [], isAdmin: false }
const clock = { now: () => new Date('2027-01-01') }

const group: CrossGroup = {
  id: 'grp_majors',
  name: 'Majors',
  tint: TEAM_TINTS[0],
  divisionIds: ['sea_west', 'sea_east'],
  interleagueGames: 2,
  exhibition: false
}
const RUN: PreviewRun = {
  leagues: [
    { leagueId: 'lea_west', seasonId: 'szn_w', divisionIds: ['sea_west'] },
    { leagueId: 'lea_east', seasonId: 'szn_e', divisionIds: ['sea_east'] }
  ],
  groups: [group],
  countInBoth: true
}
const snapshotFor = (run?: PreviewRun): Snapshot => ({
  engine: input(),
  existing: 'workAround',
  ...(run != null && { run }),
  teamIds: null,
  knownGameIds: [],
  replaceGameIds: [],
  reschedules: [],
  teams: [],
  divisions: [],
  fields: []
})

/** Reads the person's leagues, and counts how often it is asked. */
function administers(...leagueIds: string[]): { calls: () => number } {
  const read = mock.method(access, 'adminScopes', async () => ({
    isAdmin: false,
    leagueIds: new Set(leagueIds),
    divisionIds: new Set<string>(),
    teamIds: new Set<string>()
  }))
  return { calls: () => read.mock.callCount() }
}

const NAMES: Record<string, string> = {
  lea_east: 'Eastside',
  lea_north: 'Northside'
}
const SEASONS: Record<string, string> = {
  szn_w: 'lea_west',
  szn_e: 'lea_east',
  szn_e_past: 'lea_east'
}

/** What the tables a preparation reads hold; an insert is kept in `rows`. */
function tables(
  rows: Array<Record<string, unknown>> = []
): (query: CompiledQuery) => unknown[] {
  return ({ sql, parameters }) => {
    if (sql.includes('from "leagues"')) {
      const name = NAMES[String(parameters[0])]
      return name == null ? [] : [{ name }]
    }
    if (sql.includes('from "seasons"'))
      return parameters.map(id => ({ id, league_id: SEASONS[String(id)] }))
    if (sql.includes('from "divisions"'))
      return [
        { id: 'sea_west', season_id: 'szn_w' },
        { id: 'sea_east', season_id: 'szn_e' }
      ].filter(({ id }) => parameters.includes(id))
    if (sql.startsWith('select')) return rows
    if (sql.startsWith('insert')) rows.push({ inserted: parameters })
    return []
  }
}

describe('who may build a run', function () {
  afterEach(function () {
    mock.restoreAll()
  })

  it('reads what the person administers once for every league, and names the first they do not', async function () {
    const { calls } = administers('lea_west')
    await withQueryReplies(tables(), async db => {
      await assert.rejects(
        requireRunAdmin(db, actor, ['lea_west', 'lea_east', 'lea_north']),
        {
          status: 403,
          message: 'Only an administrator of Eastside can schedule it'
        }
      )
    })
    expect(calls()).equals(1)
  })

  it('lets in an admin of them all, and a site admin, with that one read', async function () {
    const { calls } = administers('lea_west', 'lea_east', 'lea_north')
    // No other read: there is no league to name.
    await withQueryReplies([], async db => {
      await requireRunAdmin(db, actor, ['lea_west', 'lea_east', 'lea_north'])
    })
    expect(calls()).equals(1)
    mock.restoreAll()
    mock.method(access, 'adminScopes', async () => ({
      isAdmin: true,
      leagueIds: new Set()
    }))
    await withQueryReplies([], async db => {
      await requireRunAdmin(db, actor, ['lea_anything'])
    })
  })

  it('knows no league that is not there', async function () {
    administers('lea_west')
    await withQueryReplies(tables(), async db => {
      await assert.rejects(requireRunAdmin(db, actor, ['lea_gone']), {
        status: 404
      })
    })
  })
})

describe('preparing a run', function () {
  let lock: { mock: { callCount: () => number } }
  beforeEach(function () {
    lock = mock.method(locks, 'lockKeys', async () => undefined)
    // The earlier preview's own check, of its one league.
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    mock.method(reschedules, 'gamesToReschedule', async () => [])
  })
  afterEach(function () {
    mock.restoreAll()
  })
  const prepare = async (
    request: Parameters<typeof preparePreview>[3],
    rows: Array<Record<string, unknown>> = []
  ): Promise<unknown> => {
    let answer: unknown
    await withQueryReplies(tables(rows), async db => {
      answer = await preparePreview(db, actor, 'lea_west', request, clock)
    })
    return answer
  }

  it('takes no lock, and hands the snapshot each league in its own season', async function () {
    const { calls } = administers('lea_west', 'lea_east')
    const read = mock.method(snapshots, 'snapshot', async () =>
      snapshotFor(RUN)
    )
    await prepare({
      mode: 'full',
      existing: 'workAround',
      run: {
        ...RUN,
        leagues: [
          RUN.leagues[0],
          // A division of another season, or another league, is left out.
          { ...RUN.leagues[1], divisionIds: ['sea_east', 'sea_west', 'sea_x'] }
        ]
      }
    })
    expect(lock.mock.callCount()).equals(0)
    expect(calls()).equals(1)
    expect(
      (read.mock.calls[0].arguments[1] as { run?: PreviewRun }).run
    ).deep.equals(RUN)
  })

  it('refuses a run of another league’s, and a league that is not in its season', async function () {
    administers('lea_west', 'lea_east')
    const [west, east] = RUN.leagues
    await assert.rejects(
      prepare({
        mode: 'full',
        existing: 'workAround',
        run: { ...RUN, leagues: [east, west] }
      }),
      { status: 400, message: 'Build this schedule from its first league' }
    )
    for (const seasonId of ['szn_w', 'szn_gone'])
      await assert.rejects(
        prepare({
          mode: 'full',
          existing: 'workAround',
          run: { ...RUN, leagues: [west, { ...east, seasonId }] }
        }),
        {
          status: 400,
          message: 'Every league in a schedule needs a season of its own'
        }
      )
  })

  it('counts the upcoming games of every league’s divisions before it replaces any', async function () {
    administers('lea_west', 'lea_east')
    const asked = mock.method(snapshots, 'runGames', async () => [
      { status: 'scheduled', start_at: new Date('2027-04-01') }
    ])
    await assert.rejects(prepare({ mode: 'full', run: RUN }), {
      status: 409,
      details: { existingGames: 1 }
    })
    expect(asked.mock.calls[0].arguments[1]).deep.equals([
      'sea_west',
      'sea_east'
    ])
  })

  it('refuses a run too large for the engine, naming its largest parts', async function () {
    administers('lea_west', 'lea_east')
    const many = (id: string, count: number): ReturnType<typeof division> =>
      division(
        { fieldIds: ['fld_one', 'fld_two', 'fld_three'] },
        {
          id,
          name: id === 'sea_west' ? 'Westside Majors' : 'Eastside Majors',
          participants: Array.from({ length: count }, (_, n) => `${id}_${n}`)
        }
      )
    const engine = input({
      divisions: [many('sea_west', 30), many('sea_east', 28)],
      fields: ['fld_one', 'fld_two', 'fld_three'].map(id => field({ id })),
      groups: [
        {
          id: group.id,
          name: group.name,
          divisionIds: group.divisionIds,
          interleagueGames: 2
        }
      ]
    })
    let built: Snapshot = { ...snapshotFor(RUN), engine }
    mock.method(snapshots, 'snapshot', async () => built)
    const request = {
      mode: 'full',
      existing: 'workAround',
      run: RUN
    } as const
    await assert.rejects(prepare(request), (error: Error) => {
      expect(error).includes({ status: 409 })
      expect(error.message)
        .matches(
          /^This run is too large to build at once \([\d,]+ columns, limit 400,000\)\. Remove a league, split a group, or narrow the fields\./
        )
        .includes('The largest: group Majors (')
        .includes('division Westside Majors (')
      return true
    })
    // The few games a recalculation places again fit, whatever the run's size.
    built = { ...built, engine: { ...engine, required: [] } }
    await prepare(request)
  })

  it('answers others while it counts a run', async function () {
    administers('lea_west', 'lea_east')
    mock.method(snapshots, 'snapshot', async () => ({
      ...snapshotFor(RUN),
      engine: twoLeagues()
    }))
    // Each look at the clock finds a stretch gone by.
    let now = 0
    mock.method(performance, 'now', () => (now += 100))
    let turns = 0
    let counting = true
    const turn = (): void => {
      turns++
      if (counting) setImmediate(turn)
    }
    setImmediate(turn)
    await prepare({
      mode: 'full',
      existing: 'workAround',
      run: RUN
    }).finally(() => {
      counting = false
    })
    // One for each date of each division, at the least.
    expect(turns).greaterThan(100)
  })

  it('recalculates in the run its preview was built for, and in no other', async function () {
    const { calls } = administers('lea_west', 'lea_east')
    const earlier = {
      id: 'spv_old',
      league_id: 'lea_west',
      status: 'open',
      mode: 'full',
      input: snapshotFor(RUN),
      options: [{ games: [], fairness: [], reasons: [], unmet: [], score: [] }],
      edits: { option: 0, rejectedGameKeys: [], addedGames: [] }
    }
    const read = mock.method(snapshots, 'snapshot', async () =>
      snapshotFor(RUN)
    )
    const again = {
      mode: 'partial',
      fromPreviewId: 'spv_old',
      option: 0
    } as const
    await prepare(again, [earlier])
    expect(
      (read.mock.calls[0].arguments[1] as { run?: PreviewRun }).run
    ).deep.equals(RUN)
    expect(calls()).greaterThan(0)
    await assert.rejects(
      prepare({ ...again, run: { ...RUN, countInBoth: false } }, [earlier]),
      {
        status: 400,
        message: 'A recalculation keeps the leagues of its preview'
      }
    )
    // Eastside's administrator no more.
    mock.restoreAll()
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    mock.method(reschedules, 'gamesToReschedule', async () => [])
    administers('lea_west')
    await assert.rejects(prepare(again, [earlier]), {
      status: 403,
      message: 'Only an administrator of Eastside can schedule it'
    })
  })
})
