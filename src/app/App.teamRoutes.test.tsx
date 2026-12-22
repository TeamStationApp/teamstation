import { expect } from 'chai'
import { describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Keyboard } from 'react-native'

import {
  asPersonProfile,
  asRosterEntry,
  asSessionUser,
  TeamStationClient
} from '../common/api'
import { resolveGameRules } from '../common/gameRules/resolve'
import type { StoredGameRules } from '../common/gameRules/stored'
import {
  DEFAULT_PLAYING_TIME_RULES,
  type PlayingTimeRules
} from '../common/playingTimeRules'
import {
  asGroupDetail,
  type GroupBrief,
  type GroupDetail
} from '../common/publicGroups'
import { servedGameRules } from '../common/servedGameRules'
import { BASEBALL_STAT_FLAGS } from '../common/statFlags'
import { userIdOfGumbo } from '../common/userId'
import { confirmedChatAgeHooks } from '../test/chatAgeTesting'
import { candidate, FakeCandidateSearch } from '../test/fakeCandidateClient'
import { measureBoxes } from '../test/measureBoxes'
import { mintedRosterEntry } from '../test/mintedRosterEntry'
import { pageOfGames } from '../test/pageOf'
import { App, stackFor } from './App'
import { parseRoute, type Route } from './navigation/routes'
import { noteGameRulesWrite } from './screens/gameRulesWrites'

describe('team route frames', () => {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  it('plays a game opened at a moment, and a live one opened at its Videos', () => {
    const opened = (
      route: Omit<Extract<Route, { name: 'game' }>, 'name' | 'gameId'>
    ): unknown =>
      stackFor({ name: 'game', gameId: 'gam1', ...route }).home!.at(-1)
    expect(opened({ tab: 'watch' })).deep.include({
      tab: 'watch',
      autoPlay: 'live'
    })
    expect(opened({ videoId: 'v1', at: 30 })).deep.include({ autoPlay: true })
    expect(opened({ tab: 'info' })).deep.include({ autoPlay: false })
  })

  it('puts team or division settings under Playing Time Rules opened by its address', () => {
    for (const kind of ['team', 'division'] as const) {
      const route = { name: 'playingTimeRules' as const, kind, id: 'g1' }
      const stack = stackFor(route).home!
      expect(stack.at(-1)).deep.equals(route)
      expect(stack.at(-2)).deep.equals(
        stackFor({ name: 'groupSettings', kind, id: 'g1' }).home!.at(-1)
      )
    }
  })
  it('opens Playing Time Rules over its settings by address and from the settings row, and Save goes back to refreshed settings', async () => {
    const proto = TeamStationClient.prototype
    const originals = Object.getOwnPropertyDescriptors(proto)
    const saved: unknown[] = []
    let reads = 0
    let own: PlayingTimeRules | null = null
    const read = (kind: 'team' | 'division'): GroupDetail =>
      asGroupDetail({
        nonMemberView: false,
        group: {
          kind,
          id: 'canonical',
          name: kind === 'team' ? 'Demo Hawks' : 'Demo Regular',
          imageUrl: null,
          locality: null,
          startsOn: kind === 'division' ? '2027-03-01' : null,
          endsOn: kind === 'division' ? '2027-05-31' : null
        },
        parents: [],
        children: [],
        participatingDivisions: [],
        competingTeams: [],
        games: [],
        staff: [],
        canViewPrivate: false,
        canManage: true,
        playingTimeRules: own,
        divisionPlayingTimeRules:
          kind === 'team'
            ? {
                division: { id: 'sea1', name: 'Demo Regular' },
                rules: {
                  ...DEFAULT_PLAYING_TIME_RULES,
                  defensivePlayingTime: true
                }
              }
            : null
      })
    proto.whoAmI = async () =>
      asSessionUser({
        id: userIdOfGumbo(1),
        displayName: 'Demo Admin',
        isAdmin: false
      })
    proto.myRoles = async () => ({ teams: {}, guardianOf: [] })
    proto.hasNotifications = async () => false
    proto.group = async ref => {
      reads++
      return read(ref.kind === 'division' ? 'division' : 'team')
    }
    proto.gameProposals = async () => []
    proto.updateGroup = async (ref, fields) => {
      saved.push([ref, fields])
      own = fields.playingTimeRules ?? null
      return read(ref.kind === 'division' ? 'division' : 'team').group
    }
    const settle = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 60))
      })
    }
    const top = (): string =>
      document.querySelector('[data-scene-role="top"]')?.textContent ?? ''
    const press = async (label: string): Promise<void> => {
      const button = [
        ...document.querySelectorAll<HTMLElement>(
          '[data-scene-role="top"] [role="button"], [data-scene-role="top"] [role="switch"]'
        )
      ].find(node =>
        [node.getAttribute('aria-label'), node.textContent].some(
          name => name === label || name?.startsWith(label + ', ') === true
        )
      )
      expect(button, label).not.equals(undefined)
      await act(async () => {
        button!.click()
      })
      await settle()
    }
    try {
      for (const kind of ['team', 'division'] as const) {
        own = null
        saved.length = 0
        const settings = `/groups/${kind}/canonical/settings`
        window.history.replaceState(null, '', `${settings}/playing-time`)
        const host = document.createElement('div')
        document.body.append(host)
        const root = createRoot(host)
        try {
          await act(async () => {
            root.render(<App />)
          })
          await settle()
          expect(top()).includes(
            `Configures the playing time rules for this ${kind}.`
          )
          // Its settings are underneath: Cancel lands there.
          await press('Cancel')
          expect(window.location.pathname).equals(settings)
          expect(top()).includes(`${kind.toUpperCase()} DETAILS`)
          expect(top()).includes(kind === 'team' ? 'Division rules' : 'Off')
          await press('Playing Time Rules')
          expect(window.location.pathname).equals(`${settings}/playing-time`)
          if (kind === 'team') await press('Override division rules')
          else await press('Require Defensive Playing Time')
          const before = reads
          await press('Save')
          expect(saved).deep.equals([
            [
              { kind, id: 'canonical' },
              {
                playingTimeRules: {
                  ...DEFAULT_PLAYING_TIME_RULES,
                  defensivePlayingTime: true
                }
              }
            ]
          ])
          // Back on settings, read again: the row says whose rules apply.
          expect(window.location.pathname).equals(settings)
          expect(reads).greaterThan(before)
          expect(top()).includes(
            kind === 'team' ? 'Overridden for this team' : 'Division rules'
          )
        } finally {
          await act(async () => {
            root.unmount()
          })
          host.remove()
        }
      }
    } finally {
      Object.defineProperties(proto, originals)
      window.history.replaceState(null, '', '/')
    }
  }).timeout(20000)
  it('puts group settings, or a season and its settings, under Game Rules opened by its address', () => {
    for (const kind of ['league', 'team', 'division'] as const) {
      const route = { name: 'gameRules' as const, kind, id: 'g1' }
      const stack = stackFor(route).home!
      expect(stack.at(-1)).deep.equals(route)
      expect(stack.at(-2)).deep.equals(
        stackFor({ name: 'groupSettings', kind, id: 'g1' }).home!.at(-1)
      )
    }
    const season = {
      name: 'gameRules' as const,
      kind: 'season' as const,
      id: 'szn_1'
    }
    expect(Object.values(stackFor(season))[0]).deep.equals([
      { name: 'season', seasonId: 'szn_1' },
      { name: 'seasonSettings', seasonId: 'szn_1' },
      season
    ])
  })
  it('opens Game Rules from settings with their seed, reading only on return, and by its address with one read', async () => {
    const proto = TeamStationClient.prototype
    const originals = Object.getOwnPropertyDescriptors(proto)
    let reads = 0
    let own: StoredGameRules | null = null
    const read = (kind: 'team' | 'division'): GroupDetail =>
      asGroupDetail({
        nonMemberView: false,
        group: {
          kind,
          id: 'canonical',
          name: kind === 'team' ? 'Demo Hawks' : 'Demo Regular',
          imageUrl: null,
          locality: null,
          startsOn: kind === 'division' ? '2027-03-01' : null,
          endsOn: kind === 'division' ? '2027-05-31' : null
        },
        parents: [],
        children: [],
        participatingDivisions: [],
        competingTeams: [],
        games: [],
        staff: [],
        canViewPrivate: false,
        canManage: true,
        playingTimeRules: null,
        gameRules: own,
        resolvedGameRules: servedGameRules(
          resolveGameRules([
            { level: 'league', stored: { preset: 'ipride.A' } },
            { level: kind, stored: own }
          ])
        )
      })
    proto.whoAmI = async () =>
      asSessionUser({
        id: userIdOfGumbo(1),
        displayName: 'Demo Admin',
        isAdmin: false
      })
    proto.myRoles = async () => ({ teams: {}, guardianOf: [] })
    proto.hasNotifications = async () => false
    proto.group = async ref => {
      reads++
      return read(ref.kind === 'division' ? 'division' : 'team')
    }
    proto.gameProposals = async () => []
    proto.updateGroup = async (ref, fields) => {
      own = fields.gameRules ?? null
      return read(ref.kind === 'division' ? 'division' : 'team').group
    }
    const settle = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 60))
      })
    }
    const top = (): string =>
      document.querySelector('[data-scene-role="top"]')?.textContent ?? ''
    const press = async (label: string): Promise<void> => {
      const named = (scope: string): HTMLElement | undefined =>
        [
          ...document.querySelectorAll<HTMLElement>(
            `${scope}[role="button"], ${scope}[role="switch"]`
          )
        ].find(node =>
          [node.getAttribute('aria-label'), node.textContent].some(
            name => name === label || name?.startsWith(label + ', ') === true
          )
        )
      const button = named('[data-scene-role="top"] ') ?? named('')
      expect(button, label).not.equals(undefined)
      await act(async () => {
        button!.click()
      })
      await settle()
    }
    const expand = async (section: string): Promise<void> => {
      if (document.querySelector(`[aria-label="Show ${section}"]`) != null)
        await press(`Show ${section}`)
    }
    const tab = async (id: string): Promise<void> => {
      await act(async () => {
        document
          .querySelector<HTMLElement>(`[data-testid="tab-${id}"]`)!
          .click()
      })
      await settle()
    }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const settings = '/groups/division/canonical/settings'
    try {
      window.history.replaceState(null, '', settings)
      await act(async () => {
        root.render(<App />)
      })
      await settle()
      expect(top()).includes('iPride · Division A — from League')
      // From the settings: no read of its own, and one by the settings on
      // return, however it is left.
      for (const leave of ['Done', 'Back', 'none'] as const) {
        let before = reads
        await press('Game Rules')
        expect(window.location.pathname).equals(`${settings}/game-rules`)
        expect(top()).includes('Rule set')
        expect(reads, leave).equals(before)
        if (leave !== 'none') {
          // A section opens closed unless it holds a custom rule: the
          // second pass starts from the first pass's saved overrides.
          await expand('Baserunning')
          await press('Stealing')
          await press('Save')
          await expand('Pitching Events')
          await press('Bunting')
          await press('Save')
          // One read per save, and none by the settings beneath.
          expect(reads, leave).equals(before + 2)
          expect(top()).includes('Game Rules saved')
        }
        before = reads
        if (leave === 'Back') await press('Back')
        else await press('Done')
        expect(window.location.pathname).equals(settings)
        expect(reads, leave).equals(before + 1)
        own = null
      }
      // Saved, then a tab switch and back: the saved rules, from the seed.
      await press('Game Rules')
      await expand('Baserunning')
      await press('Stealing')
      await press('Save')
      await tab('videos')
      const before = reads
      await tab('home')
      expect(window.location.pathname).equals(`${settings}/game-rules`)
      expect(reads).equals(before + 1)
      // Its section holds a custom rule, so it opens, and nothing waits on
      // a save.
      expect(
        document.querySelector('[data-testid="game-rule-stealing"]')
          ?.textContent
      ).includes('Custom')
      const save = [
        ...document.querySelectorAll<HTMLElement>(
          '[data-scene-role="top"] [role="button"]'
        )
      ].find(node => node.textContent === 'Save')
      expect(save?.getAttribute('aria-disabled')).equals('true')
      // Left, its seed goes: its address, opened again in the same app,
      // reads once more (Game Rules' read alone, the settings beneath
      // already showing).
      await press('Done')
      expect(window.location.pathname).equals(settings)
      own = null
      const left = reads
      await act(async () => {
        window.history.pushState(null, '', `${settings}/game-rules`)
        window.dispatchEvent(
          new window.PopStateEvent('popstate', { state: window.history.state })
        )
      })
      await settle()
      expect(top()).includes('Rule set')
      expect(reads).equals(left + 1)
      expect(
        document.querySelector('[data-testid="game-rule-stealing"]')
          ?.textContent ?? ''
      ).not.includes('Custom')
      await press('Done')
      expect(window.location.pathname).equals(settings)
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
      Object.defineProperties(proto, originals)
      window.history.replaceState(null, '', '/')
    }
  })
  it('drops a held Game Rules seed when a Game Rules write is stored elsewhere, so a kept tab reads again', async () => {
    const proto = TeamStationClient.prototype
    const originals = Object.getOwnPropertyDescriptors(proto)
    /** The league's own rules, which a write elsewhere changes. */
    let league: StoredGameRules = { preset: 'ipride.A' }
    /** The client the app reads through. */
    const clients = new Set<TeamStationClient>()
    proto.whoAmI = async () =>
      asSessionUser({
        id: userIdOfGumbo(1),
        displayName: 'Demo Admin',
        isAdmin: false
      })
    proto.myRoles = async () => ({ teams: {}, guardianOf: [] })
    proto.hasNotifications = async () => false
    proto.group = async function (this: TeamStationClient) {
      clients.add(this)
      return asGroupDetail({
        nonMemberView: false,
        group: {
          kind: 'division',
          id: 'canonical',
          name: 'Demo Regular',
          imageUrl: null,
          locality: null,
          startsOn: '2027-03-01',
          endsOn: '2027-05-31'
        },
        parents: [],
        children: [],
        participatingDivisions: [],
        competingTeams: [],
        games: [],
        staff: [],
        canViewPrivate: false,
        canManage: true,
        playingTimeRules: null,
        gameRules: null,
        resolvedGameRules: servedGameRules(
          resolveGameRules([
            { level: 'league', stored: league },
            { level: 'division', stored: null }
          ])
        )
      })
    }
    proto.gameProposals = async () => []
    const settle = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 60))
      })
    }
    /** Whether the Stealing switch row shows on: `'true'` or `'false'`. */
    const stealing = (): string | null | undefined =>
      document
        .querySelector('[data-testid="game-rule-stealing"] [role="switch"]')
        ?.getAttribute('aria-checked')
    const click = async (selector: string): Promise<void> => {
      await act(async () => {
        document.querySelector<HTMLElement>(selector)!.click()
      })
      await settle()
    }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      window.history.replaceState(
        null,
        '',
        '/groups/division/canonical/settings'
      )
      await act(async () => {
        root.render(<App />)
      })
      await settle()
      const row = [
        ...document.querySelectorAll<HTMLElement>(
          '[data-scene-role="top"] [role="button"]'
        )
      ].find(node => node.textContent?.startsWith('Game Rules') === true)
      await act(async () => {
        row!.click()
      })
      await settle()
      if (document.querySelector('[aria-label="Show Baserunning"]') != null)
        await click('[aria-label="Show Baserunning"]')
      expect(stealing()).equals('false')
      // Kept in Home while a save in another tab changes the league's rules.
      await click('[data-testid="tab-videos"]')
      league = { preset: 'ipride.A', overrides: { stealing: true } }
      for (const client of clients) noteGameRulesWrite(client)
      await click('[data-testid="tab-home"]')
      if (document.querySelector('[aria-label="Show Baserunning"]') != null)
        await click('[aria-label="Show Baserunning"]')
      expect(window.location.pathname).equals(
        '/groups/division/canonical/settings/game-rules'
      )
      expect(stealing()).equals('true')
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
      Object.defineProperties(proto, originals)
      window.history.replaceState(null, '', '/')
    }
  })

  it('holds leaving Game Rules until its save answers, and keeps it when the save is refused', async () => {
    const proto = TeamStationClient.prototype
    const originals = Object.getOwnPropertyDescriptors(proto)
    let reads = 0
    let own: StoredGameRules | null = null
    let hold: Promise<void> | undefined
    const read = (): GroupDetail =>
      asGroupDetail({
        nonMemberView: false,
        group: {
          kind: 'division',
          id: 'canonical',
          name: 'Demo Regular',
          imageUrl: null,
          locality: null,
          startsOn: '2027-03-01',
          endsOn: '2027-05-31'
        },
        parents: [],
        children: [],
        participatingDivisions: [],
        competingTeams: [],
        games: [],
        staff: [],
        canViewPrivate: false,
        canManage: true,
        playingTimeRules: null,
        gameRules: own,
        resolvedGameRules: servedGameRules(
          resolveGameRules([
            { level: 'league', stored: { preset: 'ipride.A' } },
            { level: 'division', stored: own }
          ])
        )
      })
    proto.whoAmI = async () =>
      asSessionUser({
        id: userIdOfGumbo(1),
        displayName: 'Demo Admin',
        isAdmin: false
      })
    proto.myRoles = async () => ({ teams: {}, guardianOf: [] })
    proto.hasNotifications = async () => false
    proto.group = async () => {
      reads++
      return read()
    }
    proto.gameProposals = async () => []
    let refuse = false
    proto.updateGroup = async (ref, fields) => {
      // Stored only once the hold opens.
      await hold
      if (refuse) throw new Error('Those rules were refused')
      own = fields.gameRules ?? null
      return read().group
    }
    const settle = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 60))
      })
    }
    const named = (label: string): HTMLElement | undefined => {
      const among = (scope: string): HTMLElement | undefined =>
        [
          ...document.querySelectorAll<HTMLElement>(
            `${scope}[role="button"], ${scope}[role="switch"]`
          )
        ].find(node =>
          [node.getAttribute('aria-label'), node.textContent].some(
            name => name === label || name?.startsWith(label + ', ') === true
          )
        )
      return among('[data-scene-role="top"] ') ?? among('')
    }
    const press = async (label: string): Promise<void> => {
      const button = named(label)
      expect(button, label).not.equals(undefined)
      await act(async () => {
        button!.click()
      })
      await settle()
    }
    const stealing = (): string =>
      document.querySelector(
        '[data-scene-role="top"] [data-testid="game-rule-stealing"]'
      )?.textContent ?? ''
    const top = (): string =>
      document.querySelector('[data-scene-role="top"]')?.textContent ?? ''
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const settings = '/groups/division/canonical/settings'
    try {
      window.history.replaceState(null, '', settings)
      await act(async () => {
        root.render(<App />)
      })
      await settle()
      await press('Game Rules')
      await press('Show Baserunning')
      await press('Stealing')
      let store: () => void = () => undefined
      hold = new Promise(resolve => {
        store = resolve
      })
      await press('Save')
      // Nothing offers to stop a save under way.
      expect(named('Cancel')?.getAttribute('aria-disabled')).equals('true')
      // The chevron, and the browser's Back, wait for the save.
      const before = reads
      await press('Back')
      expect(window.location.pathname).equals(`${settings}/game-rules`)
      await act(async () => {
        window.history.back()
      })
      await settle()
      expect(window.location.pathname).equals(`${settings}/game-rules`)
      expect(stealing()).includes('Custom')
      expect(reads).equals(before)
      await act(async () => {
        store()
      })
      await settle()
      await settle()
      // Stored, read again by Game Rules, then left once: the settings
      // beneath read once, after the save.
      expect(own).deep.equals({ overrides: { stealing: true } })
      expect(window.location.pathname).equals(settings)
      expect(reads).equals(before + 2)
      // Opened again from what the settings read: the stored rule, with no
      // read of its own.
      await press('Game Rules')
      expect(window.location.pathname).equals(`${settings}/game-rules`)
      if (named('Show Baserunning') != null) await press('Show Baserunning')
      expect(stealing()).includes('Custom')
      expect(reads).equals(before + 2)
      // A refused save keeps the screen, and says why.
      await press('Stealing')
      refuse = true
      hold = new Promise(resolve => {
        store = resolve
      })
      await press('Save')
      await press('Back')
      await act(async () => {
        store()
      })
      await settle()
      expect(window.location.pathname).equals(`${settings}/game-rules`)
      expect(top()).includes('Those rules were refused')
      refuse = false
      await press('Cancel')
      expect(window.location.pathname).equals(settings)
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
      Object.defineProperties(proto, originals)
      window.history.replaceState(null, '', '/')
    }
  })
  it('reconstructs Settings under every directly opened management child', () => {
    for (const name of [
      'groupLocation',
      'groupAddPeople',
      'groupInvites'
    ] as const) {
      for (const kind of ['team', 'league'] as const) {
        const teamReturn =
          kind === 'team'
            ? { id: 'alias', address: 'team' as const, tab: 'schedule' }
            : undefined
        const route = { name, kind, id: 'canonical', teamReturn }
        const stack = stackFor(route).home!
        expect(stack.at(-1)).deep.equals(route)
        expect(stack.at(-2)).deep.equals({
          name: 'groupSettings',
          kind,
          id: 'canonical',
          teamReturn
        })
        if (kind === 'team')
          expect(stack[0]).deep.equals(
            stackFor({ name: 'team', teamId: 'alias', tab: 'schedule' })
              .home![0]
          )
      }
    }
  })
  it('retains the team or group return frame through settings address reconstruction', () => {
    for (const address of ['team', 'group'] as const) {
      const route = {
        name: 'groupSettings' as const,
        kind: 'team' as const,
        id: 'canonical',
        teamReturn: { id: 'alias', address, tab: 'schedule' }
      }
      const stack = stackFor(route).home!
      expect(stack[0]).deep.equals(
        stackFor(
          address === 'team'
            ? { name: 'team', teamId: 'alias', tab: 'schedule' }
            : { name: 'group', kind: 'team', id: 'alias', tab: 'schedule' }
        ).home![0]
      )
      expect(stack[1]).deep.equals(route)
    }
  })
  it('opens a team address before requesting private lists, retaining its tab', () => {
    const top = stackFor({ name: 'team', teamId: 'demo_alias', tab: 'roster' })
      .home?.[0]
    expect(top?.name).equals('team')
    if (top?.name !== 'team') throw new Error('Expected team frame')
    expect(top.team).includes({
      id: 'demo_alias',
      name: '',
      canViewPrivate: false
    })
    expect(top.tab).equals('roster')
  })
  it('puts the public/private team adapter underneath a direct settings address', () => {
    expect(
      stackFor({ name: 'groupSettings', kind: 'team', id: 'demo_team' }).home
    ).deep.equals([
      { name: 'group', kind: 'team', id: 'demo_team' },
      { name: 'groupSettings', kind: 'team', id: 'demo_team' }
    ])
  })
  it('puts a run’s league and Auto-Scheduler, on its season, under each screen of it', () => {
    const under = (address: string): unknown[] => {
      const [path, search = ''] = address.split('?')
      return Object.values(stackFor(parseRoute(path, `?${search}`)))[0]
    }
    const league = { name: 'group', kind: 'league', id: 'W' }
    const scheduler = {
      name: 'autoScheduler',
      leagueId: 'W',
      seasonId: 'szn_S'
    }
    const at = '/groups/league/W/scheduler'
    const run = { runLeagueId: 'W', runSeasonId: 'szn_S' }
    expect(under(`${at}?seasonId=szn_S`)).deep.equals([league, scheduler])
    expect(under(at)).deep.equals([
      league,
      { name: 'autoScheduler', leagueId: 'W' }
    ])
    for (const rest of [
      'leagues',
      'seasons/E',
      'groups',
      'ranks/games/E',
      'previews/p',
      'practice-previews/p'
    ]) {
      const stack = under(`${at}/${rest}?seasonId=szn_S`)
      expect(stack.slice(0, 2), rest).deep.equals([league, scheduler])
      expect(stack, rest).length(3)
    }
    // Eastside's screens, opened from Westside's run.
    expect(under(`${at}/fields?seasonId=szn_S&fieldsLeagueId=E`)).deep.equals([
      league,
      scheduler,
      { name: 'fieldManager', leagueId: 'E', ...run }
    ])
    const set = {
      name: 'scheduleDivision',
      leagueId: 'E',
      divisionId: 'd',
      ...run
    }
    expect(
      under(`${at}/divisions/d?seasonId=szn_S&divisionLeagueId=E`)
    ).deep.equals([league, scheduler, set])
    expect(
      under(`${at}/divisions/d/practices?seasonId=szn_S&divisionLeagueId=E`)
    ).deep.equals([
      league,
      scheduler,
      set,
      { ...set, name: 'divisionPractices' }
    ])
    // Its own division's practices sit over that division, as ever.
    const own = {
      name: 'scheduleDivision',
      leagueId: 'W',
      divisionId: 'd',
      runSeasonId: 'szn_S'
    }
    expect(under(`${at}/divisions/d/practices?seasonId=szn_S`)).deep.equals([
      league,
      scheduler,
      own,
      { ...own, name: 'divisionPractices' }
    ])
  })
  it('retains ordinary group and game settings frame behavior', () => {
    expect(
      stackFor({ name: 'group', kind: 'league', id: 'demo_league' }).home
    ).deep.equals([{ name: 'group', kind: 'league', id: 'demo_league' }])
    expect(
      stackFor({ name: 'gameSettings', gameId: 'demo_game' }).home?.map(
        frame => frame.name
      )
    ).deep.equals(['game', 'gameSettings'])
  })
})

describe('team settings browser history', () => {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  it('returns to the original section after Back and Forward while individual saves stay in settings', async () => {
    const proto = TeamStationClient.prototype
    const originals = Object.getOwnPropertyDescriptors(proto)
    const detail = asGroupDetail({
      nonMemberView: false,
      group: {
        kind: 'team',
        id: 'canonical',
        name: 'Demo Hawks',
        imageUrl: null,
        locality: null
      },
      parents: [],
      children: [],
      participatingDivisions: [],
      competingTeams: [],
      games: [],
      staff: [],
      canViewPrivate: false,
      canManage: true
    })
    proto.whoAmI = async () =>
      asSessionUser({
        id: userIdOfGumbo(1),
        displayName: 'Demo Admin',
        isAdmin: false
      })
    proto.myRoles = async () => ({ teams: {}, guardianOf: [] })
    proto.hasNotifications = async () => false
    proto.group = async () => detail
    proto.gameProposals = async () => []
    proto.updateGroup = async () => detail.group
    const settle = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 60))
      })
    }
    const press = async (label: string): Promise<void> => {
      const button = [
        ...document.querySelectorAll<HTMLElement>(
          '[role="button"], [role="tab"]'
        )
      ].find(
        node => (node.getAttribute('aria-label') ?? node.textContent) === label
      )
      expect(button, label).not.equals(undefined)
      await act(async () => {
        button!.click()
      })
      await settle()
    }
    try {
      for (const [path, tab] of [
        ['/teams/alias?tab=schedule', 'Schedule'],
        ['/groups/team/alias?tab=stats', 'Stats']
      ]) {
        window.history.replaceState(null, '', path)
        const host = document.createElement('div')
        document.body.append(host)
        const root = createRoot(host)
        try {
          await act(async () => {
            root.render(<App />)
          })
          await settle()
          await press('Team settings')
          await act(async () => {
            window.history.back()
            await new Promise(resolve => setTimeout(resolve, 60))
          })
          await settle()
          expect(window.location.pathname + window.location.search).equals(path)
          await act(async () => {
            window.history.forward()
            await new Promise(resolve => setTimeout(resolve, 60))
          })
          await settle()
          expect(window.location.pathname).equals(
            '/groups/team/canonical/settings'
          )
          const input = document.querySelector<HTMLInputElement>(
            '[aria-label="Name"]'
          )!
          await act(async () => {
            Object.getOwnPropertyDescriptor(
              window.HTMLInputElement.prototype,
              'value'
            )!.set!.call(input, 'Wrens')
            input.dispatchEvent(new window.Event('input', { bubbles: true }))
          })
          await press('Save name')
          expect(window.location.pathname).equals(
            '/groups/team/canonical/settings'
          )
          await press('Back')
          expect(window.location.pathname + window.location.search).equals(path)
          expect(
            document.querySelector(
              '[aria-label="Team sections"] [aria-selected="true"]'
            )?.textContent
          ).equals(tab)
        } finally {
          await act(async () => {
            root.unmount()
          })
          host.remove()
        }
      }
    } finally {
      Object.defineProperties(proto, originals)
      window.history.replaceState(null, '', '/')
    }
  })

  it('shows team settings as it was left when Back comes from Add Person', async () => {
    const proto = TeamStationClient.prototype
    const originals = Object.getOwnPropertyDescriptors(proto)
    const detail = asGroupDetail({
      nonMemberView: false,
      group: {
        kind: 'team',
        id: 'canonical',
        name: 'Demo Hawks',
        imageUrl: null,
        locality: null
      },
      parents: [],
      children: [],
      participatingDivisions: [],
      competingTeams: [],
      games: [],
      staff: [],
      canViewPrivate: false,
      canManage: true
    })
    proto.whoAmI = async () =>
      asSessionUser({
        id: userIdOfGumbo(1),
        displayName: 'Demo Admin',
        isAdmin: false
      })
    proto.myRoles = async () => ({ teams: {}, guardianOf: [] })
    proto.hasNotifications = async () => false
    proto.group = async () => detail
    proto.gameProposals = async () => []
    const settle = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 60))
      })
    }
    window.history.replaceState(null, '', '/groups/team/canonical/settings')
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(<App />)
      })
      await settle()
      const input = document.querySelector<HTMLInputElement>(
        '[aria-label="Name"]'
      )!
      expect(input).not.equals(null)
      // A name typed and not saved yet.
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          'value'
        )!.set!.call(input, 'Wrens')
        input.dispatchEvent(new window.Event('input', { bubbles: true }))
      })
      const add = [...document.querySelectorAll<HTMLElement>('[role="button"]')]
        .filter(node => node.closest('[data-scene-role="top"]') != null)
        .find(
          node => node.textContent?.startsWith('Add Person to Team') === true
        )
      expect(add).not.equals(undefined)
      await act(async () => {
        add!.click()
      })
      await settle()
      expect(window.location.pathname).not.equals(
        '/groups/team/canonical/settings'
      )
      await act(async () => {
        window.history.back()
        await new Promise(resolve => setTimeout(resolve, 60))
      })
      await settle()
      expect(window.location.pathname).equals('/groups/team/canonical/settings')
      // The same screen, as it was left: not a fresh load.
      const again = document.querySelector<HTMLInputElement>(
        '[data-scene-role="top"] [aria-label="Name"]'
      )
      expect(again).equals(input)
      expect(again!.value).equals('Wrens')
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
      Object.defineProperties(proto, originals)
      window.history.replaceState(null, '', '/')
    }
  })
})

describe("team settings' Create Player", () => {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  it('sits on team settings at its own address, as Add Player does', () => {
    const teamReturn = { id: 'alias', address: 'team' as const, tab: 'roster' }
    for (const name of ['teamCreatePlayer', 'teamAddPlayer'] as const) {
      const route = { name, kind: 'team' as const, id: 'canonical', teamReturn }
      const stack = stackFor(route).home!
      expect(stack.at(-1)).deep.equals(route)
      expect(stack.at(-2)).deep.equals({
        name: 'groupSettings',
        kind: 'team',
        id: 'canonical',
        teamReturn
      })
    }
  })

  it('opens Create Player and Add Player for a scorekeeper from Team management, and returns with the toast', async () => {
    const proto = TeamStationClient.prototype
    const originals = Object.getOwnPropertyDescriptors(proto)
    const detail = asGroupDetail({
      nonMemberView: false,
      group: {
        kind: 'team',
        id: 'canonical',
        name: 'Ridgeview Falcons',
        imageUrl: null,
        locality: null
      },
      parents: [],
      children: [],
      participatingDivisions: [],
      competingTeams: [],
      games: [],
      staff: [],
      canViewPrivate: true,
      canManage: false,
      canManageRoster: true
    })
    const created: unknown[] = []
    const added: unknown[] = []
    // Nothing answers the app's other requests here, which would leave the
    // client offline; the search is answered.
    Object.defineProperty(proto, 'offline', {
      configurable: true,
      get: () => false,
      set: () => undefined
    })
    // Add Player asks the search socket, which finds him.
    const search = new FakeCandidateSearch(frame =>
      frame.mode === 'people' && frame.forTeam === 'canonical'
        ? [candidate('Corbin Burnes')]
        : []
    )
    proto.rosterCandidates = async () => {
      throw new Error('Add Player asks the search socket, not the route')
    }
    proto.addExistingRosterPlayer = async (teamId, body) => {
      added.push({ teamId, userId: body.userId })
      return {
        entry: mintedRosterEntry({
          firstName: 'Corbin',
          lastName: 'Burnes',
          jersey: null,
          bats: 'right',
          throws: 'right',
          positions: []
        }),
        noticeId: null
      }
    }
    proto.whoAmI = async () =>
      asSessionUser({
        id: userIdOfGumbo(1),
        displayName: 'Demo Scorer',
        isAdmin: false
      })
    proto.myRoles = async () => ({
      teams: { canonical: ['scorekeeper'] },
      guardianOf: []
    })
    proto.hasNotifications = async () => false
    let reads = 0
    proto.group = async () => {
      reads++
      return detail
    }
    proto.gameProposals = async () => []
    proto.createRosterPlayer = async (teamId, body) => {
      created.push({ teamId, body })
      return mintedRosterEntry(body)
    }
    const settle = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 60))
      })
    }
    const press = async (label: string): Promise<void> => {
      // A screen beneath stays drawn, out of reach; of the rest, a button
      // named exactly so comes first.
      const buttons = [
        ...document.querySelectorAll<HTMLElement>('[role="button"]')
      ].filter(node => node.closest('[data-scene-role="covered"]') == null)
      const button =
        buttons.find(node => node.getAttribute('aria-label') === label) ??
        buttons.find(node => (node.textContent ?? '').startsWith(label))
      expect(button, label).not.equals(undefined)
      await act(async () => {
        button!.click()
      })
      await settle()
    }
    /** Add Player's scene leaves before team settings hears of it. */
    const slidAway = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 800))
      })
    }
    window.history.replaceState(null, '', '/groups/team/canonical/settings')
    const restoreRects = measureBoxes()
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(<App searchSocketFactory={search.factory} />)
      })
      await settle()
      expect(document.body.textContent).includes('Only a current administrator')
      const dismiss = Keyboard.dismiss.bind(Keyboard)
      let dismissed = 0
      Keyboard.dismiss = () => {
        dismissed++
      }
      await press('Create Player')
      Keyboard.dismiss = dismiss
      // The screen left stays mounted: its field must not keep the keyboard.
      expect(dismissed).greaterThan(0)
      expect(window.location.pathname).equals(
        '/groups/team/canonical/settings/create-player'
      )
      const input = document.querySelector<HTMLInputElement>(
        '[aria-label="First name"]'
      )!
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          'value'
        )!.set!.call(input, 'Walker')
        input.dispatchEvent(new window.Event('input', { bubbles: true }))
      })
      const before = reads
      await press('Create Player')
      expect(created).has.length(1)
      // Kept beneath the form: its list reads the new player again.
      expect(reads).greaterThan(before)
      expect(window.location.pathname).equals('/groups/team/canonical/settings')
      expect(document.body.textContent).includes('Created Walker')

      // Add Player slides up over team settings, and Add to Roster returns.
      await press('Add Player')
      expect(window.location.pathname).equals(
        '/groups/team/canonical/settings/add-player'
      )
      // A sheet rising over the page: nothing to drag back.
      expect(
        document.querySelector<HTMLElement>('[data-swipe-back]')?.dataset
          .swipeBack
      ).equals('false')
      await press('Choose Corbin B')
      const beforeAdd = reads
      await press('Add to Roster')
      await slidAway()
      expect(reads).greaterThan(beforeAdd)
      expect(added).deep.equals([
        { teamId: 'canonical', userId: candidate('Corbin Burnes').userId }
      ])
      expect(search.frames.some(frame => frame.forTeam === 'canonical')).equals(
        true
      )
      expect(window.location.pathname).equals('/groups/team/canonical/settings')
      expect(document.body.textContent).includes('Added Corbin B to the roster')
      // A save that stays on the form: Back finds the list read again.
      await press('Create Player')
      const form = document.querySelector<HTMLInputElement>(
        '[aria-label="First name"]'
      )!
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          'value'
        )!.set!.call(form, 'Hank')
        form.dispatchEvent(new window.Event('input', { bubbles: true }))
      })
      const beforeAnother = reads
      await press('Create Player and Add Another')
      expect(window.location.pathname).equals(
        '/groups/team/canonical/settings/create-player'
      )
      await press('Back')
      expect(reads).greaterThan(beforeAnother)
      // And the browser's Back, which moves the address on its way there.
      await press('Create Player')
      const again = document.querySelector<HTMLInputElement>(
        '[aria-label="First name"]'
      )!
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          'value'
        )!.set!.call(again, 'Ivan')
        again.dispatchEvent(new window.Event('input', { bubbles: true }))
      })
      await press('Create Player and Add Another')
      const beforeBrowserBack = reads
      await act(async () => {
        window.history.back()
      })
      await settle()
      expect(window.location.pathname).equals('/groups/team/canonical/settings')
      expect(reads).greaterThan(beforeBrowserBack)
      // Cancel changes nothing.
      await press('Add Player')
      await press('Cancel')
      await slidAway()
      expect(window.location.pathname).equals('/groups/team/canonical/settings')
      expect(added).has.length(1)
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
      restoreRects()
      Object.defineProperties(proto, originals)
      window.history.replaceState(null, '', '/')
    }
  })
})

describe('a person’s profile, through the app', () => {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  it('opens from the roster for the team’s coach at its own address, titled with their name, and the old manage address opens Settings', async () => {
    const proto = TeamStationClient.prototype
    const originals = Object.getOwnPropertyDescriptors(proto)
    const detail = asGroupDetail({
      nonMemberView: false,
      group: {
        kind: 'team',
        id: 'canonical',
        name: 'Demo Hawks',
        imageUrl: null,
        locality: null
      },
      parents: [],
      children: [],
      participatingDivisions: [],
      competingTeams: [],
      games: [],
      staff: [],
      canViewPrivate: true,
      canManage: false,
      canManagePeople: true
    })
    const asked: unknown[] = []
    proto.whoAmI = async () =>
      asSessionUser({
        id: userIdOfGumbo(1),
        displayName: 'Demo Coach',
        isAdmin: false
      })
    proto.myRoles = async () => ({
      teams: { canonical: ['coach'] },
      guardianOf: []
    })
    proto.hasNotifications = async () => false
    proto.group = async () => detail
    proto.gameProposals = async () => []
    proto.teamGamesPage = async (_id, query) => pageOfGames([], query)
    proto.teamStatsTable = async () => ({
      lines: [],
      statFlags: BASEBALL_STAT_FLAGS
    })
    proto.teamPitchingStatsTable = async () => ({
      lines: [],
      statFlags: BASEBALL_STAT_FLAGS
    })
    proto.roster = async () => [
      asRosterEntry({
        userId: userIdOfGumbo(203),
        gumboId: 203,
        shortName: 'Pat N',
        jersey: null,
        positions: [],
        isPlayer: false,
        role: 'member',
        section: 'family',
        staffRoles: [],
        inheritedFrom: null
      })
    ]
    proto.personProfile = async (kind, id, userId) => {
      asked.push([kind, id, userId])
      return asPersonProfile({
        context: { kind: 'team', id: 'canonical', name: 'Demo Hawks' },
        person: {
          userId: userIdOfGumbo(203),
          gumboId: 203,
          shortName: 'Pat N',
          fullName: 'Pat Neshek',
          avatarUrl: null,
          canHoldRoles: true
        },
        guardianOf: [],
        sections: [],
        viewer: { manages: true, admin: false }
      })
    }
    const settle = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 60))
      })
    }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      window.history.replaceState(null, '', '/teams/alias?tab=team')
      await act(async () => {
        root.render(<App />)
      })
      await settle()
      const row = [
        ...document.querySelectorAll<HTMLElement>('[role="button"]')
      ].find(node => node.textContent?.includes('Pat N') === true)
      expect(row).not.equals(undefined)
      await act(async () => {
        row!.click()
      })
      await settle()
      expect(asked).deep.equals([['team', 'canonical', userIdOfGumbo(203)]])
      expect(window.location.pathname).equals(
        '/teams/canonical/people/usr_111111111111111111114W'
      )
      expect(document.body.textContent).includes('Pat Neshek')
      expect(document.body.textContent).includes('Team · Demo Hawks')
      await act(async () => {
        root.unmount()
      })

      const again = createRoot(host)
      window.history.replaceState(null, '', '/teams/canonical/manage')
      await act(async () => {
        again.render(<App />)
      })
      await settle()
      expect(window.location.pathname).equals('/groups/team/canonical/settings')
      await act(async () => {
        again.unmount()
      })
    } finally {
      host.remove()
      Object.defineProperties(proto, originals)
      window.history.replaceState(null, '', '/')
    }
  })
})

describe('roles given by somebody else, through the app', () => {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  it('reads the signed-in person’s roles again when the inbox opens', async () => {
    const proto = TeamStationClient.prototype
    const originals = Object.getOwnPropertyDescriptors(proto)
    let reads = 0
    proto.whoAmI = async () =>
      asSessionUser({
        id: userIdOfGumbo(1),
        displayName: 'Demo Member',
        isAdmin: false
      })
    proto.myRoles = async () => {
      reads++
      return { teams: {}, guardianOf: [] }
    }
    proto.hasNotifications = async () => true
    proto.notifications = async () => ({
      items: [],
      hasPending: false,
      nextCursor: null
    })
    const settle = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 60))
      })
    }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      window.history.replaceState(null, '', '/')
      await act(async () => {
        root.render(<App />)
      })
      await settle()
      const before = reads
      expect(before).greaterThan(0)
      await act(async () => {
        document
          .querySelector<HTMLElement>('[aria-label^="Account, "]')!
          .click()
      })
      await settle()
      const row = document.querySelector<HTMLElement>(
        '[aria-label="Notifications"]'
      )
      expect(row).not.equals(null)
      await act(async () => {
        row!.click()
      })
      await settle()
      expect(window.location.pathname).equals('/notifications')
      expect(reads).equals(before + 1)
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
      Object.defineProperties(proto, originals)
      window.history.replaceState(null, '', '/')
    }
  })
})

describe('a division’s and a league’s People tab, however the page is opened', () => {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  const people = [
    asRosterEntry({
      userId: userIdOfGumbo(203),
      gumboId: 203,
      shortName: 'Pat N',
      jersey: null,
      positions: [],
      isPlayer: false,
      role: 'member',
      section: 'spectator',
      staffRoles: [],
      inheritedFrom: null
    })
  ]
  const detailOf = (
    kind: 'division' | 'league',
    canSeePeople: boolean
  ): ReturnType<typeof asGroupDetail> =>
    asGroupDetail({
      nonMemberView: false,
      group: {
        kind,
        id: kind === 'division' ? 'sea_spring' : 'lea_demo',
        name: kind === 'division' ? 'Demo Regular' : 'Demo League',
        imageUrl: null,
        locality: null
      },
      parents: [],
      children: [],
      participatingDivisions: [],
      competingTeams: [],
      games: [],
      staff: [],
      canViewPrivate: true,
      canManage: false,
      canManagePeople: false,
      canSeePeople
    })

  /** Opens `path` in the app as a signed-in member, and answers the tabs. */
  async function open(
    path: string,
    canSeePeople: boolean,
    /** The member manages the division, and may change its settings. */
    manage = false
  ): Promise<{ tabs: string[]; asked: unknown[]; done: () => Promise<void> }> {
    const proto = TeamStationClient.prototype
    const originals = Object.getOwnPropertyDescriptors(proto)
    const asked: unknown[] = []
    proto.whoAmI = async () =>
      asSessionUser({
        id: userIdOfGumbo(1),
        displayName: 'Demo Member',
        isAdmin: false
      })
    proto.myRoles = async () => ({ teams: {}, guardianOf: [] })
    proto.hasNotifications = async () => false
    proto.divisions = async () => [
      {
        id: 'sea_spring',
        leagueId: null,
        leaguePictureUrl: null,
        name: 'Demo Regular',
        year: 2026,
        term: null,
        ageGroup: null,
        teams: 0,
        games: 0,
        videos: 0,
        logoUrl: null
      }
    ]
    /** What has been saved over the group, which each later read answers. */
    let stored: object = {}
    proto.group = async ref => {
      asked.push(['group', ref.kind, ref.id])
      const detail = detailOf(
        ref.kind === 'league' ? 'league' : 'division',
        canSeePeople
      )
      return {
        ...detail,
        group: { ...detail.group, ...stored },
        ...(manage ? { canManage: true } : {})
      }
    }
    proto.divisionBrief = async id => {
      asked.push(['brief', id])
      return detailOf('division', canSeePeople) as GroupBrief
    }
    proto.updateGroup = (async (
      ref: { kind: string; id: string },
      fields: object
    ) => {
      asked.push(['update', ref.kind, ref.id, fields])
      stored = fields
      return {}
    }) as unknown as typeof proto.updateGroup
    proto.divisionGamesPage = async (_id, query) => pageOfGames([], query)
    proto.divisionTeams = async () => []
    proto.standings = async () => []
    proto.divisionStats = async divisionId => ({
      divisionId,
      batting: [],
      pitching: []
    })
    proto.gameProposals = async () => []
    proto.levelPeople = async (kind, id) => {
      asked.push(['people', kind, id])
      return { people, manages: false, admin: false }
    }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    window.history.replaceState(null, '', path)
    await act(async () => {
      root.render(<App />)
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 80))
    })
    const tabs = [
      ...document.querySelectorAll<HTMLElement>('[role="tab"]')
    ].map(node => node.textContent ?? '')
    return {
      tabs,
      asked,
      done: async () => {
        await act(async () => {
          root.unmount()
        })
        host.remove()
        Object.defineProperties(proto, originals)
        window.history.replaceState(null, '', '/')
      }
    }
  }

  it('opens a division’s old date-range address on division settings, and saves a division from its Time frame row', async () => {
    const opened = await open(
      '/groups/division/sea_spring/settings/time-frame',
      true,
      true
    )
    const press = async (label: string): Promise<void> => {
      const node =
        document.querySelector<HTMLElement>(`[aria-label="${label}"]`) ??
        [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
          one => one.textContent === label
        )
      expect(node, label).not.equals(undefined)
      await act(async () => {
        node!.click()
        await new Promise(resolve => setTimeout(resolve, 80))
      })
    }
    const reads = (): number =>
      opened.asked.filter(call => Array.isArray(call) && call[0] === 'group')
        .length
    try {
      expect(document.body.textContent).includes('Division Settings')
      expect(window.location.pathname).equals(
        '/groups/division/sea_spring/settings'
      )
      const year = new Date().getFullYear()
      await press('Time frame: Not set')
      await press(`Spring ${year}`)
      // Only the range's own button saves.
      expect(JSON.stringify(opened.asked)).not.includes('"update"')
      const before = reads()
      await press('Use this range')
      expect(opened.asked).deep.include([
        'update',
        'division',
        'sea_spring',
        { startsOn: `${year}-03-01`, endsOn: `${year}-05-31` }
      ])
      // The row reads the division again.
      expect(reads()).greaterThan(before)
      // With Reduce Motion the new dates come inside the card's own fade.
      for (let half = 0; half < 2; half++)
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 150))
        })
      expect(
        document.querySelector(`[aria-label="Time frame: Spring ${year}"]`)
      ).not.equals(null)
      expect(window.location.pathname).equals(
        '/groups/division/sea_spring/settings'
      )
    } finally {
      await opened.done()
    }
  })

  it('shows the division’s People at its own address, as Home opens it, for whoever the server lets read them', async () => {
    const seen = await open('/divisions/sea_spring?tab=people', true)
    try {
      expect(seen.tabs).includes('People')
      // Asked for the division alone, never its teams and games.
      expect(seen.asked).deep.include(['brief', 'sea_spring'])
      expect(seen.asked).not.deep.include(['group', 'division', 'sea_spring'])
      // The address asked for People, and People is what opened.
      expect(seen.asked).deep.include(['people', 'division', 'sea_spring'])
      expect(document.body.textContent).includes('Pat N')
      expect(window.location.search).includes('tab=people')
    } finally {
      await seen.done()
    }
    const unseen = await open('/divisions/sea_spring?tab=people', false)
    try {
      expect(unseen.tabs).not.includes('People')
      expect(unseen.asked).not.deep.include([
        'people',
        'division',
        'sea_spring'
      ])
      expect(window.location.search).not.includes('tab=people')
    } finally {
      await unseen.done()
    }
  })

  it('shows the same tab on the division’s group page', async () => {
    const seen = await open('/groups/division/sea_spring', true)
    try {
      expect(seen.tabs).includes('People')
    } finally {
      await seen.done()
    }
  })

  it('shows a league’s People at either of its addresses, and not to anybody else', async () => {
    for (const path of ['/leagues/lea_demo', '/groups/league/lea_demo']) {
      const seen = await open(path, true)
      try {
        expect(seen.tabs, path).includes('People')
        expect(seen.asked, path).deep.include(['group', 'league', 'lea_demo'])
      } finally {
        await seen.done()
      }
      const unseen = await open(path, false)
      try {
        expect(unseen.tabs, path).includes('Divisions')
        expect(unseen.tabs, path).not.includes('People')
      } finally {
        await unseen.done()
      }
    }
  })
})

describe('a people section’s adds, through the app', () => {
  confirmedChatAgeHooks()
  const team = asGroupDetail({
    nonMemberView: false,
    group: {
      kind: 'team',
      id: 'canonical',
      name: 'Demo Hawks',
      imageUrl: null,
      locality: null
    },
    parents: [],
    children: [],
    participatingDivisions: [],
    competingTeams: [],
    games: [],
    staff: [],
    canViewPrivate: true,
    canManage: true,
    canManageRoster: true,
    canManagePeople: true,
    canSeePeople: true
  })
  const admin = asRosterEntry({
    userId: userIdOfGumbo(1),
    gumboId: 1,
    shortName: 'Demo Admin',
    jersey: null,
    positions: [],
    isPlayer: false,
    role: 'owner',
    section: 'admin',
    staffRoles: [],
    inheritedFrom: null
  })

  /** The app at `address`, and where pressing `labels` in turn leads. */
  const follow = async (address: string, labels: string[]): Promise<string> => {
    const proto = TeamStationClient.prototype
    const originals = Object.getOwnPropertyDescriptors(proto)
    Object.defineProperty(proto, 'offline', {
      configurable: true,
      get: () => false,
      set: () => undefined
    })
    proto.whoAmI = async () =>
      asSessionUser({
        id: userIdOfGumbo(1),
        displayName: 'Demo Admin',
        isAdmin: false
      })
    proto.myRoles = async () => ({ teams: {}, guardianOf: [] })
    proto.hasNotifications = async () => false
    proto.group = async () => team
    proto.gameProposals = async () => []
    proto.roster = async () => [admin]
    proto.teamGamesPage = async (_id, query) => pageOfGames([], query)
    proto.teamStatsTable = async () => ({
      lines: [],
      statFlags: BASEBALL_STAT_FLAGS
    })
    proto.teamPitchingStatsTable = async () => ({
      lines: [],
      statFlags: BASEBALL_STAT_FLAGS
    })
    proto.standings = async () => []
    proto.follows = async () => []
    proto.rosterCandidates = async () => []
    const settle = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 60))
      })
    }
    window.history.replaceState(null, '', address)
    const restoreRects = measureBoxes()
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(<App />)
      })
      await settle()
      for (const label of labels) {
        const button = [
          ...document.querySelectorAll<HTMLElement>('[role="button"]')
        ]
          .filter(node => node.closest('[data-scene-role="covered"]') == null)
          .find(node => node.getAttribute('aria-label') === label)
        expect(button, label).not.equals(undefined)
        await act(async () => {
          button!.click()
        })
        await settle()
      }
      return window.location.pathname + window.location.search
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
      restoreRects()
      Object.defineProperties(proto, originals)
      window.history.replaceState(null, '', '/')
    }
  }

  for (const [address, from] of [
    ['/teams/canonical?tab=team', 'team'],
    ['/groups/team/canonical?tab=team', 'group']
  ] as const) {
    const back = `teamId=canonical&teamAddress=${from}&teamTab=team`
    it(`opens Add People, Add Player and Create Player from a ${from} page’s Team tab, over its settings`, async () => {
      expect(await follow(address, ['Add Admin to Demo Hawks'])).equals(
        `/groups/team/canonical/settings/people?${back}&role=admin`
      )
      expect(await follow(address, ['Add Staff to Demo Hawks'])).equals(
        `/groups/team/canonical/settings/people?${back}`
      )
      expect(await follow(address, ['Add Spectator to Demo Hawks'])).equals(
        `/groups/team/canonical/settings/people?${back}`
      )
      expect(
        await follow(address, [
          'Add Player to Demo Hawks',
          'Add existing player'
        ])
      ).equals(`/groups/team/canonical/settings/add-player?${back}`)
      expect(
        await follow(address, ['Add Player to Demo Hawks', 'Create new player'])
      ).equals(`/groups/team/canonical/settings/create-player?${back}`)
    }).timeout(30000)
  }

  it('rebuilds the team page on its Team tab under settings, from each add’s address', () => {
    for (const name of [
      'groupAddPeople',
      'teamAddPlayer',
      'teamCreatePlayer'
    ] as const)
      for (const address of ['team', 'group'] as const) {
        const teamReturn = { id: 'canonical', address, tab: 'team' }
        const stack = stackFor({
          name,
          kind: 'team',
          id: 'canonical',
          teamReturn
        }).home!
        expect(stack[0]).deep.equals(
          address === 'team'
            ? stackFor({ name: 'team', teamId: 'canonical', tab: 'team' })
                .home![0]
            : { name: 'group', kind: 'team', id: 'canonical', tab: 'team' }
        )
        expect(stack.at(-2)).deep.equals({
          name: 'groupSettings',
          kind: 'team',
          id: 'canonical',
          teamReturn
        })
      }
  })
})
