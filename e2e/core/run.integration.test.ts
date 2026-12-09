import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { goldenKey } from './goldens'
import { Budget, type Judge } from './judge'
import { withFakeMasonHomes } from './masonHomeFakes'
import { runScenario } from './run'
import { inRun } from './runScope'
import type { StackHandle } from './spec'

const CORE = resolve(__dirname)

/**
 * A repository holding one web scenario whose golden checkpoint differs on
 * the attempts listed in `differOn` (1 is the first) and matches otherwise.
 * A mismatch is recorded, not thrown, as a moved screen is.
 */
function goldenRoot(
  differOn: number[],
  checkpoint = '{ golden: {} }',
  stack = 'none'
): string {
  const root = mkdtempSync(join(tmpdir(), 'e2e-run-'))
  const dir = join(root, 'e2e', 'tests', 'area', 'feature')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'thing.e2e.ts'),
    `const fs = require('fs')
const path = require('path')
require(${JSON.stringify(join(CORE, 'result'))})
const tries = path.join(__dirname, 'tries')
export default {
  id: 'area/feature/thing',
  title: 'A thing',
  kind: 'e2e',
  covers: ['src/**'],
  stack: '${stack}',
  fixtures: [],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 1,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    main: async ctx => {
      const attempt = (fs.existsSync(tries) ? Number(fs.readFileSync(tries, 'utf8')) : 0) + 1
      fs.writeFileSync(tries, String(attempt))
      const differs = ${JSON.stringify(differOn)}.includes(attempt)
      const device = {
        hierarchy: async () => ({ children: [{ text: 'Sox' }] }),
        screenshot: async () => Buffer.from('x'),
        getConsoleLogs: async () => ({ data: '[]' }),
        assertVisible: async () => ({}),
        assertScreenshot: async options => {
          fs.mkdirSync(path.dirname(options.captureOut), { recursive: true })
          fs.writeFileSync(options.captureOut, 'frame')
          if (!differs) return { data: {} }
          throw Object.assign(new Error('screens differ'), { code: 'COMMAND_FAILED', result: { data: { matchPercentage: 50 } } })
        }
      }
      ctx.watch(device, { deviceClass: 'class-1' })
      await ctx.checkpoint('screen', ${checkpoint})
    }
  }
}
`
  )
  return root
}

/** A goldens directory holding the scenario's golden, `<goldensDir>/<goldenKey>.png`. */
function seededGoldens(root: string): string {
  const goldensDir = join(root, 'goldens-in')
  const file = join(
    goldensDir,
    `${goldenKey('area/feature/thing#main', 'screen', 'web-chromium', 'class-1')}.png`
  )
  // The key holds slashes: its parent directories are made.
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, 'golden')
  return goldensDir
}

describe('run, with a golden checkpoint', function () {
  it('retries an attempt whose golden differed, and passes on a match', async function () {
    const root = goldenRoot([1])
    const { result } = await runScenario({
      id: 'area/feature/thing#main',
      surface: 'web-chromium',
      settings: {},
      root,
      runDir: join(root, 'run'),
      goldensDir: seededGoldens(root),
      retries: 1
    })
    expect(result.status).equals('passed')
    expect(result.attempts).equals(2)
  })

  it('fails a golden that differs on every attempt as an assertion', async function () {
    const root = goldenRoot([1, 2])
    const { result } = await runScenario({
      id: 'area/feature/thing#main',
      surface: 'web-chromium',
      settings: {},
      root,
      runDir: join(root, 'run'),
      goldensDir: seededGoldens(root),
      retries: 1
    })
    expect(result.status).equals('failed')
    expect(result.reason).includes('screens differ')
    expect(result.failureKind).equals('assertion')
    expect(result.attempts).equals(2)
  })

  it('without a goldens directory, answers unbaselined against the run’s own empty one, never blocked', async function () {
    const root = goldenRoot([])
    const runDir = join(root, 'run')
    const outcome = await runScenario({
      id: 'area/feature/thing#main',
      surface: 'web-chromium',
      settings: {},
      root,
      runDir
    })
    expect(outcome.result.status).equals('unbaselined')
    expect(outcome.exitCode).equals(4)
    expect(existsSync(join(runDir, 'goldens'))).equals(true)
  })

  it('reports what the judge cost on every attempt, not only the last', async function () {
    const root = goldenRoot([], "{ ask: 'The score reads 3' }")
    let asks = 0
    const judge: Judge = {
      id: 'fake',
      ask: async () => ({
        verdict: ++asks === 1 ? 'fail' : 'pass',
        confidence: 1,
        observed: 'seen',
        model: 'm',
        escalated: false,
        costUsd: 0.25,
        latencyMs: 1
      }),
      annotate: async () => undefined
    }
    const { result } = await runScenario({
      id: 'area/feature/thing#main',
      surface: 'web-chromium',
      settings: {},
      root,
      runDir: join(root, 'run'),
      retries: 1,
      judges: { judge, budget: new Budget(1), authoritative: true }
    })
    expect(result.status).equals('passed')
    expect(result.attempts).equals(2)
    expect(result.costUsd).equals(0.5)
  })

  it('makes one attempt at a blocked scenario, and calls it no crash', async function () {
    const root = goldenRoot([])
    const spec = join(root, 'e2e', 'tests', 'area', 'feature', 'thing.e2e.ts')
    writeFileSync(
      spec,
      readFileSync(spec, 'utf8').replace(
        "await ctx.checkpoint('screen',",
        'throw new (require(' +
          JSON.stringify(join(CORE, 'result')) +
          ").BlockedError)('no phone'); await ctx.checkpoint('screen',"
      )
    )
    const { result } = await runScenario({
      id: 'area/feature/thing#main',
      surface: 'web-chromium',
      settings: {},
      root,
      runDir: join(root, 'run'),
      retries: 2
    })
    expect(result.status).equals('blocked')
    expect(result.reason).equals('no phone')
    expect(result.attempts).equals(undefined)
    expect(result.failureKind).equals(undefined)
    expect(
      readFileSync(
        join(root, 'e2e', 'tests', 'area', 'feature', 'tries'),
        'utf8'
      )
    ).equals('1')
  })

  it('is blocked when it needs a stack and none is named', async function () {
    const root = goldenRoot([], '{ golden: {} }', 'isolated')
    const { result } = await runScenario({
      id: 'area/feature/thing#main',
      surface: 'web-chromium',
      settings: {},
      root,
      runDir: join(root, 'run')
    })
    expect(result.status).equals('blocked')
    expect(result.reason).includes('needs a stack')
  })

  it('never runs a disabled scenario, warning and blocking it as a known app bug', async function () {
    const root = goldenRoot([])
    const file = join(root, 'e2e', 'tests', 'area', 'feature', 'thing.e2e.ts')
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace(
        '  manual: false,',
        "  manual: false,\n  disabled: { main: { issue: 'https://github.com/TeamStationApp/teamstation/issues/9', reason: 'inert' } },"
      )
    )
    const warned: string[] = []
    const warn = console.warn
    console.warn = (line: string) => {
      warned.push(line)
    }
    try {
      const { result } = await runScenario({
        id: 'area/feature/thing#main',
        surface: 'web-chromium',
        settings: {},
        root,
        runDir: join(root, 'run')
      })
      expect(result.status).equals('blocked')
      expect(result.reason).equals(
        'disabled: known app bug #9 (https://github.com/TeamStationApp/teamstation/issues/9): inert'
      )
    } finally {
      console.warn = warn
    }
    expect(warned).deep.equals([
      'WARNING disabled: area/feature/thing#main — app bug #9 (https://github.com/TeamStationApp/teamstation/issues/9)'
    ])
    expect(
      existsSync(join(root, 'e2e', 'tests', 'area', 'feature', 'tries'))
    ).equals(false)
  })

  it('sets a proxy fault on the stack it runs on, and clears it after', async function () {
    const root = goldenRoot([1], '{ golden: {} }', 'isolated')
    const set: Array<string | null> = []
    const stack: StackHandle = {
      kind: 'isolated',
      origin: 'https://e2e-01.example.test',
      webDir: undefined,
      adopt: async origin => origin,
      serverErrors: async () => [],
      setFault: async fault => {
        set.push(fault)
      }
    }
    await runScenario({
      id: 'area/feature/thing#main',
      surface: 'web-chromium',
      settings: {},
      root,
      runDir: join(root, 'run'),
      stack,
      fault: 'api-500'
    })
    expect(set).deep.equals(['api-500', null])
    // A stack with no fault server cannot carry one.
    const bare = await runScenario({
      id: 'area/feature/thing#main',
      surface: 'web-chromium',
      settings: {},
      root,
      runDir: join(root, 'bare'),
      stack: { ...stack, setFault: undefined },
      fault: 'api-500'
    })
    expect(bare.result.status).equals('blocked')
    expect(bare.result.reason).includes('needs a stack with a fault server')
  })
})

describe('run, through what the runner hands over', function () {
  // The run's Mason homes, as the runner hands them: never ~/.mason.
  withFakeMasonHomes()
  /** A repository whose scenario opens a browser and attaches a phone, and writes what happened. */
  function handedRoot(): string {
    const root = mkdtempSync(join(tmpdir(), 'e2e-run-handed-'))
    const dir = join(root, 'e2e', 'tests', 'area', 'feature')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'thing.e2e.ts'),
      `const fs = require('fs')
const path = require('path')
export default {
  id: 'area/feature/thing',
  title: 'A thing',
  kind: 'e2e',
  covers: ['src/**'],
  stack: 'none',
  fixtures: [],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 1,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    main: async ctx => {
      const seen = []
      try {
        await ctx.browser({ width: 10, height: 10 })
      } catch (error) {
        seen.push('browser: ' + error.message.split(':')[0])
      }
      const phone = await ctx.attach('phone', { platform: 'android', appId: 'app.x' })
      seen.push('attached ' + (await phone.platformInfo()).platform)
      fs.writeFileSync(path.join(__dirname, 'seen.json'), JSON.stringify(seen))
    }
  }
}
`
    )
    return root
  }

  it('opens the browser on the local daemon and a qualified id through the runner’s client, reading no settings', async function () {
    const root = handedRoot()
    const calls: unknown[][] = []
    const device = {
      platformInfo: async () => ({ platform: 'android' }),
      detach: async () => {
        calls.push(['detach'])
      }
    }
    // The run's own environment and clients, as the harness's runScenario scopes them: the process's left alone.
    await inRun(
      {
        env: { MASON_CLI_BIN: '/runner/mason' },
        live: {
          Mason: {
            connect: async options => {
              calls.push(['local', options.daemon, options.hub])
              return {
                attach: async () => device as any,
                shutdown: async () => {
                  calls.push(['local shutdown'])
                }
              }
            }
          },
          maestro: {
            attach: async options => {
              calls.push(['target', options.device, options.appId])
              return device as any
            }
          }
        }
      },
      async () => {
        const { result } = await runScenario({
          id: 'area/feature/thing#main',
          surface: 'web-chromium',
          devices: { phone: 'PIXEL@node-a' },
          settings: {},
          root,
          runDir: join(root, 'run')
        })
        expect(result.status, result.reason).equals('passed')
      }
    )
    expect(
      JSON.parse(
        readFileSync(
          join(root, 'e2e', 'tests', 'area', 'feature', 'seen.json'),
          'utf8'
        )
      )
    ).deep.equals(['browser: ENOENT', 'attached android'])
    expect(calls[0][0]).equals('local')
    expect(calls[0][2]).equals(false)
    expect(calls).to.deep.include(['target', 'PIXEL@node-a', 'app.x'])
  })

  it('blocks a seat the handed settings do not name', async function () {
    const root = goldenRoot([], '{ expect: [] }', 'seat')
    const { result } = await runScenario({
      id: 'area/feature/thing#main',
      surface: 'web-chromium',
      seat: 'nowhere',
      settings: { seats: {} },
      root,
      runDir: join(root, 'run')
    })
    expect(result.status).equals('blocked')
    expect(result.reason).equals('no seat "nowhere" in the handed settings')
  })
})
