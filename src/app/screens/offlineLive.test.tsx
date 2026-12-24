import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import {
  asDivisionGame,
  asDivisionSummary,
  asLiveNow,
  asTeamSummary
} from '../../common/api'
import { asGroupDetail, asPublicGroup } from '../../common/publicGroups'
import { nodeSqliteExecutor } from '../../test/nodeSqliteExecutor'
import { pageOf } from '../../test/pageOf'
import { cacheFileName, openCacheStore } from '../sync/cacheStore'
import { CachingClient } from '../sync/cachingClient'
import { OFFLINE_UNPLAYABLE } from '../sync/useOffline'
import { ThemeProvider } from '../theme/ThemeContext'
import { DivisionPresentation } from './DivisionPresentation'
import { GamesFeedScreen } from './GamesFeedScreen'
import { GroupScreen } from './GroupScreen'
import { HomeScreen } from './HomeScreen'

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

/** A game whose camera was publishing when the phone last read it. */
const streaming = asDivisionGame({
  id: 'gam_live',
  homeTeamId: 'tem_sox',
  awayTeamId: 'tem_badgers',
  homeTeamName: 'Sox',
  awayTeamName: 'Badgers',
  homeTeamExternal: false,
  awayTeamExternal: false,
  divisionId: null,
  startAt: '2026-10-04T19:30:00Z',
  venue: null,
  status: 'inProgress',
  homeScore: 1,
  awayScore: 0,
  ingestStatus: 'none',
  videoCount: 1,
  isLive: true
})

/** The phone's client, its last request failed to leave the device. */
function phone(offline: boolean): CachingClient {
  const client = new CachingClient({
    baseUrl: 'http://x/api/v1',
    openCache: async () => {
      throw new Error('no file')
    }
  })
  client.offline = offline
  return client
}

async function draw(element: React.ReactElement): Promise<void> {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(
      <ThemeProvider>
        <GestureHandlerRootView>{element}</GestureHandlerRootView>
      </ThemeProvider>
    )
  })
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 20))
  })
}

const text = (): string => host?.textContent ?? ''

/**
 * A phone with a file of its own, whose server answers `routes`, until its
 * signal is gone (`net.offline`): every request then fails to leave it.
 */
function phoneOf(routes: Record<string, unknown>): {
  client: CachingClient
  net: { offline: boolean }
  done: () => Promise<void>
} {
  const dir = mkdtempSync(join(tmpdir(), 'teamstation-home-'))
  const executors: Array<ReturnType<typeof nodeSqliteExecutor>> = []
  const net = { offline: false }
  const client = new CachingClient({
    baseUrl: 'http://x/api/v1',
    fetch: async (url: unknown) => {
      if (net.offline) throw new TypeError('Load failed')
      const path = String(url).replace('http://x/api/v1', '')
      return path in routes
        ? new Response(JSON.stringify(routes[path]), { status: 200 })
        : new Response(JSON.stringify({ code: 'notFound', message: 'No' }), {
            status: 404
          })
    },
    openCache: async (userId, apiBaseUrl) => {
      const executor = nodeSqliteExecutor(
        join(
          dir,
          cacheFileName(
            userId,
            new URL(apiBaseUrl, 'https://app.example.test').href
          )
        )
      )
      executors.push(executor)
      return await openCacheStore(executor)
    }
  })
  client.openFor('usr_1')
  return {
    client,
    net,
    done: async () => {
      for (const executor of executors) await executor.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

describe('a live game the phone read before it lost signal', function () {
  for (const offline of [true, false])
    it(`is ${offline ? 'not ' : ''}offered to play on Videos ${offline ? 'offline' : 'online'}`, async function () {
      const client = phone(offline)
      client.gamesPage = async () => pageOf([streaming])
      const opened: unknown[] = []
      await draw(
        <GamesFeedScreen
          client={client}
          mode="videos"
          onOpenGame={(_id, _title, options) => opened.push(options)}
        />
      )
      expect(text().includes(OFFLINE_UNPLAYABLE)).equals(offline)
      expect(text().includes('live')).equals(!offline)
      const row = [
        ...(host?.querySelectorAll<HTMLElement>('[role="button"]') ?? [])
      ].find(node => node.textContent?.includes('Badgers') === true)!
      await act(async () => {
        row.click()
      })
      expect(opened).deep.equals([{ tab: 'watch', autoPlay: !offline }])
    })

  it('tells a row already on the screen when the signal goes', async function () {
    const client = phone(false)
    client.gamesPage = async () => pageOf([streaming])
    await draw(
      <GamesFeedScreen
        client={client}
        mode="videos"
        onOpenGame={() => undefined}
      />
    )
    expect(text().includes(OFFLINE_UNPLAYABLE)).equals(false)
    await act(async () => {
      client.offline = true
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(text().includes(OFFLINE_UNPLAYABLE)).equals(true)
  })

  it('is not offered on Home offline: no Live now, and no Watch on the recent game', async function () {
    const client = phone(true)
    const sox = asTeamSummary({
      id: 'tem_sox',
      name: 'Sox',
      shortName: null,
      logoPath: null,
      logoUrl: null
    })
    client.home = async () => ({
      teams: [{ ...sox, direct: true, source: 'member' }],
      divisions: [],
      leagues: []
    })
    client.divisions = async () => []
    client.recentGame = async () => streaming
    client.liveNow = async () => [
      asLiveNow({
        gameId: 'gam_live',
        videoId: 'vid_live',
        homeTeamName: 'Sox',
        awayTeamName: 'Badgers',
        title: 'Badgers at Sox',
        startedAt: null,
        gameStartAt: '2026-10-04T19:30:00Z',
        angles: 1
      })
    ]
    client.game = async () => {
      throw new Error('not on the phone')
    }
    await draw(
      <HomeScreen
        client={client}
        now={() => Date.parse('2026-10-04T20:30:00Z')}
        onOpenTeam={() => undefined}
        onOpenDivision={() => undefined}
        onOpenGame={() => undefined}
      />
    )
    expect(text().toLowerCase()).includes('recent game')
    expect(text()).includes(OFFLINE_UNPLAYABLE)
    expect(text().toLowerCase()).not.includes('live now')
    expect(text()).not.includes('Watch')
  })

  it('shows the teams the phone stored on Home offline, and no Live now', async function () {
    const sox = asTeamSummary({
      id: 'tem_sox',
      name: 'Sox',
      shortName: null,
      logoPath: null,
      logoUrl: null
    })
    const phone = phoneOf({
      '/me/home': {
        teams: [{ ...sox, direct: true, source: 'member' }],
        divisions: [],
        leagues: []
      }
    })
    await phone.client.home()
    phone.net.offline = true
    try {
      await draw(
        <HomeScreen
          client={phone.client}
          now={() => Date.parse('2026-10-04T20:30:00Z')}
          onOpenTeam={() => undefined}
          onOpenDivision={() => undefined}
          onOpenGame={() => undefined}
        />
      )
      expect(phone.client.offline).equals(true)
      expect(text()).includes('Sox')
      expect(text().toLowerCase()).not.includes('live now')
      // Live stays a network read: nothing was stored to offer.
      expect(await phone.client.cached('/live', raw => raw)).equals(undefined)
    } finally {
      await phone.done()
    }
  })
})

describe('a division the phone read before it lost signal', function () {
  const group = {
    id: 'sea_12u',
    kind: 'division',
    name: '12U',
    imageUrl: null,
    locality: null,
    leagueId: 'lea_al'
  }
  const brief = {
    group: asPublicGroup(group),
    parents: [
      asPublicGroup({
        id: 'lea_al',
        kind: 'league',
        name: 'Lakeside LL',
        imageUrl: null,
        locality: null
      })
    ],
    canSeePeople: true
  }
  const whole = asGroupDetail({
    ...brief,
    children: [],
    participatingDivisions: [],
    competingTeams: [],
    staff: [],
    games: [],
    nonMemberView: false,
    canViewPrivate: true,
    canManage: false
  })
  const routes = {
    '/divisions/sea_12u?view=brief': brief,
    '/divisions/sea_12u': whole
  }
  /** As Home opens it, for somebody who belongs to it. */
  const fromHome = (client: CachingClient): React.ReactElement => (
    <DivisionPresentation
      client={client}
      division={asDivisionSummary({
        id: 'sea_12u',
        leagueId: null,
        name: '12U',
        year: 2027,
        term: null,
        ageGroup: null,
        teams: 0,
        games: 0,
        videos: 0
      })}
      onOpenGame={() => undefined}
      onOpenTeam={() => undefined}
    />
  )
  /** As a season's or a league's page opens it. */
  const fromLeague = (client: CachingClient): React.ReactElement => (
    <GroupScreen
      client={client}
      groupRef={{ kind: 'division', id: 'sea_12u' }}
      onOpen={() => undefined}
      onCreate={() => undefined}
      onSettings={() => undefined}
      onLink={() => undefined}
      onPrivate={() => undefined}
    />
  )
  const tabs = (): Array<string | null> =>
    [...(host?.querySelectorAll('[role="tab"]') ?? [])].map(tab =>
      tab.getAttribute('aria-label')
    )

  for (const [seen, first, opened, then] of [
    ['Home', fromHome, 'its season or league', fromLeague],
    ['its season or league', fromLeague, 'Home', fromHome]
  ] as const)
    it(`opened from ${seen}, draws from ${opened} with none`, async function () {
      const phone = phoneOf(routes)
      try {
        await draw(first(phone.client))
        // The page is left, and what it reads behind it lands.
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 50))
          root?.unmount()
        })
        host?.remove()
        phone.net.offline = true
        await draw(then(phone.client))
        expect(phone.client.offline).equals(true)
        expect(text()).includes('12U')
        expect(text()).not.includes('Retry group')
        expect(tabs()).include.members(['Schedule', 'People', 'Orgs'])
      } finally {
        await phone.done()
      }
    })
})
