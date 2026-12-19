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
  buttons,
  find,
  mount,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { GAME_RULE_ROWS } from './gameRuleRows'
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
  /** When set, a save waits for it before it answers. */
  hold?: Promise<void>
  /** When set, a group read waits for it before it answers. */
  readHold?: Promise<void>
  /**
   * No signal: a group read answers the phone's stored copy (`copy`), or
   * fails when it must come from the server, as `CachingClient` does.
   */
  offline: boolean
  copy?: GroupDetail
  /** Each group read's options. */
  readOptions: unknown[]
}

function fake(group: GroupDetail | undefined, season?: SeasonDetail): Fake {
  const f: Fake = {
    client: undefined as unknown as TeamStationClient,
    reads: { group: 0, season: 0 },
    saves: [],
    fail: { load: false, save: false },
    next: group,
    offline: false,
    readOptions: []
  }
  f.client = {
    group: async (_ref: unknown, options?: { fromServer?: boolean }) => {
      f.reads.group++
      f.readOptions.push(options)
      await f.readHold
      if (f.offline) {
        if (options?.fromServer === true || f.copy == null)
          throw new Error('No signal')
        return f.copy
      }
      if (f.fail.load) throw new Error('The group did not load')
      return f.next
    },
    season: async () => {
      f.reads.season++
      if (f.fail.load) throw new Error('The season did not load')
      return season
    },
    updateGroup: async (ref: unknown, fields: unknown) => {
      await f.hold
      if (f.fail.save) throw new Error('Those rules were refused')
      f.saves.push(['group', ref, fields])
      return group?.group
    },
    updateSeason: async (
      id: string,
      fields: { gameRules: StoredGameRules | null }
    ) => {
      await f.hold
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

/** What the screen hands the shell to hold its moves with, while on show. */
let leave: { check: () => Promise<boolean>; holds: () => boolean } | undefined

async function open(
  f: Fake,
  level: GameRulesLevel,
  initial?: GameRulesSeed | Promise<GameRulesSeed>,
  events: unknown[] = []
): Promise<void> {
  await mount(
    <GameRulesScreen
      client={f.client}
      level={level}
      id={level === 'season' ? 'szn_1' : `${level}1`}
      initial={initial}
      onLoaded={loaded => events.push(['loaded', loaded])}
      onSaved={saved => events.push(saved)}
      onBeforeLeave={(check, holds) => {
        const held = { check, holds }
        leave = held
        return () => {
          if (leave === held) leave = undefined
        }
      }}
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
/** Whether the rule sets are offered: a radio row each. */
const ruleSets = (): boolean =>
  document.querySelector('[role="radiogroup"][aria-label="Rule set"]') != null
/** Picks the rule set `family` names from its radio rows. */
async function pick(family: string): Promise<void> {
  const node = document.querySelector<HTMLElement>(
    `[role="radiogroup"][aria-label="Rule set"] [role="radio"][aria-label="${family}"]`
  )
  expect(node, family).not.equals(null)
  await act(async () => {
    node!.click()
  })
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
    expect(ruleSets()).equals(true)
    expect(has('Inherit')).equals(false)
    await pick('iPride')
    expect(has('Default iPride division')).equals(true)
    expect(text()).includes('Each division can pick its own.')
    expect(text()).includes('iPride · Division A')
    expect(text()).includes('HR limit 5, extra HR ends the inning')
    expect(text()).includes('Rule set version ipride-2026-10-15')
    // Every section opens closed: nothing here is custom.
    expect(rule('stealing')).equals('')
    await press('Show Baserunning')
    expect(rule('stealing')).includes('iPride')
    // USA Softball: discipline and class.
    await pick('USA Softball')
    await tab('Discipline', "Women's")
    await choose('Class', 'C')
    expect(text()).includes("USA Softball Slowpitch · Women's C")
    expect(rule('stealing')).includes('USA Softball')
    // Baseball on a league stores no preset.
    await pick('Baseball')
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
    await press('Show Baserunning')
    await press('Show Game Length and Ending')
    expect(rule('stealing')).includes('Inherited from League')
    expect(rule('homeRunLimit')).includes('Inherited from League')
    expect(has('Inherit')).equals(true)
    await pick('iPride')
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
    // The sections holding a custom rule open; the rest start closed.
    expect(has('Hide Baserunning')).equals(true)
    expect(has('Hide Game Length and Ending')).equals(true)
    expect(has('Show Count')).equals(true)
    expect(has('Show Pitching Events')).equals(true)
    expect(rule('startBalls')).equals('')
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
    await press('Show Pitching Events')
    await press('Bunting')
    expect(rule('bunting')).includes('Custom')
    await press('Reset Bunting')
    expect(rule('bunting')).includes('iPride')
    expect(rule('bunting')).not.includes('Custom')
    // Reset to rule set clears every override and keeps the preset.
    await press('Show Baserunning')
    await press('Stealing')
    // It sits under the sections, by Save, so it never pushes the rule being
    // stepped down under the finger.
    const order = buttons()
    const resetAll = order.indexOf(find('Reset to rule set')!)
    // A header's old pill fades out over its new one, hidden from a reader.
    const pills = order.filter(
      node =>
        /^(Show|Hide) /.test(node.getAttribute('aria-label') ?? '') &&
        node.closest('[aria-hidden="true"]') == null
    )
    expect(pills.length).equals(6)
    for (const pill of pills) expect(resetAll).greaterThan(order.indexOf(pill))
    expect(resetAll).lessThan(order.indexOf(find('Save')!))
    await press('Reset to rule set')
    expect(rule('stealing')).includes('iPride')
    expect(has('Reset to rule set')).equals(false)
    // Inherit clears the preset and keeps the overrides.
    await press('Increase Home run limit')
    await pick('Inherit')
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
    await pick('Inherit')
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
    await press('Show Baserunning')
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
    await pick('iPride')
    await press('Save')
    await settle(20)
    expect(f.saves).deep.equals([
      ['season', 'szn_1', { gameRules: { preset: 'ipride.A' } }]
    ])
    expect(f.reads).deep.equals({ group: 0, season: 1 })
    await press('Show Baserunning')
    expect(rule('stealing')).includes('iPride')
    // The read by address, then the save.
    expect(events).has.length(2)
    expect(events[0]).deep.equals([
      'loaded',
      {
        gameRules: null,
        resolvedGameRules: chain('season', [], null),
        canManage: true
      }
    ])
  })

  it('saves a league without reading it again, from what its own rules resolve to', async () => {
    const f = fake(groupDetail('league', null, chain('league', [], null)))
    const events: unknown[] = []
    await open(f, 'league', undefined, events)
    expect(f.reads.group).equals(1)
    await pick('iPride')
    await press('Save')
    await settle(20)
    expect(f.saves).deep.equals([
      [
        'group',
        { kind: 'league', id: 'league1' },
        { gameRules: { preset: 'ipride.A' } }
      ]
    ])
    expect(f.reads.group).equals(1)
    expect(events.at(-1)).deep.equals({
      gameRules: { preset: 'ipride.A' },
      resolvedGameRules: chain('league', [], { preset: 'ipride.A' }),
      canManage: true
    })
    expect(disabled('Save')).equals(true)
    expect(text()).includes('Game Rules saved')
  })

  it('keeps an edit made while a save is under way', async () => {
    const f = fake(undefined, seasonDetail(null, chain('season', [], null)))
    await open(f, 'season')
    await pick('iPride')
    let answer: () => void = () => undefined
    f.hold = new Promise(resolve => {
      answer = resolve
    })
    await press('Save')
    await press('Show Baserunning')
    await press('Stealing')
    expect(rule('stealing')).includes('Custom')
    answer()
    await settle(20)
    expect(f.saves).has.length(1)
    expect(rule('stealing')).includes('Custom')
    expect(disabled('Save')).equals(false)
    f.hold = undefined
    await press('Save')
    await settle(20)
    expect(f.saves.at(-1)).deep.equals([
      'season',
      'szn_1',
      { gameRules: { preset: 'ipride.A', overrides: { stealing: true } } }
    ])
    expect(disabled('Save')).equals(true)
  })

  it('counts a group save whose read again fails as saved, and has a remount read', async () => {
    const before = groupDetail('team', null, chain('team', [LEAGUE_A], null))
    const f = fake(before)
    const events: unknown[] = []
    await open(
      f,
      'team',
      {
        gameRules: null,
        resolvedGameRules: before.resolvedGameRules,
        canManage: true
      },
      events
    )
    await press('Show Pitching Events')
    await press('Bunting')
    f.fail.load = true
    await press('Save')
    await settle(20)
    expect(f.saves).has.length(1)
    expect(text()).includes(
      'Game Rules saved, but they could not be read again.'
    )
    expect(document.querySelector('[role="alert"]')).equals(null)
    expect(disabled('Save')).equals(true)
    expect(has('Done')).equals(true)
    expect(rule('bunting')).includes('Custom')
    expect(events.at(-1)).equals(null)
  })

  it('offers Retry after a save that cleared an override and whose read failed, and Retry shows what was stored', async () => {
    const own: StoredGameRules = { overrides: { stealing: true } }
    const before = groupDetail('team', own, chain('team', [LEAGUE_A], own))
    const f = fake(before)
    const events: unknown[] = []
    await open(f, 'team', undefined, events)
    expect(f.reads.group).equals(1)
    // Its section opens, as it holds a custom rule.
    expect(rule('stealing')).includes('Custom')
    await press('Reset Stealing')
    f.fail.load = true
    await press('Save')
    await settle(20)
    expect(f.saves.at(-1)).deep.equals([
      'group',
      { kind: 'team', id: 'team1' },
      { gameRules: null }
    ])
    expect(text()).includes(
      'Game Rules saved, but they could not be read again.'
    )
    expect(disabled('Save')).equals(true)
    expect(has('Retry')).equals(true)
    // Retry reads the team again, and the switch shows what was stored.
    f.fail.load = false
    f.next = groupDetail('team', null, chain('team', [LEAGUE_A], null))
    await press('Retry')
    await settle(20)
    expect(f.reads.group).equals(3)
    expect(has('Retry')).equals(false)
    expect(rule('stealing')).includes('Inherited from League')
    expect(rule('stealing')).not.includes('applies on save')
    expect(text()).not.includes('Some changes apply on save')
    expect(text()).includes('Game Rules saved')
    expect(text()).not.includes('could not be read again')
    expect(disabled('Save')).equals(true)
    // The read reaches App, for a remount to start from.
    expect(events.at(-1)).deep.equals([
      'loaded',
      {
        gameRules: null,
        resolvedGameRules: chain('team', [LEAGUE_A], null),
        canManage: true
      }
    ])
  })

  it('holds leaving while a save is under way, until it is stored, and keeps the screen when it is refused', async () => {
    for (const level of ['division', 'season'] as const) {
      const detail = groupDetail(
        'division',
        null,
        chain('division', [LEAGUE_A], null)
      )
      const f = fake(detail, seasonDetail(null, chain('season', [], null)))
      const events: unknown[] = []
      await open(
        f,
        level,
        {
          gameRules: null,
          resolvedGameRules:
            level === 'season'
              ? chain('season', [], null)
              : detail.resolvedGameRules,
          canManage: true
        },
        events
      )
      expect(leave?.holds(), level).equals(false)
      await press('Show Baserunning')
      await press('Stealing')
      let answer: () => void = () => undefined
      f.hold = new Promise(resolve => {
        answer = resolve
      })
      await press('Save')
      // Nothing offers to stop it, and the shell's moves wait for it.
      expect(disabled('Cancel'), level).equals(true)
      expect(leave?.holds(), level).equals(true)
      let left: boolean | undefined
      leave!.check().then(
        accepted => (left = accepted),
        () => undefined
      )
      await settle(20)
      expect(left, level).equals(undefined)
      answer()
      await settle(20)
      expect(left, level).equals(true)
      expect(leave?.holds(), level).equals(false)
      expect(f.saves, level).has.length(1)
      expect(events.at(-1), level).deep.include({ canManage: true })
      // Refused: the move is turned down, and the screen shows why.
      await press('Stealing')
      f.fail.save = true
      f.hold = new Promise(resolve => {
        answer = resolve
      })
      await press('Save')
      left = undefined
      leave!.check().then(
        accepted => (left = accepted),
        () => undefined
      )
      answer()
      await settle(20)
      expect(left, level).equals(false)
      expect(text(), level).includes('Those rules were refused')
      await unmount()
      expect(leave, level).equals(undefined)
    }
  })

  it('holds a move asked while a save reads again until it has read, and seeds what it read', async () => {
    const detail = groupDetail('team', null, chain('team', [LEAGUE_A], null))
    const f = fake(detail)
    const events: unknown[] = []
    await open(
      f,
      'team',
      {
        gameRules: null,
        resolvedGameRules: detail.resolvedGameRules,
        canManage: true
      },
      events
    )
    await press('Show Baserunning')
    await press('Stealing')
    let read: () => void = () => undefined
    f.readHold = new Promise(resolve => {
      read = resolve
    })
    await press('Save')
    await settle(20)
    // Stored, and reading again: a move asked now waits for that read.
    expect(f.saves).has.length(1)
    expect(f.reads.group).equals(1)
    expect(leave?.holds()).equals(true)
    let left: boolean | undefined
    let seededFirst = false
    leave!.check().then(
      accepted => {
        seededFirst = events.some(
          e => e != null && typeof e === 'object' && !Array.isArray(e)
        )
        left = accepted
      },
      () => undefined
    )
    await settle(20)
    expect(left).equals(undefined)
    expect(events).deep.equals([])
    await act(async () => {
      read()
    })
    await settle(20)
    // The move goes only once what was read is handed to App's seed.
    expect(left).equals(true)
    expect(seededFirst).equals(true)
    expect(events.at(-1)).deep.include({ canManage: true })
    expect(text()).not.includes('could not be read again')
  })

  it('keeps no seed from a save whose screen went while it read again', async () => {
    const detail = groupDetail('team', null, chain('team', [LEAGUE_A], null))
    const f = fake(detail)
    const events: unknown[] = []
    await open(
      f,
      'team',
      {
        gameRules: null,
        resolvedGameRules: detail.resolvedGameRules,
        canManage: true
      },
      events
    )
    await press('Show Baserunning')
    await press('Stealing')
    let read: () => void = () => undefined
    f.readHold = new Promise(resolve => {
      read = resolve
    })
    await press('Save')
    await settle(20)
    expect(f.saves).has.length(1)
    expect(f.reads.group).equals(1)
    // Signed out while the read after the save is under way.
    await unmount()
    read()
    await settle(20)
    expect(events).deep.equals([])
  })

  it('takes a save as read again only from the server, never the phone’s copy from before it', async () => {
    const before = groupDetail('team', null, chain('team', [LEAGUE_A], null))
    const f = fake(before)
    const events: unknown[] = []
    await open(
      f,
      'team',
      {
        gameRules: null,
        resolvedGameRules: before.resolvedGameRules,
        canManage: true
      },
      events
    )
    await press('Show Baserunning')
    await press('Stealing')
    // The signal drops once the save is stored: the stored copy predates it.
    f.copy = before
    f.hold = Promise.resolve().then(() => {
      f.offline = true
    })
    await press('Save')
    await settle(20)
    expect(f.saves).has.length(1)
    expect(f.readOptions.at(-1)).deep.equals({ fromServer: true })
    expect(text()).includes(
      'Game Rules saved, but they could not be read again.'
    )
    expect(rule('stealing')).includes('Custom')
    expect(disabled('Save')).equals(true)
    expect(events.at(-1)).equals(null)
    // Retry reads from the server too, and offers itself again.
    await press('Retry')
    await settle(20)
    expect(f.readOptions.at(-1)).deep.equals({ fromServer: true })
    expect(rule('stealing')).includes('Custom')
    expect(has('Retry')).equals(true)
  })

  it('remounts after a save not read again from the server, never the phone’s copy from before it', async () => {
    const before = groupDetail('team', null, chain('team', [LEAGUE_A], null))
    const f = fake(before)
    await open(f, 'team', {
      gameRules: null,
      resolvedGameRules: before.resolvedGameRules,
      canManage: true
    })
    await press('Show Baserunning')
    await press('Stealing')
    f.copy = before
    f.hold = Promise.resolve().then(() => {
      f.offline = true
    })
    await press('Save')
    await settle(20)
    expect(text()).includes(
      'Game Rules saved, but they could not be read again.'
    )
    // A tab and back: App dropped the seed, and the remount reads. Offline
    // it shows its error and Retry, not Stealing inherited, as saved.
    await unmount()
    await open(f, 'team')
    expect(f.readOptions.at(-1)).deep.equals({ fromServer: true })
    expect(text()).includes('No signal')
    expect(has('Retry')).equals(true)
    expect(rule('stealing')).equals('')
    expect(has('Save')).equals(false)
    // The signal back, Retry shows what was stored.
    f.offline = false
    const sent = (f.saves[0][2] as { gameRules: StoredGameRules }).gameRules
    f.next = groupDetail('team', sent, chain('team', [LEAGUE_A], sent))
    await press('Retry')
    await settle(20)
    expect(rule('stealing')).includes('Custom')
  })

  it('reads a level as any other until this phone stores a Game Rules write', async () => {
    const before = groupDetail('team', null, chain('team', [LEAGUE_A], null))
    const f = fake(before)
    await open(f, 'team')
    expect(f.readOptions).deep.equals([undefined])
  })

  it('waits Save for a Retry read under way, and offers Retry once until it answers', async () => {
    const before = groupDetail('team', null, chain('team', [LEAGUE_A], null))
    const f = fake(before)
    await open(f, 'team', {
      gameRules: null,
      resolvedGameRules: before.resolvedGameRules,
      canManage: true
    })
    await press('Show Baserunning')
    await press('Stealing')
    f.fail.load = true
    await press('Save')
    await settle(20)
    expect(has('Retry')).equals(true)
    f.fail.load = false
    const own: StoredGameRules = { overrides: { stealing: true } }
    f.next = groupDetail('team', own, chain('team', [LEAGUE_A], own))
    let read: () => void = () => undefined
    f.readHold = new Promise(resolve => {
      read = resolve
    })
    const reads = f.reads.group
    await press('Retry')
    await settle(20)
    // One read: Retry is gone until it answers.
    expect(has('Retry')).equals(false)
    expect(f.reads.group).equals(reads + 1)
    // An edit made meanwhile cannot be saved over the read.
    await press('Show Pitching Events')
    await press('Bunting')
    expect(rule('bunting')).includes('Custom')
    expect(disabled('Save')).equals(true)
    await press('Save')
    await settle(20)
    expect(f.saves).has.length(1)
    read()
    await settle(20)
    // The read answered: the edit stays and can now be saved over it.
    expect(rule('stealing')).includes('Custom')
    expect(rule('bunting')).includes('Custom')
    expect(disabled('Save')).equals(false)
    f.readHold = undefined
    await press('Save')
    await settle(20)
    expect(f.saves.at(-1)).deep.equals([
      'group',
      { kind: 'team', id: 'team1' },
      { gameRules: { overrides: { stealing: true, bunting: true } } }
    ])
  })

  it('opens from the settings’ read under way, reading nothing of its own, and reads itself on Retry when that read fails', async () => {
    const own: StoredGameRules = { preset: 'ipride.C' }
    const detail = groupDetail(
      'division',
      own,
      chain('division', [LEAGUE_A], own)
    )
    const f = fake(detail)
    const events: unknown[] = []
    let land: (seed: GameRulesSeed) => void = () => undefined
    const handed = new Promise<GameRulesSeed>(resolve => {
      land = resolve
    })
    await open(f, 'division', handed, events)
    expect(text()).includes('Loading')
    const seed = {
      gameRules: own,
      resolvedGameRules: detail.resolvedGameRules,
      canManage: true
    }
    await act(async () => {
      land(seed)
    })
    await settle(20)
    expect(f.reads.group).equals(0)
    expect(text()).includes(IPRIDE_C)
    expect(events).deep.equals([['loaded', seed]])
    await unmount()
    const failed = Promise.reject(new Error('Settings did not load'))
    failed.catch(() => undefined)
    await open(f, 'division', failed)
    expect(text()).includes('Settings did not load')
    expect(f.reads.group).equals(0)
    await press('Retry')
    await settle(20)
    expect(f.reads.group).equals(1)
    expect(text()).includes(IPRIDE_C)
  })

  it('re-renders on a league tap only the rules it changes, its structured ones kept', async () => {
    const own: StoredGameRules = { preset: 'ipride.A' }
    const f = fake(groupDetail('league', own, chain('league', [], own)))
    await open(f, 'league')
    await press('Show Count')
    await press('Show Baserunning')
    const foul = GAME_RULE_ROWS.find(({ key }) => key === 'twoStrikeFoul')!
    const options = foul.options!
    let renders = 0
    foul.options = shown => {
      renders++
      return options(shown)
    }
    try {
      await press('Stealing')
      expect(rule('stealing')).includes('Custom')
      await press('Hide Baserunning')
      expect(renders).equals(0)
    } finally {
      foul.options = options
    }
  })

  it('shows a refused save and keeps the draft', async () => {
    const f = fake(groupDetail('team', null, chain('team', [LEAGUE_A], null)))
    await open(f, 'team')
    await press('Show Pitching Events')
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
    await press('Show Baserunning')
    await press('Show Game Length and Ending')
    expect(rule('stealing')).includes('Stealing')
    expect(rule('stealing')).includes('Off')
    expect(rule('stealing')).includes('iPride')
    expect(rule('runAhead')).includes('20 after 3, 15 after 4, 10 after 5')
    expect(rule('runAhead')).not.includes("can't be changed")
    expect(ruleSets()).equals(false)
    expect(has('Save')).equals(false)
    expect(document.querySelector('[aria-label^="Reset"]')).equals(null)
    expect(has('Done')).equals(true)
  })

  it('shows an admin’s read-only rule with why, and hides and shows a section', async () => {
    const f = fake(
      groupDetail('division', null, chain('division', [LEAGUE_A], null))
    )
    await open(f, 'division')
    await press('Show Game Length and Ending')
    expect(rule('runAhead')).includes(
      "Set by the rule set. This rule can't be changed here yet."
    )
    expect(rule('startBalls')).equals('')
    await press('Show Count')
    expect(rule('startBalls')).includes('Starting balls')
    await press('Hide Count')
    expect(rule('startBalls')).equals('')
  })

  it('opens a coach the sections holding a custom rule, and a page opened from settings likewise', async () => {
    const own: StoredGameRules = {
      preset: 'ipride.C',
      overrides: { bunting: true }
    }
    const resolved = chain('division', [LEAGUE_A], own)
    const f = fake(groupDetail('division', null, resolved, false))
    await open(f, 'division')
    expect(rule('bunting')).includes('Custom')
    expect(has('Hide Pitching Events')).equals(true)
    expect(has('Show Baserunning')).equals(true)
    expect(rule('stealing')).equals('')
    await unmount()
    const manager = fake(undefined)
    await open(manager, 'division', {
      gameRules: own,
      resolvedGameRules: resolved,
      canManage: true
    })
    expect(manager.reads.group).equals(0)
    expect(rule('bunting')).includes('Custom')
    expect(has('Hide Pitching Events')).equals(true)
    expect(has('Show Count')).equals(true)
  })

  it('says when the answer has no Game Rules, and when it does not load', async () => {
    const f = fake(groupDetail('team', null, undefined))
    await open(f, 'team')
    expect(text()).includes('Game Rules are not available for this group yet.')
    await unmount()
    const broken = fake(groupDetail('team', null, chain('team', [], null)))
    broken.fail.load = true
    await open(broken, 'team')
    expect(text()).includes('The group did not load')
    // Retry reads again, and shows the rules once they load.
    broken.fail.load = false
    await press('Retry')
    await settle(20)
    expect(broken.reads.group).equals(2)
    expect(text()).not.includes('The group did not load')
    expect(has('Retry')).equals(false)
    expect(ruleSets()).equals(true)
  })
})
