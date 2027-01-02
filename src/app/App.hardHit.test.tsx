import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'

import { asSessionUser, TeamStationClient } from '../common/api'
import { HttpError } from '../common/errors'
import { asGroupDetail } from '../common/publicGroups'
import { userIdOfGumbo } from '../common/userId'
import { confirmedChatAgeHooks } from '../test/chatAgeTesting'
import { fakeSockets } from '../test/fakeScoreboardSocket'
import {
  find,
  layOutAll,
  mount,
  press,
  settle,
  text,
  unmount
} from '../test/gameFormDom'
import { pageOfGames } from '../test/pageOf'
import { App } from './App'
import { currentRoute, showRoute } from './navigation/useAddressBar'

const SPEED = 'Hard hit speed (mph)'
const REFUSED = 'Only an administrator of this division can change it.'

const until = async (met: () => boolean): Promise<void> => {
  for (let tries = 0; tries < 150 && !met(); tries++) await settle(20)
}

describe('a refused hard-hit speed, in the app', function () {
  this.timeout(20000)
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  let originals: PropertyDescriptorMap
  let saves: unknown[]
  const originalSocket = globalThis.WebSocket
  beforeEach(() => {
    const api = TeamStationClient.prototype
    originals = Object.getOwnPropertyDescriptors(api)
    saves = []
    globalThis.WebSocket = fakeSockets().Impl as unknown as typeof WebSocket
    api.whoAmI = async () =>
      asSessionUser({
        id: userIdOfGumbo(101),
        displayName: 'Babe Ruth',
        isAdmin: false
      })
    api.myRoles = async () => ({ teams: {}, guardianOf: [] })
    api.hasNotifications = async () => false
    api.teams = async () => []
    api.home = async () => ({ teams: [], divisions: [], leagues: [] })
    api.follows = async () => []
    api.ownGroups = async () => []
    api.gameProposals = async () => []
    api.teamGamesPage = async (_id, query) => pageOfGames([], query)
    api.group = async ref =>
      asGroupDetail({
        group: { ...ref, name: 'Bluebirds', imageUrl: null, locality: null },
        parents: [],
        children: [],
        participatingDivisions: [],
        competingTeams: [],
        games: [],
        staff: [],
        canManage: true,
        canViewPrivate: true,
        nonMemberView: false
      })
    api.updateGroup = async (_ref, fields) => {
      saves.push(fields.hardHitMph)
      throw new HttpError('forbidden', 'Not found')
    }
  })
  afterEach(async () => {
    await unmount()
    Object.defineProperties(TeamStationClient.prototype, originals)
    globalThis.WebSocket = originalSocket
  })

  it('is said in the shell’s notice, which outlives the page', async () => {
    showRoute({ name: 'home' }, true)
    showRoute({ name: 'groupSettings', kind: 'division', id: 'canonical' })
    await mount(<App apiBaseUrl="http://localhost/api/v1" />)
    await until(() => find(`Increase ${SPEED}`) != null)
    expect(text()).not.includes(REFUSED)
    await press(`Increase ${SPEED}`)
    await until(() => text().includes(REFUSED))
    expect(saves).deep.equals([55])
    expect(text().split(REFUSED).length).equals(2)
    // So a view that goes is drawn on its way out.
    await layOutAll()
    await act(async () => {
      window.history.back()
    })
    await until(() => find(`Increase ${SPEED}`) == null)
    expect(currentRoute().name).equals('home')
    expect(text()).includes(REFUSED)
  })
})
