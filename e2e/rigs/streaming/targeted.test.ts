import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { PageDevtools } from '../../core/devtoolsForward'
import { CHROME_MEMORY_GAP } from '../../core/masonGap'
import { BlockedError } from '../../core/result'
import type { E2eContext } from '../../core/spec'
import { benchClock, type TileClock } from './clockReader'
import { memoryDevtools } from './soakWiring'
import { type StreamingWorld, TvSignInError } from './streamingSession'
import { READ_SCRIPT } from './surfaces/chrome'
import { awaitable, type Call, fakeDevice, png } from './surfaces/fakes.test'
import type { SurfaceProbe } from './surfaces/surface'
import {
  fractionFor,
  lookFrom,
  medianMs,
  memorySamplers,
  overall,
  Recorder,
  runTargeted,
  safariGameUrl,
  seekReached,
  spreadMs,
  type StepRecord,
  type TargetedDeps,
  type TargetedDriver,
  type TargetedSession,
  type TargetedSetup,
  tileMoments,
  verdicts,
  waitFor
} from './targeted'

const T0 = Date.UTC(2026, 10, 14, 12, 0, 0)
const DAY = 86_400_000

function clock(angle: string, atMs: number, confidence = 1): TileClock {
  return {
    angle,
    reading: { msOfDay: atMs % DAY, label: angle.toUpperCase(), confidence }
  }
}

function step(
  surface: string,
  verdict: StepRecord['verdict'],
  name = 's'
): StepRecord {
  return {
    atMs: 0,
    step: name,
    surface,
    expected: '',
    observed: '',
    verdict
  }
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
  return await promise.then(
    () => {
      throw new Error('expected a rejection')
    },
    (error: unknown) => error as Error
  )
}

describe('the targeted helpers', function () {
  it('opens Safari’s game page under ?debug=1 only when SAFARI_DEBUG=1 says so', function () {
    const link = 'https://e2e-01.teamstation.app/games/game_1?tab=watch'
    expect(safariGameUrl(link, {})).equals(link)
    expect(safariGameUrl(link, { SAFARI_DEBUG: '0' })).equals(link)
    expect(safariGameUrl(link, { SAFARI_DEBUG: '1' })).equals(
      'https://e2e-01.teamstation.app/games/game_1?tab=watch&debug=1'
    )
  })

  it('puts the bar at a moment of the take, within its ends', function () {
    expect(fractionFor(T0 + 30_000, T0, T0 + 120_000)).equals(0.25)
    expect(fractionFor(T0 - 1, T0, T0 + 120_000)).equals(0)
    expect(fractionFor(T0 + 999_000, T0, T0 + 120_000)).equals(1)
    expect(fractionFor(T0, T0, T0)).equals(1)
  })

  it('reads moments from confident clocks only, and how far apart they are', function () {
    const moments = tileMoments(
      [
        clock('SynthA', T0 + 1000),
        clock('SynthB', T0 + 1400),
        clock('SynthC', T0, 0.5),
        { angle: 'SynthD', reading: null }
      ],
      T0,
      () => benchClock()
    )
    // An angle with no clock base yet has no moment.
    expect([
      ...tileMoments([clock('SynthA', T0)], T0, () => undefined)
    ]).deep.equals([])
    expect([...moments]).deep.equals([
      ['SynthA', T0 + 1000],
      ['SynthB', T0 + 1400]
    ])
    expect(spreadMs(moments.values())).equals(400)
    expect(spreadMs([1])).equals(null)
    expect(medianMs([3, 1, 2])).equals(2)
    expect(medianMs([4, 1, 2, 3])).equals(2.5)
    expect(medianMs([])).equals(null)
  })

  it('asks until yes or the time is up, on its own clock or the real one', async function () {
    let t = 0
    let asked = 0
    const yes = await waitFor(
      async () => ({ ok: ++asked === 3, value: asked }),
      {
        timeoutMs: 60_000,
        everyMs: 5000,
        now: () => t,
        sleep: async ms => {
          t += ms
        }
      }
    )
    expect(yes).deep.equals({ ok: true, value: 3 })
    expect(t).equals(10_000)
    const no = await waitFor(async () => ({ ok: false, value: 'x' }), {
      timeoutMs: 5,
      everyMs: 2
    })
    expect(no).deep.equals({ ok: false, value: 'x' })
  })

  it('fails a surface with any failed step, and blocks one with a step blocked every time it was taken', function () {
    expect(
      verdicts([
        step('chrome', 'passed'),
        step('chrome', 'failed'),
        step('tv', 'blocked'),
        step('tv', 'blocked'),
        step('ipad', 'blocked'),
        step('ipad', 'passed'),
        step('iphone', 'passed', 'playing'),
        step('iphone', 'blocked', 'recover-scrubLeft'),
        step('iphone', 'blocked', 'recover-scrubLeft')
      ])
    ).deep.equals({
      chrome: 'failed',
      tv: 'blocked',
      ipad: 'passed',
      iphone: 'blocked'
    })
    expect(verdicts([])).deep.equals({})
    expect(overall([step('ipad', 'passed'), step('tv', 'blocked')])).equals(
      'blocked'
    )
    expect(overall([step('ipad', 'failed'), step('tv', 'blocked')])).equals(
      'failed'
    )
    expect(overall([step('ipad', 'passed')])).equals('passed')
    expect(overall([])).equals('blocked')
  })

  it('records each step with its picture, and without one it could not take', async function () {
    const dir = mkdtempSync(join(tmpdir(), 'targeted-recorder-'))
    const file = join(dir, 'targeted.jsonl')
    const saved: string[] = []
    const record = new Recorder(
      file,
      name => {
        saved.push(name)
        return `shots/${name}`
      },
      () => 42
    )
    await record.check(
      { role: 'iphone', screenshot: async () => png(2, 2) },
      'join',
      'opens',
      'opened',
      true
    )
    await record.check(
      {
        role: 'tv',
        screenshot: async () => {
          throw new Error('no picture')
        }
      },
      'join',
      'opens',
      'did not',
      false
    )
    await record.step({ role: 'chrome' }, 'join', 'opens', 'no', 'blocked')
    expect(saved).deep.equals(['join-iphone-1.png'])
    const lines = readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as StepRecord)
    expect(lines).deep.equals(record.steps)
    expect(lines.map(line => [line.surface, line.verdict])).deep.equals([
      ['iphone', 'passed'],
      ['tv', 'failed'],
      ['chrome', 'blocked']
    ])
    expect(lines[0]).includes({
      atMs: 42,
      screenshot: 'shots/join-iphone-1.png'
    })
    expect(lines[1]).not.have.property('screenshot')
    // The same step again keeps its own screenshot.
    await record.check(
      { role: 'iphone', screenshot: async () => png(2, 2) },
      'join',
      'opens',
      'opened',
      true
    )
    expect(saved).deep.equals(['join-iphone-1.png', 'join-iphone-2.png'])
    const real = new Recorder(file, name => name)
    expect(
      (await real.step({ role: 'x' }, 'a', 'b', 'c', 'passed')).atMs
    ).above(T0 - DAY * 365)
  })

  it('puts each tile beside the moment its clock shows', function () {
    const probe: SurfaceProbe = {
      tiles: [
        { angle: 'SynthA', advancing: true, notice: null },
        { angle: 'SynthB', advancing: false, notice: 'Camera catching up…' }
      ],
      bar: 0.5,
      foreground: true
    }
    expect(
      lookFrom(probe, [clock('SynthA', T0 + 500)], T0, () => benchClock())
    ).deep.equals({
      atMs: T0,
      tiles: [
        { angle: 'SynthA', advancing: true, notice: null, wallMs: T0 + 500 },
        {
          angle: 'SynthB',
          advancing: false,
          notice: 'Camera catching up…',
          wallMs: null
        }
      ]
    })
    expect(
      lookFrom(
        { tiles: null, bar: null, foreground: null, reason: 'gone' },
        [],
        T0,
        () => benchClock()
      )
    ).deep.equals({ atMs: T0, tiles: null, reason: 'gone' })
    expect(
      lookFrom({ tiles: null, bar: null, foreground: null }, [], T0, () =>
        benchClock()
      )
    ).deep.equals({ atMs: T0, tiles: null })
  })
})

/** The TV's surface, whose bar lands where `landings` says and whose clocks show it. */
function tvDriver(): {
  driver: TargetedDriver
  scrubs: number[]
  landings: number[]
  clocks: { fail: boolean }
} {
  const scrubs: number[] = []
  const landings: number[] = []
  const clocks = { fail: false }
  let at = T0
  const driver: TargetedDriver = {
    name: 'tv',
    join: async () => {},
    cut: async () => {},
    scrub: async fraction => {
      scrubs.push(fraction)
      at = landings.shift() ?? at
    },
    rapidScrub: async () => {},
    skip: async () => {},
    slowMotion: async () => {},
    jumpToPresent: async () => {},
    exitAndReenter: async () => {},
    relaunch: async () => {},
    probe: async () => ({
      tiles: [{ angle: 'SynthA', advancing: true, notice: null }],
      bar: null,
      foreground: true
    }),
    readClocks: async () => {
      if (clocks.fail) throw new Error('no picture')
      return [clock('SynthA', at)]
    }
  }
  return { driver, scrubs, landings, clocks }
}

interface Rig {
  ctx: E2eContext
  deps: TargetedDeps
  dir: string
  log: string[]
  scrubs: number[]
  landings: number[]
  clocks: { fail: boolean }
  clock: { t: number }
  chromeCalls: Call[]
}

function rig(
  options: {
    androidJoinFails?: boolean
    /** A mesh browser: no puppeteer page, as a Mason mesh browser has none. */
    mesh?: boolean
    /** The stack's control routes; the rig's stack has none without it. */
    control?: {
      call: (method: string, route: string, body?: unknown) => Promise<any>
    }
  } = {}
): Rig {
  const dir = mkdtempSync(join(tmpdir(), 'targeted-run-'))
  const log: string[] = []
  const time = { t: T0 }
  const tv = tvDriver()
  const chrome = fakeDevice({ screenshot: png(2, 2) })
  const ctx = {
    artifact: (name: string) => join(dir, name),
    device: (role: string) => `id-${role}`,
    ...(options.control == null ? {} : { stack: { control: options.control } }),
    browser: async (size: { width: number }, emulation: unknown) => {
      log.push(`browser ${size.width} ${JSON.stringify(emulation)}`)
      const page = {
        evaluate: async (script: string) => {
          log.push('page evaluate')
          return `page ${script}`
        }
      }
      return {
        m: chrome.device,
        get page() {
          log.push('page read')
          if (options.mesh === true)
            throw new BlockedError(
              'runner:needs-mason-browser: this read uses the puppeteer page'
            )
          return page
        },
        web: {
          // The player is up once joined: one tile playing under the bar.
          evaluate: async (script: string) => {
            log.push(
              `web evaluate ${script === READ_SCRIPT ? 'READ_SCRIPT' : script.slice(0, 40)}`
            )
            return script === READ_SCRIPT
              ? JSON.stringify({
                  tiles: [{ angle: 'SynthA', frames: 30, readyState: 4 }],
                  bar: {
                    now: 1,
                    max: 2,
                    rect: { x: 0, y: 0, width: 1, height: 1 }
                  },
                  visible: true,
                  signIn: false
                })
              : `evaluated ${script}`
          }
        },
        close: async () => {
          log.push('browser closed')
        }
      }
    }
  } as unknown as E2eContext
  const world = {
    handle: {
      version: 1,
      id: 'streamtest-1',
      origin: 'https://stack.example.test',
      api: 'https://stack.example.test/api/v1',
      rtmp: 'rtmp://h:1936',
      publisher: {
        url: 'https://pub.example.test/__e2e/publishers',
        token: 'pt'
      }
    },
    world: {
      gameId: 'g1',
      streams: [
        { label: 'SynthA', id: 'st-a', videoId: 'v-a', key: 'key-a' },
        { label: 'SynthB', id: 'st-b', videoId: 'v-b', key: 'key-b' }
      ],
      accounts: {}
    },
    emails: { owner: 'o@example.test', viewer: 'v@example.test' },
    links: {
      app: 'teamstation://games/g1?tab=watch',
      web: 'https://stack.example.test/games/g1?tab=watch',
      tvApp: 'teamstation-tv://games/g1'
    },
    stack: { api: 'https://stack.example.test/api/v1', serverLog: '/log' },
    ownerToken: 'o',
    link: (who: string) => async () => {
      log.push(`link ${who}`)
      return 'tok'
    },
    close: async () => {
      log.push('world closed')
    }
  } as unknown as StreamingWorld
  const deps: TargetedDeps = {
    memorySamplers: () => [],
    memoryDevtools,
    openWorld: async opened => {
      log.push(`world ${(opened.synthetic ?? []).join(',')}`)
      return world
    },
    deviceKit: () => ({
      attachIos: async role => {
        log.push(`attach ios ${role}`)
        return awaitable(fakeDevice({ screenshot: png(2, 2) }).device)
      },
      attachSafari: async role => {
        log.push(`attach safari ${role}`)
        return awaitable(fakeDevice({ screenshot: png(2, 2) }).device)
      },
      attachAndroid: async role => {
        log.push(`attach android ${role}`)
        return awaitable(
          fakeDevice({
            screenshot: png(2, 2),
            ...(options.androidJoinFails === false
              ? {}
              : {
                  tapOn: () => {
                    throw new Error('All angles is not shown')
                  }
                })
          }).device
        )
      },
      openIn: (role, platform) => async link => {
        log.push(`open ${role} ${platform} ${link}`)
      },
      saveShot: name => {
        log.push(`shot ${name}`)
        return name
      }
    }),
    tvKit: () => ({
      tv: tv.driver,
      remote: async steps => {
        log.push(`remote ${steps.join(' ')}`)
        return 'dump'
      },
      device: async () => ({
        stopApp: async ({ appId }) => {
          log.push(`tv stopApp ${appId}`)
        },
        launchApp: async ({ appId, stopApp }) => {
          log.push(`tv launchApp ${appId} ${String(stopApp)}`)
        },
        startSampler: async ({ appId }) => {
          log.push(`tv startSampler ${appId}`)
        },
        stopSampler: async () => {
          log.push('tv stopSampler')
          return { samples: [] }
        }
      })
    }),
    signInTv: async () => {
      log.push('tv signed in')
      return true
    },
    signInApp: async (_device, app, link, signIn) => {
      log.push(`signed in ${app} ${await link()}`)
      await signIn?.openIn?.('teamstation://signin')
    },
    recordSessions: async (_world, file) => {
      log.push(`sessions ${file}`)
    },
    publisher: publisher => {
      log.push(
        `publisher ${publisher.label} ${publisher.publisher.url} ${readFileSync(publisher.urlFile, 'utf8')}`
      )
      return {
        start: async () => {
          log.push(`start ${publisher.label}`)
        },
        stop: async () => {
          log.push(`stop ${publisher.label}`)
        },
        cut: async seconds => {
          log.push(`cut ${publisher.label} ${seconds}`)
        },
        // The rig's readings are drawn on the bench clock.
        clockBase: () => benchClock()
      }
    },
    now: () => time.t,
    sleep: async ms => {
      time.t += ms
    }
  }
  return {
    ctx,
    deps,
    dir,
    log,
    scrubs: tv.scrubs,
    landings: tv.landings,
    clocks: tv.clocks,
    clock: time,
    chromeCalls: chrome.calls
  }
}

const ALL: TargetedSetup = {
  synthetic: ['SynthA', 'SynthB'],
  watchers: ['chrome', 'tv', 'iphone', 'android']
}

function summary(dir: string): unknown {
  return JSON.parse(readFileSync(join(dir, 'targeted-summary.json'), 'utf8'))
}

describe('running a targeted scenario', function () {
  it('sets every watcher up, publishes, joins, and passes when no step failed', async function () {
    const r = rig()
    let seen: TargetedSession | undefined
    await runTargeted(
      r.ctx,
      '/repo',
      ALL,
      async session => {
        seen = session
        // Android's join was blocked: it is out of the scenario's steps.
        expect(session.watchers.map(w => w.role)).deep.equals(
          ALL.watchers.filter(role => role !== 'android')
        )
        expect(session.takeStartMs).equals(T0)
        expect(session.now()).equals(T0 + 60_000)
        // Each phone watcher carries its leased device; Chrome and the TV do not.
        // The TV's kit takes its own steps; the browser and the phone are attached.
        expect(session.watchers.map(w => w.device != null)).deep.equals([
          true,
          false,
          true
        ])
        expect(session.watchers[1].tv!.picture).equals(undefined)
        expect(session.clockBase('SynthA')).deep.equals(benchClock())
        expect(session.clockBase('SynthZ')).equals(undefined)
        expect(session.streamId('SynthB')).equals('st-b')
        expect(() => session.streamId('SynthZ')).throws(
          'no synthetic camera "SynthZ"'
        )
        const [chrome, tv, iphone] = session.watchers
        expect(chrome).not.has.property('cdp')
        // A stack without fault control has no rules client.
        expect(session.rules).equals(undefined)
        expect(await chrome.evaluate!('1')).equals('evaluated 1')
        await chrome.open!('https://stack.example.test/x')
        expect(await chrome.screenshot!()).instanceOf(Uint8Array)
        expect(await iphone.screenshot!()).instanceOf(Uint8Array)
        await tv.tv!.coldLaunch()
        expect(await tv.tv!.dump()).equals('dump')
        expect(await tv.tv!.approve()).equals(true)
        await session.record.check(tv, 'look', 'moving', 'moving', true)
      },
      r.deps
    )
    expect(seen).not.equals(undefined)
    expect(r.log).includes('world SynthA,SynthB')
    expect(r.log).includes('browser 1440 {"h264":true}')
    expect(r.log).includes('link viewer')
    expect(r.log).includes('attach ios iphone')
    expect(r.log).includes('attach android android')
    expect(r.log).includes('open iphone ios teamstation://signin')
    expect(r.log).includes('open android android teamstation://signin')
    expect(r.log).includes('signed in app.teamstation.develop tok')
    expect(r.log).includes(`sessions ${join(r.dir, 'sessions.json')}`)
    expect(r.log).includes(
      'publisher SynthA https://pub.example.test/__e2e/publishers rtmp://h:1936/live/key-a'
    )
    // Chrome's reads went through Mason, its join's READ_SCRIPT too, and no DevTools session was opened.
    expect(r.log).includes('web evaluate READ_SCRIPT')
    expect(r.log).includes('web evaluate 1')
    expect(r.log.filter(line => /^page |cdp/.test(line))).deep.equals([])
    // Once before the TV joins, so its home lists the live game, and once by
    // the scenario: stopped, then launched, on the leased TV.
    const coldLaunch = [
      'tv stopApp app.teamstation.tv',
      'tv launchApp app.teamstation.tv false'
    ]
    expect(
      r.log.filter(line => /^tv (?:stop|launch)App /.test(line))
    ).deep.equals([...coldLaunch, ...coldLaunch])
    expect(r.log).includes('remote app:app.teamstation.tv wait:1 dump')
    expect(r.log.filter(line => line === 'tv signed in')).length(2)
    expect(r.log.slice(-4)).deep.equals([
      'stop SynthA',
      'stop SynthB',
      'browser closed',
      'world closed'
    ])
    expect(r.chromeCalls[0]).deep.equals([
      'openLink',
      { link: 'https://stack.example.test/signin/tok' }
    ])
    // The Chrome watcher joined the game page.
    expect(r.chromeCalls).deep.includes([
      'openLink',
      { link: 'https://stack.example.test/games/g1?tab=watch' }
    ])
    expect(summary(r.dir)).deep.equals({
      verdicts: { android: 'blocked', tv: 'passed' },
      steps: 2
    })
    const joined = readFileSync(join(r.dir, 'targeted.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as StepRecord)
    expect(joined[0]).includes({
      step: 'join',
      surface: 'android',
      observed: 'All angles is not shown',
      verdict: 'blocked',
      screenshot: 'join-android-1.png'
    })
    // The camera's key went through the run directory, and is gone from it.
    expect(existsSync(join(r.dir, 'targeted-rtmp-SynthA'))).equals(false)
  })

  it('samples memory for each watcher and the stack when asked, and writes into the run directory', async function () {
    const r = rig({ androidJoinFails: false, mesh: true })
    const page: PageDevtools = {
      send: async method => {
        r.log.push(`cdp ${method}`)
        return { metrics: [{ name: 'JSHeapUsedSize', value: 5 }] }
      },
      on: () => () => {},
      close: () => {
        r.log.push('devtools closed')
      }
    }
    let names: string[] = []
    await runTargeted(
      r.ctx,
      '/repo',
      { ...ALL, watchers: ['chrome', 'iphone', 'android', 'tv'], memory: true },
      async session => {
        names = (session.memory ?? []).map(sampler => sampler.name)
        // The TV's sampler runs on the TV attached through Mason, for TeamStation TV.
        await session.memory!.find(s => s.name === 'tv-memory')!.start!()
        // Chrome's samplers read through the page's DevTools.
        const heap = session.memory!.find(s => s.name === 'chrome-heap')!
        expect(await heap.sample!(T0)).deep.equals([
          { device: 'chrome', process: 'jsHeap', atMs: T0, bytes: 5 }
        ])
        session.writeArtifact('note.txt', 'hello')
        await session.record.check(session.watchers[0], 'x', '', '', true)
      },
      { ...r.deps, memorySamplers, memoryDevtools: async () => page }
    )
    expect(names).deep.equals([
      'chrome-renderer',
      'chrome-heap',
      'iphone-memory',
      'android-memory',
      'tv-memory',
      'stack'
    ])
    expect(r.log).includes('tv startSampler app.teamstation.tv')
    expect(readFileSync(join(r.dir, 'note.txt'), 'utf8')).equals('hello')
    expect(r.log).includes('cdp Performance.getMetrics')
    expect(r.log).not.includes('page read')
    expect(r.log.indexOf('devtools closed')).equals(
      r.log.indexOf('browser closed') - 1
    )
  })

  it('U11 builds the Chrome watcher on a mesh browser: its reads and its surface go through Mason, its links through openLink, and its page is never read', async function () {
    const r = rig({ mesh: true })
    await runTargeted(
      r.ctx,
      '/repo',
      { synthetic: ['SynthA'], watchers: ['chrome'] },
      async session => {
        const [chrome] = session.watchers
        expect(chrome.role).equals('chrome')
        expect(await chrome.evaluate!('document.title')).equals(
          'evaluated document.title'
        )
        await chrome.open!('https://stack.example.test/games/g1')
        // ChromeSurface's own reads: its probe reads the page through Mason.
        await chrome.surface.probe()
        await session.record.check(chrome, 'x', '', '', true)
      },
      r.deps
    )
    expect(r.log).includes('web evaluate READ_SCRIPT')
    expect(r.log).includes('web evaluate document.title')
    expect(r.log).not.includes('page read')
    expect(r.chromeCalls).deep.includes([
      'openLink',
      { link: 'https://stack.example.test/games/g1' }
    ])
  })

  it('U12 blocks a memory row on a browser with no DevTools forward with the browser-memory gap, and lets go of the browser and the world', async function () {
    const r = rig({ mesh: true })
    let ran = false
    const error = await rejection(
      runTargeted(
        r.ctx,
        '/repo',
        { synthetic: ['SynthA'], watchers: ['chrome'], memory: true },
        async () => {
          ran = true
        },
        { ...r.deps, memorySamplers }
      )
    )
    expect(error).instanceOf(BlockedError)
    expect(error.message).equals(CHROME_MEMORY_GAP)
    expect(ran).equals(false)
    expect(r.log.slice(-2)).deep.equals(['browser closed', 'world closed'])
  })

  it("gives the session a rules client over the stack's control routes", async function () {
    const calls: Array<[string, string, unknown]> = []
    const control = {
      call: async (method: string, route: string, body?: unknown) => {
        calls.push([method, route, body])
        if (method === 'PUT') return { rule: { id: 'r7', matched: 0, held: 0 } }
        if (method === 'POST') return { settled: 1 }
        if (method === 'GET')
          return { rules: [{ id: 'r6' }, { id: 'r7', matched: 1, held: 0 }] }
        return { cleared: ['r7'], settled: 0 }
      }
    }
    const r = rig({ control })
    const rule = {
      class: 'live-streams',
      action: 'hold-then-release' as const,
      conversation: 'g1',
      times: 1
    }
    await runTargeted(
      r.ctx,
      '/repo',
      { synthetic: ['SynthA'], watchers: ['chrome'] },
      async session => {
        const rules = session.rules!
        expect((await rules.hold(rule)).id).equals('r7')
        expect(await rules.release('r7')).equals(1)
        expect(await rules.view('r7')).deep.equals({
          id: 'r7',
          matched: 1,
          held: 0
        })
        expect(await rules.view('r9')).equals(undefined)
        await rules.clear('r7')
        await session.record.check(session.watchers[0], 'x', '', '', true)
      },
      r.deps
    )
    expect(calls).deep.equals([
      ['PUT', 'rules', rule],
      ['POST', 'rules/r7/release', undefined],
      ['GET', 'rules', undefined],
      ['GET', 'rules', undefined],
      ['DELETE', 'rules/r7', undefined]
    ])
  })

  it('takes no samplers when not asked', async function () {
    const r = rig()
    await runTargeted(
      r.ctx,
      '/repo',
      { ...ALL, watchers: ['iphone'] },
      async session => {
        expect(session.memory).equals(undefined)
        await session.record.check(session.watchers[0], 'x', '', '', true)
      },
      { ...r.deps, memorySamplers }
    )
  })

  it('samples a leased iPad through Mason, and leaves out Chrome without its sessions and a watcher with no device, the TV included', async function () {
    const ipad = fakeDevice()
    const samplers = memorySamplers(
      { handle: JSON.parse('{"machine": "tm-abcdefghij"}') },
      [
        { role: 'ipad', device: awaitable(ipad.device) },
        { role: 'chrome' },
        { role: 'tv' },
        { role: 'iphone' }
      ]
    )
    expect(samplers.map(s => s.name)).deep.equals(['ipad-memory', 'stack'])
    await samplers[0].start!()
    expect(ipad.calls).deep.equals([
      [
        'startSampler',
        {
          kind: 'memory',
          appId: 'app.teamstation.develop',
          intervalMs: 10_000
        }
      ]
    ])
  })

  it('hands back the watchers that failed a step, with the summary written', async function () {
    const r = rig({ androidJoinFails: false })
    const outcome = await runTargeted(
      r.ctx,
      '/repo',
      { synthetic: ['SynthA'], watchers: ['android'], leadMs: 1000 },
      async session => {
        expect(session.clockBase('SynthA')).deep.equals(benchClock())
        expect(session.now()).equals(T0 + 1000)
        await session.record.check(
          session.watchers[0],
          'look',
          'moving',
          'still',
          false
        )
      },
      r.deps
    )
    // The scenario's own file judges it: here is what it is handed.
    expect(outcome).deep.equals({
      failed: ['android'],
      steps: join(r.dir, 'targeted.jsonl')
    })
    expect(r.log).includes(
      'publisher SynthA https://pub.example.test/__e2e/publishers rtmp://h:1936/live/key-a'
    )
    expect(summary(r.dir)).deep.equals({
      verdicts: { android: 'failed' },
      steps: 1
    })
  })

  it('is blocked before any device on a stack with no publisher droplet', async function () {
    const r = rig()
    const open = r.deps.openWorld
    let closed = 0
    r.deps.openWorld = async options => {
      const world = await open(options)
      return {
        ...world,
        handle: { ...world.handle, publisher: undefined },
        close: async () => {
          closed += 1
          await world.close()
        }
      }
    }
    let failure: unknown
    await runTargeted(
      r.ctx,
      '/repo',
      { synthetic: ['SynthA'], watchers: ['android'], leadMs: 1000 },
      async () => {},
      r.deps
    ).catch((error: unknown) => {
      failure = error
    })
    expect(failure).instanceOf(BlockedError)
    expect(String(failure)).includes('has no publisher droplet')
    expect(r.log.filter(line => line.startsWith('attach'))).deep.equals([])
    // Its log mirror is let go: nothing holds the run open.
    expect(closed).equals(1)
  })

  it('is blocked when every watcher was, or none took a step', async function () {
    const blocked = rig()
    const error = await rejection(
      runTargeted(
        blocked.ctx,
        '/repo',
        { synthetic: ['SynthA'], watchers: ['android'] },
        async () => {},
        blocked.deps
      )
    )
    expect(error).instanceOf(BlockedError)
    expect(error.message).contains('every watcher was blocked')
    const quiet = rig()
    expect(
      await rejection(
        runTargeted(
          quiet.ctx,
          '/repo',
          { synthetic: ['SynthA'], watchers: ['tv'] },
          async () => {},
          quiet.deps
        )
      )
    ).instanceOf(BlockedError)
  })

  it('lets go of everything when the scenario throws', async function () {
    const r = rig()
    r.deps.publisher = () => ({
      clockBase: () => undefined,
      start: async () => {},
      stop: async () => {
        throw new Error('already stopped')
      },
      cut: async () => {}
    })
    r.deps.openWorld = async () => {
      const world = await rig().deps.openWorld({
        ctx: r.ctx,
        cwd: '/repo'
      })
      return {
        ...world,
        close: async () => {
          throw new Error('mirror gone')
        }
      }
    }
    const error = await rejection(
      runTargeted(
        r.ctx,
        '/repo',
        { synthetic: ['SynthA'], watchers: ['chrome'] },
        async () => {
          throw new Error('scenario broke')
        },
        r.deps
      )
    )
    expect(error.message).equals('scenario broke')
    expect(r.log).includes('browser closed')
    expect(summary(r.dir)).deep.equals({ verdicts: {}, steps: 0 })
  })

  async function withTv(
    body: (session: TargetedSession, r: Rig) => Promise<void>
  ): Promise<Rig> {
    const r = rig()
    await runTargeted(
      r.ctx,
      '/repo',
      { synthetic: ['SynthA'], watchers: ['tv'] },
      async session => {
        await body(session, r)
        await session.record.check(session.watchers[0], 'x', '', '', true)
      },
      r.deps
    )
    return r
  }

  it('looks at a watcher with its clocks, and without them when they cannot be read', async function () {
    await withTv(async (session, r) => {
      await session.watchers[0].surface.scrub(0.5)
      r.landings.push(session.now() - 30_000)
      await session.watchers[0].surface.scrub(0.5)
      const look = await session.look(session.watchers[0])
      expect(look).deep.equals({
        atMs: session.now(),
        tiles: [
          {
            angle: 'SynthA',
            advancing: true,
            notice: null,
            wallMs: session.now() - 30_000
          }
        ]
      })
      r.clocks.fail = true
      expect((await session.look(session.watchers[0])).tiles![0].wallMs).equals(
        null
      )
    })
  })

  it('refines a seek by reading the clocks back, until within two seconds', async function () {
    await withTv(async (session, r) => {
      const tv = session.watchers[0]
      await session.sleep(10 * 60_000)
      const target = T0 + 5 * 60_000
      r.landings.push(target + 8000, target + 3000, target + 500)
      expect(await session.seekTo(tv, target)).deep.equals({
        landed: target + 500,
        reached: true
      })
      expect(r.scrubs).length(3)
      expect(r.scrubs[0]).closeTo(5 / 11, 0.001)
      expect(r.scrubs[1]).lessThan(r.scrubs[0])
      expect(r.scrubs[2]).lessThan(r.scrubs[1])
      r.scrubs.length = 0
      r.landings.push(target + 1000)
      expect(await session.seekTo(tv, target)).deep.equals({
        landed: target + 1000,
        reached: true
      })
      expect(r.scrubs).length(1)
      r.scrubs.length = 0
      r.landings.push(target + 9000, target + 9000, target + 9000)
      // Three tries and never within two seconds: it says it did not get there.
      expect(await session.seekTo(tv, target)).deep.equals({
        landed: target + 9000,
        reached: false
      })
      expect(r.scrubs).length(3)
      r.scrubs.length = 0
      r.clocks.fail = true
      expect(await session.seekTo(tv, T0 + 99 * 60_000)).deep.equals({
        landed: null,
        reached: false
      })
      expect(r.scrubs).deep.equals([1])
    })
  })

  it('stops refining a seek once it lands inside its window, and keeps going from outside it', async function () {
    await withTv(async (session, r) => {
      const tv = session.watchers[0]
      await session.sleep(10 * 60_000)
      const target = T0 + 5 * 60_000
      const within = { fromMs: target - 8000, toMs: target + 8000 }
      // 4.5 s off the target but inside the window: reached at once.
      r.landings.push(target - 4500)
      expect(await session.seekTo(tv, target, within)).deep.equals({
        landed: target - 4500,
        reached: true
      })
      expect(r.scrubs).length(1)
      r.scrubs.length = 0
      r.landings.push(target + 12_000, target + 5000)
      expect(await session.seekTo(tv, target, within)).deep.equals({
        landed: target + 5000,
        reached: true
      })
      expect(r.scrubs).length(2)
      r.scrubs.length = 0
      r.landings.push(target + 9000, target - 9000, target + 8500)
      expect(await session.seekTo(tv, target, within)).deep.equals({
        landed: target + 8500,
        reached: false
      })
      expect(r.scrubs).length(3)
    })
  })

  it('reaches a target within two seconds without a window, anywhere inside one with it', function () {
    expect(seekReached(1000, 2999)).equals(true)
    expect(seekReached(1000, 3000)).equals(false)
    const within = { fromMs: 0, toMs: 10_000 }
    expect(seekReached(9000, 5000, within)).equals(true)
    expect(seekReached(10_000, 5000, within)).equals(true)
    expect(seekReached(10_001, 5000, within)).equals(false)
    expect(seekReached(-1, 5000, within)).equals(false)
  })
})

describe('a TV that never signs in', function () {
  it('is a failed step, and the run goes on without it', async function () {
    const r = rig()
    r.deps.signInTv = async () => {
      throw new Error('the TV is still signing in after 8 looks')
    }
    let roles: string[] = []
    await runTargeted(
      r.ctx,
      '/repo',
      { synthetic: ['SynthA'], watchers: ['tv', 'iphone'], leadMs: 0 },
      async session => {
        roles = session.watchers.map(w => w.role)
      },
      r.deps
    ).catch(() => undefined)
    expect(roles).deep.equals(['iphone'])
    const steps = readFileSync(join(r.dir, 'targeted.jsonl'), 'utf8')
    expect(steps).contains('"step":"sign-in","surface":"tv"')
    expect(steps).contains('the TV is still signing in after 8 looks')
  })

  it('hands on a picture of the TV from a kit that takes one', async function () {
    const r = rig()
    const kit = r.deps.tvKit
    const shot = png(2, 2)
    r.deps.tvKit = ctx => ({ ...kit(ctx), capture: async () => shot })
    await runTargeted(
      r.ctx,
      '/repo',
      { synthetic: ['SynthA'], watchers: ['tv'], leadMs: 0 },
      async session => {
        const [tv] = session.watchers
        expect(await tv.tv!.picture!()).equals(shot)
        await session.record.check(tv, 'look', 'moving', 'moving', true)
      },
      r.deps
    )
  })

  it('keeps what its screen last held and a picture of it', async function () {
    const r = rig()
    const kit = r.deps.tvKit
    r.deps.tvKit = ctx => ({
      ...kit(ctx),
      capture: async () => png(2, 2)
    })
    r.deps.signInTv = async () => {
      throw new TvSignInError(
        'the TV is still signing in after 8 looks',
        "Other, identifier: 'tv-brand-screen'"
      )
    }
    await runTargeted(
      r.ctx,
      '/repo',
      { synthetic: ['SynthA'], watchers: ['tv', 'iphone'], leadMs: 0 },
      async () => {},
      r.deps
    ).catch(() => undefined)
    expect(readFileSync(join(r.dir, 'tv-signin-dump.txt'), 'utf8')).equals(
      "Other, identifier: 'tv-brand-screen'"
    )
    const signIn = readFileSync(join(r.dir, 'targeted.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as { step: string; screenshot?: string })
      .find(step => step.step === 'sign-in')
    expect(signIn?.screenshot).equals('sign-in-tv-1.png')
  })
})
