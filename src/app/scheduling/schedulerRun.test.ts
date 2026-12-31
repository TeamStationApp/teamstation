import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import type { TeamStationClient } from '../../common/api'
import type {
  CrossGroup,
  CrossSchedule,
  ScheduleSetup
} from '../../common/divisionScheduling'
import { asPracticeSettings } from '../../common/practiceSettings'
import type { SeasonSummary } from '../../common/seasons'
import { TEAM_TINTS } from '../../common/teamTints'
import { savePracticeDraft } from '../screens/practiceSettingsWrites'
import {
  addRunLeague,
  changeRunGroup,
  changeRunSetup,
  chooseRunSeason,
  clearRunLeft,
  groupRunDivisions,
  hasRunRoom,
  markLeagueChanged,
  openSchedulerRun,
  readRunLeagues,
  readSchedulerRun,
  removeRunLeague,
  RUN_SAVE_MS,
  runGroupsSettled,
  runSeasonOf,
  schedulerRun,
  setRunCountInBoth,
  ungroupRunDivision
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
  interleagueGames: Object.fromEntries(divisionIds.map(id => [id, 2])),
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
    holdSettings?: Promise<void>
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
    holdSettings: undefined as Promise<void> | undefined,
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
    scheduleSettings: async (divisionId: string) => {
      await control.holdSettings
      reads.push(`settings ${divisionId}`)
      return {
        divisionId,
        saved: true,
        settings: { fieldSize: '50/70', gameMinutes: 90, bufferMinutes: 10 }
      }
    },
    saveScheduleSettings: async (divisionId: string, settings: unknown) => {
      reads.push(`saved ${divisionId} ${JSON.stringify(settings)}`)
      return { divisionId, saved: true, settings }
    },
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

  describe('a change made around a save', () => {
    /**
     * A run with a first change's save on its way. Each save waits to land,
     * and `sent` says whether each counted its games in both leagues.
     */
    async function saving(): Promise<{
      set: (value: boolean) => void
      sent: boolean[]
      land: (fails?: boolean) => void
      read: () => Promise<unknown>
      error: () => string
    }> {
      const { client } = server()
      const sent: boolean[] = []
      const held: Array<(fails: boolean) => void> = []
      client.saveCrossSchedule = async (_id, run, seasonId) => {
        // The season on show, by which the server keeps the others' groups.
        expect(seasonId).equals('szn_now')
        sent.push(run.countInBoth)
        await new Promise<void>((resolve, reject) => {
          held.push(fails => {
            if (fails) reject(new Error('down'))
            else resolve()
          })
        })
        return run
      }
      const read = async (): Promise<unknown> =>
        await readSchedulerRun(client, WEST, 'szn_now')
      await read()
      const set = (value: boolean): void => {
        setRunCountInBoth(client, WEST, value)
      }
      set(false)
      await rest()
      expect(sent).deep.equals([false])
      return {
        set,
        sent,
        land: (fails = false) => {
          held.shift()?.(fails)
        },
        read,
        error: () => schedulerRun(client, WEST).error
      }
    }
    const rest = async (): Promise<void> => {
      await pause(RUN_SAVE_MS + 30)
    }

    it('is saved after one that the save on its way took along, with nothing left to save when it rests', async () => {
      const { set, sent, land } = await saving()
      set(true)
      land()
      await pause()
      expect(sent).deep.equals([false, true])
      land()
      await rest()
      set(false)
      await rest()
      expect(sent).deep.equals([false, true, false])
    })

    it('is saved whenever it is made as the last save ends, and so is the next', async () => {
      const orders = Array.from({ length: 12 }, async (_, turns) => {
        const { set, sent, land } = await saving()
        land()
        for (let turn = 0; turn < turns; turn++) await Promise.resolve()
        set(true)
        // The save on its way takes it along, or it waits for its own.
        await pause()
        land()
        await rest()
        land()
        await pause()
        set(false)
        await rest()
        return sent
      })
      for (const sent of await Promise.all(orders))
        expect(sent).deep.equals([false, true, false])
    })

    it('is sent before the run is read by the next screen, whatever was saved before', async () => {
      const { set, sent, land, read } = await saving()
      set(true)
      land()
      await pause()
      land()
      await rest()
      // Its screen is left before the change has rested.
      set(false)
      let answered = false
      const reading = read().then(() => {
        answered = true
      })
      await pause(20)
      expect([sent, answered]).deep.equals([[false, true, false], false])
      land()
      await reading
      expect(answered).equals(true)
    })

    it('is tried itself when the save it was made during fails', async () => {
      const { set, sent, land, error } = await saving()
      set(true)
      await rest()
      land(true)
      await pause()
      expect([sent, error()]).deep.equals([[false, true], ''])
      // Failing too, it waits for the next change, which clears the error.
      land(true)
      await rest()
      expect(sent).length(2)
      expect(error()).includes('could not be saved')
      set(false)
      await rest()
      land()
      await pause()
      expect([sent, error()]).deep.equals([[false, true, false], ''])
    })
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

  it('reads an added league once the practice saves on their way have landed, one that failed among them', async () => {
    const { client, reads } = server({
      leagues: [{ leagueId: EAST, seasonId: 'szn_now' }],
      groups: [],
      countInBoth: true
    })
    const saves: Array<(failure?: Error) => void> = []
    client.savePracticeSettings = async (_id, draft) => {
      await new Promise<void>((resolve, reject) => {
        saves.push(failure => {
          if (failure == null) resolve()
          else reject(failure)
        })
      })
      return draft
    }
    await readSchedulerRun(client, WEST, 'szn_now')
    reads.length = 0
    for (const failure of [undefined, new Error('down')]) {
      savePracticeDraft(client, 'sea_e', asPracticeSettings({})).then(
        () => {
          markLeagueChanged(client, EAST)
        },
        () => undefined
      )
      readRunLeagues(client, WEST, { fresh: true })
      await pause(20)
      expect(reads).deep.equals([])
      saves.pop()?.(failure)
      await pause(20)
      // What the save marked is in that answer: it is not read again.
      readRunLeagues(client, WEST)
      await pause(20)
      expect(reads).deep.equals([`${EAST} szn_now`])
      reads.length = 0
    }
  })

  it('reads a league again on the next return after a read of it failed, its old setup on show meanwhile', async () => {
    const { client, reads, control } = server({
      leagues: [{ leagueId: EAST, seasonId: 'szn_now' }],
      groups: [],
      countInBoth: true
    })
    await readSchedulerRun(client, WEST, 'szn_now')
    readRunLeagues(client, WEST)
    await pause(20)
    const [{ setup }] = schedulerRun(client, WEST).leagues
    expect(setup?.leagueId).equals(EAST)
    markLeagueChanged(client, EAST)
    const { marks } = schedulerRun(client, WEST)
    control.failSetup = true
    readRunLeagues(client, WEST)
    await pause(20)
    const [failed] = schedulerRun(client, WEST).leagues
    expect(failed.error).equals('This league could not load. Try again.')
    expect(failed.setup).equals(setup)
    // Not by itself: a screen reads the leagues again when it is told to.
    expect(schedulerRun(client, WEST).marks).equals(marks)
    control.failSetup = false
    reads.length = 0
    readRunLeagues(client, WEST)
    await pause(20)
    readRunLeagues(client, WEST)
    await pause(20)
    expect(reads).deep.equals([`${EAST} szn_now`])
    expect(schedulerRun(client, WEST).leagues[0].error).equals('')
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

  describe('opened on another season', () => {
    /** Westside's groups in each season, one of its own two divisions. */
    const grouped = (id: string): CrossGroup =>
      group(id, `${WEST}/${id}/majors`, `${WEST}/${id}/minors`)
    /** A group of the added leagues' divisions alone, in every season. */
    const SHARED = group(
      'shared',
      `${EAST}/szn_now/majors`,
      `${NORTH}/szn_now/majors`
    )
    interface Held {
      failSave: boolean
      /** Holds the answers to reads, and to saves. */
      hold?: Promise<void>
      holdSave?: Promise<void>
    }
    /**
     * A server that keeps each season's own groups apart, as ours does. With
     * `added`, the run has two more leagues and a group of theirs, which
     * every season shows as it was last saved.
     */
    function seasonal(added = false): {
      client: TeamStationClient
      control: Held
      reads: string[]
      /** Each save: its season, and its groups by name. */
      sent: Array<[unknown, string[]]>
      shown: () => string[]
    } {
      const { client, reads } = server()
      const control: Held = { failSave: false }
      const sent: Array<[unknown, string[]]> = []
      let shared = added ? [SHARED] : []
      const read = client.scheduleSetup.bind(client)
      client.scheduleSetup = async (leagueId, options) => {
        const crossSchedule = {
          leagues: (added ? [EAST, NORTH] : []).map(id => ({
            leagueId: id,
            seasonId: 'szn_now'
          })),
          groups: [grouped(String(options?.seasonId)), ...shared],
          countInBoth: true
        }
        const setup = await read(leagueId, options)
        await control.hold
        return { ...setup, crossSchedule }
      }
      client.saveCrossSchedule = async (_leagueId, run, seasonId) => {
        await control.holdSave
        if (control.failSave) throw new Error('down')
        sent.push([seasonId, run.groups.map(({ name }) => name)])
        shared = run.groups.filter(({ id }) => id === SHARED.id)
        return run
      }
      return {
        client,
        control,
        reads,
        sent,
        shown: () => schedulerRun(client, WEST).groups.map(({ name }) => name)
      }
    }
    /** A promise, and what ends it. */
    function holding(): { until: Promise<void>; release: () => void } {
      let release = (): void => undefined
      const until = new Promise<void>(resolve => {
        release = resolve
      })
      return {
        until,
        release: () => {
          release()
        }
      }
    }

    it('shows and saves that season’s groups while a league’s seasons could not be read', async () => {
      const { client, sent, shown } = seasonal()
      client.seasons = async () => {
        throw new Error('down')
      }
      await readSchedulerRun(client, WEST, 'szn_now')
      addRunLeague(client, WEST, found(EAST))
      await pause(RUN_SAVE_MS + 30)
      expect(seasonsOf(client)).deep.equals([[EAST, undefined]])
      expect(shown()).deep.equals(['szn_now'])
      await readSchedulerRun(client, WEST, 'szn_past')
      expect(shown()).deep.equals(['szn_past'])
      // The league waits in the run as it did.
      expect(seasonsOf(client)).deep.equals([[EAST, undefined]])
      setRunCountInBoth(client, WEST, false)
      await pause(RUN_SAVE_MS + 30)
      removeRunLeague(client, WEST, EAST)
      await pause(RUN_SAVE_MS + 30)
      expect(sent).deep.equals([
        ['szn_now', ['szn_now']],
        ['szn_past', ['szn_past']],
        ['szn_past', ['szn_past']]
      ])
    })

    it('shows and saves that season’s groups after a save that was refused', async () => {
      const { client, control, sent, shown } = seasonal()
      await readSchedulerRun(client, WEST, 'szn_now')
      control.failSave = true
      changeRunGroup(client, WEST, 'szn_now', { name: 'Majors' })
      await pause(RUN_SAVE_MS + 30)
      await readSchedulerRun(client, WEST, 'szn_past')
      expect(shown()).deep.equals(['szn_past'])
      control.failSave = false
      setRunCountInBoth(client, WEST, false)
      await pause(RUN_SAVE_MS + 30)
      expect(sent).deep.equals([['szn_past', ['szn_past']]])
    })

    it('saves a change made while that season is read in the season it was made in', async () => {
      const { client, control, sent, shown } = seasonal()
      await readSchedulerRun(client, WEST, 'szn_now')
      let answer = (): void => undefined
      control.hold = new Promise(resolve => {
        answer = resolve
      })
      const reading = readSchedulerRun(client, WEST, 'szn_past')
      await pause()
      changeRunGroup(client, WEST, 'szn_now', { name: 'Majors' })
      answer()
      await reading
      expect(sent).deep.equals([['szn_now', ['Majors']]])
      expect(shown()).deep.equals(['szn_past'])
      // Nothing is left to be saved over the season now on show.
      await pause(RUN_SAVE_MS + 30)
      expect(sent).length(1)
    })

    it('keeps a change made while that season is read to a group both seasons show', async () => {
      const { client, control, reads, sent, shown } = seasonal(true)
      await readSchedulerRun(client, WEST, 'szn_now')
      const first = holding()
      control.hold = first.until
      const reading = readSchedulerRun(client, WEST, 'szn_past')
      await pause()
      changeRunGroup(client, WEST, 'shared', { name: 'Once' })
      // Another as the run is read again: it is saved, and read, as well.
      const second = holding()
      control.hold = second.until
      first.release()
      await pause()
      changeRunGroup(client, WEST, 'shared', { name: 'Twice' })
      second.release()
      await reading
      expect(schedulerRun(client, WEST).seasonId).equals('szn_past')
      // The season's own groups are its own, and the shared one as changed.
      expect(shown()).deep.equals(['szn_past', 'Twice'])
      expect(reads.slice(1)).deep.equals(
        Array.from({ length: 3 }, () => `${WEST} szn_past`)
      )
      setRunCountInBoth(client, WEST, false)
      await pause(RUN_SAVE_MS + 30)
      expect(sent).deep.equals([
        ['szn_now', ['szn_now', 'Once']],
        ['szn_now', ['szn_now', 'Twice']],
        ['szn_past', ['szn_past', 'Twice']]
      ])
    })

    it('reads that season once more, and no further, when that change cannot be saved', async () => {
      const { client, control, reads, sent, shown } = seasonal(true)
      await readSchedulerRun(client, WEST, 'szn_now')
      control.failSave = true
      const reading = readSchedulerRun(client, WEST, 'szn_past')
      changeRunGroup(client, WEST, 'szn_now', { name: 'Majors' })
      await reading
      expect(reads).length(3)
      expect(shown()).deep.equals(['szn_past', 'shared'])
      expect(schedulerRun(client, WEST).error).includes('could not be saved')
      expect(sent).deep.equals([])
    })

    it('has a screen opened meanwhile wait until that change is saved and the season is on show', async () => {
      const { client, control, sent } = seasonal()
      await readSchedulerRun(client, WEST, 'szn_now')
      const save = holding()
      control.holdSave = save.until
      const reading = readSchedulerRun(client, WEST, 'szn_past')
      changeRunGroup(client, WEST, 'szn_now', { name: 'Majors' })
      let on: string | undefined
      const opened = openSchedulerRun(client, WEST, 'szn_past').then(() => {
        on = schedulerRun(client, WEST).seasonId
      })
      await pause(20)
      expect(on).equals(undefined)
      save.release()
      await Promise.all([reading, opened])
      expect(on).equals('szn_past')
      expect(sent).deep.equals([['szn_now', ['Majors']]])
    })

    it('stays on the season gone back to while that change was being saved', async () => {
      const { client, control, reads, sent, shown } = seasonal()
      await readSchedulerRun(client, WEST, 'szn_now')
      const save = holding()
      control.holdSave = save.until
      const reading = readSchedulerRun(client, WEST, 'szn_past')
      changeRunGroup(client, WEST, 'szn_now', { name: 'Majors' })
      await pause(20)
      const back = readSchedulerRun(client, WEST, 'szn_now')
      save.release()
      await Promise.all([reading, back])
      expect(schedulerRun(client, WEST).seasonId).equals('szn_now')
      expect(shown()).deep.equals(['szn_now'])
      expect(sent).deep.equals([['szn_now', ['Majors']]])
      // The season left is not read again.
      expect(reads).deep.equals([
        `${WEST} szn_now`,
        `${WEST} szn_past`,
        `${WEST} szn_now`
      ])
    })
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

  it('groups divisions at once, and reads the setups again only once what they play at is saved', async () => {
    const { client, control, reads, saved } = server({
      leagues: [{ leagueId: EAST, seasonId: 'szn_now' }],
      groups: [],
      countInBoth: true
    })
    await readSchedulerRun(client, WEST, 'szn_now')
    readRunLeagues(client, WEST)
    await pause(20)
    let release = (): void => undefined
    control.holdSettings = new Promise(resolve => {
      release = resolve
    })
    const [ours, theirs] = [WEST, EAST].map(id => `${id}/szn_now/majors`)
    // One alone is no group.
    await groupRunDivisions(client, WEST, [ours])
    expect(schedulerRun(client, WEST).groups).deep.equals([])
    const grouped = groupRunDivisions(client, WEST, [ours, theirs])
    expect(schedulerRun(client, WEST).groups).length(1)
    const again = readSchedulerRun(client, WEST, 'szn_now')
    const settled = runGroupsSettled(client, WEST)
    await pause(20)
    expect(reads.filter(read => read === `${WEST} szn_now`)).length(1)
    release()
    await Promise.all([grouped, again, settled])
    const played = JSON.stringify({
      fieldSize: '46/60',
      gameMinutes: 120,
      bufferMinutes: 15
    })
    expect(reads.slice(-5)).deep.equals([
      `settings ${ours}`,
      `settings ${theirs}`,
      `saved ${ours} ${played}`,
      `saved ${theirs} ${played}`,
      `${WEST} szn_now`
    ])
    const [{ id }] = schedulerRun(client, WEST).groups
    expect(schedulerRun(client, WEST).groups[0].interleagueGames).deep.equals({
      [ours]: 0,
      [theirs]: 0
    })
    // The division named takes its number, one of no division of the group
    // goes nowhere, and the other's stays.
    changeRunGroup(client, WEST, id, {
      name: 'Majors',
      interleagueGames: { [ours]: 3, sea_none: 9 }
    })
    changeRunGroup(client, WEST, 'grp_other', { name: 'Nobody' })
    setRunCountInBoth(client, WEST, false)
    await pause(RUN_SAVE_MS + 30)
    expect(saved.at(-1)).deep.include({ countInBoth: false })
    expect(saved.at(-1)?.groups[0]).deep.include({
      id,
      name: 'Majors',
      divisionIds: [ours, theirs],
      interleagueGames: { [ours]: 3, [theirs]: 0 }
    })
    // One that joins takes the number of the group's first division, and
    // takes it along as it goes.
    const minors = `${WEST}/szn_now/minors`
    await groupRunDivisions(client, WEST, [ours, minors])
    expect(schedulerRun(client, WEST).groups[0].interleagueGames).deep.equals({
      [ours]: 3,
      [theirs]: 0,
      [minors]: 3
    })
    ungroupRunDivision(client, WEST, minors)
    expect(schedulerRun(client, WEST).groups).length(1)
    expect(schedulerRun(client, WEST).groups[0].interleagueGames).deep.equals({
      [ours]: 3,
      [theirs]: 0
    })
    ungroupRunDivision(client, WEST, ours)
    expect(schedulerRun(client, WEST).groups).deep.equals([])
  })

  it('holds thirty-two groups, each in a colour and with a name of its own', async () => {
    const { client } = server({
      leagues: [],
      groups: TEAM_TINTS.map((tint, index) => ({
        ...group(`g${index}`, `a${index}`, `b${index}`),
        name: `Group ${index + 2}`,
        tint
      })).slice(1),
      countInBoth: true
    })
    // Nothing of these leagues is read: no division is known to be gone.
    client.scheduleSetup = async leagueId =>
      ({
        leagueId,
        divisions: Array.from({ length: 32 }, (_, n) => [
          { id: `a${n}` },
          { id: `b${n}` },
          { id: `c${n}` }
        ]).flat(),
        fields: [],
        crossSchedule: {
          leagues: [],
          groups: TEAM_TINTS.slice(1).map((tint, index) => ({
            ...group(`g${index}`, `a${index}`, `b${index}`),
            name: `Group ${index + 2}`,
            tint
          })),
          countInBoth: true
        }
      }) as unknown as ScheduleSetup
    await readSchedulerRun(client, WEST, 'szn_now')
    await groupRunDivisions(client, WEST, ['c1', 'c2'])
    // Thirty-one were there, named 2 to 32.
    expect(schedulerRun(client, WEST).groups.at(-1)).deep.include({
      name: 'Group 33',
      tint: TEAM_TINTS[0]
    })
    let refused: unknown
    await groupRunDivisions(client, WEST, ['c3', 'c4']).catch(
      (error: unknown) => {
        refused = error
      }
    )
    expect(String(refused)).includes('at most 32 division groups')
  })

  it('keeps what was saved here of an added league over a read already on its way', async () => {
    const { client } = server({
      leagues: [{ leagueId: EAST, seasonId: 'szn_now' }],
      groups: [],
      countInBoth: true
    })
    const chosen = (): unknown =>
      schedulerRun(client, WEST).leagues[0].setup?.divisionIds
    await readSchedulerRun(client, WEST, 'szn_now')
    readRunLeagues(client, WEST)
    await pause(20)
    const choose = (id: string): void => {
      changeRunSetup(client, WEST, EAST, setup => ({
        ...setup,
        divisionIds: [id]
      }))
    }
    choose('one')
    expect(chosen()).deep.equals(['one'])
    readRunLeagues(client, WEST, { fresh: true })
    choose('two')
    expect(chosen()).deep.equals(['two'])
    await pause(20)
    expect(chosen()).deep.equals(['two'])
    // The next read is newer than either.
    readRunLeagues(client, WEST, { fresh: true })
    await pause(20)
    expect(chosen()).equals(undefined)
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

  it('saves a change made before the run is read once it is, over nothing of what was saved', async () => {
    const { client, saved } = server({
      leagues: [{ leagueId: EAST, seasonId: 'szn_past' }],
      groups: [
        group('kept', `${WEST}/szn_now/majors`, `${EAST}/szn_past/majors`)
      ],
      countInBoth: true
    })
    // A screen opened by an address with no season, and left before its read
    // is answered, still waits for the run, which the one under it now reads.
    const opened = openSchedulerRun(client, WEST, undefined)
    const read = readSchedulerRun(client, WEST, 'szn_now')
    setRunCountInBoth(client, WEST, false)
    await read
    const { loaded } = await opened
    expect(loaded).equals(true)
    expect(saved).deep.equals([])
    const { countInBoth, groups } = schedulerRun(client, WEST)
    expect([countInBoth, groups.map(({ id }) => id)]).deep.equals([
      false,
      ['kept']
    ])
    await pause(RUN_SAVE_MS + 30)
    expect(saved).deep.equals([
      {
        leagues: [{ leagueId: EAST, seasonId: 'szn_past' }],
        groups,
        countInBoth: false
      }
    ])
    // One that rests before the answer waits for it as well.
    const late = server({
      leagues: [{ leagueId: EAST, seasonId: 'szn_past' }],
      groups: [],
      countInBoth: true
    })
    setRunCountInBoth(late.client, WEST, false)
    await pause(RUN_SAVE_MS + 30)
    expect(late.saved).deep.equals([])
    await readSchedulerRun(late.client, WEST, 'szn_now')
    await pause(RUN_SAVE_MS + 30)
    expect(late.saved).deep.equals([
      {
        leagues: [{ leagueId: EAST, seasonId: 'szn_past' }],
        groups: [],
        countInBoth: false
      }
    ])
  })
})
