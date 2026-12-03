import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import { ROLE_FLAGS } from '../../common/roles'
import { userIdOfGumbo } from '../../common/userId'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'
import { mergeTeams } from '../admin/mergeTeams'
import { umpireRoutes } from '../routes/umpires'

describe('umpire settings and independent role', function () {
  this.timeout(60000)
  let f: GroupFixture
  const user = userIdOfGumbo(101)
  before(async () => {
    f = await groupFixture(undefined, undefined, (app, { db }) => {
      app.use('/api/v1', umpireRoutes(db))
    })
  })
  after(async () => {
    await f?.h.close()
  })
  it('requires administration and keeps the role separate from administrator flags', async () => {
    const path = `/leagues/${f.leagueA}/umpire-settings`
    expect((await f.h.request('GET', path, undefined, null)).status).equals(401)
    expect((await f.h.request('GET', path, undefined, 102)).status).equals(403)
    expect(
      (await f.h.request('PUT', path, { management: true }, 102)).status
    ).equals(403)
    expect(
      (
        await f.h.request(
          'GET',
          '/leagues/missing/umpire-settings',
          undefined,
          101
        )
      ).status
    ).equals(404)
    expect(
      await (await f.h.request('GET', path, undefined, 101)).json()
    ).deep.equals({ management: false, credits: false, sort: null })
    expect(ROLE_FLAGS).not.includes('umpire')
    expect(
      await f.h.db.selectFrom('league_umpires').selectAll().execute()
    ).length(0)
    for (const body of [
      { management: 'true' },
      { credits: null },
      { unknown: true },
      []
    ])
      expect((await f.h.request('PUT', path, body, 101)).status).equals(400)
    await f.h.db
      .insertInto('league_umpires')
      .values({ league_id: f.leagueA, user_id: user, granted_by: user })
      .execute()
    for (const management of [true, false, true]) {
      const response = await f.h.request(
        'PUT',
        path,
        { management, credits: true },
        101
      )
      expect(response.status).equals(200)
      expect(await response.json()).deep.equals({
        management,
        credits: true,
        sort: null
      })
      expect(
        await f.h.db.selectFrom('league_umpires').selectAll().execute()
      ).length(1)
    }
    expect(await (await f.h.request('PUT', path, {}, 101)).json()).deep.equals({
      management: true,
      credits: true,
      sort: null
    })
  })
  it('saves the umpire schedule’s default sort for administrators only', async () => {
    const path = `/leagues/${f.leagueA}/umpire-settings`
    const put = async (body: unknown, as = 101): Promise<Response> =>
      await f.h.request('PUT', path, body, as)
    const read = async (): Promise<unknown> =>
      await (await f.h.request('GET', path, undefined, 101)).json()
    const scheduleSettings = async (): Promise<unknown> =>
      (
        (await (
          await f.h.request(
            'GET',
            `/leagues/${f.leagueA}/umpire-schedule?view=schedule`,
            undefined,
            101
          )
        ).json()) as { settings: unknown }
      ).settings
    await put({ management: true, credits: true })
    const saved = await put({ sort: ['-certification', 'divisionPriority'] })
    expect(saved.status).equals(200)
    const answer = {
      management: true,
      credits: true,
      sort: ['-certification', 'divisionPriority']
    }
    expect(await saved.json()).deep.equals(answer)
    expect(await read()).deep.equals(answer)
    expect(await scheduleSettings()).deep.equals(answer)
    // Saving the other settings keeps the sort.
    expect(await (await put({ credits: false })).json()).deep.equals({
      ...answer,
      credits: false
    })
    expect(await (await put({ credits: true })).json()).deep.equals(answer)
    // Someone who does not administer the league cannot.
    expect((await put({ sort: ['date'] }, 102)).status).equals(403)
    expect(await read()).deep.include({
      sort: answer.sort
    })
    for (const sort of [
      'none',
      ['none'],
      ['bogus'],
      ['date', 'division', 'certification'],
      ['division', '-divisionPriority'],
      [7],
      {}
    ]) {
      const refused = await put({ sort })
      expect(refused.status, JSON.stringify(sort)).equals(400)
      expect(((await refused.json()) as { message: string }).message).contains(
        'Choose up to two sorts of different fields'
      )
    }
    // The empty sort saves as itself, and null goes back to none saved.
    expect(await (await put({ sort: [] })).json()).deep.include({ sort: [] })
    expect(await read()).deep.include({ sort: [] })
    expect(
      (
        await f.h.db
          .selectFrom('leagues')
          .select('umpire_sort')
          .where('id', '=', f.leagueA)
          .executeTakeFirstOrThrow()
      ).umpire_sort
    ).deep.equals([])
    expect(await (await put({ sort: null })).json()).deep.include({
      sort: null
    })
    expect(await scheduleSettings()).deep.include({ sort: null })
  })
  it('reads a stored sort with a key this build lacks as the app does, and leaves it alone on a save without sort', async () => {
    const path = `/leagues/${f.leagueA}/umpire-settings`
    const stored = async (): Promise<string[] | null> =>
      (
        await f.h.db
          .selectFrom('leagues')
          .select('umpire_sort')
          .where('id', '=', f.leagueA)
          .executeTakeFirstOrThrow()
      ).umpire_sort
    // A key a newer build wrote, read here after a rollback.
    await f.h.db
      .updateTable('leagues')
      .set({ umpire_sort: ['venue', 'date'] })
      .where('id', '=', f.leagueA)
      .execute()
    try {
      const saved = await f.h.request(
        'PUT',
        path,
        { management: true, credits: false },
        101
      )
      expect(saved.status).equals(200)
      // It answers the stored sort as this build reads it, the unknown key
      // dropped and the known one kept, and keeps what is stored.
      expect(await saved.json()).deep.equals({
        management: true,
        credits: false,
        sort: ['date']
      })
      expect(await stored()).deep.equals(['venue', 'date'])
      // The settings and the schedule read it the same way, and the
      // schedule, asked for no sort, runs by it.
      expect(
        await (await f.h.request('GET', path, undefined, 101)).json()
      ).deep.include({ sort: ['date'] })
      const schedule = (await (
        await f.h.request(
          'GET',
          `/leagues/${f.leagueA}/umpire-schedule?view=schedule`,
          undefined,
          101
        )
      ).json()) as { settings: { sort: unknown }; sort: unknown }
      expect(schedule.settings.sort).deep.equals(['date'])
      expect(schedule.sort).deep.equals(['date'])
      // With no key it knows, it is no default at all.
      await f.h.db
        .updateTable('leagues')
        .set({ umpire_sort: ['venue'] })
        .where('id', '=', f.leagueA)
        .execute()
      expect(
        await (await f.h.request('GET', path, undefined, 101)).json()
      ).deep.include({ sort: null })
      expect(
        (
          (await (
            await f.h.request(
              'GET',
              `/leagues/${f.leagueA}/umpire-schedule?view=schedule`,
              undefined,
              101
            )
          ).json()) as { sort: unknown }
        ).sort
      ).deep.equals(['date', 'division'])
      // A save with sort still replaces it.
      await f.h.request('PUT', path, { sort: ['-date'] }, 101)
      expect(await stored()).deep.equals(['-date'])
    } finally {
      await f.h.db
        .updateTable('leagues')
        .set({ umpire_sort: null })
        .where('id', '=', f.leagueA)
        .execute()
    }
  })
  it('clears cancelled and withdrawn assignments through the game trigger and does not restore them', async () => {
    for (const action of ['cancelled', 'withdrawn'] as const) {
      const id = `gam_umpire_${action}`
      await f.h.db
        .insertInto('games')
        .values({
          id,
          home_team_id: f.teamA,
          away_team_id: f.teamB,
          start_at: new Date(),
          division_id: f.divisionA
        })
        .execute()
      await f.h.db
        .insertInto('umpire_assignments')
        .values({
          game_id: id,
          slot: 'uty_plate:1',
          user_id: user,
          assigned_by: user,
          credit_team_id: f.teamA
        })
        .execute()
      await f.h.db
        .updateTable('games')
        .set(
          action === 'cancelled'
            ? { status: 'cancelled' }
            : { withdrawn_at: new Date() }
        )
        .where('id', '=', id)
        .execute()
      expect(
        await f.h.db
          .selectFrom('umpire_assignments')
          .selectAll()
          .where('game_id', '=', id)
          .execute()
      ).length(0)
      await f.h.db
        .updateTable('games')
        .set({ status: 'scheduled', withdrawn_at: null })
        .where('id', '=', id)
        .execute()
      expect(
        await f.h.db
          .selectFrom('umpire_assignments')
          .selectAll()
          .where('game_id', '=', id)
          .execute()
      ).length(0)
    }
  })
  it('preserves kept slots, moves free slots and credits, and drops slots for inactive survivors', async () => {
    await f.h.db
      .insertInto('umpire_note_types')
      .values(
        ['color', 'contact'].map((id, position) => ({
          id,
          name: id,
          position,
          league_id: f.leagueA
        }))
      )
      .execute()
    for (const state of ['scheduled', 'cancelled', 'withdrawn'] as const) {
      const duplicate = `tem_umpire_${state}`
      await f.h.db
        .insertInto('teams')
        .values({
          id: duplicate,
          name: 'Demo Duplicate',
          kind: 'external',
          custodian_type: 'team',
          custodian_id: f.teamA
        })
        .execute()
      const kept = `gam_a_${state}`
      const retired = `gam_z_${state}`
      const start = new Date(
        `2030-04-${state === 'scheduled' ? '01' : state === 'cancelled' ? '02' : '03'}T12:00:00Z`
      )
      for (const [id, home] of [
        [kept, f.teamA],
        [retired, duplicate]
      ])
        await f.h.db
          .insertInto('games')
          .values({
            id,
            home_team_id: home,
            away_team_id: f.teamB,
            start_at: start,
            division_id: f.divisionA,
            status: 'scheduled'
          })
          .execute()
      await f.h.db
        .insertInto('umpire_assignments')
        .values([
          {
            game_id: kept,
            slot: 'uty_plate:1',
            user_id: user,
            assigned_by: user,
            credit_team_id: f.teamA
          },
          {
            game_id: retired,
            slot: 'uty_plate:1',
            user_id: userIdOfGumbo(102),
            assigned_by: user,
            credit_team_id: duplicate
          },
          {
            game_id: retired,
            slot: 'uty_field:1',
            user_id: userIdOfGumbo(103),
            assigned_by: user,
            credit_team_id: duplicate
          },
          {
            game_id: retired,
            slot: 'uty_field:2',
            user_id: user,
            assigned_by: user,
            credit_team_id: duplicate
          }
        ])
        .execute()
      if (state !== 'scheduled')
        await f.h.db
          .updateTable('games')
          .set(
            state === 'cancelled'
              ? { status: 'cancelled' }
              : { withdrawn_at: new Date() }
          )
          .where('id', '=', kept)
          .execute()
      await f.h.db
        .insertInto('game_umpire_notes')
        .values([
          { game_id: kept, note_type_id: 'color', value: 'Blue' },
          { game_id: retired, note_type_id: 'color', value: 'Gold' },
          { game_id: retired, note_type_id: 'contact', value: 'Demo contact' }
        ])
        .execute()
      await mergeTeams(f.h.db, {
        fromTeamId: duplicate,
        intoTeamId: f.teamA,
        apply: true
      })
      expect(
        await f.h.db
          .selectFrom('game_umpire_notes')
          .select(['note_type_id', 'value'])
          .where('game_id', '=', kept)
          .orderBy('note_type_id')
          .execute()
      ).deep.equals([
        { note_type_id: 'color', value: 'Blue' },
        { note_type_id: 'contact', value: 'Demo contact' }
      ])
      expect(
        await f.h.db
          .selectFrom('game_umpire_notes')
          .selectAll()
          .where('game_id', '=', retired)
          .execute()
      ).length(0)
      const rows = await f.h.db
        .selectFrom('umpire_assignments')
        .selectAll()
        .where('game_id', '=', kept)
        .execute()
      expect(rows).length(state === 'scheduled' ? 2 : 0)
      if (state === 'scheduled') {
        expect(rows.map(r => r.slot).sort()).deep.equals([
          'uty_field:1',
          'uty_plate:1'
        ])
        expect(rows.every(r => r.credit_team_id === f.teamA)).equals(true)
      }
      expect(
        await f.h.db
          .selectFrom('games')
          .select('id')
          .where('id', '=', retired)
          .execute()
      ).length(0)
    }
  })
})
