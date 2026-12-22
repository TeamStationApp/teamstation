import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import type { TeamStationClient } from '../../common/api'
import type {
  CrossGroup,
  CrossSchedule,
  ScheduleSetup
} from '../../common/divisionScheduling'
import type { SeasonSummary } from '../../common/seasons'
import { TEAM_TINTS } from '../../common/teamTints'
import {
  addRunLeague,
  chooseRunSeason,
  clearRunLeft,
  hasRunRoom,
  markLeagueChanged,
  openSchedulerRun,
  readRunLeagues,
  readSchedulerRun,
  removeRunLeague,
  RUN_SAVE_MS,
  runSeasonOf,
  schedulerRun
} from './schedulerRun'

const WEST = 'lea_west'
const EAST = 'lea_east'
const NORTH = 'lea_north'

const pause = async (ms = 5): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

function season(id: string, year: number): SeasonSummary {
  return {
    id,
    name: `Season ${year}`,
    startsOn: `${year}-01-01`,
    endsOn: `${year}-12-31`,
    timezone: 'UTC',
    leagueId: EAST,
    divisions: []
  }
}
const THIS_YEAR = new Date().getFullYear()
/** Each league's current season, then its last one. */
const SEASONS = [
  season('szn_now', THIS_YEAR),
  season('szn_past', THIS_YEAR - 1)
]

const group = (id: string, ...divisionIds: string[]): CrossGroup => ({
  id,
  name: id,
  tint: TEAM_TINTS[0],
  divisionIds,
  interleagueGames: 2,
  exhibition: false
})

/**
 * A server of three leagues, each with a Majors and a Minors in each season,
 * their ids naming the league and the season: `lea_east/szn_now/majors`.
 */
function server(stored?: CrossSchedule): {
  client: TeamStationClient
  /** Each setup read: its league and season. */
  reads: string[]
  saved: CrossSchedule[]
  control: {
    /** The league that has no season. */
    none?: string
    failSave: boolean
    failSetup: boolean
    holdSave?: Promise<void>
    run?: CrossSchedule
    /** The leagues its reader administers no more. */
    left?: string[]
  }
} {
  const reads: string[] = []
  const saved: CrossSchedule[] = []
  const control = {
    none: undefined as string | undefined,
    failSave: false,
    failSetup: false,
    holdSave: undefined as Promise<void> | undefined,
    run: stored,
    left: undefined as string[] | undefined
  }
  const client = {
    scheduleSetup: async (
      leagueId: string,
      { seasonId }: { seasonId?: string | null } = {}
    ) => {
      reads.push(`${leagueId} ${String(seasonId)}`)
      if (control.failSetup) throw new Error('down')
      await pause(1)
      return {
        leagueId,
        divisions: ['majors', 'minors'].map(name => ({
          id: `${leagueId}/${String(seasonId)}/${name}`
        })),
        fields: [],
        ...(leagueId === WEST
          ? {
              crossSchedule: control.run ?? {
                leagues: [],
                groups: [],
                countInBoth: true
              },
              ...(control.left == null ? {} : { leftLeagueIds: control.left })
            }
          : {})
      } as unknown as ScheduleSetup
    },
    seasons: async (leagueId: string) => ({
      seasons: leagueId === control.none ? [] : SEASONS,
      more: false
    }),
    leagueBrief: async (id: string) => ({
      group: {
        name: `Named ${id}`,
        imageUrl: 'https://media.example/logo.png',
        locality: { city: 'Demo City', region: 'Ohio', country: 'US' }
      }
    }),
    saveCrossSchedule: async (_leagueId: string, value: CrossSchedule) => {
      await control.holdSave
      if (control.failSave) throw new Error('down')
      saved.push(value)
      control.run = value
      return value
    }
  } as unknown as TeamStationClient
  return { client, reads, saved, control }
}

const found = (leagueId: string): Parameters<typeof addRunLeague>[2] => ({
  leagueId,
  name: leagueId,
  imageUrl: null,
  detail: 'Demo City, OH'
})
const seasonsOf = (client: TeamStationClient): unknown[] =>
  schedulerRun(client, WEST).leagues.map(({ leagueId, seasonId }) => [
    leagueId,
    seasonId
  ])

describe('the run of a league’s next schedule', () => {
  afterEach(async () => {
    // Whatever a case left to be saved goes out in it, not in the next.
    await pause(RUN_SAVE_MS + 50)
  })

  it('takes in a league in its current season, reads its setup once, and saves the run once it rests', async () => {
    const { client, reads, saved } = server()
    await readSchedulerRun(client, WEST, 'szn_now')
    expect(addRunLeague(client, WEST, found(EAST))).equals(true)
    // Neither twice, nor the run's own league.
    expect(addRunLeague(client, WEST, found(EAST))).equals(false)
    expect(addRunLeague(client, WEST, found(WEST))).equals(false)
    await pause(20)
    expect(addRunLeague(client, WEST, found(NORTH))).equals(true)
    await pause(20)
    expect(seasonsOf(client)).deep.equals([
      [EAST, 'szn_now'],
      [NORTH, 'szn_now']
    ])
    expect(reads).deep.equals([
      `${WEST} szn_now`,
      `${EAST} szn_now`,
      `${NORTH} szn_now`
    ])
    expect(saved).deep.equals([])
    await pause(RUN_SAVE_MS + 30)
    expect(saved).deep.equals([
      {
        leagues: [
          { leagueId: EAST, seasonId: 'szn_now' },
          { leagueId: NORTH, seasonId: 'szn_now' }
        ],
        groups: [],
        countInBoth: true
      }
    ])
  })

  it('lets go of a league left with no season, and of its divisions, and saves that', async () => {
    const { client, control, reads, saved } = server({
      leagues: [EAST, NORTH].map(leagueId => ({
        leagueId,
        seasonId: 'szn_now'
      })),
      groups: [
        group('gone', `${WEST}/szn_now/majors`, `${EAST}/szn_now/majors`)
      ],
      countInBoth: true
    })
    await readSchedulerRun(client, WEST, 'szn_now')
    control.none = EAST
    readRunLeagues(client, WEST)
    await pause(20)
    expect(seasonsOf(client)).deep.equals([[NORTH, 'szn_now']])
    expect(schedulerRun(client, WEST).groups).deep.equals([])
    // It says so until the screen has.
    expect(schedulerRun(client, WEST).left).equals(
      `Named ${EAST} left this schedule: it has no season.`
    )
    clearRunLeft(client, WEST)
    expect(schedulerRun(client, WEST).left).equals('')
    // A screen of it opened by its address finds it gone too.
    expect(await runSeasonOf(client, WEST, EAST, 'szn_now')).equals(undefined)
    // Added when nobody said it has none, it leaves as well.
    addRunLeague(client, WEST, found(EAST))
    await pause(20)
    expect(seasonsOf(client)).deep.equals([[NORTH, 'szn_now']])
    expect(reads).not.include(`${EAST} undefined`)
    await pause(RUN_SAVE_MS + 30)
    expect(saved.at(-1)).deep.equals({
      leagues: [{ leagueId: NORTH, seasonId: 'szn_now' }],
      groups: [],
      countInBoth: true
    })
  })

  it('shows an added league’s setup without waiting for its name, and names it as that is read', async () => {
    const { client } = server({
      leagues: [{ leagueId: EAST, seasonId: 'szn_now' }],
      groups: [],
      countInBoth: true
    })
    let answer = (): void => undefined
    const brief = client.leagueBrief.bind(client)
    client.leagueBrief = async id => {
      await new Promise<void>(resolve => {
        answer = resolve
      })
      return await brief(id)
    }
    await readSchedulerRun(client, WEST, 'szn_now')
    readRunLeagues(client, WEST)
    await pause(20)
    const league = (): unknown => {
      const [{ name, detail, setup }] = schedulerRun(client, WEST).leagues
      return { name, detail, read: setup != null }
    }
    expect(league()).deep.equals({ name: '', detail: '', read: true })
    answer()
    await pause()
    expect(league()).deep.equals({
      name: `Named ${EAST}`,
      detail: 'Demo City, Ohio, US',
      read: true
    })
  })

  it('takes in the setup it read beside the seasons only once the league is known to have one', async () => {
    for (const has of [true, false]) {
      const { client, reads } = server()
      let say: (has: boolean) => void = () => undefined
      const read = readSchedulerRun(
        client,
        WEST,
        'szn_now',
        new Promise(resolve => {
          say = resolve
        })
      )
      await pause()
      expect(reads).deep.equals([`${WEST} szn_now`])
      // A screen of the run opened while it is out waits for the same read.
      const opened = has ? openSchedulerRun(client, WEST, 'szn_now') : undefined
      await pause(20)
      expect(reads).deep.equals([`${WEST} szn_now`])
      expect(schedulerRun(client, WEST).loaded).equals(false)
      say(has)
      expect((await read)?.leagueId).equals(has ? WEST : undefined)
      await opened
      expect(schedulerRun(client, WEST).loaded).equals(has)
      expect(reads).length(1)
    }
  })

  it('saves one change at a time, the latest state after the one on its way', async () => {
    const { client, control, saved } = server()
    await readSchedulerRun(client, WEST, 'szn_now')
    let release = (): void => undefined
    control.holdSave = new Promise(resolve => {
      release = resolve
    })
    addRunLeague(client, WEST, found(EAST))
    await pause(RUN_SAVE_MS + 30)
    addRunLeague(client, WEST, found(NORTH))
    await pause(20)
    chooseRunSeason(client, WEST, NORTH, 'szn_past')
    await pause(RUN_SAVE_MS + 30)
    expect(saved).deep.equals([])
    release()
    await pause(20)
    expect(
      saved.map(run => run.leagues.map(league => league.seasonId))
    ).deep.equals([['szn_now'], ['szn_now', 'szn_past']])
  })

  it('reads the saved run back, named, and an added league again only once it is marked changed', async () => {
    const { client, reads } = server({
      leagues: [{ leagueId: EAST, seasonId: 'szn_past' }],
      groups: [],
      countInBoth: false
    })
    await openSchedulerRun(client, WEST, 'szn_now')
    // Opened again, it is already here.
    await openSchedulerRun(client, WEST, 'szn_now')
    readRunLeagues(client, WEST)
    readRunLeagues(client, WEST)
    await pause(20)
    const { leagues, countInBoth, loaded } = schedulerRun(client, WEST)
    expect([loaded, countInBoth]).deep.equals([true, false])
    expect(leagues[0]).deep.include({
      name: `Named ${EAST}`,
      detail: 'Demo City, Ohio, US',
      seasonId: 'szn_past',
      error: ''
    })
    const once = [`${WEST} szn_now`, `${EAST} szn_past`]
    expect(reads).deep.equals(once)
    // Shown again, and its own setup read again: nothing for the other.
    await readSchedulerRun(client, WEST, 'szn_now')
    readRunLeagues(client, WEST)
    await pause(20)
    expect(reads).deep.equals([...once, `${WEST} szn_now`])
    // A league in no run marks nothing.
    markLeagueChanged(client, NORTH)
    expect(schedulerRun(client, WEST).marks).equals(0)
    markLeagueChanged(client, EAST)
    expect(schedulerRun(client, WEST).marks).equals(1)
    readRunLeagues(client, WEST)
    await pause(20)
    readRunLeagues(client, WEST)
    await pause(20)
    expect(reads.slice(3)).deep.equals([`${EAST} szn_past`])
    // As the screen first opens, every one.
    readRunLeagues(client, WEST, { fresh: true })
    await pause(20)
    expect(reads.slice(4)).deep.equals([`${EAST} szn_past`])
  })

  it('takes a league’s divisions out of every group with it, and dissolves a group left with one', async () => {
    const majors = (league: string): string => `${league}/szn_now/majors`
    const minors = (league: string): string => `${league}/szn_now/minors`
    const { client, saved } = server({
      leagues: [EAST, NORTH].map(leagueId => ({
        leagueId,
        seasonId: 'szn_now'
      })),
      groups: [
        group('three', majors(WEST), majors(EAST), majors(NORTH)),
        group('two', minors(WEST), minors(EAST))
      ],
      countInBoth: true
    })
    await readSchedulerRun(client, WEST, 'szn_now')
    readRunLeagues(client, WEST)
    await pause(20)
    expect(schedulerRun(client, WEST).groups).length(2)
    removeRunLeague(client, WEST, EAST)
    expect(schedulerRun(client, WEST).groups).deep.equals([
      group('three', majors(WEST), majors(NORTH))
    ])
    // One it does not hold changes nothing.
    removeRunLeague(client, WEST, EAST)
    // Another season of a league has other divisions.
    chooseRunSeason(client, WEST, NORTH, 'szn_past')
    expect(schedulerRun(client, WEST).groups).deep.equals([])
    await pause(RUN_SAVE_MS + 30)
    expect(saved).deep.equals([
      {
        leagues: [{ leagueId: NORTH, seasonId: 'szn_past' }],
        groups: [],
        countInBoth: true
      }
    ])
  })

  it('drops a member outside the run’s seasons once every league is read, and saves the result', async () => {
    const { client, saved } = server({
      leagues: [{ leagueId: EAST, seasonId: 'szn_now' }],
      groups: [
        group('kept', `${WEST}/szn_now/majors`, `${EAST}/szn_now/majors`),
        // The run's own league is on this season, not last season's.
        group('gone', `${WEST}/szn_past/minors`, `${EAST}/szn_now/minors`)
      ],
      countInBoth: true
    })
    await readSchedulerRun(client, WEST, 'szn_now')
    // Until Eastside is read, nobody can say.
    expect(schedulerRun(client, WEST).groups).length(2)
    readRunLeagues(client, WEST)
    await pause(20)
    expect(schedulerRun(client, WEST).groups.map(item => item.id)).deep.equals([
      'kept'
    ])
    await pause(RUN_SAVE_MS + 30)
    expect(saved.at(-1)?.groups.map(item => item.id)).deep.equals(['kept'])
  })

  it('schedules the current season of a league whose season is gone', async () => {
    const { client, reads } = server({
      leagues: [{ leagueId: EAST, seasonId: 'szn_deleted' }],
      groups: [],
      countInBoth: true
    })
    await readSchedulerRun(client, WEST, 'szn_now')
    readRunLeagues(client, WEST)
    await pause(20)
    expect(seasonsOf(client)).deep.equals([[EAST, 'szn_now']])
    expect(reads.at(-1)).equals(`${EAST} szn_now`)
    expect(schedulerRun(client, WEST).leagues[0].error).equals('')
  })

  it('says what could not be read or saved, keeps the change, and sends it before the next read', async () => {
    const { client, control, saved } = server()
    await readSchedulerRun(client, WEST, 'szn_now')
    control.failSave = true
    control.failSetup = true
    addRunLeague(client, WEST, found(EAST))
    await pause(RUN_SAVE_MS + 30)
    expect(schedulerRun(client, WEST).leagues[0].error).includes(
      'could not load'
    )
    expect(schedulerRun(client, WEST).error).includes('could not be saved')
    // Read while it still cannot be saved, the change stays.
    control.failSetup = false
    await readSchedulerRun(client, WEST, 'szn_now')
    expect(seasonsOf(client)).deep.equals([[EAST, 'szn_now']])
    control.failSave = false
    await readSchedulerRun(client, WEST, 'szn_now')
    readRunLeagues(client, WEST)
    await pause(20)
    expect(saved).length(1)
    expect(schedulerRun(client, WEST).error).equals('')
    expect(schedulerRun(client, WEST).leagues[0].error).equals('')
  })

  it('takes in what another device saved, and lets go of what it took out', async () => {
    const { client, control } = server({
      leagues: [{ leagueId: EAST, seasonId: 'szn_now' }],
      groups: [],
      countInBoth: true
    })
    await readSchedulerRun(client, WEST, 'szn_now')
    readRunLeagues(client, WEST)
    await pause(20)
    control.run = {
      leagues: [
        { leagueId: NORTH, seasonId: 'szn_now' },
        { leagueId: EAST, seasonId: 'szn_past' }
      ],
      groups: [],
      countInBoth: false
    }
    await readSchedulerRun(client, WEST, 'szn_now')
    const { leagues, countInBoth } = schedulerRun(client, WEST)
    expect(countInBoth).equals(false)
    expect(leagues.map(league => league.leagueId)).deep.equals([NORTH, EAST])
    // Eastside keeps its name, and waits for its other season's setup.
    expect(leagues[1].name).equals(`Named ${EAST}`)
    expect(leagues[1].setup).equals(undefined)
  })

  it('says once that a league its reader no longer administers left', async () => {
    const { client, control } = server({
      leagues: [{ leagueId: EAST, seasonId: 'szn_now' }],
      groups: [],
      countInBoth: true
    })
    await readSchedulerRun(client, WEST, 'szn_now')
    readRunLeagues(client, WEST)
    await pause(20)
    control.run = { leagues: [], groups: [], countInBoth: true }
    control.left = [EAST, NORTH]
    await readSchedulerRun(client, WEST, 'szn_now')
    expect(schedulerRun(client, WEST).leagues).deep.equals([])
    // Northside was never read here, so it has no name to give.
    expect(schedulerRun(client, WEST).left).equals(
      `Named ${EAST} left this schedule: you no longer administer it. A league you don’t administer was left out of this schedule.`
    )
    clearRunLeft(client, WEST)
    await readSchedulerRun(client, WEST, 'szn_now')
    expect(schedulerRun(client, WEST).left).equals('')
  })

  it('holds eight leagues, its own included', async () => {
    const { client } = server()
    await readSchedulerRun(client, WEST, 'szn_now')
    for (let index = 0; index < 7; index++)
      expect(addRunLeague(client, WEST, found(`lea_${index}`))).equals(true)
    expect(hasRunRoom(schedulerRun(client, WEST))).equals(false)
    expect(addRunLeague(client, WEST, found('lea_7'))).equals(false)
    await pause(20)
  })

  it('tells a screen opened by its address the season of an added league, and that another is not in the run', async () => {
    const { client } = server({
      leagues: [{ leagueId: EAST, seasonId: 'szn_past' }],
      groups: [],
      countInBoth: true
    })
    expect(await runSeasonOf(client, WEST, EAST, 'szn_now')).equals('szn_past')
    expect(await runSeasonOf(client, WEST, NORTH, 'szn_now')).equals(undefined)
    addRunLeague(client, WEST, found(NORTH))
    // Asked before its seasons are read, it is on its current one.
    expect(await runSeasonOf(client, WEST, NORTH, 'szn_now')).equals('szn_now')
  })

  it('waits, for a screen opened by its address, for the read that took the place of its own', async () => {
    const stored = {
      leagues: [{ leagueId: EAST, seasonId: 'szn_past' }],
      groups: [],
      countInBoth: true
    }
    // The screen under it reads the run too, in the same season or another.
    for (const under of ['szn_now', undefined]) {
      const { client, reads } = server(stored)
      const opened = openSchedulerRun(client, WEST, 'szn_now')
      await readSchedulerRun(client, WEST, under)
      const { loaded, leagues } = await opened
      expect(loaded).equals(true)
      expect(leagues.map(league => league.leagueId)).deep.equals([EAST])
      expect(reads).deep.equals([`${WEST} szn_now`, `${WEST} ${String(under)}`])
    }
    // That read fails before its own is answered: it reads the run again.
    const { client, control, reads } = server(stored)
    const opened = openSchedulerRun(client, WEST, 'szn_now')
    // The first read is on its way once it has been asked for.
    await Promise.resolve()
    control.failSetup = true
    let failed = false
    await readSchedulerRun(client, WEST, 'szn_now').catch(() => {
      failed = true
    })
    control.failSetup = false
    expect(failed).equals(true)
    expect((await opened).leagues.map(league => league.leagueId)).deep.equals([
      EAST
    ])
    expect(reads).length(3)
    // And one that keeps failing is said, not waited for.
    const down = server(stored)
    down.control.failSetup = true
    let said = ''
    await openSchedulerRun(down.client, WEST, 'szn_now').catch(
      (failure: unknown) => {
        said = String(failure)
      }
    )
    expect(said).equals('Error: down')
  })
})
