import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import { asDivisionGame, asLiveNow, asTeamSummary } from '../../common/api'
import { nodeSqliteExecutor } from '../../test/nodeSqliteExecutor'
import { pageOf } from '../../test/pageOf'
import { cacheFileName, openCacheStore } from '../sync/cacheStore'
import { CachingClient } from '../sync/cachingClient'
import { OFFLINE_UNPLAYABLE } from '../sync/useOffline'
import { ThemeProvider } from '../theme/ThemeContext'
import { GamesFeedScreen } from './GamesFeedScreen'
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
 * A phone whose file holds the `/me/home` answer it read with signal, the
 * signal now gone: every request fails to leave the device.
 */
async function storedHomePhone(
  home: unknown
): Promise<{ client: CachingClient; done: () => Promise<void> }> {
  const dir = mkdtempSync(join(tmpdir(), 'teamstation-home-'))
  const executors: Array<ReturnType<typeof nodeSqliteExecutor>> = []
  const net = { offline: false }
  const client = new CachingClient({
    baseUrl: 'http://x/api/v1',
    fetch: async (url: unknown) => {
      if (net.offline) throw new TypeError('Load failed')
      const path = String(url).replace('http://x/api/v1', '')
      return path === '/me/home'
        ? new Response(JSON.stringify(home), { status: 200 })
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
  await client.home()
  net.offline = true
  return {
    client,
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
    const phone = await storedHomePhone({
      teams: [{ ...sox, direct: true, source: 'member' }],
      divisions: [],
      leagues: []
    })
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
