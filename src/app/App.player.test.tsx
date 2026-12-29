import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Platform } from 'react-native'

import {
  asHighlightsResponse,
  asPlayerDetail,
  asSessionUser,
  asVideoSummary,
  TeamStationClient
} from '../common/api'
import { userIdOfGumbo } from '../common/userId'
import { confirmedChatAgeHooks } from '../test/chatAgeTesting'
import { fakeSockets } from '../test/fakeScoreboardSocket'
import { mount, settle, unmount } from '../test/gameFormDom'
import { pageOfGames } from '../test/pageOf'
import { App } from './App'
import { lstrings } from './locales/strings'
import { currentRoute, showRoute } from './navigation/useAddressBar'
import { forgetGameClocks } from './player/gameClock'
import { gameFixture } from './scoring/isUnscoredGame.test'

// The game-clock store keeps a game's clock after its last subscriber
// leaves: one test's is not the next one's.
afterEach(function () {
  forgetGameClocks()
})

/**
 * The shell's side of the full-screen player opened from the videos page
 * (U12): the opening is a page of its own in the history, the address names
 * the angle and never where it came from, and closing clears it.
 */
describe('the full-screen player in the shell (U12)', () => {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  let originals: PropertyDescriptorMap
  const originalSocket = globalThis.WebSocket
  const video = asVideoSummary({
    id: 'v1',
    title: 'Game — Home Plate',
    numCameras: 1,
    kind: 'primary',
    status: 'ready',
    storage: 'local',
    startAt: '2026-10-19T18:00:00Z',
    durationSec: 300,
    width: 1920,
    height: 1080,
    codecs: null
  })

  beforeEach(() => {
    const api = TeamStationClient.prototype
    originals = Object.getOwnPropertyDescriptors(api)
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
    api.teamGamesPage = async (_id, query) => pageOfGames([], query)
    api.roster = async () => []
    api.game = async () => ({
      ...gameFixture,
      status: 'final',
      canScore: false,
      videos: [video]
    })
    api.highlights = async () =>
      asHighlightsResponse({ withheld: null, droppedCount: 0, highlights: [] })
    api.gameScheduling = async () => {
      throw new Error('not a scheduler')
    }
    api.playback = async videoId => ({
      videoId,
      storage: 'local',
      url: `/media/${videoId}/master.m3u8`,
      expiresAt: '2026-10-19T20:00:00Z',
      durationSec: 300,
      unavailable: false
    })
  })
  afterEach(async () => {
    await unmount()
    Object.defineProperties(TeamStationClient.prototype, originals)
    globalThis.WebSocket = originalSocket
  })

  it('opens as a page of its own, names the angle alone, and closes back to the videos page', async () => {
    showRoute({ name: 'game', gameId: 'g1', tab: 'watch', videoId: 'v1' }, true)
    await mount(<App />)
    await settle(200)
    const pages = window.history.length
    const openedOver = (window.history.state as { tsRouteIndex?: number })
      ?.tsRouteIndex
    const open = document.querySelector<HTMLElement>(
      '[data-testid="gameVideoOpen"]'
    )
    expect(open, 'the picture opens the player').not.equals(null)
    await act(async () => {
      open!.click()
    })
    expect(currentRoute()).not.has.property('angles')
    await act(async () => {
      open!.click()
    })
    await settle(100)
    expect(currentRoute()).deep.include({ angles: ['v1'], audio: 'v1' })
    expect(window.location.search).includes('angles=v1')
    expect(window.location.search).not.includes('from')
    expect(window.history.length, 'a page of its own').equals(pages + 1)

    await act(async () => {
      document
        .querySelector<HTMLElement>(`[aria-label="${lstrings.angles_close}"]`)!
        .click()
    })
    await settle(100)
    expect(window.location.search).not.includes('angles=')
    expect(document.querySelector('[data-testid="gameVideoOpen"]')).not.equals(
      null
    )
    // Back on the step it was opened over, rather than a copy of it pushed
    // or written over the player's: Back from here leaves the videos page.
    expect(
      (window.history.state as { tsRouteIndex?: number })?.tsRouteIndex,
      'the step the player was opened over'
    ).equals(openedOver)
    expect(window.location.search).includes('video=v1')
    // And the player is still the step ahead: Forward reopens it, rather
    // than walking into a copy of the videos page.
    await act(async () => {
      window.history.forward()
    })
    await settle(100)
    expect(window.location.search).includes('angles=v1')
  })

  it('rewrites an older link’s seconds into the video to the game clock once the picture is there', async () => {
    const api = TeamStationClient.prototype
    // The game started at 18:01; the recording at 18:00, so its 90 s in is
    // 30 s after the game's start.
    api.game = async () => ({
      ...gameFixture,
      startAt: '2026-10-19T18:01:00Z',
      status: 'final',
      canScore: false,
      videos: [video]
    })
    showRoute(
      { name: 'game', gameId: 'g1', tab: 'watch', videoId: 'v1', at: 90 },
      true
    )
    await mount(<App />)
    await settle(200)
    const element = document.querySelector('video')!
    element.play = async () => undefined
    await act(async () => {
      element.dispatchEvent(new window.Event('loadedmetadata'))
    })
    await settle(100)
    expect(currentRoute()).deep.include({ name: 'game', gameAt: 30 })
    expect((currentRoute() as { at?: number }).at).equals(undefined)
    expect(window.location.search).includes('gt=30')
    expect(window.location.search).not.includes('t=90')
  })

  it('opens a game-clock link (`gt=`) as a link to a moment', async () => {
    showRoute(
      { name: 'game', gameId: 'g1', tab: 'watch', videoId: 'v1', gameAt: -60 },
      true
    )
    await mount(<App />)
    await settle(200)
    expect(currentRoute()).deep.include({ name: 'game', gameAt: -60 })
    expect(window.location.search).includes('gt=-60')
  })

  const player = userIdOfGumbo(7)
  /**
   * Opens a member's player page and presses its one highlight, 142 s into
   * the recording, with the wall times `walls` gives it.
   */
  async function openFromPlayerPage(walls: {
    startWallMs?: number
    playWallMs?: number
    endWallMs?: number
  }): Promise<void> {
    const api = TeamStationClient.prototype
    // Signed in: a player's page is for members.
    api.whoAmI = async () =>
      asSessionUser({
        id: userIdOfGumbo(1),
        displayName: 'Babe Ruth',
        isAdmin: false
      })
    api.player = async () =>
      asPlayerDetail({
        userId: player,
        name: 'Mookie B',
        bats: 'right',
        throws: 'right',
        teams: [],
        guardianInviteAs: null
      })
    api.playerHighlights = async () => ({
      highlights: [
        {
          tag: null,
          eventId: 'e1',
          gameId: 'g1',
          videoId: 'v1',
          teamId: null,
          teamName: 'Dodgers',
          outcome: 'Double',
          title: 'Double: Mookie B',
          playAt: '2026-10-19T18:02:52Z',
          startOffsetSec: 142,
          playOffsetSec: 172,
          endOffsetSec: 177,
          ...walls,
          stillUrl: ''
        }
      ],
      nextBefore: null,
      withoutVideo: 0
    })
    api.playerStats = async () => ({
      userId: player,
      filter: { divisionId: null, teamId: null, year: null },
      games: 1,
      batting: null,
      pitching: null,
      options: { divisions: [], teams: [], years: [] }
    })
    showRoute({ name: 'player', userId: player }, true)
    await mount(<App />)
    await settle(200)
    const row = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].find(node => (node.textContent ?? '').includes('Double'))
    expect(row, 'the highlight').not.equals(undefined)
    await act(async () => {
      row!.click()
    })
    await settle(400)
  }

  for (const platform of ['ios', 'web'] as const)
    it(`${platform === 'ios' ? 'in the app, opens a highlight chosen on a player page straight into the player' : 'in a browser, opens a highlight chosen on a player page in the game page’s picture'}, and Back returns there`, async () => {
      const was = Platform.OS
      Platform.OS = platform
      try {
        await openFromPlayerPage({
          // The play's own moments on the wall (M3), which the game page
          // opens and stops the highlight at.
          startWallMs: Date.parse('2026-10-19T18:02:22Z'),
          playWallMs: Date.parse('2026-10-19T18:02:52Z'),
          endWallMs: Date.parse('2026-10-19T18:02:57Z')
        })
        if (platform === 'ios') {
          // The game page, and over it the player already open on the highlight.
          expect(currentRoute()).deep.include({
            name: 'game',
            angles: ['v1'],
            audio: 'v1'
          })
          expect(
            document.querySelector(`[aria-label="${lstrings.angles_close}"]`)
          ).not.equals(null)
          await act(async () => {
            document
              .querySelector<HTMLElement>(
                `[aria-label="${lstrings.angles_close}"]`
              )!
              .click()
          })
          await settle(200)
        } else {
          // The game page, with no player over it, and its picture at the
          // highlight, playing.
          expect(currentRoute()).deep.include({ name: 'game', gameId: 'g1' })
          expect(
            document.querySelector(`[aria-label="${lstrings.angles_close}"]`)
          ).equals(null)
          const video = document.querySelector('video')!
          let played = 0
          video.play = async () => {
            played += 1
          }
          await act(async () => {
            video.dispatchEvent(new window.Event('loadedmetadata'))
          })
          expect(video.currentTime).equals(142)
          expect(played).greaterThan(0)
        }
        expect(currentRoute()).deep.include({ name: 'game' })
        expect(window.location.search).not.includes('angles=')
        await act(async () => {
          window.history.back()
        })
        await settle(200)
        expect(currentRoute()).deep.include({ name: 'player', userId: player })
      } finally {
        Platform.OS = was
      }
    })

  for (const [what, walls, landsAt] of [
    // An older server's play: its seconds into the recording are all there is.
    ['with no wall time, at its seconds into the recording', {}, 142],
    // The end alone is unknown: it still opens where the play starts.
    [
      'with a wall start and no wall end, at that start',
      { startWallMs: Date.parse('2026-10-19T18:02:22Z') },
      142
    ]
  ] as const)
    it(`opens a highlight chosen on a player page ${what}`, async () => {
      await openFromPlayerPage(walls)
      expect(currentRoute()).deep.include({ name: 'game', gameId: 'g1' })
      const video = document.querySelector('video')!
      video.play = async () => undefined
      await act(async () => {
        video.dispatchEvent(new window.Event('loadedmetadata'))
      })
      await settle(100)
      expect(video.currentTime).equals(landsAt)
    })
})
