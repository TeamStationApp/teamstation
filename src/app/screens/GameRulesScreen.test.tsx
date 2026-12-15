import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import type { TeamStationClient } from '../../common/api'
import {
  resolveGameRules,
  type StoredAtLevel
} from '../../common/gameRules/resolve'
import type { StoredGameRules } from '../../common/gameRules/stored'
import { asGroupDetail, type GroupDetail } from '../../common/publicGroups'
import { asSeasonDetail, type SeasonDetail } from '../../common/seasons'
import {
  type ServedGameRules,
  servedGameRules
} from '../../common/servedGameRules'
import {
  find,
  mount,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import type { GameRulesLevel } from './gameRulesDraft'
import { GameRulesScreen, type GameRulesSeed } from './GameRulesScreen'

const served = (levels: StoredAtLevel[]): ServedGameRules =>
  servedGameRules(resolveGameRules(levels))

/** What a level's detail serves, given the chain above it and its own rules. */
function chain(
  level: GameRulesLevel,
  above: StoredAtLevel[],
  own: StoredGameRules | null
): ServedGameRules {
  return served([...above, { level, stored: own }])
}

function groupDetail(
  kind: 'league' | 'division' | 'team',
  own: StoredGameRules | null,
  resolved: ServedGameRules | undefined,
  canManage = true
): GroupDetail {
  return asGroupDetail({
    group: {
      kind,
      id: `${kind}1`,
      name: 'Spring',
      imageUrl: null,
      locality: null
    },
    parents: [],
    children: [],
    competingTeams: [],
    participatingDivisions: [],
    games: [],
    staff: [],
    canManage,
    nonMemberView: false,
    canViewPrivate: true,
    playingTimeRules: null,
    ...(canManage ? { gameRules: own } : {}),
    ...(resolved == null ? {} : { resolvedGameRules: resolved })
  })
}

function seasonDetail(
  own: StoredGameRules | null,
  resolved: ServedGameRules
): SeasonDetail {
  return asSeasonDetail({
    id: 'szn_1',
    name: 'Spring 2027',
    startsOn: '2027-03-01',
    endsOn: '2027-05-31',
    timezone: 'UTC',
    leagueId: 'lea_1',
    divisions: [],
    league: { id: 'lea_1', name: 'Lakeshore', logoUrl: null },
    canManage: true,
    gameRules: own,
    divisionPairs: null,
    resolvedGameRules: resolved
  })
}

interface Fake {
  client: TeamStationClient
  reads: { group: number; season: number }
  saves: unknown[][]
  fail: { load: boolean; save: boolean }
  /** What the next group read answers. */
  next: GroupDetail | undefined
}

function fake(group: GroupDetail | undefined, season?: SeasonDetail): Fake {
  const f: Fake = {
    client: undefined as unknown as TeamStationClient,
    reads: { group: 0, season: 0 },
    saves: [],
    fail: { load: false, save: false },
    next: group
  }
  f.client = {
    group: async () => {
      f.reads.group++
      if (f.fail.load) throw new Error('The group did not load')
      return f.next
    },
    season: async () => {
      f.reads.season++
      if (f.fail.load) throw new Error('The season did not load')
      return season
    },
    updateGroup: async (ref: unknown, fields: unknown) => {
      if (f.fail.save) throw new Error('Those rules were refused')
      f.saves.push(['group', ref, fields])
      return group?.group
    },
    updateSeason: async (
      id: string,
      fields: { gameRules: StoredGameRules | null }
    ) => {
      if (f.fail.save) throw new Error('Those rules were refused')
      f.saves.push(['season', id, fields])
      return seasonDetail(
        fields.gameRules,
        chain('season', [], fields.gameRules)
      )
    }
  } as unknown as TeamStationClient
  return f
}

async function open(
  f: Fake,
  level: GameRulesLevel,
  initial?: GameRulesSeed,
  events: unknown[] = []
): Promise<void> {
  await mount(
    <GameRulesScreen
      client={f.client}
      level={level}
      id={level === 'season' ? 'szn_1' : `${level}1`}
      initial={initial}
      onSaved={saved => events.push(saved)}
      onCancel={() => events.push('cancelled')}
    />
  )
  await settle(20)
}

const rule = (key: string): string =>
  document.querySelector(`[data-testid="game-rule-${key}"]`)?.textContent ?? ''
const has = (label: string): boolean => find(label) != null
function disabled(label: string): boolean {
  const node = find(label)
  expect(node, label).not.equals(undefined)
  return (
    (node as HTMLInputElement).disabled ||
    node!.closest('[aria-disabled="true"]') != null
  )
}
async function choose(row: string, option: string): Promise<void> {
  await press(row)
  await settle(0)
  await press(option)
  await settle(0)
}
async function tab(row: string, label: string): Promise<void> {
  const node = document
    .querySelector(`[role="tablist"][aria-label="${row}"]`)
    ?.querySelector<HTMLElement>(`[role="tab"][aria-label="${label}"]`)
  expect(node, `${row}: ${label}`).not.equals(null)
  await act(async () => {
    node!.click()
  })
  await settle(0)
}
const stepped = (label: string): string =>
  document.querySelector(`[aria-label^="${label}: "]`)?.textContent ?? ''

const IPRIDE_C =
  'Count starts 1-1 · 1 courtesy foul · No stealing · HR limit 1, extra HR ends the inning · 10 fielders'
const LEAGUE_A: StoredAtLevel = {
  level: 'league',
  stored: { preset: 'ipride.A' }
}

describe('Game Rules screen', function () {
  afterEach(unmount)

  it('picks iPride on a league, with its default class row and summary', async () => {
    const f = fake(groupDetail('league', null, chain('league', [], null)))
    await open(f, 'league')
    expect(f.reads.group).equals(1)
    expect(text()).includes('Baseball rules')
    // A league inherits from nothing.
    await press('Rule set')
    await settle(0)
    expect(has('Inherit')).equals(false)
    await press('iPride')
    await settle(0)
    expect(has('Default iPride division')).equals(true)
    expect(text()).includes('Each division can pick its own.')
    expect(text()).includes('iPride · Division A')
    expect(text()).includes('HR limit 5, extra HR ends the inning')
    expect(text()).includes('Rule set version ipride-2026-10-15')
    expect(rule('stealing')).includes('iPride')
    // USA Softball: discipline and class.
    await choose('Rule set', 'USA Softball')
    await tab('Discipline', "Women's")
    await choose('Class', 'C')
    expect(text()).includes("USA Softball Slowpitch · Women's C")
    expect(rule('stealing')).includes('USA Softball')
    // Baseball on a league stores no preset.
    await choose('Rule set', 'Baseball')
    expect(text()).includes('Baseball rules')
    expect(text()).not.includes('Rule set version')
    expect(disabled('Save')).equals(true)
  })

  it('picks a division’s iPride class, and steps its HR limit to Custom', async () => {
    const own = null
    const f = fake(
      groupDetail('division', own, chain('division', [LEAGUE_A], own))
    )
    await open(f, 'division')
    expect(rule('stealing')).includes('Inherited from League')
    expect(rule('homeRunLimit')).includes('Inherited from League')
    await press('Rule set')
    await settle(0)
    expect(has('Inherit')).equals(true)
    await press('iPride')
    await settle(0)
    // It starts at the league's class.
    expect(find('iPride division')?.getAttribute('aria-label')).equals(
      'iPride division, A'
    )
    await choose('iPride division', 'C')
    expect(text()).includes(IPRIDE_C)
    await press('Increase Home run limit')
    expect(stepped('Home run limit')).equals('2')
    expect(rule('homeRunLimit')).includes('Custom')
    expect(rule('stealing')).includes('iPride')
    expect(rule('stealing')).not.includes('Custom')
    expect(text()).includes('HR limit 2, extra HR ends the inning')
    expect(has('Reset Home run limit')).equals(true)
    expect(has('Cancel')).equals(true)
    await press('Save')
    await settle(20)
    expect(f.saves).deep.equals([
      [
        'group',
        { kind: 'division', id: 'division1' },
        { gameRules: { preset: 'ipride.C', overrides: { homeRunLimit: 2 } } }
      ]
    ])
  })

  it('keeps Save disabled when saved overrides are changed and changed back', async () => {
    const own: StoredGameRules = {
      preset: 'ipride.C',
      overrides: { stealing: true, homeRunLimit: 2 }
    }
    const f = fake(
      groupDetail('division', own, chain('division', [LEAGUE_A], own))
    )
    await open(f, 'division')
    expect(disabled('Save')).equals(true)
    expect(has('Done')).equals(true)
    await press('Stealing')
    await press('Stealing')
    await press('Increase Home run limit')
    await press('Decrease Home run limit')
    expect(rule('stealing')).includes('Custom')
    expect(rule('homeRunLimit')).includes('Custom')
    expect(disabled('Save')).equals(true)
  })

  it('resets a saved override to pending, an unsaved one to the rule set, and all of them', async () => {
    const own: StoredGameRules = {
      preset: 'ipride.C',
      overrides: { homeRunLimit: 2 }
    }
    const f = fake(
      groupDetail('division', own, chain('division', [LEAGUE_A], own))
    )
    await open(f, 'division')
    await press('Reset Home run limit')
    expect(rule('homeRunLimit')).includes('Inherited (applies on save)')
    expect(stepped('Home run limit')).equals('2')
    expect(text()).includes('Some changes apply on save')
    expect(disabled('Save')).equals(false)
    // An unsaved override resets to the rule set's value.
    await press('Bunting')
    expect(rule('bunting')).includes('Custom')
    await press('Reset Bunting')
    expect(rule('bunting')).includes('iPride')
    expect(rule('bunting')).not.includes('Custom')
    // Reset to rule set clears every override and keeps the preset.
    await press('Stealing')
    await press('Reset to rule set')
    expect(rule('stealing')).includes('iPride')
    expect(has('Reset to rule set')).equals(false)
    // Inherit clears the preset and keeps the overrides.
    await press('Increase Home run limit')
    await choose('Rule set', 'Inherit')
    expect(rule('stealing')).includes('Inherited (applies on save)')
    expect(rule('homeRunLimit')).includes('Custom')
  })

  it('after a save shows what the server resolved, and reads the group once per save', async () => {
    const own: StoredGameRules = {
      preset: 'ipride.C',
      overrides: { homeRunLimit: 2 }
    }
    const before = groupDetail(
      'division',
      own,
      chain('division', [LEAGUE_A], own)
    )
    const f = fake(before)
    const events: unknown[] = []
    await open(
      f,
      'division',
      {
        gameRules: before.gameRules,
        resolvedGameRules: before.resolvedGameRules,
        canManage: true
      },
      events
    )
    expect(f.reads).deep.equals({ group: 0, season: 0 })
    await choose('Rule set', 'Inherit')
    await press('Reset Home run limit')
    expect(rule('homeRunLimit')).includes('Inherited (applies on save)')
    const after = groupDetail(
      'division',
      null,
      chain('division', [LEAGUE_A], null)
    )
    f.next = after
    await press('Save')
    await settle(20)
    expect(f.saves.at(-1)).deep.equals([
      'group',
      { kind: 'division', id: 'division1' },
      { gameRules: null }
    ])
    expect(f.reads.group).equals(1)
    expect(rule('homeRunLimit')).includes('Inherited from League')
    expect(stepped('Home run limit')).equals('5')
    expect(disabled('Save')).equals(true)
    expect(text()).includes('Game Rules saved')
    expect(has('Done')).equals(true)
    expect(events).deep.equals([
      {
        gameRules: null,
        resolvedGameRules: after.resolvedGameRules,
        canManage: true
      }
    ])
    // A second save reads once more; the next edit clears the line.
    await press('Stealing')
    expect(text()).not.includes('Game Rules saved')
    f.next = after
    await press('Save')
    await settle(20)
    expect(f.reads.group).equals(2)
    await press('Done')
    expect(events.at(-1)).equals('cancelled')
  })

  it('saves a season from its answer, reading nothing', async () => {
    const f = fake(undefined, seasonDetail(null, chain('season', [], null)))
    const events: unknown[] = []
    await open(f, 'season', undefined, events)
    expect(f.reads.season).equals(1)
    await choose('Rule set', 'iPride')
    await press('Save')
    await settle(20)
    expect(f.saves).deep.equals([
      ['season', 'szn_1', { gameRules: { preset: 'ipride.A' } }]
    ])
    expect(f.reads).deep.equals({ group: 0, season: 1 })
    expect(rule('stealing')).includes('iPride')
    expect(events).has.length(1)
  })

  it('shows a refused save and keeps the draft', async () => {
    const f = fake(groupDetail('team', null, chain('team', [LEAGUE_A], null)))
    await open(f, 'team')
    await press('Bunting')
    f.fail.save = true
    await press('Save')
    await settle(20)
    expect(text()).includes('Those rules were refused')
    expect(rule('bunting')).includes('Custom')
    expect(f.reads.group).equals(1)
  })

  it('shows a coach the summary and read-only rules', async () => {
    const resolved = chain('division', [LEAGUE_A], { preset: 'ipride.C' })
    const f = fake(groupDetail('division', null, resolved, false))
    await open(f, 'division')
    expect(text()).includes(IPRIDE_C)
    expect(rule('stealing')).includes('Stealing')
    expect(rule('stealing')).includes('Off')
    expect(rule('stealing')).includes('iPride')
    expect(rule('runAhead')).includes('20 after 3, 15 after 4, 10 after 5')
    expect(rule('runAhead')).not.includes("can't be changed")
    expect(has('Rule set')).equals(false)
    expect(has('Save')).equals(false)
    expect(document.querySelector('[aria-label^="Reset"]')).equals(null)
    expect(has('Done')).equals(true)
  })

  it('shows an admin’s read-only rule with why, and hides and shows a section', async () => {
    const f = fake(
      groupDetail('division', null, chain('division', [LEAGUE_A], null))
    )
    await open(f, 'division')
    expect(rule('runAhead')).includes(
      "Set by the rule set. This rule can't be changed here yet."
    )
    expect(rule('startBalls')).includes('Starting balls')
    await press('Hide Count')
    expect(rule('startBalls')).equals('')
    await press('Show Count')
    expect(rule('startBalls')).includes('Starting balls')
  })

  it('says when the answer has no Game Rules, and when it does not load', async () => {
    const f = fake(groupDetail('team', null, undefined))
    await open(f, 'team')
    expect(text()).includes('Game Rules are not available for this group yet.')
    await unmount()
    const broken = fake(groupDetail('team', null, undefined))
    broken.fail.load = true
    await open(broken, 'team')
    expect(text()).includes('The group did not load')
  })
})
