import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { VenueRights } from '../../common/venues'
import { withQueryReplies } from '../../test/queryReplies'
import type { Actor } from '../auth/sessions'
import { type ClaimRow, venueRights } from './ownership'

const NOW = new Date('2027-03-01T12:00:00Z')
const clock = { now: () => NOW }
const LATER = new Date('2027-03-08T12:00:00Z')

const claim = (
  league: string,
  status: 'pending' | 'approved',
  kind: 'claim' | 'coOwner' = 'claim'
): ClaimRow => ({
  id: `vcl_${league}`,
  venue_id: 'ven_demo',
  league_id: `lea_${league}`,
  kind,
  status,
  requested_by: 'usr_ruth',
  requested_at: NOW,
  approves_at: LATER,
  decided_by: null,
  decided_at: null
})

/** What an admin of `leagues` may do with a venue these claims are on. */
async function rights(
  claims: ClaimRow[],
  {
    leagues = [],
    isAdmin = false,
    venueId = 'ven_demo'
  }: { leagues?: string[]; isAdmin?: boolean; venueId?: string | null }
): Promise<VenueRights> {
  const actor: Actor = {
    userId: 'usr_ruth',
    sessionId: 'ses_demo',
    // Read afresh from the account, never from the session.
    isAdmin: !isAdmin,
    scopes: []
  }
  let answer: VenueRights | undefined
  await withQueryReplies(
    query => {
      if (query.sql.includes('from "users"'))
        return [
          {
            id: actor.userId,
            is_admin: isAdmin,
            disabled_at: null,
            merged_into: null,
            login_enabled: true
          }
        ]
      if (query.sql.includes('from "scope_roles"'))
        return leagues.map(league => ({
          user_id: actor.userId,
          scope_type: 'league',
          scope_id: `lea_${league}`,
          role: 'admin'
        }))
      if (query.sql.includes('from "venue_claims"')) return claims
      return []
    },
    async db => {
      answer = await venueRights(db, actor, venueId, clock)
    }
  )
  return answer!
}

describe('who owns a venue', () => {
  const owned = [
    claim('home', 'approved'),
    claim('shared', 'approved', 'coOwner')
  ]

  it('is its leagues’ admins, a co-owner’s too, and a site administrator', async () => {
    for (const league of ['home', 'shared'])
      expect((await rights(owned, { leagues: [league] })).owns, league).equals(
        true
      )
    expect((await rights(owned, { isAdmin: true })).owns).equals(true)
    expect((await rights([], { isAdmin: true })).owns).equals(true)
  })

  it('is not another league’s admin, nor one still waiting to co-own it', async () => {
    expect((await rights(owned, { leagues: ['away'] })).owns).equals(false)
    const asking = await rights(
      [claim('home', 'approved'), claim('away', 'pending', 'coOwner')],
      { leagues: ['away'] }
    )
    expect([asking.canEdit, asking.owns]).deep.equals([false, false])
  })

  it('is not a first claimant still waiting, who may edit it', async () => {
    const waiting = await rights([claim('home', 'pending')], {
      leagues: ['home']
    })
    expect([waiting.canEdit, waiting.owns]).deep.equals([true, false])
  })

  it('is a first claimant once its seven days have passed', async () => {
    const matured = await rights(
      [{ ...claim('home', 'pending'), approves_at: NOW }],
      { leagues: ['home'] }
    )
    expect(matured.owns).equals(true)
  })

  it('is nobody for a place with no venue yet', async () => {
    const none = await rights([], { isAdmin: true, venueId: null })
    expect([none.canEdit, none.owns]).deep.equals([false, false])
  })
})
