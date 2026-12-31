import { expect } from 'chai'
import { describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

import { asGameDetail, asSessionUser } from '../common/api'
import { asEventInfo } from '../common/eventInfo'
import { asGameScheduling } from '../common/gameApprovals'
import { asGroupDetail } from '../common/publicGroups'
import { userIdOfGumbo } from '../common/userId'
import { confirmedChatAgeHooks } from '../test/chatAgeTesting'
import { pressSchedule } from '../test/eventScheduleDom'
import { fakeSockets } from '../test/fakeScoreboardSocket'
import {
  find,
  mount,
  press,
  settle as settleForm,
  unmount
} from '../test/gameFormDom'
import { App } from './App'
import { gameFixture } from './scoring/isUnscoredGame.test'
import { CachingClient } from './sync/cachingClient'

const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 80))
  })
}
describe('actual app event Settings navigation', () => {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  for (const status of ['eventUpdated', 'accepted', 'pending'])
    it(`returns from ${status} settings with appropriate feedback`, async () => {
      // The App's client, which keeps documents and queues edits: stubbed
      // over its own methods as well as those it inherits.
      const proto = CachingClient.prototype
      const originals = Object.getOwnPropertyDescriptors(proto)
      const game = asGameDetail({
        id: 'game_demo',
        eventKind: status === 'eventUpdated' ? 'event' : 'game',
        title: status === 'eventUpdated' ? 'Team dinner' : null,
        nonMemberView: false,
        homeTeamId: 'home',
        awayTeamId: 'away',
        homeTeamName: 'Demo Hawks',
        awayTeamName: 'Demo Eagles',
        divisionId: null,
        startAt: '2027-04-10T18:00:00Z',
        endAt: null,
        venue: null,
        status: 'scheduled',
        homeScore: null,
        awayScore: null,
        videos: [],
        ingestStatus: 'none',
        ingestMessage: null,
        canScore: false
      })
      const info = asEventInfo({
        ...game,
        teamId: 'home',
        teamName: 'Demo Hawks',
        timezone: 'UTC',
        address: null,
        latitude: null,
        longitude: null,
        canManage: true,
        attendees: [],
        replyUserIds: []
      })
      proto.whoAmI = async () =>
        asSessionUser({
          id: userIdOfGumbo(101),
          displayName: 'Babe Ruth',
          isAdmin: false
        })
      proto.myRoles = async () => ({ teams: {}, guardianOf: [] })
      proto.hasNotifications = async () => false
      proto.game = async id => ({ ...game, id })
      proto.teams = async () => []
      proto.home = async () => ({ teams: [], divisions: [], leagues: [] })
      proto.eventInfo = async () => info
      proto.gameScheduling = async () =>
        asGameScheduling({
          game: {
            homeTeamId: 'home',
            awayTeamId: 'away',
            divisionId: null,
            startAt: game.startAt,
            venue: null,
            timezone: 'UTC',
            exhibition: false,
            status: 'scheduled'
          },
          version: 'a'.repeat(64),
          canPropose: true,
          withdrawTeamIds: ['home'],
          administeredTeamIds: ['home']
        })
      proto.group = async ref =>
        asGroupDetail({
          nonMemberView: false,
          group: {
            id: ref.id,
            kind: 'team',
            name: ref.id === 'home' ? 'Demo Hawks' : 'Demo Eagles',
            locality: null,
            imageUrl: null
          },
          parents: [],
          children: [],
          competingTeams: [],
          participatingDivisions: [],
          staff: [],
          games: [],
          canManage: status !== 'pending' || ref.id === 'home'
        })
      proto.updateEventInfo = async () => info
      proto.proposeGame = async () => ({
        id: 'proposal_demo',
        status,
        gameId: status === 'accepted' ? 'game_new' : null,
        proposedGameId: 'game_new',
        replacesGameId: 'game_demo'
      })
      const host = document.createElement('div')
      document.body.append(host)
      const root = createRoot(host)
      try {
        window.history.replaceState(null, '', '/games/game_demo/settings')
        await act(async () => {
          root.render(<App />)
        })
        await settle()
        // A game saves with Save whether or not another team must approve.
        await pressSchedule(
          status === 'eventUpdated' ? 'Save event details' : 'Save'
        )
        await settle()
        expect(window.location.pathname).equals(
          status === 'accepted' ? '/games/game_new' : '/games/game_demo'
        )
        expect(document.body.textContent).includes(
          status === 'eventUpdated'
            ? 'Event changes saved'
            : status === 'accepted'
              ? 'Game changes saved'
              : 'Game proposal sent'
        )
      } finally {
        await act(async () => {
          root.unmount()
        })
        host.remove()
        window.history.replaceState(null, '', '/')
        for (const name of Object.getOwnPropertyNames(proto))
          if (!(name in originals)) Reflect.deleteProperty(proto, name)
        for (const [name, descriptor] of Object.entries(originals))
          Object.defineProperty(proto, name, descriptor)
      }
    })

  it('opens the full scoring screen in place of the settings once the game is reopened, and Back returns to the game', async () => {
    const proto = CachingClient.prototype
    const originals = Object.getOwnPropertyDescriptors(proto)
    const socket = globalThis.WebSocket
    globalThis.WebSocket = fakeSockets().Impl as unknown as typeof WebSocket
    let status: 'final' | 'inProgress' = 'final'
    let roleReads = 0
    proto.whoAmI = async () =>
      asSessionUser({
        id: userIdOfGumbo(101),
        displayName: 'Babe Ruth',
        isAdmin: false
      })
    proto.myRoles = async () => {
      roleReads++
      return { teams: {}, guardianOf: [] }
    }
    proto.hasNotifications = async () => false
    proto.teams = async () => []
    proto.home = async () => ({ teams: [], divisions: [], leagues: [] })
    proto.roster = async () => []
    proto.defaultLineup = async () => ({
      lineup: null,
      fromGameId: null,
      setAt: null
    })
    proto.gameEvents = async () => ({ plays: [], currentPlay: null })
    proto.serverTime = async () => Date.now()
    proto.game = async id => ({
      ...gameFixture,
      id,
      eventKind: 'game',
      status,
      canScore: true,
      nonMemberView: false
    })
    proto.gameScheduling = async () =>
      asGameScheduling({
        game: {
          homeTeamId: 'home',
          awayTeamId: 'away',
          divisionId: null,
          startAt: '2027-04-10T18:00:00Z',
          venue: null,
          timezone: 'UTC',
          exhibition: false,
          status: 'scheduled'
        },
        version: 'a'.repeat(64),
        canPropose: false,
        withdrawTeamIds: [],
        administeredTeamIds: [],
        plays: { atBats: 5, innings: 2, playsDigest: 'digest', generation: 3 },
        reopen: { effect: 'undo', atBats: 5, innings: 2 }
      })
    proto.group = async ref =>
      asGroupDetail({
        nonMemberView: false,
        group: {
          id: ref.id,
          kind: 'team',
          name: ref.id === 'home' ? 'Demo Hawks' : 'Demo Eagles',
          locality: null,
          imageUrl: null
        },
        parents: [],
        children: [],
        competingTeams: [],
        participatingDivisions: [],
        staff: [],
        games: [],
        canManage: false
      })
    proto.reopenGame = async () => {
      status = 'inProgress'
      return { status, generation: 3, reopened: true }
    }
    try {
      window.history.replaceState(null, '', '/games/game_demo')
      await mount(<App />)
      await settleForm()
      await press('Event settings')
      await settleForm()
      expect(window.location.pathname).equals('/games/game_demo/settings')
      const steps = window.history.length
      const reads = roleReads
      await press('Reopen game')
      await press('Confirm reopen')
      await settleForm()
      expect(window.location.pathname).equals('/games/game_demo/score')
      expect(
        document.querySelector('[aria-label="Open scoring menu"]')
      ).not.equals(null)
      // The settings leave no step behind, and Back is the game's page.
      expect(window.history.length).equals(steps)
      expect(roleReads).greaterThan(reads)
      expect(find('Confirm reopen')).equals(undefined)
      await act(async () => {
        window.history.back()
      })
      await settle()
      await settleForm()
      expect(window.location.pathname).equals('/games/game_demo')
      expect(find('Event settings')).not.equals(undefined)
    } finally {
      await unmount()
      window.history.replaceState(null, '', '/')
      globalThis.WebSocket = socket
      for (const name of Object.getOwnPropertyNames(proto))
        if (!(name in originals)) Reflect.deleteProperty(proto, name)
      for (const [name, descriptor] of Object.entries(originals))
        Object.defineProperty(proto, name, descriptor)
    }
  })
})
