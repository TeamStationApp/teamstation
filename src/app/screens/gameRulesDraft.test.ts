import { expect } from 'chai'
import { describe, it } from 'mocha'

import { PRESETS } from '../../common/gameRules/presets'
import {
  resolveGameRules,
  type StoredAtLevel
} from '../../common/gameRules/resolve'
import type { StoredGameRules } from '../../common/gameRules/stored'
import { GAME_RULE_KEYS } from '../../common/gameRules/types'
import {
  type ServedGameRules,
  servedGameRules
} from '../../common/servedGameRules'
import {
  type DraftContext,
  draftPresetId,
  draftRows,
  draftSummary,
  gameRulesRowLabel,
  sameStored,
  sourceBadge,
  storedForSave,
  withoutOverride,
  withoutOverrides,
  withOverride,
  withPreset
} from './gameRulesDraft'

/** A division under a league: what the server serves the division, and its own rules. */
function division(
  league: StoredGameRules | null,
  own: StoredGameRules | null
): DraftContext {
  return {
    saved: servedGameRules(
      resolveGameRules([
        { level: 'league', stored: league },
        { level: 'season', stored: null },
        { level: 'division', stored: own }
      ])
    ),
    own,
    level: 'division'
  }
}

function league(own: StoredGameRules | null): DraftContext {
  return {
    saved: servedGameRules(
      resolveGameRules([{ level: 'league', stored: own }])
    ),
    own,
    level: 'league'
  }
}

describe('Game Rules draft', () => {
  it('shows every saved value and source when nothing is drafted', () => {
    const context = division({ preset: 'ipride.A' }, null)
    const rows = draftRows(context, {})
    for (const key of GAME_RULE_KEYS) {
      expect(rows[key].value, key).deep.equals(context.saved.rules[key])
      expect(rows[key].source, key).deep.equals(context.saved.source[key])
      expect(rows[key].pending, key).equals(false)
    }
  })

  it('takes a drafted preset at the division, under a league override', () => {
    const context = division(
      { preset: 'ipride.A', overrides: { stealing: true } },
      null
    )
    const rows = draftRows(context, { preset: 'ipride.C' })
    expect(rows.homeRunLimit.value).equals(1)
    expect(rows.homeRunLimit.source).deep.equals({
      level: 'division',
      kind: 'preset'
    })
    expect(rows.stealing.value).equals(true)
    expect(rows.stealing.source).deep.equals({
      level: 'league',
      kind: 'override'
    })
    const withLimit = withOverride(
      context,
      { preset: 'ipride.C' },
      'homeRunLimit',
      2
    )
    expect(withLimit).deep.equals({
      preset: 'ipride.C',
      overrides: { homeRunLimit: 2 }
    })
    expect(draftRows(context, withLimit).homeRunLimit).deep.equals({
      value: 2,
      source: { level: 'division', kind: 'override' },
      pending: false
    })
  })

  it('matches the full chain on every row that is not pending', () => {
    const leagueRules: StoredGameRules = {
      preset: 'ipride.A',
      overrides: { stealing: true }
    }
    const context = division(leagueRules, {
      preset: 'ipride.B',
      overrides: { fielders: 11 }
    })
    const draft: StoredGameRules = {
      preset: 'usaSoftball.slowpitch.womens.C',
      overrides: { bunting: true }
    }
    const chain: StoredAtLevel[] = [
      { level: 'league', stored: leagueRules },
      { level: 'season', stored: null },
      { level: 'division', stored: draft }
    ]
    const full = resolveGameRules(chain)
    const rows = draftRows(context, draft)
    for (const key of GAME_RULE_KEYS) {
      if (rows[key].pending) continue
      expect(rows[key].value, key).deep.equals(full.rules[key])
      expect(rows[key].source, key).deep.equals(full.source[key])
    }
    // The division's saved fielders override is gone from the draft.
    expect(rows.fielders.pending).equals(true)
    expect(rows.fielders.value).equals(11)
  })

  it('marks a reset of a saved override pending, at its saved value', () => {
    const context = division(
      { preset: 'ipride.A' },
      { preset: 'ipride.C', overrides: { homeRunLimit: 2 } }
    )
    const rows = draftRows(
      context,
      withoutOverride(context.own!, 'homeRunLimit')
    )
    expect(rows.homeRunLimit).deep.equals({
      value: 2,
      source: { level: 'division', kind: 'override' },
      pending: true
    })
    expect(draftSummary(rows).pending).equals(true)
  })

  it('on Inherit marks the preset’s rows pending and keeps the overrides', () => {
    const own: StoredGameRules = {
      preset: 'ipride.C',
      overrides: { homeRunLimit: 2 }
    }
    const context = division({ preset: 'ipride.A' }, own)
    const draft = withPreset(own, null)
    expect(draft).deep.equals({ overrides: { homeRunLimit: 2 } })
    const rows = draftRows(context, draft)
    expect(rows.stealing.pending).equals(true)
    expect(rows.stealing.value).equals(false)
    expect(rows.fielders.pending).equals(true)
    expect(rows.homeRunLimit.pending).equals(false)
    expect(rows.homeRunLimit.value).equals(2)
    expect(draftPresetId(context, draft)).equals('ipride.C')
  })

  it('resolves a league’s draft on its own, with nothing pending', () => {
    const context = league({
      preset: 'ipride.A',
      overrides: { stealing: true }
    })
    const baseball = draftRows(context, withPreset(context.own!, null))
    for (const key of GAME_RULE_KEYS) {
      expect(baseball[key].pending, key).equals(false)
      if (key === 'stealing') continue
      expect(baseball[key].value, key).deep.equals(PRESETS.baseball.rules[key])
      expect(baseball[key].source, key).deep.equals({
        level: null,
        kind: 'default'
      })
    }
    const fresh = draftRows(context, withPreset({}, null))
    expect(draftSummary(fresh)).deep.equals({
      summary: 'Baseball rules',
      pending: false
    })
    expect(draftPresetId(context, {})).equals('baseball')
    // A reset override takes the rule set's value, not pending.
    const reset = draftRows(context, withoutOverride(context.own!, 'stealing'))
    expect(reset.stealing).deep.equals({
      value: false,
      source: { level: 'league', kind: 'preset' },
      pending: false
    })
  })

  it('summarizes the rows, a pending one at its saved value', () => {
    const context = division(null, { preset: 'ipride.C' })
    expect(
      draftSummary(draftRows(context, { preset: 'ipride.C' }))
    ).deep.equals({
      summary:
        'Count starts 1-1 · 1 courtesy foul · No stealing · HR limit 1, extra HR ends the inning · 10 fielders',
      pending: false
    })
  })

  describe('withOverride', () => {
    it('drops an override set to the value the row shows without it', () => {
      const context = division({ preset: 'ipride.A' }, null)
      const set = withOverride(
        context,
        { preset: 'ipride.C' },
        'stealing',
        true
      )
      expect(set).deep.equals({
        preset: 'ipride.C',
        overrides: { stealing: true }
      })
      expect(withOverride(context, set, 'stealing', false)).deep.equals({
        preset: 'ipride.C'
      })
    })

    it('keeps a saved override changed and changed back', () => {
      const own: StoredGameRules = {
        preset: 'ipride.C',
        overrides: { stealing: true, homeRunLimit: 2 }
      }
      const context = division({ preset: 'ipride.A' }, own)
      let draft = withOverride(context, own, 'stealing', false)
      draft = withOverride(context, draft, 'stealing', true)
      draft = withOverride(context, draft, 'homeRunLimit', 3)
      draft = withOverride(context, draft, 'homeRunLimit', 2)
      expect(sameStored(draft, own)).equals(true)
    })

    it('always sets the override on a pending row', () => {
      const own: StoredGameRules = { overrides: { stealing: true } }
      const context = division({ preset: 'ipride.A' }, own)
      const reset = withoutOverride(own, 'stealing')
      expect(draftRows(context, reset).stealing.pending).equals(true)
      expect(withOverride(context, reset, 'stealing', true)).deep.equals(own)
    })
  })

  it('resets one override, or all of them keeping the preset', () => {
    const draft: StoredGameRules = {
      preset: 'ipride.C',
      overrides: { stealing: true, homeRunLimit: 2 }
    }
    expect(withoutOverride(draft, 'stealing')).deep.equals({
      preset: 'ipride.C',
      overrides: { homeRunLimit: 2 }
    })
    expect(withoutOverride({ preset: 'ipride.C' }, 'stealing')).deep.equals({
      preset: 'ipride.C'
    })
    expect(withoutOverrides(draft)).deep.equals({ preset: 'ipride.C' })
    expect(withPreset({}, 'ipride.B')).deep.equals({ preset: 'ipride.B' })
  })

  it('stores null for an empty draft', () => {
    expect(storedForSave({})).equals(null)
    expect(storedForSave({ overrides: {} })).equals(null)
    expect(
      storedForSave(
        withoutOverride({ overrides: { stealing: true } }, 'stealing')
      )
    ).equals(null)
    expect(storedForSave({ preset: 'ipride.A', overrides: {} })).deep.equals({
      preset: 'ipride.A'
    })
    expect(sameStored(null, {})).equals(true)
    expect(sameStored({ preset: 'ipride.A' }, null)).equals(false)
    expect(sameStored({ preset: 'ipride.A' }, { preset: 'ipride.B' })).equals(
      false
    )
    expect(
      sameStored(
        { overrides: { stealing: true } },
        { overrides: { stealing: true, bunting: true } }
      )
    ).equals(false)
  })

  it('names each source on its badge', () => {
    const badge = (
      source: {
        level: 'league' | 'season' | 'division' | 'team' | 'game' | null
        kind: 'preset' | 'override' | 'default'
      },
      pending = false
    ): unknown => sourceBadge({ source, pending }, 'division', 'ipride.C')
    expect(badge({ level: 'division', kind: 'override' }, true)).deep.equals({
      label: 'Inherited (applies on save)',
      tone: 'honour'
    })
    expect(badge({ level: 'division', kind: 'preset' })).deep.equals({
      label: 'iPride',
      tone: 'neutral'
    })
    expect(
      sourceBadge(
        { source: { level: 'team', kind: 'preset' }, pending: false },
        'team',
        'usaSoftball.slowpitch.mens.A'
      )
    ).deep.equals({ label: 'USA Softball', tone: 'neutral' })
    expect(
      sourceBadge(
        { source: { level: 'team', kind: 'preset' }, pending: false },
        'team',
        'baseball'
      )
    ).deep.equals({ label: 'Baseball', tone: 'neutral' })
    expect(badge({ level: 'division', kind: 'override' })).deep.equals({
      label: 'Custom',
      tone: 'honour'
    })
    for (const [level, name] of [
      ['league', 'League'],
      ['season', 'Season'],
      ['team', 'Team'],
      ['game', 'Game']
    ] as const)
      expect(badge({ level, kind: 'preset' })).deep.equals({
        label: `Inherited from ${name}`,
        tone: 'neutral'
      })
    expect(
      sourceBadge(
        { source: { level: 'division', kind: 'preset' }, pending: false },
        'team',
        'ipride.C'
      )
    ).deep.equals({ label: 'Inherited from Division', tone: 'neutral' })
    expect(badge({ level: null, kind: 'default' })).deep.equals({
      label: 'Baseball',
      tone: 'neutral'
    })
  })

  it('reads the settings row', () => {
    const served = (levels: StoredAtLevel[]): ServedGameRules =>
      servedGameRules(resolveGameRules(levels))
    expect(
      gameRulesRowLabel(
        served([{ level: 'league', stored: { preset: 'ipride.C' } }]),
        'division'
      )
    ).equals('iPride · Division C — from League')
    expect(
      gameRulesRowLabel(
        served([{ level: 'team', stored: { preset: 'ipride.legendsC' } }]),
        'team'
      )
    ).equals('iPride · Legends C — set here')
    expect(
      gameRulesRowLabel(
        served([
          {
            level: 'division',
            stored: { preset: 'usaSoftball.slowpitch.womens.AA' }
          }
        ]),
        'team'
      )
    ).equals("USA Softball Slowpitch · Women's AA — from Division")
    expect(gameRulesRowLabel(served([]), 'league')).equals('Baseball — default')
    // A preset whose every switch is overridden still names itself.
    const all = served([{ level: 'season', stored: { preset: 'ipride.A' } }])
    for (const key of GAME_RULE_KEYS)
      all.source[key] = { level: 'season', kind: 'override' }
    expect(gameRulesRowLabel(all, 'season')).equals(
      'iPride · Division A — set here'
    )
  })
})
