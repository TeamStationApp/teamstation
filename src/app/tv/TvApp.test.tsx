/* eslint-disable @typescript-eslint/unbound-method -- Save and restore prototype methods without invoking them. */
// The bundler loads the separate TV entry without extending the app tsconfig root.
import { expect } from 'chai'
import { after, afterEach, before, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AppRegistry, BackHandler, NativeModules } from 'react-native'

import { asSession, asVideoGame, TeamStationClient } from '../../common/api'
import type { BuildInfo } from '../../common/distribution'
import { AnalyticsClient } from '../../common/observability/analyticsClient'
import { userIdOfGumbo } from '../../common/userId'
import { uuidAfter, withSecureSource } from '../../test/secureSource'
import { memoryQueueStorage } from './tvAnalyticsStorage'
import { TvApp, tvLoginScale, tvLoginServer } from './TvApp'

require('../../../appletv/index.js')

const session = asSession({
  token: 'fixture-session',
  expiresAt: '2030-01-01',
  user: { id: userIdOfGumbo(101), displayName: 'Babe Ruth', isAdmin: false }
})
const originalBack = BackHandler.addEventListener
let onBack: (() => boolean | null | undefined) | undefined
let root: Root | undefined
const original = {
  start: TeamStationClient.prototype.startTvLogin,
  claim: TeamStationClient.prototype.claimTvLogin,
  me: TeamStationClient.prototype.whoAmI,
  out: TeamStationClient.prototype.signOut,
  store: NativeModules.TVSession
}
/** The analytics batches the TV posted, and with what authorization. */
const posted: Array<{
  url: string
  authorization: string | undefined
  rows: Array<{
    E: string
    I: string
    S: string
    P: Record<string, unknown>
  }>
}> = []
const realFetch = globalThis.fetch
before(() => {
  // The TV's analytics, answered here; anything else goes where it went.
  globalThis.fetch = (async (url: string, options?: RequestInit) => {
    if (String(url).endsWith('/analytics/events')) {
      posted.push({
        url: String(url),
        authorization: (options?.headers as Record<string, string> | undefined)
          ?.authorization,
        rows: JSON.parse(
          options?.body as string
        ) as (typeof posted)[number]['rows']
      })
      return { status: 202 }
    }
    return await realFetch(url, options)
  }) as typeof fetch
})
after(() => {
  globalThis.fetch = realFetch
})
const pause = async (ms = 20): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}
async function render(probeUrls?: string, info?: BuildInfo): Promise<void> {
  BackHandler.addEventListener = (_name, handler) => {
    onBack = () => handler({ type: 'hardwareBackPress', timeStamp: Date.now() })
    return {
      remove: () => {
        onBack = undefined
      }
    }
  }
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <TvApp
        apiBaseUrl="https://example.test/api/v1"
        probeUrls={probeUrls}
        info={info}
      />
    )
    await pause()
  })
}
async function press(label: string): Promise<void> {
  if (label === 'Back to games') {
    await act(async () => {
      onBack?.()
      await pause()
    })
    return
  }
  const button = document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
  expect(button).not.equals(null)
  await act(async () => {
    button.focus()
    button.click()
    button.blur()
    await pause()
  })
}
/** What the native module gave, and how many bytes it has given. */
let given: number[][] = []
let drawn = 0
function setup(saved: string | null = null): void {
  given = []
  NativeModules.TVSession = {
    load: async () => saved,
    save: async (value: string) => {
      saved = value
    },
    clear: async () => {
      saved = null
    },
    secureRandomBytes: (length: number) => {
      const bytes = Array.from({ length }, () => ++drawn % 256)
      given.push(bytes)
      return bytes
    }
  }
  TeamStationClient.prototype.startTvLogin = async () => ({
    requestId: 'fixture',
    clientSecret: 'secret',
    displayCode: 'ABCD–EFGH',
    qrUrl: 'https://app.teamstation.app/tv-login?token=fixture',
    expiresAt: Date.now() + 120000
  })
  TeamStationClient.prototype.claimTvLogin = async () => ({ ready: false })
  TeamStationClient.prototype.whoAmI = async () => session.user
  TeamStationClient.prototype.signOut = async () => undefined
}
afterEach(async () => {
  BackHandler.addEventListener = originalBack
  await act(async () => root?.unmount())
  root = undefined
  document.body.innerHTML = ''
  Object.assign(TeamStationClient.prototype, {
    startTvLogin: original.start,
    claimTvLogin: original.claim,
    whoAmI: original.me,
    signOut: original.out
  })
  NativeModules.TVSession = original.store
})
describe('TV app presentation', () => {
  for (const branch of ['master', 'develop', 'refs/heads/master', 'feature']) {
    it(`shows the login version and limits the server label for ${branch}`, async () => {
      setup()
      await render(undefined, {
        app: 'TeamStation',
        version: '1.2.3',
        buildNumber: '26111201',
        branch,
        commit: '0'.repeat(40),
        builtAt: '2026-01-01T00:00:00Z'
      })
      const footer = document.querySelector<HTMLElement>(
        '[data-testid="tv-login-build"]'
      )!
      expect(footer.textContent).contains('v1.2.3 (26111201)')
      expect(getComputedStyle(footer).position).equals('absolute')
      expect(getComputedStyle(footer).right).equals('70px')
      expect(getComputedStyle(footer).bottom).equals('24px')
      const server = document.querySelector('[data-testid="tv-login-server"]')
      if (branch === 'feature') expect(server?.textContent).equals('example')
      else expect(server).equals(null)
    })
  }
  it('uses only the API hostname prefix, independently of the sign-in host', () => {
    expect(
      tvLoginServer('https://develop5.example.test/api/v1', 'feature')
    ).equals('develop5')
    expect(
      tvLoginServer(
        'https://develop5.example.test/api/v1',
        'refs/heads/develop'
      )
    ).equals('')
    expect(tvLoginServer('invalid', 'feature')).equals('')
  })
  it('fits the complete pairing panel inside smaller viewports with safe margins', () => {
    expect(tvLoginScale(1920, 1080)).equals(1)
    for (const [width, height] of [
      [1280, 720],
      [1920, 1080],
      [3840, 2160]
    ]) {
      const scale = tvLoginScale(width, height)
      expect(1600 * scale).at.most(width - 140)
      expect(940 * scale).at.most(height - 140)
      expect(scale).at.most(1)
    }
    expect(tvLoginScale(0, 0)).equals(0)
  })
  it('applies the smaller viewport scale to the rendered pairing panel', async () => {
    const viewport = document.documentElement
    const priorWidth = Object.getOwnPropertyDescriptor(viewport, 'clientWidth')
    const priorHeight = Object.getOwnPropertyDescriptor(
      viewport,
      'clientHeight'
    )
    Object.defineProperty(viewport, 'clientWidth', {
      configurable: true,
      value: 1280
    })
    Object.defineProperty(viewport, 'clientHeight', {
      configurable: true,
      value: 720
    })
    try {
      window.dispatchEvent(new window.Event('resize'))
      setup()
      await render()
      const panel = document.querySelector<HTMLElement>(
        '[data-testid="tv-login-panel"]'
      )!
      const scale = Number(/scale\(([\d.]+)\)/.exec(panel.style.transform)?.[1])
      expect(scale).greaterThan(0)
      expect(parseFloat(getComputedStyle(panel).width) * scale).at.most(
        1280 - 140
      )
      expect(parseFloat(getComputedStyle(panel).height) * scale).at.most(
        720 - 140
      )
    } finally {
      if (priorWidth != null)
        Object.defineProperty(viewport, 'clientWidth', priorWidth)
      else Reflect.deleteProperty(viewport, 'clientWidth')
      if (priorHeight != null)
        Object.defineProperty(viewport, 'clientHeight', priorHeight)
      else Reflect.deleteProperty(viewport, 'clientHeight')
      await act(async () => {
        window.dispatchEvent(new window.Event('resize'))
      })
    }
  })
  describe('analytics', () => {
    const identify = Object.getOwnPropertyDescriptor(
      AnalyticsClient.prototype,
      'identify'
    )!
    afterEach(() => {
      Object.defineProperty(AnalyticsClient.prototype, 'identify', identify)
      posted.length = 0
    })
    /** Each `identify` the TV's client is given, and the client. */
    const watchIdentify = (): {
      calls: Array<[string | undefined, string | undefined]>
      client: () => AnalyticsClient | undefined
    } => {
      const calls: Array<[string | undefined, string | undefined]> = []
      let client: AnalyticsClient | undefined
      Object.defineProperty(AnalyticsClient.prototype, 'identify', {
        configurable: true,
        writable: true,
        value(this: AnalyticsClient, user?: string, token?: string) {
          // eslint-disable-next-line @typescript-eslint/no-this-alias -- the spy keeps the client it identified
          client = this
          calls.push([user, token])
          ;(identify.value as AnalyticsClient['identify']).call(
            this,
            user,
            token
          )
        }
      })
      return { calls, client: () => client }
    }

    it('mounts the provider and identifies the viewer on sign-in, and nobody on sign-out', async () => {
      const { calls, client } = watchIdentify()
      setup()
      await render()
      expect(client()).not.equals(undefined)
      expect(calls.at(-1)).deep.equals([undefined, undefined])
      TeamStationClient.prototype.claimTvLogin = async () => session
      await act(async () => {
        await pause(3200)
      })
      expect(document.body.textContent).contains('Welcome, Babe')
      expect(calls.at(-1)).deep.equals([session.user.id, 'fixture-session'])
      await press('Sign out')
      expect(document.body.textContent).contains('ABCD–EFGH')
      expect(calls.at(-1)).deep.equals([undefined, undefined])
    })

    it('gives its events ids of the bytes its native module gave, and none without them', async () => {
      posted.length = 0
      const { client } = watchIdentify()
      setup()
      await withSecureSource(
        undefined,
        async () => {
          await render()
          await act(async () => {
            await client()!.flush()
          })
        },
        { mathRandom: true }
      )
      const rows = posted.flatMap(post => post.rows)
      expect(rows.map(row => row.E)).includes('session_started')
      // The first six bytes of a UUID are as they were drawn.
      const hex = (bytes: number[]): string =>
        bytes
          .slice(0, 6)
          .map(byte => byte.toString(16).padStart(2, '0'))
          .join('')
      const made = given.map(hex)
      for (const row of rows)
        for (const id of [row.I, row.S]) {
          expect(id).match(uuidAfter(''))
          expect(made).includes(id.replace(/-/g, '').slice(0, 12))
        }

      await act(async () => root?.unmount())
      posted.length = 0
      setup()
      delete (NativeModules.TVSession as { secureRandomBytes?: unknown })
        .secureRandomBytes
      await render()
      await act(async () => {
        await client()!.flush()
      })
      expect(posted).deep.equals([])
      expect(document.body.textContent).contains('ABCD–EFGH')
    })

    it('posts a reel view from memory, with the viewer’s token, and keeps nothing in localStorage', async () => {
      const { client } = watchIdentify()
      window.localStorage.clear()
      setup(JSON.stringify({ origin: 'https://example.test/api/v1', session }))
      await render()
      expect(document.body.textContent).contains('Welcome, Babe')
      await act(async () => {
        await client()!.emit('sponsor_reel_viewed', {
          rp: 'srp_place1',
          rr: 'srl_reel1',
          gm: 'gam_game1',
          lg: 'lea_al',
          at: 1764000000000,
          lv: false
        })
        await client()!.flush()
      })
      const batch = posted.find(post =>
        post.rows.some(row => row.E === 'sponsor_reel_viewed')
      )!
      expect(batch.url).equals('https://example.test/api/v1/analytics/events')
      expect(batch.authorization).equals('Bearer fixture-session')
      expect(
        Object.keys(window.localStorage).filter(key =>
          key.startsWith('analytics-v1:')
        )
      ).deep.equals([])
    })
  })
  it('keeps its analytics in a store of its own per call', async () => {
    const one = memoryQueueStorage()
    const two = memoryQueueStorage()
    expect(await one.getItem('analytics-v1:x')).equals(null)
    await one.setItem('analytics-v1:x', 'first')
    await one.setItem('analytics-v1:x', 'second')
    expect(await one.getItem('analytics-v1:x')).equals('second')
    expect(await two.getItem('analytics-v1:x')).equals(null)
  })
  it('registers the native entry point', () => {
    expect(AppRegistry.getAppKeys()).contains('TeamStationTV')
  })
  it('renders QR and letters, counts down and switches to an approved session', async () => {
    setup()
    await render()
    expect(document.body.textContent).contains('ABCD–EFGH')
    const qr = document.querySelector('[aria-label="Scan to sign in"]')!
    expect(qr.getAttribute('width')).equals('620')
    expect(qr.getAttribute('height')).equals('620')
    const brand = document.querySelector<HTMLElement>(
      '[data-testid="tv-brand-screen"]'
    )!
    expect(brand.style.width).equals('88px')
    expect(brand.parentElement?.style.width).equals('360px')
    expect(brand.parentElement?.style.height).equals('260px')
    const title = brand.parentElement?.nextElementSibling as HTMLElement
    expect(title.style.fontSize).equals('90px')
    expect(document.querySelector('svg path')).not.equals(null)
    TeamStationClient.prototype.claimTvLogin = async () => session
    await act(async () => {
      await pause(3200)
    })
    expect(document.body.textContent)
      .contains('Welcome, Babe')
      .and.not.contains('Welcome, Babe Ruth')
    expect(document.querySelector('[data-testid="tv-login-build"]')).equals(
      null
    )
    await press('Sign out')
    expect(document.body.textContent).contains('ABCD–EFGH')
  })
  it('restores a saved session and retries recoverable failures', async () => {
    setup(JSON.stringify({ origin: 'https://example.test/api/v1', session }))
    await render()
    expect(document.body.textContent)
      .contains('Welcome, Babe')
      .and.not.contains('Welcome, Babe Ruth')
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    setup()
    NativeModules.TVSession.load = async () => {
      throw new Error('Storage unavailable')
    }
    await render()
    expect(document.body.textContent).contains('Storage unavailable')
    NativeModules.TVSession.load = async () => null
    await press('Retry')
    expect(document.body.textContent).contains('ABCD–EFGH')
  })
  it('opens a browsed game and returns to the mounted home screen', async () => {
    setup(JSON.stringify({ origin: 'https://example.test/api/v1', session }))
    const methods = {
      videoGames: TeamStationClient.prototype.videoGames,
      videoTeams: TeamStationClient.prototype.videoTeams,
      myFollows: TeamStationClient.prototype.myFollows,
      tvHighlights: TeamStationClient.prototype.tvHighlights,
      game: TeamStationClient.prototype.game
    }
    const game = asVideoGame({
      id: 'game',
      homeTeamId: 'home',
      awayTeamId: 'away',
      homeTeamName: 'Hosts',
      awayTeamName: 'Visitors',
      homeTeamExternal: false,
      awayTeamExternal: false,
      divisionId: null,
      startAt: null,
      venue: null,
      status: 'final',
      homeScore: null,
      awayScore: null,
      ingestStatus: 'ok',
      videoCount: 1,
      latestVideoId: 'video',
      latestVideoAt: '2026-10-01T00:00:00Z'
    })
    TeamStationClient.prototype.videoGames = async () => [game]
    TeamStationClient.prototype.videoTeams = async () => []
    TeamStationClient.prototype.myFollows = async () => []
    TeamStationClient.prototype.tvHighlights = async () => []
    TeamStationClient.prototype.game = async () => {
      throw new Error('Fixture unavailable')
    }
    try {
      await render()
      const home = document.querySelector('[data-testid="tv-page-home"]')
      await press('▶ Watch Game')
      expect(document.body.textContent).contains('Fixture unavailable')
      await press('Back to games')
      expect(document.querySelector('[data-testid="tv-page-home"]')).equals(
        home
      )
      await press('Sign out')
      expect(document.body.textContent).contains('ABCD–EFGH')
    } finally {
      Object.assign(TeamStationClient.prototype, methods)
    }
  })
  it('keeps all player elements mounted through probe visibility and sizing changes', async () => {
    setup()
    await render(
      'https://example.test/a.mp4|https://example.test/b.mp4|https://example.test/c.mp4|https://example.test/d.mp4'
    )
    const videos = [...document.querySelectorAll('video')]
    expect(videos).length(4)
    await act(async () => {
      videos.forEach((video, index) => {
        Object.defineProperty(video, 'currentTime', {
          configurable: true,
          value: index + 2
        })
        video.dispatchEvent(new window.Event('timeupdate', { bubbles: true }))
      })
      await pause()
    })
    await press('Hide angle 2')
    await press('Enlarge angle 1')
    await press('Restore angle 2')
    await press('Collapse angle 1')
    expect([...document.querySelectorAll('video')]).deep.equals(videos)
    await act(async () => {
      Object.defineProperty(videos[0], 'error', {
        configurable: true,
        value: { code: 3, message: 'fixture decode error' }
      })
      videos[0].dispatchEvent(new window.Event('error', { bubbles: true }))
      await pause()
    })
    expect(document.body.textContent).contains('Angle 1 failed')
  })
})
