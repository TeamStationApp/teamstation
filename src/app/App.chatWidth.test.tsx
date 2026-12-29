import { expect } from 'chai'
import { describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

import { asSessionUser, TeamStationClient } from '../common/api'
import { userIdOfGumbo } from '../common/userId'
import { ADULT_AGE } from '../test/chatAgeTesting'
import { fakeWindowSize } from '../test/windowSize'
import { App } from './App'
import { ChatEngine, type ConversationListItem } from './chat/engine/engine'

const chat = (id: string): ConversationListItem => ({
  id,
  kind: 'teamFans',
  title: id,
  scope: { type: 'team', id },
  scopeName: id,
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

// An iPad turned on its side, and back.
describe('a chat as the window crosses the width of two panes', () => {
  it('stays the same views, so that what is open in it stays open', async () => {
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
    proto.myAge = async () => ({ ...ADULT_AGE })
    proto.hasNotifications = async () => false
    engineProto.start = async () => 'ready'
    engineProto.refresh = async () => [chat('cnv_a'), chat('cnv_b')]
    const restores = [fakeWindowSize({ width: 834, height: 1194 })]
    const settle = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 60))
      })
    }
    const turn = async (width: number, height: number): Promise<void> => {
      await act(async () => {
        restores.push(fakeWindowSize({ width, height }))
        window.dispatchEvent(new window.Event('resize'))
      })
      await settle()
    }
    const pane = (): Element | null =>
      [...document.querySelectorAll('[data-testid="chat-message-pane"]')].find(
        node => getComputedStyle(node).visibility !== 'hidden'
      ) ?? null
    window.history.replaceState(null, '', '/chat/cnv_a')
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(<App />)
      })
      await settle()
      const stood = pane()
      expect(stood, document.body.textContent ?? '').not.equals(null)
      const workspaces = (): number =>
        document.querySelectorAll('[data-testid="chat-workspace"]').length
      await turn(1194, 834)
      expect(pane(), 'turned on its side').equals(stood)
      expect(workspaces(), 'with the list beside it').equals(1)
      await turn(834, 1194)
      expect(pane(), 'and back').equals(stood)
      expect(window.location.pathname).equals('/chat/cnv_a')
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
      for (const restore of restores.reverse()) restore()
      Object.defineProperties(proto, originals)
      Object.defineProperties(engineProto, engineOriginals)
      window.history.replaceState(null, '', '/')
    }
  })
})
