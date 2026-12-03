import { expect } from 'chai'
import { it } from 'mocha'

import { TeamStationClient } from '../../common/api'
import { userIdOfGumbo } from '../../common/userId'
import { UMPIRE_TEST_NOW, umpireFixture } from '../../test/umpireFixture'
import { fixtureCounts } from '../../test/umpireTypes'
it('cleans every umpire client response and persists each management action', async function () {
  const previous = process.env.TS_UMPIRE_NOW
  process.env.TS_UMPIRE_NOW = UMPIRE_TEST_NOW
  const f = await umpireFixture()
  const client = new TeamStationClient({
    baseUrl: f.h.origin + '/api/v1',
    token: f.h.tokens.get(101)!
  })
  try {
    expect((await client.umpireSettings(f.leagueA)).management).equals(true)
    expect(
      (await client.setUmpireSettings(f.leagueA, { credits: false })).credits
    ).equals(false)
    expect((await client.umpireSettings(f.leagueA)).sort).equals(null)
    expect(
      await client.setUmpireSettings(f.leagueA, {
        sort: ['divisionPriority', '-date']
      })
    ).deep.equals({
      management: true,
      credits: false,
      sort: ['divisionPriority', '-date']
    })
    expect(
      (await client.umpireSchedule(f.leagueA, 'view=schedule')).sort
    ).deep.equals(['divisionPriority', '-date'])
    expect(
      (await client.umpireSchedule(f.leagueA, 'view=schedule&sort=none')).sort
    ).deep.equals([])
    expect(
      (await client.setUmpireSettings(f.leagueA, { sort: null })).sort
    ).equals(null)
    // The admin's own Umpire Management Notifications.
    expect(await client.umpireNotifications(f.leagueA)).deep.equals({
      missingSlots: false,
      daysBefore: 7,
      signUps: false,
      withdrawals: false
    })
    expect(
      await client.setUmpireNotifications(f.leagueA, {
        missingSlots: true,
        daysBefore: 12
      })
    ).deep.equals({
      missingSlots: true,
      daysBefore: 12,
      signUps: false,
      withdrawals: false
    })
    expect((await client.umpireNotifications(f.leagueA)).daysBefore).equals(12)
    const refused = await client
      .setUmpireNotifications(f.leagueA, { daysBefore: 31 })
      .catch((error: unknown) => error)
    expect(refused).property('status', 400)
    const ordered = await client.setUmpireDivisionPriority(f.leagueA, [
      f.divisionA,
      f.playoffs
    ])
    expect(ordered.map(s => [s.id, s.priority])).deep.equals([
      [f.divisionA, 1],
      [f.playoffs, 2]
    ])
    const level = await client.addUmpireLevel(f.leagueA, 'minors')
    expect((await client.umpireLevels(f.leagueA)).length).equals(2)
    const divisions = await client.umpireRequirements(f.leagueA)
    expect(divisions.some(s => s.id === f.divisionA)).equals(true)
    await client.setUmpireRequirements(f.leagueA, {
      divisionIds: [f.divisionA],
      levelId: level.id,
      types: fixtureCounts(true, 2)
    })
    expect((await client.umpirePeople(f.leagueA)).length).equals(2)
    await client.umpirePeople(f.leagueA, 'Demo')
    await client.revokeUmpire(f.leagueA, userIdOfGumbo(104))
    await client.grantUmpire(f.leagueA, userIdOfGumbo(104))
    await client.certifyUmpire(f.leagueA, userIdOfGumbo(101), {
      levelId: level.id,
      typeId: 'uty_plate',
      enabled: true
    })
    expect((await client.umpireLeagues()).length).equals(1)
    expect((await client.umpireSchedule(f.leagueA)).games.length).equals(1)
    expect(
      (
        await client.umpireSchedule(
          f.leagueA,
          `days=0,4&levels=missing,${level.id}`
        )
      ).games
    ).length(1)
    await client.assignUmpire('gam_umpire', {
      slot: 'uty_plate:1',
      userId: userIdOfGumbo(101)
    })
    expect(
      (await client.umpireLeaderboard(f.leagueA)).scheduled[0].count
    ).equals(1)
    expect((await client.umpireLeaderboard(f.leagueA)).page).equals(undefined)
    const page = await client.umpireLeaderboard(f.leagueA, {
      order: 'asc',
      limit: 1,
      offset: 1
    })
    expect(page.page).deep.equals({
      order: 'asc',
      limit: 1,
      offset: 1,
      total: 2
    })
    expect(page.scheduled.map(p => p.count)).deep.equals([1])
    expect((await client.umpireLeaderboard(f.leagueA, {})).page).deep.equals({
      order: 'desc',
      limit: 50,
      offset: 0,
      total: 2
    })
    await client.removeUmpire('gam_umpire', 'uty_plate:1')
    await client.removeUmpireLevel(f.leagueA, level.id)
  } finally {
    await f.h.close()
    if (previous == null) delete process.env.TS_UMPIRE_NOW
    else process.env.TS_UMPIRE_NOW = previous
  }
})
