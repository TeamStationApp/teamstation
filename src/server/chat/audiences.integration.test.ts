import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import { makeId } from '../../common/ids'
import {
  audienceOf,
  eligibleSurvivors,
  isEligible,
  type ScopeKind,
  scopeTypeOf
} from './audiences'
import { type ChatFixture, openChatFixture } from './chatTestFixture'
import {
  divisionTitle,
  scopeIdentities,
  scopesOf,
  type Titled,
  titlesOf
} from './titles'

/**
 * U5, the eight audiences and their titles, on the chat fixture: QPLL (L),
 * Spring 2027 (S, K), Hawks (Ha, Hc, Hk, Hs; players P 15, R 12, T 12, Q
 * without an account; parents A, B, C, N; guardians G1, G2 of P; fan F) and
 * Eagles (Ea, Ec, Ek, Es; player E 16, who follows Hawks; parents D, D2).
 * Today is 10 April 2027.
 */

describe('chat audiences (U5)', function () {
  this.timeout(120000)
  let fixture: ChatFixture

  before(async function () {
    const opened = await openChatFixture('audiences', { reconcile: false })
    if (opened == null) {
      this.skip()
      return
    }
    fixture = opened
    const db = fixture.db
    const { divisionId, leagueId, teams } = fixture.seed
    // A videographer-only team role, a division member and a league member.
    const v = await fixture.person('V')
    await db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: v,
        scope_type: 'team',
        scope_id: teams.hawks,
        role: 'videographer'
      })
      .execute()
    const sm = await fixture.person('SM')
    await db
      .insertInto('division_members')
      .values({
        id: makeId('divisionMember'),
        user_id: sm,
        division_id: divisionId
      })
      .execute()
    const lm = await fixture.person('LM')
    await db
      .insertInto('league_members')
      .values({
        id: makeId('leagueMember'),
        user_id: lm,
        league_id: leagueId
      })
      .execute()
    // A closed row of parent A, still on Owls, answers as A.
    const old = await fixture.person('Aold')
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: old,
        team_id: teams.owls,
        role: 'member'
      })
      .execute()
    await db
      .updateTable('users')
      .set({ merged_into: fixture.id('A') })
      .where('id', '=', old)
      .execute()
  })

  after(async function () {
    await fixture?.close()
  })

  it('excludes explicitly disabled accounts without removing their existing membership', async () => {
    const id = fixture.id('Hk')
    await fixture.db
      .updateTable('users')
      .set({ disabled_at: fixture.now })
      .where('id', '=', id)
      .execute()
    try {
      expect(await isEligible(fixture.db, id, fixture.now)).equals(false)
      expect([
        ...(await eligibleSurvivors(fixture.db, [id], fixture.now))
      ]).deep.equals([])
      expect(
        await audience('teamStaff', fixture.seed.teams.hawks)
      ).not.includes('Hk')
    } finally {
      await fixture.db
        .updateTable('users')
        .set({ disabled_at: null })
        .where('id', '=', id)
        .execute()
    }
    expect(await isEligible(fixture.db, id, fixture.now)).equals(true)
  })

  it('includes the master assistant role in direct team staff', async () => {
    const id = fixture.id('Hk')
    const roleId = makeId('scopeRole')
    await fixture.db
      .insertInto('scope_roles')
      .values({
        id: roleId,
        user_id: id,
        scope_type: 'team',
        scope_id: fixture.seed.teams.owls,
        role: 'assistant'
      })
      .execute()
    try {
      expect(await audience('teamStaff', fixture.seed.teams.owls)).includes(
        'Hk'
      )
    } finally {
      await fixture.db
        .deleteFrom('scope_roles')
        .where('id', '=', roleId)
        .execute()
    }
  })

  async function audience(kind: ScopeKind, scopeId: string): Promise<string[]> {
    const ids = await audienceOf(fixture.db, kind, scopeId, fixture.now)
    return [...ids].map(id => fixture.keyOf(id)).sort()
  }

  const sorted = (keys: string[]): string[] => [...keys].sort()
  const hawksStaff = ['Ha', 'Hc', 'Hk', 'Hs']
  const eaglesStaff = ['Ea', 'Ec', 'Ek', 'Es']

  it('teamStaff: direct staff and the owner, never a videographer-only role', async function () {
    expect(await audience('teamStaff', fixture.seed.teams.hawks)).deep.equals(
      sorted(hawksStaff)
    )
  })

  it('teamMembers: staff, players with accounts 13 and over, plain members and guardians', async function () {
    expect(await audience('teamMembers', fixture.seed.teams.hawks)).deep.equals(
      sorted([...hawksStaff, 'P', 'L', 'A', 'B', 'C', 'N', 'G1', 'G2'])
    )
  })

  it('teamFans: followers who are no team’s player, and staff', async function () {
    expect(await audience('teamFans', fixture.seed.teams.hawks)).deep.equals(
      sorted([...hawksStaff, 'F', 'M'])
    )
    expect(await audience('teamFans', fixture.seed.teams.eagles)).deep.equals(
      sorted(eaglesStaff)
    )
  })

  it('a guardian is in Members by the link alone, without a membership', async function () {
    const g3 = await fixture.person('G3')
    await fixture.db
      .insertInto('user_links')
      .values({
        id: makeId('userLink'),
        user_id: g3,
        related_user_id: fixture.id('Q'),
        kind: 'guardian',
        can_manage: true
      })
      .execute()
    const keys = await audience('teamMembers', fixture.seed.teams.hawks)
    expect(keys).includes('G3')
    await fixture.db
      .deleteFrom('user_links')
      .where('user_id', '=', g3)
      .execute()
  })

  it('a guardian linked to a row since closed into the player is in Members', async function () {
    const g4 = await fixture.person('G4')
    // P's placeholder from a roster import, linked before it was merged into
    // P: the link stays on the row it was made for.
    const placeholder = await fixture.person('Pold')
    await fixture.db
      .insertInto('user_links')
      .values({
        id: makeId('userLink'),
        user_id: g4,
        related_user_id: placeholder,
        kind: 'guardian',
        can_manage: true
      })
      .execute()
    await fixture.db
      .updateTable('users')
      .set({ merged_into: fixture.id('P') })
      .where('id', '=', placeholder)
      .execute()
    const keys = await audience('teamMembers', fixture.seed.teams.hawks)
    expect(keys).includes('G4')
    await fixture.db
      .deleteFrom('user_links')
      .where('user_id', '=', g4)
      .execute()
  })

  it('a merged row answers as its survivor', async function () {
    expect(await audience('teamMembers', fixture.seed.teams.owls)).deep.equals([
      'A'
    ])
  })

  it('divisionStaff: division roles and league roles', async function () {
    expect(
      await audience('divisionStaff', fixture.seed.divisionId)
    ).deep.equals(['K', 'L', 'S'])
  })

  it('divisionAllStaff: division staff and every full team’s staff', async function () {
    expect(
      await audience('divisionAllStaff', fixture.seed.divisionId)
    ).deep.equals(sorted(['K', 'L', 'S', ...hawksStaff, ...eaglesStaff]))
  })

  it('divisionAnnouncements: All Staff, Members, division and league members, never a fan', async function () {
    const keys = await audience(
      'divisionAnnouncements',
      fixture.seed.divisionId
    )
    expect(keys).deep.equals(
      sorted([
        'K',
        'L',
        'S',
        ...hawksStaff,
        ...eaglesStaff,
        'P',
        'A',
        'B',
        'C',
        'N',
        'G1',
        'G2',
        'E',
        'D',
        'D2',
        'SM',
        'LM'
      ])
    )
    expect(keys).not.includes('F')
  })

  it('leagueOrg: direct league roles only', async function () {
    expect(await audience('leagueOrg', fixture.seed.leagueId)).deep.equals([
      'L'
    ])
  })

  it('a league admin is in Org and Division Staff but not Hawks Staff', async function () {
    expect(await audience('teamStaff', fixture.seed.teams.hawks)).not.includes(
      'L'
    )
  })

  it('a player without an account, and players under 13, are in nothing', async function () {
    for (const kind of [
      'teamStaff',
      'teamMembers',
      'teamFans'
    ] as ScopeKind[]) {
      const keys = await audience(kind, fixture.seed.teams.hawks)
      for (const key of ['Q', 'R', 'T']) expect(keys).not.includes(key)
    }
    const keys = await audience(
      'divisionAnnouncements',
      fixture.seed.divisionId
    )
    for (const key of ['Q', 'R', 'T', 'V']) expect(keys).not.includes(key)
  })

  it('a merged or external team has no audience', async function () {
    const db = fixture.db
    const external = makeId('team')
    await db
      .insertInto('teams')
      .values({ id: external, name: 'Visitors', kind: 'external' })
      .execute()
    expect(await audience('teamStaff', external)).deep.equals([])
    expect(await audience('teamFans', external)).deep.equals([])
  })

  it('keeps everyone whose band is not under 13, an unknown age included', async function () {
    const db = fixture.db
    const now = fixture.now
    const set = async (
      key: string,
      fields: {
        birth_year?: number | null
        birth_month?: number | null
        is_adult?: boolean
        login_enabled?: boolean
      }
    ): Promise<void> => {
      await db
        .updateTable('users')
        .set(fields)
        .where('id', '=', fixture.id(key))
        .execute()
    }
    // C has no age: still eligible, and in Hawks Members.
    expect(await isEligible(db, fixture.id('C'), now)).equals(true)
    expect(await audience('teamMembers', fixture.seed.teams.hawks)).includes(
      'C'
    )
    // A birth month under 13 wins over is_adult.
    const year = now.getUTCFullYear() - 10
    await set('C', { birth_year: year, birth_month: 1, is_adult: true })
    try {
      expect(await isEligible(db, fixture.id('C'), now)).equals(false)
      expect([
        ...(await eligibleSurvivors(db, [fixture.id('C')], now))
      ]).deep.equals([])
    } finally {
      await set('C', { birth_year: null, birth_month: null, is_adult: false })
    }
    // An account that can't sign in is not.
    await set('A', { login_enabled: false })
    try {
      expect(await isEligible(db, fixture.id('A'), now)).equals(false)
    } finally {
      await set('A', { login_enabled: true })
    }
    expect(await isEligible(db, makeId('user'), now)).equals(false)
  })

  it('names each scope kind’s scope type', function () {
    expect(scopeTypeOf('divisionAllStaff')).equals('division')
    expect(scopeTypeOf('leagueOrg')).equals('league')
    expect(scopeTypeOf('leagueUmpires')).equals('league')
    expect(scopeTypeOf('teamFans')).equals('team')
  })

  it('titles scope chats from their scope names, with and without a league', async function () {
    const db = fixture.db
    await db
      .updateTable('leagues')
      .set({ name: 'Harbor League' })
      .where('id', '=', fixture.seed.leagueId)
      .execute()
    const loose = makeId('division')
    await db
      .insertInto('divisions')
      .values({
        id: loose,
        name: 'Fall Ball',
        year: 2027,
        starts_on: '2027-09-01',
        ends_on: '2027-11-30'
      })
      .execute()
    const conversations: Titled[] = [
      {
        id: 'a',
        kind: 'teamStaff',
        scopeType: 'team',
        scopeId: fixture.seed.teams.hawks
      },
      {
        id: 'b',
        kind: 'teamMembers',
        scopeType: 'team',
        scopeId: fixture.seed.teams.hawks
      },
      {
        id: 'c',
        kind: 'teamFans',
        scopeType: 'team',
        scopeId: fixture.seed.teams.hawks
      },
      {
        id: 'd',
        kind: 'divisionStaff',
        scopeType: 'division',
        scopeId: fixture.seed.divisionId
      },
      {
        id: 'e',
        kind: 'divisionAllStaff',
        scopeType: 'division',
        scopeId: fixture.seed.divisionId
      },
      {
        id: 'f',
        kind: 'divisionAnnouncements',
        scopeType: 'division',
        scopeId: fixture.seed.divisionId
      },
      {
        id: 'g',
        kind: 'leagueOrg',
        scopeType: 'league',
        scopeId: fixture.seed.leagueId
      },
      {
        id: 'k',
        kind: 'leagueUmpires',
        scopeType: 'league',
        scopeId: fixture.seed.leagueId
      },
      { id: 'h', kind: 'divisionStaff', scopeType: 'division', scopeId: loose },
      { id: 'i', kind: 'dm', scopeType: null, scopeId: null },
      { id: 'j', kind: 'teamStaff', scopeType: 'team', scopeId: 'tem_gone' }
    ]
    const titles = titlesOf(
      conversations,
      await scopeIdentities(db, scopesOf(conversations))
    )
    expect(Object.fromEntries(titles)).deep.equals({
      a: 'Hawks Staff',
      b: 'Hawks Members',
      c: 'Hawks Fans',
      d: 'Spring 2027 - Harbor League Staff',
      e: 'Spring 2027 - Harbor League All Staff',
      f: 'Spring 2027 - Harbor League Announcements',
      g: 'Harbor League Org',
      k: 'Harbor League Umpires',
      h: 'Fall Ball Staff',
      i: null,
      j: 'Chat Staff'
    })
    expect(divisionTitle('Spring', null)).equals('Spring')
  })
})
