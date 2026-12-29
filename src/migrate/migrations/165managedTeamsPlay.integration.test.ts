import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import type { ParentAction, ParentEffect } from '../../common/groupLinks'
import { userIdOfGumbo } from '../../common/userId'
import { migrateDown, migrateUp } from '../runner'
import { type SchemaSnapshot, schemaSnapshot } from '../schemaSnapshot'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../testDatabase'
import { migration165ManagedTeamsPlay as migration } from './165managedTeamsPlay'
import { migrations as all } from './index'

const at = all.findIndex(m => m.name === migration.name)
const before165 = all.slice(0, at)
const through165 = all.slice(0, at + 1)

const LEAGUE = 'lea_165'
const SPRING = 'szn_165_spring'
const FALL = 'szn_165_fall'
/** Two divisions of one season, one of another, one of none, one of no league. */
const U10 = 'sea_165_u10'
const U12 = 'sea_165_u12'
const AUTUMN = 'sea_165_autumn'
const LOOSE = 'sea_165_loose'
const LONE = 'sea_165_lone'

/** Managed and playing nowhere; it once played in the season's other division. */
const HAWKS = 'tem_165_hawks'
/** Managed, and its participation ended. */
const OWLS = 'tem_165_owls'
/** Managed by a division of each season, and by one of no season. */
const JAYS = 'tem_165_jays'
/** Managed and playing already. */
const TERNS = 'tem_165_terns'
/** Managed by one division of a season and playing in the other. */
const CUBS = 'tem_165_cubs'
/** Managed by both divisions of a season, playing in neither. */
const CROWS = 'tem_165_crows'
/** Managed by both, playing in one. */
const TWINS = 'tem_165_twins'
/** Plays and nobody manages it. */
const FINCHES = 'tem_165_finches'
const MERGED = 'tem_165_merged'
const PLACEHOLDER = 'tem_165_placeholder'
const SENDER = userIdOfGumbo(901650)

const ALONE =
  'Only management permissions change. Competition memberships, rosters, games and results are preserved.'
const WARNING =
  'Changing a division’s league clears its umpire requirements, assignments, credits and custom umpire notes.'
const WARNED = `${WARNING} Competition memberships, rosters, games and results are preserved.`
const JOINS =
  'The team also plays in the division. Rosters, games and results are preserved.'
const MOVES =
  'The team stops playing in the division it leaves and plays in the one it joins. Rosters, games and results are preserved.'

const teamTo = (
  operation: 'attach' | 'detach',
  teamId: string,
  divisionId: string
): ParentAction => ({
  operation,
  child: { kind: 'team', id: teamId },
  parent: { kind: 'division', id: divisionId }
})
const divisionTo = (
  operation: 'attach' | 'detach',
  divisionId: string,
  seasonId?: string
): ParentAction => ({
  operation,
  child: { kind: 'division', id: divisionId },
  parent: { kind: 'league', id: LEAGUE },
  ...(seasonId == null ? {} : { seasonId })
})
const effectOf = ({
  child,
  parent,
  operation
}: ParentAction): ParentEffect => ({
  child,
  parent,
  operation
})

interface Case {
  id: string
  actions: ParentAction[]
  /** What the batch comes to: its actions, unless they undo each other. */
  effects?: ParentEffect[]
  status?: string
  before: string
  after: string
  /** The participation its review now says will end: the team and division. */
  ends?: [team: string, division: string]
}
const REQUESTS: Case[] = [
  {
    id: 'grq_165_attach',
    actions: [teamTo('attach', FINCHES, AUTUMN)],
    before: ALONE,
    after: JOINS
  },
  {
    id: 'grq_165_move',
    actions: [teamTo('detach', TERNS, U10), teamTo('attach', TERNS, U12)],
    before: ALONE,
    after: MOVES,
    ends: [TERNS, U10]
  },
  {
    id: 'grq_165_other_season',
    actions: [teamTo('detach', TERNS, U10), teamTo('attach', TERNS, AUTUMN)],
    before: ALONE,
    after: JOINS
  },
  {
    id: 'grq_165_league',
    actions: [divisionTo('attach', LONE), teamTo('attach', FINCHES, LONE)],
    before: WARNED,
    after: `${WARNING} ${JOINS}`
  },
  {
    // The division joins the season the team leaves the other division of.
    id: 'grq_165_league_move',
    actions: [
      divisionTo('attach', LONE, SPRING),
      teamTo('detach', TERNS, U10),
      teamTo('attach', TERNS, LONE)
    ],
    before: WARNED,
    after: `${WARNING} ${MOVES}`,
    ends: [TERNS, U10]
  },
  {
    // The division it joins leaves the season with its league.
    id: 'grq_165_league_left',
    actions: [
      divisionTo('detach', U12),
      teamTo('detach', TERNS, U10),
      teamTo('attach', TERNS, U12)
    ],
    before: WARNED,
    after: `${WARNING} ${JOINS}`
  },
  {
    // The division manages it already, so nothing of the batch has an effect.
    id: 'grq_165_again',
    actions: [teamTo('attach', CUBS, U10)],
    effects: [],
    before: ALONE,
    after: JOINS
  },
  {
    id: 'grq_165_undone',
    actions: [
      teamTo('attach', FINCHES, AUTUMN),
      teamTo('detach', FINCHES, AUTUMN)
    ],
    effects: [],
    before: ALONE,
    after: ALONE
  },
  {
    id: 'grq_165_detach',
    actions: [teamTo('detach', TERNS, U10)],
    before: ALONE,
    after: ALONE
  },
  {
    id: 'grq_165_division',
    actions: [divisionTo('attach', LONE)],
    before: WARNED,
    after: WARNED
  },
  {
    id: 'grq_165_accepted',
    actions: [teamTo('attach', FINCHES, AUTUMN)],
    status: 'accepted',
    before: ALONE,
    after: ALONE
  }
]
const termsOf = (
  each: Case,
  sentence: string,
  ends?: Case['ends']
): object => ({
  kind: 'parent',
  preview: {
    actions: each.actions,
    effects: each.effects ?? each.actions.map(effectOf),
    expected: {
      [`team:${FINCHES}`]: '["lea_165",[]]',
      ...(ends != null && { [`stopsPlaying:${ends.join(':')}`]: 'yes' })
    },
    explanation: [
      'Add Demo 10U as parent of Demo Finches',
      sentence,
      'Demo 10U reference time frame: Mar 1, 2027 – May 31, 2027 (UTC).'
    ]
  }
})

interface Participation {
  division: string
  team: string
  active: boolean
  joined: string
  /** The transaction that wrote the row: unchanged while nobody writes it. */
  xmin: string
}

describe('165: a team a division manages plays in it', function () {
  this.timeout(120000)
  const name = `teamstation_managed_play_${process.pid}_${Date.now()}`
  let admin: Pool | undefined
  let pool: Pool | undefined
  const notices: string[] = []
  /** What the migration itself printed. */
  const reported = (): string[] =>
    notices.filter(line => line.startsWith(migration.name))
  let heard: Array<{ t: string; g?: string[] }> = []
  let schema: SchemaSnapshot
  let earlier: Participation[]

  const live = (): Pool => {
    if (pool == null) throw new Error('no database')
    return pool
  }
  const rows = async <T>(text: string, values: unknown[] = []): Promise<T[]> =>
    (await live().query(text, values)).rows as T[]
  const participations = async (): Promise<Participation[]> =>
    await rows<Participation>(
      `select division_id as division, team_id as team, active,
        to_char(joined_at at time zone 'UTC', 'YYYY-MM-DD') as joined,
        xmin::text as xmin
      from division_teams order by team_id, division_id`
    )
  /** Where the team plays, and the divisions it once played in. */
  const playOf = async (
    team: string
  ): Promise<{ plays: string[]; left: string[] }> => {
    const mine = (await participations()).filter(row => row.team === team)
    const ids = (active: boolean): string[] =>
      mine.filter(row => row.active === active).map(row => row.division)
    return { plays: ids(true), left: ids(false) }
  }
  const storedTerms = async (): Promise<Map<string, unknown>> =>
    new Map(
      (
        await rows<{ id: string; terms: unknown }>(
          'select id, terms from group_requests'
        )
      ).map(row => [row.id, row.terms])
    )
  /** Runs `work`, and keeps what the bell and the open pages are told in it. */
  const hearing = async (work: () => Promise<unknown>): Promise<void> => {
    heard = []
    const listener = await live().connect()
    const hear = (message: { payload?: string }): void => {
      heard.push(JSON.parse(message.payload ?? '{}'))
    }
    listener.on('notification', hear)
    try {
      await listener.query('listen user_notices')
      await work()
      // A notice of an earlier commit is delivered before this answers.
      await listener.query('select 1')
      await listener.query('unlisten user_notices')
    } finally {
      listener.off('notification', hear)
      listener.release()
    }
  }

  before(async function () {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, before165)
    pool = new Pool({ connectionString: testDatabaseUrlOf(name), max: 4 })
    pool.on('connect', client => {
      client.on('notice', notice => notices.push(notice.message ?? ''))
    })
    await rows(
      `insert into users (id, display_name) values ($1, 'Synthetic sender')`,
      [SENDER]
    )
    await rows(`insert into leagues (id, name) values ($1, 'Demo League')`, [
      LEAGUE
    ])
    await rows(
      `insert into seasons (id, league_id, name, starts_on, ends_on, timezone)
      values ($1, $3, 'Demo Spring', '2027-03-01', '2027-05-31', 'UTC'),
        ($2, $3, 'Demo Fall', '2027-09-01', '2027-11-30', 'UTC')`,
      [SPRING, FALL, LEAGUE]
    )
    for (const [id, title, league, season] of [
      [U10, 'Demo 10U', LEAGUE, SPRING],
      [U12, 'Demo 12U', LEAGUE, SPRING],
      [AUTUMN, 'Demo Autumn', LEAGUE, FALL],
      [LOOSE, 'Demo Loose', LEAGUE, null],
      [LONE, 'Demo Lone', null, null]
    ]) {
      await rows(
        `insert into divisions (id, league_id, name, year, starts_on, ends_on, timezone)
        values ($1, $2, $3, 2027, '2027-03-01', '2027-05-31', 'UTC')`,
        [id, league, title]
      )
      await rows('update divisions set season_id = $2 where id = $1', [
        id,
        season
      ])
    }
    for (const [id, title] of [
      [HAWKS, 'Demo Hawks'],
      [OWLS, 'Demo Owls'],
      [JAYS, 'Demo Jays'],
      [TERNS, 'Demo Terns'],
      [CUBS, 'Demo Cubs'],
      [CROWS, 'Demo Crows'],
      [TWINS, 'Demo Twins'],
      [FINCHES, 'Demo Finches']
    ])
      await rows(
        'insert into teams (id, name, league_id) values ($1, $2, $3)',
        [id, title, LEAGUE]
      )
    await rows(
      `insert into teams (id, name, league_id, merged_into) values ($1, 'Demo Merged', $2, $3)`,
      [MERGED, LEAGUE, HAWKS]
    )
    await rows(
      `insert into teams (id, name, league_id, kind) values ($1, 'Demo Placeholder', $2, 'external')`,
      [PLACEHOLDER, LEAGUE]
    )
    // Only the database can make a managed team that does not play.
    await rows(
      `insert into division_team_parents (team_id, division_id)
      select team, division from unnest($1::text[], $2::text[])
        as pair (team, division)`,
      [
        [
          HAWKS,
          OWLS,
          JAYS,
          JAYS,
          JAYS,
          TERNS,
          CUBS,
          CROWS,
          CROWS,
          TWINS,
          TWINS,
          MERGED,
          PLACEHOLDER
        ],
        [U10, U10, U10, AUTUMN, LOOSE, U10, U10, U10, U12, U10, U12, U10, U10]
      ]
    )
    await rows(
      `insert into division_teams (team_id, division_id, active, joined_at) values
        ($1, $8, false, '2027-03-02'),
        ($2, $7, false, '2027-03-02'),
        ($3, $7, true, '2027-03-02'),
        ($4, $8, true, '2027-03-02'),
        ($5, $7, true, '2027-03-02'),
        ($6, $8, true, '2027-03-02')`,
      [HAWKS, OWLS, TERNS, CUBS, TWINS, FINCHES, U10, U12]
    )
    for (const each of REQUESTS)
      await rows(
        `insert into group_requests (id, kind, sender_id, sender_scope_type, sender_scope_id, terms, status, expires_at)
        values ($1, 'parent', $2, 'league', $3, $4, $5, now() + interval '7 days')`,
        [
          each.id,
          SENDER,
          LEAGUE,
          JSON.stringify(termsOf(each, each.before)),
          each.status ?? 'pending'
        ]
      )
    schema = await schemaSnapshot(live())
    earlier = await participations()
    notices.length = 0
    await hearing(async () => {
      expect((await migrateUp(live(), through165)).applied).deep.equals([
        migration.name
      ])
    })
  })
  after(async function () {
    await pool?.end()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })

  it('adds a managed team, and makes an ended participation active again', async function () {
    // Its other division of the season is one it left, which holds nothing up.
    expect(await playOf(HAWKS)).deep.equals({ plays: [U10], left: [U12] })
    expect(await playOf(OWLS)).deep.equals({ plays: [U10], left: [] })
    // The day it joined stays.
    expect(
      (await participations()).find(row => row.team === OWLS)?.joined
    ).equals('2027-03-02')
    // One division of each season, and one of none.
    expect(await playOf(JAYS)).deep.equals({
      plays: [AUTUMN, LOOSE, U10],
      left: []
    })
  })

  it('skips a team with another division of the season', async function () {
    expect(await playOf(CUBS)).deep.equals({ plays: [U12], left: [] })
    expect(await playOf(CROWS)).deep.equals({ plays: [], left: [] })
    expect(await playOf(TWINS)).deep.equals({ plays: [U10], left: [] })
  })

  it('leaves a merged team, a placeholder and a team nobody manages', async function () {
    expect(await playOf(MERGED)).deep.equals({ plays: [], left: [] })
    expect(await playOf(PLACEHOLDER)).deep.equals({ plays: [], left: [] })
    expect(await playOf(FINCHES)).deep.equals({ plays: [U12], left: [] })
    expect(
      await rows('select 1 from division_team_parents where team_id = $1', [
        FINCHES
      ])
    ).length(0)
  })

  it('does not write the row of a team that plays already', async function () {
    const now = await participations()
    for (const team of [TERNS, CUBS, TWINS, FINCHES])
      expect(
        now.filter(row => row.team === team),
        team
      ).deep.equals(earlier.filter(row => row.team === team))
  })

  it('reports how many it added and whom it skipped, by id and never by name', function () {
    expect(reported()).deep.equals([
      `${migration.name}: 5 participations added for managed teams; 4 skipped, each with another division of that season: ` +
        `${CROWS} in ${U10}, ${CROWS} in ${U12}, ${CUBS} in ${U10}, ${TWINS} in ${U12}`
    ])
    expect(notices.join('\n')).not.contains('Demo')
  })

  it('tells the pages of the teams that now play, and no bell', function () {
    expect(heard.filter(notice => notice.t === 'badge')).deep.equals([])
    expect([
      ...new Set(heard.flatMap(notice => notice.g ?? []))
    ]).to.have.members([HAWKS, OWLS, JAYS])
  })

  it('says in a pending request what accepting it does and ends, and changes no other term', async function () {
    const stored = await storedTerms()
    for (const each of REQUESTS)
      expect(stored.get(each.id), each.id).deep.equals(
        JSON.parse(JSON.stringify(termsOf(each, each.after, each.ends)))
      )
  })

  it('changes nothing when it runs again', async function () {
    const before = await participations()
    const terms = await storedTerms()
    const versions = 'select id, xmin::text as xmin from group_requests'
    const written = await rows(versions)
    notices.length = 0
    const client = await live().connect()
    try {
      await client.query('begin')
      await client.query(migration.up)
      await client.query('commit')
    } finally {
      client.release()
    }
    expect(await participations()).deep.equals(before)
    expect(await storedTerms()).deep.equals(terms)
    expect(await rows(versions)).to.have.deep.members(written)
    expect(reported()[0])
      .contains(': 0 participations added')
      .contains('4 skipped')
  })

  it('still checks a parent link that is added or changed', async function () {
    // The division has no league, and each team has one.
    for (const write of [
      `insert into division_team_parents (team_id, division_id) values ('${FINCHES}', '${LONE}')`,
      `update division_team_parents set division_id = '${LONE}' where team_id = '${TERNS}'`
    ]) {
      let refused = ''
      try {
        await rows(write)
      } catch (error) {
        refused = (error as Error).message
      }
      expect(refused, write).equals(
        'Parent divisions and team must share their league'
      )
    }
  })

  it('changes in the schema only when the parent links are checked, and going down leaves the rows', async function () {
    const before = await participations()
    const terms = await storedTerms()
    const always = 'AFTER INSERT OR DELETE OR UPDATE ON'
    const checks = (line: string): boolean =>
      line.includes(' creation_parents_consistent ')
    expect(schema.triggers.filter(checks).join()).contains(always)
    expect(await schemaSnapshot(live())).deep.equals({
      ...schema,
      triggers: schema.triggers.map(line =>
        checks(line) ? line.replace(always, 'AFTER INSERT OR UPDATE ON') : line
      )
    })
    expect(await migrateDown(live(), through165)).deep.equals([migration.name])
    expect(await participations()).deep.equals(before)
    expect(await storedTerms()).deep.equals(terms)
    expect(await schemaSnapshot(live())).deep.equals(schema)
  })

  it('names nobody when it skips nobody', async function () {
    await rows('delete from division_team_parents where team_id = any($1)', [
      [CUBS, CROWS, TWINS]
    ])
    notices.length = 0
    expect((await migrateUp(live(), through165)).applied).deep.equals([
      migration.name
    ])
    expect(reported()).deep.equals([
      `${migration.name}: 0 participations added for managed teams; 0 skipped`
    ])
  })
})
