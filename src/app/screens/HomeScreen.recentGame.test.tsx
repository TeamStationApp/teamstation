import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import {
  asDivisionGame,
  asDivisionSummary,
  asLiveNow,
  asTeamSummary,
  TeamStationClient
} from '../../common/api'
import { NoticesProvider, ScreenNotices } from '../../test/screenNotices'
import { gameFixture } from '../scoring/isUnscoredGame.test'
import { ThemeProvider } from '../theme/ThemeContext'
import { HomeScreen } from './HomeScreen'
import { RECENT_GAME_WINDOW_MS } from './recentGameWindow'

const notices = new ScreenNotices()
let root: Root | undefined
let host: HTMLElement | undefined

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  host?.remove()
  host = undefined
})

const recent = asDivisionGame({
  id: 'gam_oct4',
  homeTeamId: 'tem_ag',
  awayTeamId: 'tem_br',
  homeTeamName: 'Amber Gardens',
  awayTeamName: 'Badgers (Ripken)',
  homeTeamExternal: false,
  awayTeamExternal: false,
  divisionId: null,
  startAt: '2026-10-04T19:30:00Z',
  venue: null,
  status: 'inProgress',
  homeScore: 0,
  awayScore: 0,
  ingestStatus: 'none',
  videoCount: 0,
  awayLogoUrl: 'https://space.example/badgers-96.png',
  homeLogoUrl: null
})

const team = asTeamSummary({
  id: 'tem_br',
  name: 'Badgers (Ripken)',
  shortName: null,
  logoPath: 'images/team/tem_br/abc',
  logoUrl: 'https://space.example/badgers-96.png'
})

const division = asDivisionSummary({
  id: 'sea_fall',
  leagueId: null,
  name: 'QPLL Fall 2026',
  year: 2026,
  term: null,
  ageGroup: null,
  teams: 6,
  games: 30,
  videos: 12
})

interface Opened {
  teams: string[]
  divisions: string[]
  games: Array<{ id: string; options: unknown }>
}

/** An hour after `recent` started: inside its three days. */
const STARTED = Date.parse('2026-10-04T19:30:00Z')
const HOUR = 60 * 60 * 1000
/** The room the star keeps, in the name's font's line, and the star itself. */
const STAR = '\u00a0★\u00a0★'

async function renderHome(
  setup: (client: TeamStationClient) => void = () => undefined,
  at: number = STARTED + HOUR
): Promise<{ container: HTMLElement; opened: Opened }> {
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  client.home = async () => ({
    teams: [{ ...team, direct: true, source: 'member' as const }],
    divisions: [{ ...division, direct: true, source: 'member' as const }],
    leagues: []
  })
  client.liveNow = async () => []
  client.recentGame = async () => recent
  setup(client)
  const opened: Opened = { teams: [], divisions: [], games: [] }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(
      <ThemeProvider>
        <NoticesProvider notices={notices}>
          <GestureHandlerRootView>
            <HomeScreen
              client={client}
              now={() => at}
              onOpenTeam={opened_ => opened.teams.push(opened_.id)}
              onOpenDivision={opened_ => opened.divisions.push(opened_.id)}
              onOpenGame={(id, _title, options) =>
                opened.games.push({ id, options })
              }
            />
          </GestureHandlerRootView>
        </NoticesProvider>
      </ThemeProvider>
    )
  })
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  return { container: host, opened }
}

function leaf(container: HTMLElement, text: string): HTMLElement | undefined {
  return Array.from(container.querySelectorAll<HTMLElement>('*')).find(
    node => node.children.length === 0 && node.textContent === text
  )
}

async function press(container: HTMLElement, label: string): Promise<void> {
  const node = Array.from(
    container.querySelectorAll<HTMLElement>('[role="button"], [aria-label]')
  ).find(
    one =>
      one.getAttribute('aria-label') === label ||
      // A button's text runs on from its icon's ligature name.
      one.textContent?.trim().endsWith(label) === true
  )
  if (node == null) throw new Error(`nothing to press for ${label}`)
  await act(async () => {
    node.click()
  })
}

describe('HomeScreen', function () {
  it('shows the recent game only while it started less than three days ago', async function () {
    const shown = async (at: number): Promise<boolean> => {
      const { container } = await renderHome(undefined, at)
      const has = /recent game/i.test(container.textContent ?? '')
      await act(async () => {
        root?.unmount()
      })
      host?.remove()
      return has
    }
    expect(await shown(STARTED + RECENT_GAME_WINDOW_MS - 1)).equals(true)
    expect(await shown(STARTED + RECENT_GAME_WINDOW_MS)).equals(false)
    expect(await shown(STARTED + 4 * 24 * HOUR)).equals(false)
    expect(await shown(STARTED - 1)).equals(false)
    // Live now and the rest of Home stay.
    const { container } = await renderHome(undefined, STARTED + 4 * 24 * HOUR)
    expect(container.textContent).includes('Badgers (Ripken)')
    expect(container.textContent).includes('QPLL Fall 2026')
  })

  it('follows its recent game through a reopen and an End Game, on the one card', async function () {
    const final = {
      ...recent,
      status: 'final' as const,
      homeScore: 14,
      awayScore: 5
    }
    let game: typeof recent = final
    const { container } = await renderHome(client => {
      client.recentGame = async () => game
    })
    const settle = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 250))
      })
    }
    const name = leaf(container, 'Amber Gardens')!
    const star = (): string =>
      [...container.querySelectorAll('[data-testid="game-hero-star"]')]
        .map(node => node.textContent)
        .join('')
    expect(leaf(container, 'FINAL')).not.equals(undefined)
    expect(star()).equals(STAR)
    game = { ...final, status: 'inProgress', isGameLive: true }
    await notices.notify()
    await settle()
    expect(leaf(container, 'FINAL')).equals(undefined)
    expect(container.querySelector('[aria-label="Live now"]')).not.equals(null)
    expect(star()).equals('')
    game = final
    await notices.notify()
    await settle()
    expect(leaf(container, 'FINAL')).not.equals(undefined)
    expect(star()).equals(STAR)
    // The same card throughout, so what changed eased in its place.
    expect(leaf(container, 'Amber Gardens')).equals(name)
  })

  it('leaves out a recent game with no start', async function () {
    const { container } = await renderHome(client => {
      client.recentGame = async () => ({ ...recent, startAt: null })
    })
    expect(container.textContent).not.match(/recent game/i)
  })

  it('does not paint a stored recent game older than three days while the read is out', async function () {
    const { container } = await renderHome(
      client => {
        client.cached = (async () => [recent]) as typeof client.cached
        client.recentGame = async () => await new Promise(() => undefined)
      },
      STARTED + 4 * 24 * HOUR
    )
    expect(container.textContent).not.match(/recent game/i)
  })

  it('does not offer game controls for a pending event that has no published score or recording', async function () {
    const { container, opened } = await renderHome(client => {
      client.recentGame = async () =>
        asDivisionGame({
          ...recent,
          pendingApproval: true,
          pendingRequestId: null,
          homeScore: null,
          awayScore: null,
          videoCount: 0,
          status: 'scheduled'
        })
    })
    expect(container.textContent).includes('Pending approval')
    expect(container.textContent).not.includes('Box Score')
    expect(container.textContent).not.includes('Open game proposal')
    expect(opened.games).deep.equals([])
  })
  it('labels a pending revision of the recent played game and opens its request while preserving its box score', async function () {
    const { container, opened } = await renderHome(client => {
      client.recentGame = async () =>
        asDivisionGame({
          ...recent,
          pendingApproval: true,
          pendingRequestId: 'req_recent',
          status: 'final',
          homeScore: 3,
          awayScore: 1
        })
    })
    expect(container.textContent).includes('Pending approval')
    expect(leaf(container, 'FINAL')).equals(undefined)
    expect(leaf(container, '3')).equals(undefined)
    expect(leaf(container, '1')).equals(undefined)
    await press(container, 'Open game proposal')
    await press(container, 'Box Score')
    expect(opened.games).deep.equals([
      { id: recent.id, options: { pendingRequestId: 'req_recent' } },
      { id: recent.id, options: { tab: 'boxScore' } }
    ])
  })
  it('shows the recent game with the logo of a side that has one', async function () {
    const { container } = await renderHome()
    expect(container.textContent).includes('Badgers (Ripken)')
    expect(container.innerHTML).includes('badgers-96.png')
    // The side with no logo gets its tile instead, not a picture.
    expect(leaf(container, 'AG')).not.equals(undefined)
    expect(leaf(container, 'BR')).equals(undefined)
  })

  it('lists the teams and divisions, and opens what is pressed', async function () {
    const { container, opened } = await renderHome()
    expect(container.textContent).includes('QPLL Fall 2026')
    await press(container, 'Box Score')
    expect(opened.games).deep.equals([
      { id: 'gam_oct4', options: { tab: 'boxScore' } }
    ])
    const teamRow = Array.from(
      container.querySelectorAll<HTMLElement>('[role="button"]')
    ).find(node => node.textContent?.includes('Badgers (Ripken)') === true)
    if (teamRow == null) throw new Error('no team row')
    await act(async () => {
      teamRow.click()
    })
    expect(opened.teams).includes('tem_br')
    const divisionRow = Array.from(
      container.querySelectorAll<HTMLElement>('[role="button"]')
    ).find(node => node.textContent?.includes('QPLL Fall 2026') === true)
    if (divisionRow == null) throw new Error('no division row')
    await act(async () => {
      divisionRow.click()
    })
    expect(opened.divisions).includes('sea_fall')
  })

  it('plays a recent game that has a recording, and offers to watch it', async function () {
    const playbacks: string[] = []
    const { container, opened } = await renderHome(client => {
      client.recentGame = async () => ({
        ...recent,
        status: 'final',
        videoCount: 1,
        posterUrl: 'https://space.example/poster.jpg'
      })
      client.game = async () => ({
        ...gameFixture,
        id: 'gam_oct4',
        videos: [
          {
            ...gameFixture.videos[0],
            id: 'vid_1',
            kind: 'game',
            title: 'Primary',
            status: 'ready',
            storage: 'spaces',
            startAt: null,
            syncOffsetSec: 0,
            durationSec: 600,
            width: 1920,
            height: 1080,
            codecs: null,
            numCameras: 1,
            posterUrl: null
          }
        ]
      })
      client.playback = async (videoId: string) => {
        playbacks.push(videoId)
        return {
          videoId,
          storage: 'spaces',
          url: 'https://media.example/vid_1.m3u8',
          expiresAt: null,
          durationSec: 600,
          unavailable: false
        }
      }
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(playbacks).includes('vid_1')
    await press(container, 'Watch')
    expect(opened.games).deep.equals([
      { id: 'gam_oct4', options: { autoPlay: true } }
    ])
  })

  it('puts a game being streamed right now at the top', async function () {
    const { container } = await renderHome(client => {
      client.liveNow = async () => [
        asLiveNow({
          videoId: 'vid_live',
          gameId: 'gam_oct4',
          title: 'Live',
          homeTeamName: 'Amber Gardens',
          awayTeamName: 'Badgers (Ripken)',
          startedAt: null,
          gameStartAt: '2026-10-04T19:30:00Z'
        }),
        // A second game on at the same time is listed under the first.
        asLiveNow({
          videoId: 'vid_other',
          gameId: 'gam_other',
          title: 'Live',
          homeTeamName: 'Titan Force 11U',
          awayTeamName: 'SD Natives 11U',
          startedAt: '2026-10-04T19:35:00Z',
          gameStartAt: '2026-10-04T19:30:00Z'
        })
      ]
      client.playback = async (videoId: string) => ({
        videoId,
        storage: 'local',
        url: 'https://media.example/live.m3u8',
        expiresAt: null,
        durationSec: null,
        unavailable: false
      })
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(container.textContent).includes('LIVE NOW')
    expect(container.textContent).includes('Titan Force 11U')
  })

  it('says what went wrong when the teams cannot be read', async function () {
    const { container } = await renderHome(client => {
      client.home = async () => {
        throw new Error('The server is down')
      }
    })
    expect(container.textContent).includes('The server is down')
  })
})
