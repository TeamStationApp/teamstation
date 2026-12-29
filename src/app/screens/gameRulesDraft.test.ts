import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { StoredGameRules } from '../../common/gameRules/stored'
import { ipride, usaSoftball } from '../../test/softballRules'
import {
  gameRulesRowLabel,
  resolvedDraft,
  sameStored,
  sourceBadge,
  storedDraft,
  withoutRule,
  withRule
} from './gameRulesDraft'

describe('Game Rules draft', () => {
  const league: StoredGameRules = { set: 'ipride', homeRunLimit: 5 }

  it('resolves a division’s draft over its league’s rules, each with its level', () => {
    const resolved = resolvedDraft('division', {
      own: { homeRunLimit: 1 },
      league
    })
    expect(resolved.rules).deep.equals(ipride({ homeRunLimit: 1 }))
    expect(resolved.source).deep.include({
      set: 'league',
      homeRunLimit: 'division',
      fielders: null
    })
  })

  it('resolves a league’s and a team’s draft on their own', () => {
    for (const level of ['league', 'team'] as const) {
      const resolved = resolvedDraft(level, {
        own: { set: 'usaSoftball' },
        league
      })
      expect(resolved.rules, level).deep.equals(usaSoftball())
      expect(resolved.source.set, level).equals(level)
      expect(
        resolvedDraft(level, { own: null, league: null }).rules
      ).deep.equals({ set: 'baseball' })
    }
  })

  it('sets and resets one rule, leaving the draft it was given', () => {
    const draft: StoredGameRules = { set: 'ipride' }
    const limited = withRule(draft, 'homeRunLimit', null)
    expect(limited).deep.equals({ set: 'ipride', homeRunLimit: null })
    expect(withoutRule(limited, 'set')).deep.equals({ homeRunLimit: null })
    expect(draft).deep.equals({ set: 'ipride' })
  })

  it('stores null for a draft that sets nothing, and tells drafts apart by what they set', () => {
    expect(storedDraft({})).equals(null)
    expect(storedDraft({ fielders: 9 })).deep.equals({ fielders: 9 })
    expect(sameStored({}, null)).equals(true)
    expect(
      sameStored({ set: 'ipride', fielders: 9 }, { fielders: 9, set: 'ipride' })
    ).equals(true)
    // No limit of its own is not the same as inheriting one.
    expect(sameStored({ homeRunLimit: null }, {})).equals(false)
  })

  it('badges a rule with where it comes from, its own level’s as Custom', () => {
    expect(sourceBadge('division', 'division')).deep.equals({
      label: 'Custom',
      tone: 'honour'
    })
    expect(sourceBadge('league', 'division')).deep.equals({
      label: 'League',
      tone: 'neutral'
    })
    expect(sourceBadge(null, 'league')).deep.equals({
      label: 'Default',
      tone: 'neutral'
    })
  })

  it('names the settings row’s set and where it comes from', () => {
    const label = (
      level: 'league' | 'division' | 'team',
      own: StoredGameRules | null,
      above: StoredGameRules | null
    ): string =>
      gameRulesRowLabel(resolvedDraft(level, { own, league: above }), level)
    expect(label('division', { homeRunLimit: 1 }, league)).equals(
      'iPride — from league'
    )
    expect(label('division', { set: 'usaSoftball' }, league)).equals(
      'USA Softball — set here'
    )
    expect(label('team', null, null)).equals('Baseball — default')
  })
})
