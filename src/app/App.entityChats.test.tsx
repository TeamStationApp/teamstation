import { expect } from 'chai'
import { describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

import {
  asDivisionSummary,
  asSessionUser,
  TeamStationClient
} from '../common/api'
import { asGroupDetail } from '../common/publicGroups'
import { userIdOfGumbo } from '../common/userId'
import { ADULT_AGE } from '../test/chatAgeTesting'
import { pageOfGames, pageOfUmpireSchedule } from '../test/pageOf'
import { App } from './App'
import { ChatEngine, type ConversationListItem } from './chat/engine/engine'

// The real shell and route adapters, with access and conversation boundaries controlled.
describe('entity chat app routing', () => {
  it('opens scoped rows on the originating stack and returns directly with Back', async () => {
    const viewportDescriptors = Object.fromEntries(
      ['visualViewport', 'innerWidth', 'innerHeight'].map(key => [
        key,
        Object.getOwnPropertyDescriptor(window, key)
      ])
    )
    const visual = Object.assign(new window.EventTarget(), {
      height: 844,
      width: 390,
      scale: 1,
      offsetTop: 0
    })
    Object.defineProperties(window, {
      visualViewport: { configurable: true, value: visual },
      innerWidth: { configurable: true, value: 390 },
      innerHeight: { configurable: true, value: 844 }
    })
    const proto = TeamStationClient.prototype
    const originals = Object.getOwnPropertyDescriptors(proto)
    const engineProto = ChatEngine.prototype
    const engineOriginals = Object.getOwnPropertyDescriptors(engineProto)
    proto.whoAmI = async () =>
      asSessionUser({
        id: userIdOfGumbo(1),
        displayName: 'Demo User',
        isAdmin: false
      })
    proto.myRoles = async () => ({ teams: {}, guardianOf: [] })
    // An adult, so the chat surfaces open without the age modal.
    proto.myAge = async () => ({
      ...ADULT_AGE
    })
    proto.hasNotifications = async () => false
    proto.group = async ({ kind, id }) =>
      asGroupDetail({
        group: { kind, id, name: 'Demo Group', locality: null, imageUrl: null },
        nonMemberView: true,
        parents: [],
        children: [],
        participatingDivisions: [],
        competingTeams: [],
        games: [],
        staff: [],
        canViewPrivate: false,
        canManage: false,
        canSeePeople: true
      })
    proto.teamGamesPage = async (_id, query) => pageOfGames([], query)
    proto.teamSchedule = async () => []
    proto.teamStaff = async () => []
    proto.roster = async () => []
    proto.divisionTeams = async () => []
    proto.divisionGamesPage = async (_id, query) => pageOfGames([], query)
    proto.standings = async () => []
    proto.divisions = async () => [
      asDivisionSummary({
        id: 'group_demo',
        name: 'Demo Division',
        leagueId: null,
        year: 2027,
        term: null,
        ageGroup: null,
        teams: 0,
        games: 0,
        videos: 0
      })
    ]
    const settle = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 40))
      })
    }
    try {
      for (const [path, kind] of [
        ['/groups/league/group_demo', 'league'],
        ['/groups/team/group_demo', 'team'],
        ['/teams/group_demo', 'team'],
        ['/groups/division/group_demo', 'division'],
        ['/divisions/group_demo', 'division']
      ] as const) {
        engineProto.refresh = async () =>
          [
            {
              id: 'cnv_exact',
              kind:
                kind === 'league'
                  ? 'leagueOrg'
                  : kind === 'division'
                    ? 'divisionStaff'
                    : 'teamFans',
              title: 'Demo Group Chat',
              scope: { type: kind, id: 'group_demo' },
              scopeName: 'Demo Group',
              lastSeq: 0,
              lastMessageAt: null,
              unread: 0,
              canPost: false,
              canModerate: false,
              locked: true,
              noHolder: false,
              closed: false,
              memberCount: 2,
              unverified: false
            }
          ] as ConversationListItem[]
        window.history.replaceState(null, '', path + '?tab=chats')
        const host = document.createElement('div')
        document.body.append(host)
        const root = createRoot(host)
        try {
          await act(async () => {
            root.render(<App />)
          })
          await settle()
          const row = document.querySelector<HTMLElement>(
            '[data-testid="entity-chat-cnv_exact"]'
          )
          expect(row, path).not.equals(null)
          expect(row!.textContent).not.contains('Demo Group Chat')
          await act(async () => {
            row!.click()
          })
          await settle()
          expect(window.location.pathname).equals('/chat/cnv_exact')
          // Entity-origin chats keep Home selected, but still hide its floating
          // navigation while an editor's keyboard covers the viewport.
          const navigation = (): Element | null =>
            host.querySelector('[data-chrome] [role="tablist"]')
          expect(navigation()).not.equals(null)
          const editor = document.createElement('textarea')
          host.append(editor)
          await act(async () => {
            editor.focus()
            visual.height = 500
            visual.dispatchEvent(new window.Event('resize'))
          })
          expect(navigation()).equals(null)
          await act(async () => {
            editor.blur()
            visual.height = 844
            visual.dispatchEvent(new window.Event('resize'))
          })
          editor.remove()
          expect(navigation()).not.equals(null)
          await act(async () => {
            document.querySelector<HTMLElement>('[aria-label="Back"]')!.click()
          })
          await settle()
          expect(window.location.pathname + window.location.search).equals(
            path + '?tab=chats'
          )
          expect(
            document.querySelector('[data-testid="entity-chat-cnv_exact"]')
          ).not.equals(null)
          await act(async () => {
            window.history.forward()
          })
          await settle()
          await act(async () => {
            window.history.back()
          })
          await settle()
          await act(async () => {
            document.querySelector<HTMLElement>('[aria-label="Back"]')!.click()
          })
          await settle()
          expect(
            window.location.pathname,
            'the source has only one frame'
          ).equals('/')
        } finally {
          await act(async () => {
            root.unmount()
          })
          host.remove()
        }
      }
    } finally {
      for (const [key, descriptor] of Object.entries(viewportDescriptors)) {
        if (descriptor == null) Reflect.deleteProperty(window, key)
        else Object.defineProperty(window, key, descriptor)
      }
      Object.defineProperties(proto, originals)
      Object.defineProperties(engineProto, engineOriginals)
      window.history.replaceState(null, '', '/')
    }
  }).timeout(15000)

  it('gives the umpire schedule its league’s umpire chat from the chat list, and opens it', async () => {
    const proto = TeamStationClient.prototype
    const originals = Object.getOwnPropertyDescriptors(proto)
    const engineProto = ChatEngine.prototype
    const engineOriginals = Object.getOwnPropertyDescriptors(engineProto)
    proto.whoAmI = async () =>
      asSessionUser({
        id: userIdOfGumbo(1),
        displayName: 'Demo User',
        isAdmin: false
      })
    proto.myRoles = async () => ({ teams: {}, guardianOf: [] })
    proto.myAge = async () => ({
      ...ADULT_AGE
    })
    proto.hasNotifications = async () => false
    proto.umpireLeagues = async () => [
      { id: 'lea_demo', name: 'Demo League', logoUrl: null }
    ]
    // No saved schedule filter: the schedule loads as it was opened.
    proto.umpireAvailability = async () => null
    proto.umpireSchedulePage = async (_league, _query, page) =>
      pageOfUmpireSchedule(
        {
          settings: { management: true, credits: false },
          levels: [],
          types: [],
          noteTypes: [],
          viewerId: userIdOfGumbo(1),
          isAdmin: false,
          view: 'umpire',
          creditTeams: [],
          games: []
        },
        page
      )
    let refreshed = 0
    const umpires = (id: string, league: string): ConversationListItem => ({
      id,
      kind: 'leagueUmpires',
      title: `${league} Umpires`,
      scope: { type: 'league', id: league },
      scopeName: league,
      lastSeq: 0,
      lastMessageAt: null,
      unread: 0,
      canPost: true,
      canModerate: false,
      locked: false,
      noHolder: false,
      closed: false,
      memberCount: 2,
      unverified: false
    })
    engineProto.refresh = async () => {
      refreshed++
      return [
        umpires('cnv_other', 'lea_other'),
        umpires('cnv_umpires', 'lea_demo')
      ]
    }
    const settle = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 40))
      })
    }
    window.history.replaceState(null, '', '/umpires/lea_demo')
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(<App />)
      })
      await settle()
      const pill = document.querySelector<HTMLElement>(
        '[data-testid="umpire-chat"]'
      )
      expect(pill).not.equals(null)
      // The schedule asked for the reader's chats again as it opened.
      expect(refreshed).greaterThan(1)
      await act(async () => {
        pill!.click()
      })
      await settle()
      expect(window.location.pathname).equals('/chat/cnv_umpires')
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
      Object.defineProperties(proto, originals)
      Object.defineProperties(engineProto, engineOriginals)
      window.history.replaceState(null, '', '/')
    }
  }).timeout(15000)
  it('applies the saved filter to a schedule opened with no league, reading it once', async () => {
    const proto = TeamStationClient.prototype
    const originals = Object.getOwnPropertyDescriptors(proto)
    const engineProto = ChatEngine.prototype
    const engineOriginals = Object.getOwnPropertyDescriptors(engineProto)
    proto.whoAmI = async () =>
      asSessionUser({
        id: userIdOfGumbo(1),
        displayName: 'Demo User',
        isAdmin: false
      })
    proto.myRoles = async () => ({ teams: {}, guardianOf: [] })
    proto.myAge = async () => ({
      ...ADULT_AGE
    })
    proto.hasNotifications = async () => false
    proto.umpireLeagues = async () => [
      { id: 'lea_demo', name: 'Demo League', logoUrl: null }
    ]
    const reads: string[] = []
    proto.umpireAvailability = async league => {
      reads.push(league)
      return {
        levels: [],
        days: [1],
        from: '18:00',
        to: '21:00',
        timezone: 'America/Chicago'
      }
    }
    proto.umpireSchedulePage = async (_league, _query, page) =>
      pageOfUmpireSchedule(
        {
          settings: { management: true, credits: false },
          levels: [],
          types: [],
          noteTypes: [],
          viewerId: userIdOfGumbo(1),
          isAdmin: false,
          view: 'umpire',
          creditTeams: [],
          games: []
        },
        page
      )
    engineProto.refresh = async () => []
    const settle = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 40))
      })
    }
    window.history.replaceState(null, '', '/umpires/')
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(<App />)
      })
      await settle()
      await settle()
      // The saved filter is applied to the route as it was opened, with no
      // league named, so the screen is not remounted to read it again.
      expect(window.location.pathname).equals('/umpires/')
      expect(window.location.search).contains('days=1')
      expect(window.location.search).contains('timezone=America%2FChicago')
      expect(reads).deep.equals(['lea_demo'])
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
      Object.defineProperties(proto, originals)
      Object.defineProperties(engineProto, engineOriginals)
      window.history.replaceState(null, '', '/')
    }
  }).timeout(15000)
})
