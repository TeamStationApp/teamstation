import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { expect } from 'chai'
import { JSDOM } from 'jsdom'
import { after, before, describe, it } from 'mocha'

import { defineSplash, targetFor } from '../rigs/app/splash'
import { DEVELOP_APP, deviceKit } from '../rigs/streaming/streamingSession'
import { toolOutputDir } from './cappedText'
import { Checkpoints } from './checkpoint'
import { onCloudPhone } from './cloudPhone'
import { caughtByLayer, detectRow } from './detectRow'
import {
  appsFor,
  buildPlatformOf,
  CONTROL_TIMEOUTS_MS,
  endsWithScenario,
  type Handoff,
  handoffProblem,
  holdScenarioFetch,
  installWith,
  keptRules,
  type MaestroClient,
  mapService,
  NO_INSTALLER,
  NO_STACK_BUILDS,
  normalizedNeeds,
  platformOf,
  quietDuringRestarts,
  RESTART_GRACE_MS,
  retryNavigation,
  runScenario,
  SCENARIO_RATE_LIMIT_SCALE,
  scenarioCeilingMs,
  settledWithin,
  stackBuilds,
  stackControl
} from './harness'
import type { ServerError } from './invariants'
import { Budget } from './judge'
import type { MachineRemote } from './machine'
import { handedLive } from './maestro'
import { loadSpec, ROOT } from './manifest'
import { withFakeMasonHomes } from './masonHomeFakes'
import {
  emulateMedia,
  emulateSafeArea,
  type MasonBrowsers,
  masonPermissionBrowser
} from './meshSession'
import { BlockedError, HarnessError, type RunResult } from './result'
import { runEnv } from './runScope'
import { type HandedSettings, loadSettings, requireMasonBin } from './settings'
import { noteShortfall, SHORTFALL, type Shortfall } from './shortfalls'
import { signedInMark } from './signIn'
import {
  appBug,
  defineE2e,
  defineHarness,
  disabledOn,
  disabledReason,
  disabledScenario,
  type E2eSpec,
  type HarnessSpec,
  type InstalledApp,
  type StackControl
} from './spec'
import { requireStreamingHandle } from './streamingStack'
import { needProblems } from './validate'
import { VideoCheckError } from './video'

/** The runner's tools, as a version-2 handoff names them. */
const TOOLS = {
  ffmpeg: '/runner/ffmpeg',
  ffprobe: '/runner/ffprobe',
  tesseract: '/runner/tesseract'
}

/** A device as the maestro-d client hands it back, recording every call. */
function fakeDevice(
  name: string,
  calls: string[],
  overrides: Record<string, unknown> = {}
): any {
  return {
    name,
    hierarchy: async () => ({ text: `screen of ${name}` }),
    screenshot: async () => new Uint8Array([1, 2, 3]),
    state: async () => ({}),
    platformInfo: async () => ({
      platform: 'ios',
      isSimulator: true,
      osVersion: '18.2',
      screenWidth: 393,
      screenHeight: 852
    }),
    detach: async () => {
      calls.push(`detach ${name}`)
    },
    setStatusBar: async (mode: string) => {
      calls.push(`setStatusBar ${name} ${mode}`)
    },
    stopApp: async (appId: string) => {
      calls.push(`stopApp ${name} ${appId}`)
    },
    assertVisible: async (selector: unknown) => {
      calls.push(`assertVisible ${name} ${JSON.stringify(selector)}`)
    },
    ...overrides
  }
}

/** The runner's client, recording what was asked of it. */
function fakeClient(
  calls: string[],
  deviceOverrides: Record<string, unknown> = {}
): MaestroClient & Record<string, unknown> {
  const refuse = (what: string) => async (): Promise<never> => {
    calls.push(what)
    throw new Error(`${what} is the runner's, never the harness's`)
  }
  return {
    attach: async options => {
      calls.push(`attach ${String(options.device)} ${String(options.appId)}`)
      return fakeDevice(String(options.device), calls, deviceOverrides)
    },
    lease: refuse('lease'),
    claim: refuse('claim'),
    installApp: refuse('installApp'),
    createDevice: refuse('createDevice'),
    deleteDevice: refuse('deleteDevice'),
    devices: refuse('devices')
  }
}

function specWith(
  scenario: (ctx: any) => Promise<void>,
  overrides: Partial<E2eSpec> = {}
): E2eSpec {
  return defineE2e({
    id: 'platform/harness/fake',
    title: 'A fake spec for the harness',
    kind: 'e2e',
    covers: ['e2e/core/harness.ts'],
    stack: 'isolated',
    fixtures: [],
    exclusive: false,
    surfaces: {
      'ios-app': {
        devices: [
          { role: 'coach', needs: ['ios-phone'], hardware: 'required' },
          { role: 'player', needs: ['ios-phone'], hardware: 'none' }
        ]
      }
    },
    services: ['api'],
    apps: ['teamstation-ios'],
    secrets: [],
    costUsd: 0,
    minutes: 1,
    guards: [],
    faults: [],
    manual: false,
    scenarios: { go: scenario },
    ...overrides
  })
}

describe('a scenario held to its ceiling', function () {
  it("is the sweep's run ceiling: three times the minutes, at least ten", function () {
    expect(scenarioCeilingMs(1)).equals(600_000)
    expect(scenarioCeilingMs(5)).equals(900_000)
  })

  it('answers what the work answered, and fails as a harness error past the ceiling', async function () {
    expect(await settledWithin(Promise.resolve(7), 1000, 'quick')).equals(7)
    const late = await settledWithin(
      new Promise(() => undefined),
      20,
      'the scenario go'
    ).catch((error: unknown) => error)
    expect(late).instanceOf(HarnessError)
    expect((late as Error).message).equals(
      'the scenario go ran past its ceiling of 20 ms'
    )
  })

  it("refuses a control's calls, its groups' too, once its scenario ended", async function () {
    let ended = false
    const control = endsWithScenario(
      {
        name: 'kept',
        list: [1],
        none: null,
        call: async (what: string) => `called ${what}`,
        jev: { read: async () => 'read' }
      },
      () => {
        if (ended) throw new HarnessError('ended')
      }
    )
    expect([control.name, control.list, control.none]).deep.equals([
      'kept',
      [1],
      null
    ])
    expect(await control.call('x')).equals('called x')
    expect(await control.jev.read()).equals('read')
    ended = true
    expect(() => {
      control.call('y').catch(() => undefined)
    }).throws(HarnessError, 'ended')
    expect(() => {
      control.jev.read().catch(() => undefined)
    }).throws(HarnessError, 'ended')
  })
})

describe('the harness entry', function () {
  // The run's Mason homes, as the runner hands them: never ~/.mason.
  withFakeMasonHomes()
  let scratch: string
  let n = 0
  const handoff = (overrides: Partial<Handoff> = {}): Handoff => ({
    surface: 'ios-app',
    devices: {
      coach: { id: 'PHONE-A@node-a', deviceClass: 'ios-phone', real: true },
      player: { id: 'PHONE-B@node-b', deviceClass: 'ios-phone', real: false }
    },
    apps: { 'teamstation-ios': 'app.example.ios' },
    stack: {
      kind: 'isolated',
      origin: 'https://stack.example.test',
      services: []
    },
    secrets: {},
    aiBudgetUsd: 1,
    runDir: join(scratch, `run-${n++}`),
    ...overrides
  })
  const deps = { ref: 'abc1234' }

  before(function () {
    scratch = mkdtempSync(join(tmpdir(), 'harness-test-'))
  })
  after(function () {
    rmSync(scratch, { recursive: true, force: true })
  })

  it('takes a handover with no version, as the runner of the same checkout writes it, and writes result.json', async function () {
    const calls: string[] = []
    const given = handoff()
    expect(Object.keys(given)).not.contains('version')
    const result = await runScenario(
      specWith(async () => undefined),
      'go',
      given,
      { maestro: fakeClient(calls) },
      deps
    )
    expect(result.status).equals('passed')
    const written = JSON.parse(
      readFileSync(join(given.runDir, 'result.json'), 'utf8')
    ) as RunResult
    expect(written.status).equals('passed')
  })

  it("makes the run's tool-output directory, where a tool read inside the scenario writes", async function () {
    const given = handoff()
    let inside = ''
    const result = await runScenario(
      specWith(async () => {
        inside = toolOutputDir()
      }),
      'go',
      given,
      { maestro: fakeClient([]) },
      deps
    )
    expect(result.status).equals('passed')
    expect(inside).equals(join(given.runDir, 'tool-output'))
    expect(existsSync(inside)).equals(true)
    expect(toolOutputDir()).not.equals(inside)
  })

  it('never runs a disabled scenario: warns naming its issue and reports it blocked as disabled', async function () {
    const calls: string[] = []
    let ran = false
    const warned: string[] = []
    const warn = console.warn
    console.warn = (line: string) => {
      warned.push(line)
    }
    const given = handoff()
    let result: RunResult
    try {
      result = await runScenario(
        specWith(
          async () => {
            ran = true
          },
          {
            disabled: {
              go: {
                issue:
                  'https://github.com/TeamStationApp/teamstation/issues/626',
                reason: 'Load earlier stays inert'
              }
            }
          }
        ),
        'go',
        given,
        { maestro: fakeClient(calls) },
        deps
      )
    } finally {
      console.warn = warn
    }
    expect(ran).equals(false)
    expect(calls).deep.equals([])
    expect(result.status).equals('blocked')
    expect(result.reason).equals(
      'disabled: known app bug #626 (https://github.com/TeamStationApp/teamstation/issues/626): Load earlier stays inert'
    )
    expect(warned).deep.equals([
      'WARNING disabled: platform/harness/fake#go — app bug #626 (https://github.com/TeamStationApp/teamstation/issues/626)'
    ])
    const written = JSON.parse(
      readFileSync(join(given.runDir, 'result.json'), 'utf8')
    ) as RunResult
    expect(written.status).equals('blocked')
    expect(written.reason).contains('known app bug #626')
  })

  it('builds an app bug from its TeamStation issue number', function () {
    expect(appBug(631, 'white tile')).deep.equals({
      issue: 'https://github.com/TeamStationApp/teamstation/issues/631',
      reason: 'white tile'
    })
    expect(disabledReason(appBug(631, 'white tile'))).equals(
      'disabled: known app bug #631 (https://github.com/TeamStationApp/teamstation/issues/631): white tile'
    )
  })

  it('names a disabled scenario by its URL when the issue is not a GitHub issue link, and leaves the others alone', function () {
    const said: string[] = []
    const spec = {
      id: 'a/b/c',
      disabled: { off: { issue: 'https://example.test/bug', reason: 'r' } }
    }
    expect(disabledScenario(spec, 'on', line => said.push(line))).equals(
      undefined
    )
    expect(disabledScenario(spec, 'off', line => said.push(line))).equals(
      'disabled: known app bug https://example.test/bug (https://example.test/bug): r'
    )
    expect(said).deep.equals([
      'WARNING disabled: a/b/c#off — app bug https://example.test/bug (https://example.test/bug)'
    ])
  })

  it('switches a scenario off on the surfaces its entry names, and nowhere else', function () {
    const said: string[] = []
    const spec = {
      id: 'a/b/c',
      disabled: {
        off: { ...appBug(242, 'held'), surfaces: ['web-safari-ios' as const] }
      }
    }
    expect(
      disabledScenario(spec, 'off', line => said.push(line), 'ios-app')
    ).equals(undefined)
    expect(
      disabledScenario(spec, 'off', line => said.push(line), 'web-safari-ios')
    ).equals(
      'disabled: known app bug #242 (https://github.com/TeamStationApp/teamstation/issues/242): held'
    )
    expect(said).deep.equals([
      'WARNING disabled: a/b/c#off@web-safari-ios — app bug #242 (https://github.com/TeamStationApp/teamstation/issues/242)'
    ])
    // A scoped entry switches nothing off for a caller naming no surface.
    expect(disabledOn(spec.disabled.off)).equals(false)
    expect(disabledScenario(spec, 'off', line => said.push(line))).equals(
      undefined
    )
    expect(said).length(1)
    expect(disabledOn({ ...appBug(1, 'r') }, 'ios-app')).equals(true)
  })

  it('blocks on a missing role, app, service or secret, naming it', async function () {
    const cases: Array<[Partial<E2eSpec>, Partial<Handoff>, string]> = [
      [{}, { devices: {} }, 'no device for role "coach"'],
      [{}, { apps: {} }, 'no app id for teamstation-ios'],
      [
        { services: ['tess-model'] },
        {},
        'the stack does not supply real-model'
      ],
      [{ secrets: ['jev'] }, {}, 'secret jev not supplied'],
      [{}, { stack: { kind: 'none', origin: '', services: [] } }, 'pool stack']
    ]
    for (const [spec, given, reason] of cases) {
      const calls: string[] = []
      const result = await runScenario(
        specWith(async () => undefined, spec),
        'go',
        handoff(given),
        { maestro: fakeClient(calls) },
        deps
      )
      expect(result.status).equals('blocked')
      expect(result.reason).contains(reason)
      expect(calls).deep.equals([])
    }
  })

  it('blocks a spec that opens the viewport probe pages on a stack without them, naming the service, on a native surface too', function () {
    const needs = normalizedNeeds(
      loadSpec('e2e/tests/scoring/layout/sideIpad.e2e.ts', ROOT)
    )
    expect(needs.services).deep.equals(['viewport-probe'])
    for (const surface of ['web-safari-ios', 'ios-app'] as const) {
      const given = (services: string[]): Handoff =>
        handoff({
          surface,
          devices: Object.fromEntries(
            needs.surfaces[surface]!.devices.map(({ role }) => [
              role,
              { id: 'IPAD-A@node-a', deviceClass: 'ipad', real: true }
            ])
          ),
          apps: { 'teamstation-ios': 'app.x' },
          stack: { kind: 'isolated', origin: 'o', services }
        })
      expect(handoffProblem(needs, given(['mail-capture']))).equals(
        'the stack does not supply viewport-probe'
      )
      expect(
        handoffProblem(needs, given(['mail-capture', 'viewport-probe']))
      ).equals(undefined)
    }
  })

  it('names a missing browser, a manual spec, a surface it does not run on and a scenario it lacks', function () {
    const web = normalizedNeeds(
      specWith(async () => undefined, {
        surfaces: { 'web-chromium': { devices: [] } },
        apps: []
      })
    )
    expect(
      handoffProblem(web, handoff({ surface: 'web-chromium', devices: {} }))
    ).contains('no browser')
    expect(handoffProblem(web, handoff({ surface: 'android-app' }))).contains(
      'does not run on android-app'
    )
    const manual = normalizedNeeds(
      specWith(async () => undefined, { manual: true })
    )
    expect(handoffProblem(manual, handoff())).contains('manual')
  })

  it("checks only the app kinds of the run's surface and roles, and every kind with no suffix", function () {
    const kinds = [
      'button-icons-fixture-ios',
      'button-icons-fixture-android',
      'fixture-page'
    ]
    expect(appsFor(kinds, 'ios-app')).deep.equals([
      'button-icons-fixture-ios',
      'fixture-page'
    ])
    expect(appsFor(kinds, 'android-app')).deep.equals([
      'button-icons-fixture-android',
      'fixture-page'
    ])
    expect(appsFor(kinds, 'web-chromium')).deep.equals(['fixture-page'])
    expect(appsFor(kinds, 'web-chromium', ['android', undefined])).deep.equals([
      'button-icons-fixture-android',
      'fixture-page'
    ])
    expect(appsFor(kinds, 'web-safari-ios', ['ios'])).deep.equals([
      'button-icons-fixture-ios',
      'fixture-page'
    ])
    // The phone browser's surface names its platform, as appLinks reads it.
    expect(appsFor(kinds, 'web-safari-ios')).deep.equals([
      'button-icons-fixture-ios',
      'fixture-page'
    ])
    expect(appsFor(kinds, 'web-chrome-android')).deep.equals([
      'button-icons-fixture-android',
      'fixture-page'
    ])

    const needs = normalizedNeeds(
      specWith(async () => undefined, {
        surfaces: {
          'ios-app': {
            devices: [{ role: 'coach', needs: ['ios-phone'] }]
          },
          'android-app': {
            devices: [{ role: 'coach', needs: ['android-phone'] }]
          }
        },
        apps: kinds
      })
    )
    // An ios-app run given only the iOS kind and the unsuffixed one passes.
    const ios = handoff({
      devices: {
        coach: { id: 'PHONE-A@node-a', deviceClass: 'ios-phone', real: true }
      },
      apps: {
        'button-icons-fixture-ios': 'app.teamstation.app.icons',
        'fixture-page': 'page'
      }
    })
    expect(handoffProblem(needs, ios)).equals(undefined)
    // The unsuffixed kind is still required.
    expect(
      handoffProblem(needs, {
        ...ios,
        apps: { 'button-icons-fixture-ios': 'app.teamstation.app.icons' }
      })
    ).equals('no app id for fixture-page')
    // On android-app, the Android kind is the one required.
    expect(handoffProblem(needs, { ...ios, surface: 'android-app' })).equals(
      'no app id for button-icons-fixture-android'
    )
    // A web surface with a phone role needs that phone's kind.
    const web = normalizedNeeds(
      specWith(async () => undefined, {
        surfaces: {
          'web-chromium': {
            devices: [{ role: 'coach', needs: ['android-phone'] }]
          }
        },
        apps: kinds
      })
    )
    expect(
      handoffProblem(web, {
        ...ios,
        surface: 'web-chromium',
        devices: {
          coach: {
            id: 'PIXEL@node-a',
            deviceClass: 'android-phone',
            real: true
          }
        },
        browser: { daemon: 'http://127.0.0.1:1', placement: 'mac' }
      })
    ).equals('no app id for button-icons-fixture-android')
  })

  it("installs a scenario's second kind through the runner's installer, and blocks without one", async function () {
    const installed: InstalledApp = {
      appId: 'app.teamstation.develop',
      build: { id: 'bld_2', version: '1.2.0', buildNumber: '26120802' }
    }
    const asked: string[] = []
    const installer = async (
      role: string,
      kind: string
    ): Promise<InstalledApp> => {
      asked.push(`${role} ${kind}`)
      return installed
    }
    expect(await installWith(installer, 'phone', 'teamstation')).equals(
      installed
    )
    expect(asked).deep.equals(['phone teamstation'])
    let refused: unknown
    try {
      await installWith(undefined, 'phone', 'teamstation')
    } catch (error) {
      refused = error
    }
    expect(refused).instanceOf(BlockedError)
    expect((refused as Error).message).equals(NO_INSTALLER)

    // Under runScenario: the role attaches the first install's app, and
    // ctx.installApp reaches the installer `live` holds.
    const calls: string[] = []
    const spec: HarnessSpec = {
      ...specWith(async () => undefined),
      apps: ['teamstation-ios'],
      installs: {
        go: { coach: ['teamstation-baseline', 'teamstation'] }
      },
      scenarios: {
        go: async ctx => {
          const got = await ctx.installApp('coach', 'teamstation')
          expect(got).equals(installed)
        },
        bare: async ctx => {
          await ctx.installApp('coach', 'teamstation')
        }
      }
    }
    const apps = {
      'teamstation-ios': 'app.teamstation.develop',
      'teamstation-baseline-ios': 'app.teamstation.baseline'
    }
    const result = await runScenario(
      spec,
      'go',
      handoff({ apps }),
      { maestro: fakeClient(calls), installer },
      deps
    )
    expect(result.status, result.reason).equals('passed')
    expect(asked).deep.equals(['phone teamstation', 'coach teamstation'])
    // The coach's first install is the baseline; the player has no installs.
    expect(calls).to.include('attach PHONE-A@node-a app.teamstation.baseline')
    expect(calls).to.include('attach PHONE-B@node-b app.teamstation.develop')

    const bare = await runScenario(
      spec,
      'bare',
      handoff({ apps }),
      { maestro: fakeClient([]) },
      deps
    )
    expect(bare.status).equals('blocked')
    expect(bare.reason).equals(NO_INSTALLER)
  })

  it("keeps two scenarios at once in one process apart, as a sweep's Mac pass runs them: each reads its own handover, secrets, client, environment and shortfalls", async function () {
    const before = { ...process.env }
    // Each run's handover file, as the runner writes it into its run directory.
    const handover = (name: string, secret: string): string => {
      const file = join(scratch, `handover-${name}.json`)
      writeFileSync(
        file,
        JSON.stringify({
          target: name === 'a' ? 'https://mason.example.test' : '',
          tools: TOOLS,
          settings: { mailbox: `${name}@example.test` },
          secrets: { jev: secret }
        })
      )
      return file
    }
    const envOf = (
      name: string,
      file: string
    ): Record<string, string | null> => ({
      TS_E2E_HANDOVER: file,
      MASON_DAEMON: `e2e-run-${name}`,
      MASON_CLI_BIN: `/runner/${name}/mason`,
      ...(name === 'a'
        ? { MASON_URL: 'https://mason.example.test', MASON_API_KEY: 'key-a' }
        : { MASON_URL: null, MASON_API_KEY: null })
    })
    // Both scenarios are running before either reads anything.
    let arrived = 0
    let bothIn = (): void => undefined
    const together = new Promise<void>(resolve => (bothIn = resolve))
    const seen: Record<string, unknown> = {}
    const scenarioFor = (name: string, gap: Shortfall) => async () => {
      if (++arrived === 2) bothIn()
      await together
      noteShortfall(gap)
      const env = runEnv()
      seen[name] = {
        settings: loadSettings(),
        live: handedLive(),
        daemon: env.MASON_DAEMON,
        key: env.MASON_API_KEY ?? 'unset',
        bin: requireMasonBin()
      }
    }
    const lives = {
      a: { maestro: fakeClient([]), env: envOf('a', handover('a', 'jev-a')) },
      b: { maestro: fakeClient([]), env: envOf('b', handover('b', 'jev-b')) }
    }
    const [a, b] = await Promise.all(
      (['a', 'b'] as const).map(
        async name =>
          await runScenario(
            specWith(
              scenarioFor(name, name === 'a' ? SHORTFALL.gog : SHORTFALL.swift)
            ),
            'go',
            handoff(),
            lives[name],
            deps
          )
      )
    )
    expect([a.status, b.status]).deep.equals(['passed', 'passed'])
    expect(seen.a).deep.include({
      live: lives.a,
      daemon: 'e2e-run-a',
      key: 'key-a',
      bin: '/runner/a/mason'
    })
    expect(seen.b).deep.include({
      live: lives.b,
      daemon: 'e2e-run-b',
      key: 'unset',
      bin: '/runner/b/mason'
    })
    const settingsOf = (name: 'a' | 'b'): HandedSettings =>
      (seen[name] as { settings: HandedSettings }).settings
    expect(settingsOf('a').secrets).deep.equals({ jev: 'jev-a' })
    expect(settingsOf('b').secrets).deep.equals({ jev: 'jev-b' })
    expect(settingsOf('b').mailbox).equals('b@example.test')
    expect(a.shortfalls).deep.equals([SHORTFALL.gog])
    expect(b.shortfalls).deep.equals([SHORTFALL.swift])
    // Nothing of either run reached the process.
    expect(process.env).deep.equals(before)
    expect(handedLive()).equals(undefined)
  })

  it('hands its live clients to core/maestro for the scenario, and writes the shortfalls it met', async function () {
    const calls: string[] = []
    const live = { maestro: fakeClient(calls) }
    // An earlier scenario's note is not this one's.
    noteShortfall(SHORTFALL.swift)
    let during: unknown
    const given = handoff()
    const result = await runScenario(
      specWith(async ctx => {
        during = handedLive()
        noteShortfall(SHORTFALL.gog)
        noteShortfall(SHORTFALL.gog)
        noteShortfall(SHORTFALL.seatCommand)
        expect(ctx.device('coach')).equals('PHONE-A@node-a')
      }),
      'go',
      given,
      live,
      deps
    )
    expect(result.status).equals('passed')
    expect(during).equals(live)
    expect(handedLive()).equals(undefined)
    expect(result.shortfalls).deep.equals([
      SHORTFALL.gog,
      SHORTFALL.seatCommand
    ])
    const written = JSON.parse(
      readFileSync(join(given.runDir, 'result.json'), 'utf8')
    ) as RunResult
    expect(written.shortfalls).deep.equals([
      SHORTFALL.gog,
      SHORTFALL.seatCommand
    ])
  })

  it('attaches the devices by id in role order and detaches them when the scenario throws', async function () {
    const calls: string[] = []
    const result = await runScenario(
      specWith(async ctx => {
        expect(ctx.device('coach')).equals('PHONE-A@node-a')
        expect(ctx.device('player')).equals('PHONE-B@node-b')
        expect(ctx.attached('player').name).equals('PHONE-B@node-b')
        expect(ctx.app('teamstation-ios')).equals('app.example.ios')
        const again = await ctx.attach('coach', { appId: 'app.example.ios' })
        expect(again).equals(ctx.attached('coach'))
        throw new Error('the app broke')
      }),
      'go',
      handoff(),
      { maestro: fakeClient(calls) },
      deps
    )
    expect(result.status).equals('failed')
    expect(result.failureKind).equals('crash')
    expect(calls.filter(call => !call.startsWith('setStatusBar'))).deep.equals([
      'attach PHONE-A@node-a app.example.ios',
      'attach PHONE-B@node-b app.example.ios',
      'detach PHONE-B@node-b',
      'detach PHONE-A@node-a'
    ])
    // Only the simulator gets the demo status bar.
    expect(calls).contains('setStatusBar PHONE-B@node-b demo')
    expect(calls).not.contains('setStatusBar PHONE-A@node-a demo')
  })

  it("reattaches a role on a new session, so a streaming rig's device recovers from a dead driver", async function () {
    const calls: string[] = []
    let sessions = 0
    const live = {
      maestro: {
        ...fakeClient(calls),
        attach: async (options: Record<string, unknown>) => {
          const session = ++sessions
          const name = `${String(options.device)} #${session}`
          calls.push(`attach ${name} ${String(options.appId)}`)
          let closed = false
          return fakeDevice(name, calls, {
            detach: async () => {
              closed = true
              calls.push(`detach ${name}`)
            },
            state: async () => {
              if (closed) throw new Error(`${name} is closed`)
              // The coach's first driver dies (WebDriverAgent gone).
              if (session === 1)
                throw new Error('read: connection reset by peer')
              return { session }
            }
          })
        }
      }
    }
    const lines: string[] = []
    const seen: unknown[] = []
    const result = await runScenario(
      specWith(async ctx => {
        const kit = deviceKit(ctx, {
          write: () => {},
          log: line => {
            lines.push(line)
          },
          settleMs: 0
        })
        const coach = await kit.attachIos('coach')
        seen.push(await coach.state())
        // Every later call, the rig's and the harness's, is on the new session.
        seen.push(await coach.state())
        seen.push(await ctx.attached('coach').state())
        seen.push(await (await ctx.attach('coach', {})).state())
        expect(ctx.lastDevice()).equals(ctx.attached('coach'))
      }),
      'go',
      handoff(),
      live,
      deps
    )
    expect(result.status).equals('passed')
    expect(seen).deep.equals([
      { session: 3 },
      { session: 3 },
      { session: 3 },
      { session: 3 }
    ])
    expect(lines).deep.equals(['coach: driver lost in state; attached again'])
    expect(calls.filter(call => /^(attach|detach) /.test(call))).deep.equals([
      'attach PHONE-A@node-a #1 app.example.ios',
      'attach PHONE-B@node-b #2 app.example.ios',
      'detach PHONE-A@node-a #1',
      // The same device by id, with the app the rig asked for.
      `attach PHONE-A@node-a #3 ${DEVELOP_APP}`,
      'detach PHONE-A@node-a #3',
      'detach PHONE-B@node-b #2',
      'detach PHONE-A@node-a #1'
    ])
  })

  it('reattach marks a cloud phone again, and refuses a role the spec does not list', async function () {
    const cloud: boolean[] = []
    const given = handoff()
    given.devices.coach = { ...given.devices.coach, cloud: true }
    const result = await runScenario(
      specWith(async ctx => {
        cloud.push(onCloudPhone(await ctx.reattach('coach', {})))
        cloud.push(onCloudPhone(await ctx.reattach('player', {})))
        await ctx.reattach('umpire', {})
      }),
      'go',
      given,
      { maestro: fakeClient([]) },
      deps
    )
    expect(cloud).deep.equals([true, false])
    expect(result.status).equals('harness-error')
    expect(result.reason).equals(
      'role "umpire" has no device: the spec does not list it on ios-app'
    )
  })

  it('checks the handoff against the needs of the scenario it runs', async function () {
    const calls: string[] = []
    const ran: string[] = []
    const result = await runScenario(
      specWith(async () => undefined, {
        scenarios: {
          go: async () => {
            ran.push('go')
          }
        },
        scenarioNeeds: { go: ['network-shaping'] }
      }),
      'go',
      handoff(),
      { maestro: fakeClient(calls) },
      deps
    )
    expect(result.status).equals('passed')
    expect(ran).deep.equals(['go'])
    expect(calls.filter(call => call.startsWith('attach'))).deep.equals([
      'attach PHONE-A@node-a app.example.ios',
      'attach PHONE-B@node-b app.example.ios'
    ])
    const blocked = await runScenario(
      specWith(async () => undefined, {
        scenarioNeeds: { go: ['network-shaping'] }
      }),
      'go',
      handoff({ devices: {} }),
      { maestro: fakeClient([]) },
      deps
    )
    expect(blocked.status).equals('blocked')
    expect(blocked.reason).contains('no device for role "coach"')
  })

  it('tells a scenario which roles are on cloud phones, by the runner’s word or a Device Farm id, and marks their devices', async function () {
    const seen: Record<string, unknown> = {}
    const result = await runScenario(
      specWith(async ctx => {
        for (const role of ['coach', 'player']) {
          seen[role] = ctx.cloud(role)
          seen[`${role} device`] = onCloudPhone(ctx.attached(role))
        }
        expect(() => ctx.cloud('umpire')).throws('no device for role "umpire"')
      }),
      'go',
      handoff({
        devices: {
          coach: {
            id: 'PHONE-A@node-a',
            deviceClass: 'ios-phone',
            real: true,
            cloud: true
          },
          player: {
            id: 'df-0a1b2c3d@hub-a',
            deviceClass: 'ios-phone',
            real: true
          }
        }
      }),
      { maestro: fakeClient([]) },
      deps
    )
    expect(result.status).equals('passed')
    expect(seen).deep.equals({
      coach: true,
      'coach device': true,
      player: true,
      'player device': true
    })
  })

  it('keeps a bench phone and a simulator off the cloud', async function () {
    const seen: unknown[] = []
    await runScenario(
      specWith(async ctx => {
        seen.push(ctx.cloud('coach'), ctx.cloud('player'))
        seen.push(onCloudPhone(ctx.attached('coach')))
      }),
      'go',
      handoff(),
      { maestro: fakeClient([]) },
      deps
    )
    expect(seen).deep.equals([false, false, false])
  })

  it('makes no lease, install or device-create call, and loads no maestro-d library itself', async function () {
    const calls: string[] = []
    const result = await runScenario(
      specWith(async ctx => {
        await ctx.checkpoint('home', { expect: [{ text: 'Home' }] })
      }),
      'go',
      handoff(),
      { maestro: fakeClient(calls) },
      deps
    )
    expect(result.status).equals('passed')
    for (const call of calls) {
      expect(call).to.match(/^(attach|detach|setStatusBar|assertVisible) /)
    }
    const source = readFileSync(join(__dirname, 'harness.ts'), 'utf8')
    // Types only: nothing that connects.
    for (const line of source.split('\n')) {
      if (line.includes("from './maestro'"))
        expect(line).equals("import type { MaestroDevice } from './maestro'")
    }
    expect(source).not.match(
      /require\(['"]@edge\.app\/mason['"]\)|from '@edge\.app\/mason'/
    )
    expect(source).not.match(/connectDaemon|maestroClient\(|hubDaemon/)
    expect(source).not.match(/handedClient|devicesUrl/)
  })

  it('raises the limits before a scenario, and only notes a stack that cannot', async function () {
    const fetchFn = (async (url: string) =>
      new Response('no such route', {
        status: url.endsWith('/rate-limits') ? 404 : 200
      })) as unknown as typeof fetch
    const ran = await runScenario(
      specWith(async () => {}),
      'go',
      handoff({
        stack: {
          kind: 'isolated',
          origin: 'https://stack.example.test',
          services: [],
          control: { url: 'https://stack.example.test/__e2e', token: 't' }
        }
      }),
      { maestro: fakeClient([]) },
      { ...deps, fetchFn }
    )
    expect(ran.status).equals('passed-degraded')
    expect(ran.degradations.join('\n')).contains('sign-in limits not raised')
  })

  it('seeds a world through the stack control, and blocks with no seed route', async function () {
    const seen: Array<{ url: string; body: unknown; auth: string }> = []
    const fetchFn = (async (url: string, init: any) => {
      seen.push({
        url,
        body: JSON.parse(String(init.body)),
        auth: String(init.headers.authorization)
      })
      return new Response(
        JSON.stringify({
          world: 'coach-game',
          nonce: 'n',
          accounts: {},
          ids: { game: 'g' }
        }),
        { status: 200 }
      )
    }) as unknown as typeof fetch
    let manifest: any
    const calls: string[] = []
    const seeded = await runScenario(
      specWith(async ctx => {
        manifest = await ctx.fixture('coach-game')
      }),
      'go',
      handoff({
        stack: {
          kind: 'isolated',
          origin: 'https://stack.example.test',
          services: [],
          control: { url: 'https://stack.example.test/__e2e', token: 't' }
        }
      }),
      { maestro: fakeClient(calls) },
      { ...deps, fetchFn }
    )
    expect(seeded.status).equals('passed')
    expect(manifest.ids.game).equals('g')
    expect(seen).deep.equals([
      // Every limit raised before the scenario runs.
      {
        url: 'https://stack.example.test/__e2e/rate-limits',
        body: { scale: SCENARIO_RATE_LIMIT_SCALE },
        auth: 'Bearer t'
      },
      {
        url: 'https://stack.example.test/__e2e/seed',
        body: { world: 'coach-game', mailbox: 'e2e@example.test' },
        auth: 'Bearer t'
      }
    ])

    const blocked = await runScenario(
      specWith(async ctx => {
        await ctx.fixture('coach-game')
      }),
      'go',
      handoff(),
      { maestro: fakeClient([]) },
      deps
    )
    expect(blocked.status).equals('blocked')
    expect(blocked.reason).equals('this stack has no seed route')
  })

  it('gives a scenario only the secrets its spec declares', async function () {
    const result = await runScenario(
      specWith(
        async ctx => {
          expect(ctx.secret('jev')).equals('jev-value')
          expect(() => ctx.secret('anthropic')).to.throw(
            'not one the spec declares'
          )
        },
        { secrets: ['jev'] }
      ),
      'go',
      handoff({ secrets: { jev: 'jev-value' } }),
      { maestro: fakeClient([]) },
      deps
    )
    expect(result.status).equals('passed')
  })

  it('sets a proxy fault through the stack control and clears it after a throw', async function () {
    const faults: unknown[] = []
    const fetchFn = (async (url: string, init: any) => {
      if (url.endsWith('/fault'))
        faults.push(JSON.parse(String(init.body)).fault)
      if (url.includes('/errors')) {
        return new Response(JSON.stringify({ errors: [] }), { status: 200 })
      }
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch
    const given = handoff({
      fault: 'api-500',
      stack: {
        kind: 'isolated',
        origin: 'https://stack.example.test',
        services: [],
        control: { url: 'https://stack.example.test/__e2e/', token: 't' }
      }
    })
    const result = await runScenario(
      specWith(async ctx => {
        expect(faults).deep.equals(['api-500'])
        expect(ctx.fault).equals('api-500')
        await ctx.checkpoint('home', { expect: [{ text: 'Home' }] })
      }),
      'go',
      given,
      {
        maestro: fakeClient([], {
          assertVisible: async () => {
            const error = new Error('Element not found: Home')
            error.name = 'MaestroError'
            throw error
          }
        })
      },
      { ...deps, fetchFn }
    )
    expect(faults).deep.equals(['api-500', null])
    expect(result.status).equals('failed')
    expect(result.detect).deep.include({
      kind: 'detect',
      scenario: 'platform/harness/fake#go',
      fault: 'api-500',
      caught: true,
      caughtBy: 'expect',
      expectedLayer: true
    })
    const written = JSON.parse(
      readFileSync(join(given.runDir, 'result.json'), 'utf8')
    ) as RunResult
    expect(written.detect?.caughtBy).equals('expect')
  })

  it('ends a scenario that never settles at its ceiling, with a result, and clears its fault', async function () {
    const faults: unknown[] = []
    const fetchFn = (async (url: string, init: any) => {
      if (url.endsWith('/fault'))
        faults.push(JSON.parse(String(init.body)).fault)
      if (url.includes('/errors')) {
        return new Response(JSON.stringify({ errors: [] }), { status: 200 })
      }
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch
    const given = handoff({
      fault: 'socket-drop',
      stack: {
        kind: 'isolated',
        origin: 'https://stack.example.test',
        services: [],
        control: { url: 'https://stack.example.test/__e2e/', token: 't' }
      }
    })
    const result = await runScenario(
      // A socket the fault closed before it opened: nothing holds the wait.
      specWith(async () => {
        await new Promise(() => undefined)
      }),
      'go',
      given,
      { maestro: fakeClient([]) },
      { ...deps, fetchFn, scenarioCeilingMs: 50 }
    )
    expect(result.status).equals('harness-error')
    expect(result.reason).includes('the scenario go ran past its ceiling')
    expect(faults).deep.equals(['socket-drop', null])
    expect(existsSync(join(given.runDir, 'result.json'))).equals(true)
  })

  it("refuses a late scenario's builds, worlds, mail, installs and sign-ins, so the stack keeps serving its own build", async function () {
    const routes: string[] = []
    const fetchFn = (async (url: string, init: any) => {
      routes.push(
        `${String(init?.method ?? 'GET')} ${url.slice('https://stack.example.test/__e2e/'.length)}`
      )
      if (url.includes('/errors')) {
        return new Response(JSON.stringify({ errors: [] }), { status: 200 })
      }
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch
    const late: unknown[] = []
    let resumed: Promise<void> | undefined
    const result = await runScenario(
      specWith(
        async ctx => {
          resumed = (async () => {
            await new Promise(resolve => setTimeout(resolve, 120))
            for (const asks of [
              async () => await ctx.stack.builds.serve({ api: 'other' }),
              async () => await ctx.stack.builds.build('other'),
              async () => await ctx.fixture('streaming'),
              async () => await ctx.mail('a@example.test', 'TeamStation'),
              async () => await ctx.installApp('coach', 'teamstation-ios'),
              async () => await ctx.signIn('coach')
            ])
              late.push(await asks().catch((error: unknown) => error))
          })()
          await resumed
        },
        { exclusive: true }
      ),
      'go',
      handoff({
        stack: {
          kind: 'isolated',
          origin: 'https://stack.example.test',
          services: ['stack-builds'],
          control: { url: 'https://stack.example.test/__e2e/', token: 't' }
        }
      }),
      { maestro: fakeClient([]) },
      { ...deps, fetchFn, scenarioCeilingMs: 40 }
    )
    expect(result.status).equals('harness-error')
    const routesAtEnd = routes.length
    await resumed
    expect(late).has.length(6)
    for (const error of late) {
      expect(error).instanceOf(HarnessError)
      expect((error as Error).message).match(
        /^the scenario go asked to .* after it ended$/
      )
    }
    expect((late[4] as Error).message).equals(
      'the scenario go asked to install an app after it ended'
    )
    expect((late[5] as Error).message).equals(
      'the scenario go asked to sign "coach" in after it ended'
    )
    // Nothing reached the stack after the run ended, and nothing was served.
    expect(routes.length).equals(routesAtEnd)
    expect(routes.some(route => route.endsWith(' serve'))).equals(false)
  })

  it('refuses what a scenario resumed past its ceiling asks, and closes a browser it was opening', async function () {
    const calls: string[] = []
    const routes: string[] = []
    const fetchFn = (async (url: string) => {
      routes.push(url.slice('https://stack.example.test/__e2e/'.length))
      if (url.includes('/errors')) {
        return new Response(JSON.stringify({ errors: [] }), { status: 200 })
      }
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch
    const wait = async (ms: number): Promise<void> => {
      await new Promise(resolve => setTimeout(resolve, ms))
    }
    const late: unknown[] = []
    let resumed: Promise<void> | undefined
    // The browser's page connects only after the ceiling has passed.
    const connectPage = (async () => {
      await wait(150)
      return {
        browser: {
          version: async () => 'HeadlessChrome/131.0.6778.0',
          disconnect: async () => {
            calls.push('disconnect')
          }
        },
        page: {
          createCDPSession: async () => ({ send: async () => undefined })
        }
      }
    }) as any
    const result = await runScenario(
      specWith(
        async ctx => {
          // A slow call that comes back after the ceiling, and the scenario
          // carries on from there.
          const opening = ctx.browser({ width: 10, height: 10 })
          resumed = (async () => {
            late.push(await opening.catch((error: unknown) => error))
            await wait(100)
            for (const asks of [
              async () => await ctx.browser({ width: 10, height: 10 }),
              async () =>
                await ctx.stack.control.call('PUT', 'rules', { class: 'x' }),
              async () => await ctx.stack.control.jev.read(),
              async () => {
                await ctx.checkpoint('late', {})
              }
            ])
              late.push(await asks().catch((error: unknown) => error))
          })()
          await opening
        },
        { surfaces: { 'web-chromium': { devices: [] } }, apps: [] }
      ),
      'go',
      handoff({
        surface: 'web-chromium',
        devices: {},
        browser: { daemon: 'local', placement: 'droplet' },
        stack: {
          kind: 'isolated',
          origin: 'https://stack.example.test',
          services: [],
          control: { url: 'https://stack.example.test/__e2e/', token: 't' }
        }
      }),
      { maestro: fakeClient(['hub']), browser: fakeClient(calls) },
      { ...deps, fetchFn, connectPage, scenarioCeilingMs: 50 }
    )
    expect(result.status).equals('harness-error')
    const routesAtEnd = routes.length
    await resumed
    expect(late).has.length(5)
    for (const error of late) expect(error).instanceOf(HarnessError)
    expect((late[0] as Error).message).equals(
      'the scenario go asked to open a browser after it ended'
    )
    expect((late[2] as Error).message).equals(
      'the scenario go asked to use the stack after it ended'
    )
    expect((late[4] as Error).message).equals(
      'the scenario go asked to take the checkpoint "late" after it ended'
    )
    // The browser it was opening was closed, and no other was opened.
    expect(calls.filter(call => call.startsWith('attach'))).has.length(1)
    expect(calls.slice(-2)[0]).equals('disconnect')
    expect(calls.at(-1)).match(/^detach web-/)
    // Nothing reached the stack after the run ended.
    expect(routes.length).equals(routesAtEnd)
  })

  it("deletes the request rules a run left behind, by id, after a throw, and no other run's", async function () {
    const calls: string[] = []
    let next = 0
    const fetchFn = (async (url: string, init: any) => {
      const route = url.slice('https://stack.example.test/__e2e/'.length)
      const method = String(init?.method ?? 'GET')
      if (route.startsWith('rules')) calls.push(`${method} ${route}`)
      if (method === 'PUT' && route === 'rules')
        return new Response(JSON.stringify({ rule: { id: `r${++next}` } }), {
          status: 200
        })
      if (method === 'DELETE' && route === 'rules/r3')
        return new Response('{"error":"no rule r3"}', { status: 404 })
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch
    const result = await runScenario(
      specWith(async ctx => {
        const control = ctx.stack.control!
        for (let i = 0; i < 3; i++)
          await control.call('PUT', 'rules', { class: 'send', action: 'fail' })
        await control.call('DELETE', 'rules/r1')
        throw new Error('the body died before its own clear')
      }),
      'go',
      handoff({
        stack: {
          kind: 'isolated',
          origin: 'https://stack.example.test',
          services: [],
          control: { url: 'https://stack.example.test/__e2e/', token: 't' }
        }
      }),
      { maestro: fakeClient([]) },
      { ...deps, fetchFn }
    )
    expect(result.status).equals('failed')
    expect(calls).deep.equals([
      'PUT rules',
      'PUT rules',
      'PUT rules',
      'DELETE rules/r1',
      'DELETE rules/r2',
      'DELETE rules/r3'
    ])
  })

  it('lets an exclusive spec set a fault, and refuses one that is not before any control call', async function () {
    const faults: unknown[] = []
    const fetchFn = (async (url: string, init: any) => {
      if (url.endsWith('/fault'))
        faults.push(JSON.parse(String(init.body)).fault)
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch
    const withControl = (): Handoff =>
      handoff({
        stack: {
          kind: 'isolated',
          origin: 'https://stack.example.test',
          services: [],
          control: { url: 'https://stack.example.test/__e2e/', token: 't' }
        }
      })
    const setsFaults = async (ctx: any): Promise<void> => {
      await ctx.stack.setFault('api-hang')
      await ctx.stack.setFault(null)
    }

    const exclusive = await runScenario(
      specWith(setsFaults, { exclusive: true }),
      'go',
      withControl(),
      { maestro: fakeClient([]) },
      { ...deps, fetchFn }
    )
    expect(exclusive.status).equals('passed')
    expect(faults).deep.equals(['api-hang', null])

    faults.length = 0
    for (const via of [
      async (ctx: any) => await ctx.stack.setFault('api-500'),
      async (ctx: any) => await ctx.stack.control.setFault('api-500')
    ]) {
      const shared = await runScenario(
        specWith(via),
        'go',
        withControl(),
        { maestro: fakeClient([]) },
        { ...deps, fetchFn }
      )
      expect(shared.status).equals('harness-error')
      expect(shared.reason).contains('setFault needs `exclusive: true`')
      expect(faults).deep.equals([])
    }
  })

  it('fails an exclusive spec for any 5xx on its stack, and a shared one only for its world’s', async function () {
    // Another scenario's deliberate 500, on an event and user that are not this world's.
    const other = {
      at: Date.now(),
      method: 'PUT',
      path: '/api/v1/events/evt_other/rsvps/usr_other',
      status: 500
    }
    const fetchFn = (async (url: string) =>
      new Response(
        JSON.stringify(url.includes('/errors?') ? { errors: [other] } : {}),
        { status: 200 }
      )) as unknown as typeof fetch
    const run = async (exclusive: boolean): Promise<RunResult> =>
      await runScenario(
        specWith(
          async ctx => {
            await ctx.checkpoint('home', { expect: [{ text: 'Home' }] })
          },
          { exclusive }
        ),
        'go',
        handoff({
          stack: {
            kind: 'isolated',
            origin: 'https://stack.example.test',
            services: [],
            control: { url: 'https://stack.example.test/__e2e/', token: 't' }
          }
        }),
        { maestro: fakeClient([]) },
        { ...deps, fetchFn }
      )

    const alone = await run(true)
    expect(alone.status).equals('failed')
    expect(alone.reason).contains('500 PUT /api/v1/events/evt_other/rsvps')

    const shared = await run(false)
    expect(shared.status, shared.reason).equals('passed')
    expect(shared.unattributedServerErrors).deep.equals([other])
  })

  it('blocks a proxy fault on a stack with no control routes', async function () {
    const result = await runScenario(
      specWith(async () => undefined),
      'go',
      handoff({ fault: 'api-500' }),
      { maestro: fakeClient([]) },
      deps
    )
    expect(result.status).equals('blocked')
    expect(result.reason).contains('no control routes')
    expect(result.detect?.caught).equals(false)
  })

  it('sets a stream fault through the stack control, clears it after, and blocks it without control', async function () {
    const faults: unknown[] = []
    const fetchFn = (async (url: string, init: any) => {
      if (url.endsWith('/fault'))
        faults.push(JSON.parse(String(init.body)).fault)
      if (url.includes('/errors')) {
        return new Response(JSON.stringify({ errors: [] }), { status: 200 })
      }
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch
    const withControl = (): Handoff =>
      handoff({
        fault: 'frozen-video',
        stack: {
          kind: 'isolated',
          origin: 'https://stack.example.test',
          services: [],
          control: { url: 'https://stack.example.test/__e2e/', token: 't' }
        }
      })
    const set = await runScenario(
      specWith(async () => {
        expect(faults).deep.equals(['frozen-video'])
        throw new VideoCheckError('page A: frozen')
      }),
      'go',
      withControl(),
      { maestro: fakeClient([]) },
      { ...deps, fetchFn }
    )
    expect(faults).deep.equals(['frozen-video', null])
    expect(set.status).equals('failed')
    expect(set.failureKind).equals('assertion')
    expect(set.failureLayer).equals('video')
    expect(set.detect).deep.include({
      fault: 'frozen-video',
      caught: true,
      caughtBy: 'video',
      expectedLayer: true
    })

    const blocked = await runScenario(
      specWith(async () => undefined),
      'go',
      handoff({ fault: 'no-audio' }),
      { maestro: fakeClient([]) },
      deps
    )
    expect(blocked.status).equals('blocked')
    expect(blocked.reason).equals(
      'no-audio needs a stack with a fault server, and this one has no control routes'
    )
  })

  it('records a VideoCheckError at video, and an ordinary assertion at no layer', async function () {
    const failWith = async (error: Error): Promise<RunResult> =>
      await runScenario(
        specWith(async () => {
          throw error
        }),
        'go',
        handoff(),
        { maestro: fakeClient([]) },
        deps
      )
    const video = await failWith(
      new VideoCheckError('page A: no audio decoded')
    )
    expect([video.failureKind, video.failureLayer]).deep.equals([
      'assertion',
      'video'
    ])
    const plain = new Error('expected 1 to equal 2')
    plain.name = 'AssertionError'
    const assertion = await failWith(plain)
    expect(assertion.failureKind).equals('assertion')
    expect(assertion.failureLayer).equals(undefined)
    const crash = await failWith(new Error('picture: no picture in 10ms'))
    expect([crash.failureKind, crash.failureLayer]).deep.equals([
      'crash',
      undefined
    ])
  })

  it('applies app-crash as maestro-d stopApp on the attached device', async function () {
    const calls: string[] = []
    await runScenario(
      specWith(async ctx => {
        await ctx.checkpoint(
          'home',
          { expect: [{ text: 'Home' }] },
          ctx.attached('coach')
        )
      }),
      'go',
      handoff({ fault: 'app-crash' }),
      { maestro: fakeClient(calls) },
      deps
    )
    expect(calls).contains('stopApp PHONE-A@node-a app.example.ios')
  })

  it('reads a dump world account, and throws for a role the world lacks', async function () {
    const root = join(scratch, 'root')
    mkdirSync(join(root, 'e2e', 'fixtures', 'dumps'), { recursive: true })
    writeFileSync(
      join(root, 'e2e', 'fixtures', 'dumps', 'tiny-dump.accounts.json'),
      JSON.stringify({
        world: 'tiny-dump',
        source: 'coach-game',
        migration: 'm',
        accounts: {
          coach: {
            role: 'coach',
            email: 'dumps+coach@example.test',
            password: 'pw',
            userId: 'u1',
            displayName: 'Aaron Boone',
            teams: [{ id: 't1', name: 'Hosts' }],
            games: [],
            people: []
          }
        }
      })
    )
    const result = await runScenario(
      specWith(
        async ctx => {
          expect(ctx.account('coach').teams[0].name).equals('Hosts')
          expect(() => ctx.account('umpire')).to.throw(
            'no account for role "umpire"'
          )
        },
        { fixtures: ['tiny-dump'] }
      ),
      'go',
      handoff(),
      { maestro: fakeClient([]) },
      { ...deps, root }
    )
    expect(result.status).equals('passed')
  })

  it('a golden mismatch under runScenario makes no model call', async function () {
    const root = join(scratch, 'goldens-root')
    mkdirSync(join(root, 'e2e'), { recursive: true })
    writeFileSync(
      join(root, 'e2e', 'goldens.json'),
      JSON.stringify({ directory: 'teamstation', parents: {} })
    )
    const goldensDir = join(scratch, 'fetched-goldens')
    const key = 'platform/harness/fake#go/home/ios-app@ios-simulator-393x852-18'
    mkdirSync(join(goldensDir, 'platform/harness/fake#go/home'), {
      recursive: true
    })
    writeFileSync(join(goldensDir, `${key}.png`), 'golden')
    const calls: string[] = []
    const mismatch = async (): Promise<never> => {
      calls.push('assertScreenshot')
      const error: any = new Error('screens differ')
      error.code = 'COMMAND_FAILED'
      error.result = { data: { matchPercentage: 90 } }
      throw error
    }
    const result = await runScenario(
      specWith(async ctx => {
        await ctx.checkpoint('home', { golden: {} })
      }),
      'go',
      handoff({ goldensDir }),
      {
        maestro: fakeClient(calls, {
          assertScreenshot: mismatch,
          assertWithAI: async () => {
            calls.push('assertWithAI')
            return {}
          }
        })
      },
      { ...deps, root }
    )
    expect(result.status).equals('failed')
    expect(calls).contains('assertScreenshot')
    expect(calls).not.contains('assertWithAI')
    const records = result.checkpoints as any[]
    expect(records[0].annotation).equals(undefined)
    expect(records[0].ask).equals(undefined)
    expect(result.goldens).deep.equals({ differs: [key], missing: [] })
  })

  it('is a harness error for a malformed goldens.json when goldens are handed over', async function () {
    const root = join(scratch, 'bad-goldens-root')
    mkdirSync(join(root, 'e2e'), { recursive: true })
    writeFileSync(join(root, 'e2e', 'goldens.json'), '{ "directory": 3 }')
    const result = await runScenario(
      specWith(async () => undefined),
      'go',
      handoff({ goldensDir: scratch }),
      { maestro: fakeClient([]) },
      { ...deps, root }
    )
    expect(result.status).equals('harness-error')
    expect(result.reason).contains('directory')
  })

  it('waits for mail through the stack control, and blocks with no control', async function () {
    let asks = 0
    const askedFor: Array<string | null> = []
    let given = ''
    const fetchFn = (async (url: string) => {
      if (url.includes('/mail?')) {
        asks++
        askedFor.push(new URL(url).searchParams.get('to'))
        return new Response(
          JSON.stringify({
            messages:
              asks < 2
                ? []
                : [
                    {
                      from: 'noreply@teamstation.test',
                      subject: 'Hi',
                      body: 'Welcome'
                    }
                  ]
          })
        )
      }
      return new Response(JSON.stringify({ errors: [] }))
    }) as unknown as typeof fetch
    const control = {
      kind: 'isolated' as const,
      origin: 'https://stack.example.test',
      services: [],
      control: { url: 'https://stack.example.test/__e2e/', token: 't' }
    }
    const got = await runScenario(
      specWith(async ctx => {
        const address = ctx.address('invite')
        // Fresh each call, the label kept: a label asked for again, here or
        // by another run on the stack, never reads another's mail.
        expect(address).matches(/^e2e\+invite-[0-9a-f]{6}-1@example\.test$/)
        const again = ctx.address('invite')
        expect(again).not.equals(address)
        expect(again).equals(address.replace(/-1@/, '-2@'))
        given = address
        const mail = await ctx.mail(address, 'noreply@')
        expect(mail.subject).equals('Hi')
        expect(mail.body()).equals('Welcome')
      }),
      'go',
      handoff({ stack: control }),
      { maestro: fakeClient([]) },
      { ...deps, fetchFn, mailWaitMs: 5, mailPollMs: 1 }
    )
    expect(got.status).equals('passed')
    expect(asks).equals(2)
    expect(askedFor).deep.equals([given, given])
    const late = await runScenario(
      specWith(async ctx => {
        await ctx.mail('x@example.test', 'noreply@')
      }),
      'go',
      handoff({ stack: control }),
      { maestro: fakeClient([]) },
      {
        ...deps,
        fetchFn: (async (url: string) =>
          new Response(
            JSON.stringify(
              url.includes('/mail?') ? { messages: [] } : { errors: [] }
            )
          )) as unknown as typeof fetch,
        mailWaitMs: 5,
        mailPollMs: 1
      }
    )
    expect(late.status).equals('failed')
    expect(late.reason).contains('No mail from noreply@ reached x@example.test')
    const blocked = await runScenario(
      specWith(async ctx => {
        await ctx.mail('x@example.test', 'noreply@')
      }),
      'go',
      handoff(),
      { maestro: fakeClient([]) },
      deps
    )
    expect(blocked.reason).equals('this stack has no mail capture to read')
  })

  it('answers the newest mail from the sender, and waits past `since` for a second one', async function () {
    const asked: number[] = []
    let sent = 1
    // Later than the attempt's start, as the capture stamps what it takes.
    const t = Date.now() + 60_000
    const fetchFn = (async (url: string) => {
      if (url.includes('/mail?')) {
        const since = Number(new URL(url).searchParams.get('since'))
        asked.push(since)
        // The capture's answer: every message at or after `since`, oldest first.
        const all = [
          {
            at: t,
            from: 'TeamStation <noreply@teamstation.test>',
            subject: '111111 is your code',
            body: 'one'
          },
          {
            at: t + 50,
            from: 'someone@else.test',
            subject: 'other',
            body: 'x'
          },
          {
            at: t + 100,
            from: 'TeamStation <noreply@teamstation.test>',
            subject: '222222 is your code',
            body: 'two'
          }
        ].slice(0, sent === 1 ? 2 : 3)
        sent++
        return new Response(
          JSON.stringify({ messages: all.filter(row => row.at >= since) })
        )
      }
      return new Response(JSON.stringify({ errors: [] }))
    }) as unknown as typeof fetch
    const stack = {
      kind: 'isolated' as const,
      origin: 'https://stack.example.test',
      services: [],
      control: { url: 'https://stack.example.test/__e2e/', token: 't' }
    }
    const got = await runScenario(
      specWith(async ctx => {
        const first = await ctx.mail('e2e+a@example.test', 'noreply@')
        expect(first.subject).equals('111111 is your code')
        expect(first.at).equals(t)
        // Past the first: the second code, once it is there.
        const second = await ctx.mail('e2e+a@example.test', 'noreply@', {
          since: first.at + 1
        })
        expect(second.subject).equals('222222 is your code')
        expect(second.body()).equals('two')
        // From the attempt's start, both are there: the newest is answered.
        const newest = await ctx.mail('e2e+a@example.test', 'noreply@')
        expect(newest.at).equals(t + 100)
      }),
      'go',
      handoff({ stack }),
      { maestro: fakeClient([]) },
      { ...deps, fetchFn, mailWaitMs: 5, mailPollMs: 1 }
    )
    expect(got.status, got.reason).equals('passed')
    expect(asked[1]).equals(t + 1)
    expect(asked.at(-1)).equals(asked[0])
  })

  it('names a role it has no device for, and keeps evidence of a failed checkpoint', async function () {
    const given = handoff()
    const result = await runScenario(
      specWith(async ctx => {
        expect(() => ctx.attached('umpire')).to.throw(
          'no device is attached for role "umpire"'
        )
        expect(() => ctx.device('umpire')).to.throw(
          'no device for role "umpire"'
        )
        expect(() => ctx.app('teamstation-android')).to.throw('no app id')
        expect(ctx.lastDevice()).equals(ctx.attached('player'))
        expect(ctx.artifact('x.png')).equals(join(given.runDir, 'x.png'))
        ctx.degrade('a slower phone')
        await ctx.attach('umpire', {})
      }),
      'go',
      given,
      { maestro: fakeClient([]) },
      deps
    )
    expect(result.status).equals('harness-error')
    expect(result.reason).contains('role "umpire" has no device')
    expect(result.degradations).deep.equals(['a slower phone'])

    const failed = handoff()
    const red = await runScenario(
      specWith(
        async ctx => {
          await ctx.checkpoint('home', { expect: [{ text: 'Home' }] })
        },
        { quarantine: { reason: 'flaky', since: '2026-11-26' } }
      ),
      'go',
      failed,
      {
        maestro: fakeClient([], {
          assertVisible: async () => {
            throw new Error('Element not found')
          },
          screenshot: async () => new Uint8Array([7])
        })
      },
      deps
    )
    expect(red.status).equals('quarantined')
    expect(red.failureKind).equals('assertion')
    expect(readFileSync(join(failed.runDir, 'failure-0.png'))[0]).equals(7)
  })

  it('degrades a simulator whose status bar cannot be pinned, and passes', async function () {
    const result = await runScenario(
      specWith(async ctx => {
        await ctx.checkpoint('home', {})
      }),
      'go',
      handoff(),
      {
        maestro: fakeClient([], {
          setStatusBar: async () => {
            throw new Error('UNSUPPORTED')
          },
          platformInfo: undefined
        })
      },
      deps
    )
    expect(result.status).equals('passed-degraded')
    expect(result.degradations[0]).contains('no demo status bar')
    expect(result.deviceClass).equals('ios-phone')
  })

  it('opens the local browser through the runner, applies a style fault there, and closes it', async function () {
    const calls: string[] = []
    const page = {
      createCDPSession: async () => ({
        send: async (method: string, params: unknown) => {
          calls.push(`${method} ${JSON.stringify(params)}`)
        }
      })
    }
    const connectPage = (async () => ({
      browser: {
        version: async () => 'HeadlessChrome/131.0.6778.0',
        disconnect: async () => {
          calls.push('disconnect')
        }
      },
      page
    })) as any
    const browserClient = fakeClient(calls, {
      evalBrowserScript: async () => {
        calls.push('style fault')
      },
      getConsoleLogs: async () => ({ data: [] })
    })
    const result = await runScenario(
      specWith(
        async ctx => {
          const session = await ctx.browser({ width: 1280, height: 900 })
          expect(session.deviceClass).equals('chromium-1280x900-131')
          await session.resize({ width: 800, height: 600 })
          await ctx.checkpoint('home', {})
          ctx.watch(session.m, { deviceClass: 'other' })
        },
        { surfaces: { 'web-chromium': { devices: [] } }, apps: [] }
      ),
      'go',
      handoff({
        surface: 'web-chromium',
        devices: {},
        browser: { daemon: 'local', placement: 'droplet' },
        fault: 'layout-shift'
      }),
      { maestro: fakeClient(['hub']), browser: browserClient },
      { ...deps, connectPage }
    )
    expect(result.status).equals('passed')
    expect(calls[0]).match(/^attach web-[0-9a-f]{8} about:blank#web-/)
    expect(calls).contains(
      'Emulation.setDeviceMetricsOverride {"width":800,"height":600,"deviceScaleFactor":1,"mobile":false}'
    )
    expect(
      calls.some(call => call.includes('setTouchEmulationEnabled'))
    ).equals(false)
    expect(calls).contains('style fault')
    expect(calls.slice(-2)).deep.equals(['disconnect', calls.at(-1)])
    expect(calls.at(-1)).match(/^detach web-/)

    const broken = await runScenario(
      specWith(
        async ctx => {
          await ctx.browser({ width: 10, height: 10 })
        },
        { surfaces: { 'web-chromium': { devices: [] } }, apps: [] }
      ),
      'go',
      handoff({
        surface: 'web-chromium',
        devices: {},
        browser: { daemon: 'local', placement: 'droplet' }
      }),
      { maestro: fakeClient(calls) },
      {
        ...deps,
        connectPage: async () => {
          throw new Error('no DevToolsActivePort')
        }
      }
    )
    expect(broken.status).equals('failed')
    expect(broken.failureKind).equals('crash')
    expect(broken.reason).equals('no DevToolsActivePort')
  })

  it('gives a Mac-placed browser a class of its own', async function () {
    const connectPage = (async () => ({
      browser: {
        version: async () => 'HeadlessChrome/158.0.8127.0',
        disconnect: async () => undefined
      },
      page: { createCDPSession: async () => ({ send: async () => undefined }) }
    })) as any
    const classes: Record<string, string> = {}
    for (const placement of ['mac', 'droplet'] as const) {
      const result = await runScenario(
        specWith(
          async ctx => {
            const session = await ctx.browser({ width: 1280, height: 900 })
            classes[placement] = session.deviceClass
          },
          { surfaces: { 'web-chromium': { devices: [] } }, apps: [] }
        ),
        'go',
        handoff({
          surface: 'web-chromium',
          devices: {},
          browser: { daemon: 'local', placement }
        }),
        { maestro: fakeClient(['hub']), browser: fakeClient([]) },
        { ...deps, connectPage }
      )
      expect(result.status).equals('passed')
    }
    expect(classes).deep.equals({
      mac: 'chromium-1280x900-158-mac',
      droplet: 'chromium-1280x900-158'
    })
  })

  it("U14 gives the local daemon's browser session web, read through its m", async function () {
    const calls: string[] = []
    const connectPage = (async () => ({
      browser: {
        version: async () => 'HeadlessChrome/158.0.8127.0',
        disconnect: async () => undefined
      },
      page: { createCDPSession: async () => ({ send: async () => undefined }) }
    })) as any
    const browserClient = fakeClient(calls, {
      evalBrowserScript: async ({ script }: { script: string }) => {
        calls.push(`evalBrowserScript ${script.includes('location.href')}`)
        return { data: JSON.stringify({ value: 'about:blank#web' }) }
      }
    })
    let href: string | undefined
    const result = await runScenario(
      specWith(
        async ctx => {
          const session = await ctx.browser({ width: 1280, height: 900 })
          href = await session.web.url()
        },
        { surfaces: { 'web-chromium': { devices: [] } }, apps: [] }
      ),
      'go',
      handoff({
        surface: 'web-chromium',
        devices: {},
        browser: { daemon: 'local', placement: 'droplet' }
      }),
      { maestro: fakeClient(['hub']), browser: browserClient },
      { ...deps, connectPage }
    )
    expect(result.status).equals('passed', result.reason)
    expect(href).equals('about:blank#web')
    expect(calls).contains('evalBrowserScript true')
  })

  describe('a browser leased from the Mason mesh', function () {
    const SIZE = { width: 1280, height: 800 }
    const meshHandoff = (): Handoff =>
      handoff({
        surface: 'web-chromium',
        devices: {},
        apps: {},
        browser: {
          placement: 'mesh',
          device: 'browser-generic-1@node-m',
          features: [],
          version: 'Chrome/158.0.8127.0'
        }
      })
    const webSpec = (scenario: (ctx: any) => Promise<void>): E2eSpec =>
      specWith(scenario, {
        surfaces: { 'web-chromium': { devices: [] } },
        apps: []
      })
    /** The runner's pool of mesh browsers, recording each lease and release. */
    const meshPool = (
      calls: string[],
      ids: string[],
      features: string[] = []
    ): MasonBrowsers => ({
      features,
      lease: async () => {
        const id = ids.shift()
        if (id == null) {
          // As the runner's pool says it: its own Blocked class, by name.
          const blocked = new Error(
            'runner:needs-mason-browser:generic: none left'
          )
          blocked.name = 'Blocked'
          throw blocked
        }
        calls.push(`lease ${id}`)
        return {
          id,
          version: 'Chrome/158.0.8127.0',
          ...(features.length > 0 ? { features } : {}),
          release: async () => {
            calls.push(`release ${id}`)
          }
        }
      }
    })
    /** The Mason target's client: attaches by the leased id, recording the options. */
    const meshClient = (
      calls: string[],
      attached: Array<Record<string, unknown>>,
      overrides: Record<string, unknown> = {}
    ): MaestroClient => ({
      attach: async options => {
        attached.push(options)
        calls.push(`attach ${String(options.device)}`)
        return fakeDevice(String(options.device), calls, overrides)
      }
    })

    it("U13 reads the mesh session's page through web on the leased device, while page still says Blocked", async function () {
      const calls: string[] = []
      const scripts: string[] = []
      let href: string | undefined
      const result = await runScenario(
        webSpec(async ctx => {
          const session = await ctx.browser(SIZE)
          href = await session.web.url()
          expect(() => session.page).throws(
            /^runner:needs-mason-browser: platform\/harness\/fake reads the puppeteer page, and a Mason browser has none/
          )
        }),
        'go',
        meshHandoff(),
        {
          maestro: meshClient(calls, [], {
            evalBrowserScript: async ({ script }: { script: string }) => {
              scripts.push(script)
              calls.push('evalBrowserScript browser-generic-1@node-m')
              // The attach's own read of the drawn size, then web's.
              return script.includes('innerWidth')
                ? { data: '[1280,800]' }
                : {
                    data: JSON.stringify({
                      value: 'https://stack.example.test/players/1'
                    })
                  }
            }
          }),
          browser: meshPool(calls, ['browser-generic-1@node-m'])
        },
        deps
      )
      expect(result.status).equals('passed', result.reason)
      expect(href).equals('https://stack.example.test/players/1')
      expect(
        scripts.filter(script => script.includes('location.href'))
      ).to.have.length(1)
      expect(calls.slice(0, 2)).deep.equals([
        'lease browser-generic-1@node-m',
        'attach browser-generic-1@node-m'
      ])
      expect(calls).contains('evalBrowserScript browser-generic-1@node-m')
      expect(calls.slice(-2)).deep.equals([
        'detach browser-generic-1@node-m',
        'release browser-generic-1@node-m'
      ])
    })

    it('attaches each lease by its id with only the window size, drives it by Mason steps, and releases each lease once', async function () {
      const calls: string[] = []
      const attached: Array<Record<string, unknown>> = []
      const classes: string[] = []
      const result = await runScenario(
        webSpec(async ctx => {
          const web = await ctx.browser(SIZE, { h264: true })
          classes.push(web.deviceClass)
          await web.m.assertVisible({ text: 'Sign in' })
          const second = await ctx.browser({ width: 390, height: 844 })
          classes.push(second.deviceClass)
          await second.close()
          await second.close()
        }),
        'go',
        meshHandoff(),
        {
          maestro: meshClient(calls, attached),
          browser: meshPool(calls, [
            'browser-generic-1@node-m',
            'browser-generic-2@node-m'
          ])
        },
        deps
      )
      expect(result.status).equals('passed', result.reason)
      expect(classes).deep.equals([
        'chromium-1280x800-158-mesh',
        'chromium-390x844-158-mesh'
      ])
      expect(attached).deep.equals([
        {
          device: 'browser-generic-1@node-m',
          platform: 'web',
          url: 'https://stack.example.test/favicon.png',
          appId: 'https://stack.example.test',
          extra: { windowSize: '1280x800' }
        },
        {
          device: 'browser-generic-2@node-m',
          platform: 'web',
          url: 'https://stack.example.test/favicon.png',
          appId: 'https://stack.example.test',
          extra: { windowSize: '390x844' }
        }
      ])
      expect(calls).deep.equals([
        'lease browser-generic-1@node-m',
        'attach browser-generic-1@node-m',
        'assertVisible browser-generic-1@node-m {"text":"Sign in"}',
        'lease browser-generic-2@node-m',
        'attach browser-generic-2@node-m',
        'detach browser-generic-2@node-m',
        'release browser-generic-2@node-m',
        // The run's end closes what the scenario left open.
        'detach browser-generic-1@node-m',
        'release browser-generic-1@node-m'
      ])
    })

    it("marks a GPU browser's class apart, and blocks a page drawn at another size than asked that does not take the size", async function () {
      const calls: string[] = []
      const gpuPool: MasonBrowsers = {
        features: [],
        lease: async () => ({
          id: 'browser-gpu-1@node-m',
          version: 'Chrome/158.0.8127.0',
          features: ['gpu'],
          release: async () => {
            calls.push('release browser-gpu-1@node-m')
          }
        })
      }
      const classes: string[] = []
      const drawn = await runScenario(
        webSpec(async ctx => {
          classes.push((await ctx.browser(SIZE)).deviceClass)
        }),
        'go',
        meshHandoff(),
        {
          maestro: meshClient(calls, [], {
            evalBrowserScript: async () => ({ data: '[1280,800]' })
          }),
          browser: gpuPool
        },
        deps
      )
      expect(drawn.status).equals('passed', drawn.reason)
      expect(classes).deep.equals(['chromium-1280x800-158-mesh-gpu'])
      calls.length = 0
      const smaller = await runScenario(
        webSpec(async ctx => {
          await ctx.browser({ width: 402, height: 874 })
        }),
        'go',
        meshHandoff(),
        {
          maestro: meshClient(calls, [], {
            evalBrowserScript: async () => ({ data: '[500,874]' }),
            setViewport: async () => undefined
          }),
          browser: meshPool(calls, ['browser-generic-1@node-m'])
        },
        deps
      )
      expect(smaller.status).equals('blocked', smaller.reason)
      expect(smaller.reason).equals(
        'mason-gap:browser-resize: asked 402x874, the page is 500x874'
      )
      expect(calls).includes('release browser-generic-1@node-m')
    })

    it('tries an attach the stack never answered once more, and keeps a passing result when the hub refuses a release', async function () {
      const calls: string[] = []
      let attaches = 0
      const flaky: MaestroClient = {
        attach: async options => {
          attaches += 1
          if (attaches === 1)
            throw new Error('navigation failed: net::ERR_CONNECTION_REFUSED')
          calls.push(`attach ${String(options.device)}`)
          return fakeDevice(String(options.device), calls, {})
        }
      }
      const refusing: MasonBrowsers = {
        features: [],
        lease: async () => ({
          id: 'browser-generic-1@node-m',
          version: 'Chrome/158.0.8127.0',
          release: async () => {
            calls.push('release refused')
            throw new Error('the hub answered 503')
          }
        })
      }
      const result = await runScenario(
        webSpec(async ctx => {
          const web = await ctx.browser(SIZE)
          await web.close()
        }),
        'go',
        meshHandoff(),
        { maestro: flaky, browser: refusing },
        deps
      )
      expect(result.status).equals('passed', result.reason)
      expect(attaches).equals(2)
      expect(calls).deep.equals([
        'attach browser-generic-1@node-m',
        'detach browser-generic-1@node-m',
        'release refused'
      ])
    })

    it('blocks a read of the puppeteer page, a resize on a daemon without it, a CDP-only emulation and a denied permission, naming the gap, and releases what it leased', async function () {
      const cases: Array<
        [string, (ctx: any) => Promise<void>, RegExp, string[]]
      > = [
        [
          'page',
          async ctx => {
            const { page } = await ctx.browser(SIZE)
            await page.evaluate(() => 1)
          },
          /^runner:needs-mason-browser: platform\/harness\/fake reads the puppeteer page, and a Mason browser has none/,
          ['lease', 'attach', 'detach', 'release']
        ],
        [
          'resize',
          async ctx => {
            const web = await ctx.browser(SIZE)
            await web.resize({ width: 800, height: 600 })
          },
          /^mason-gap:browser-resize: Error: unknown command: setViewport/,
          ['lease', 'attach', 'detach', 'release']
        ],
        [
          'beforeLoad',
          async ctx => {
            await ctx.browser(SIZE, { beforeLoad: 'window.x = 1' })
          },
          /^mason-gap:browser-init-script: mason#80/,
          []
        ],
        [
          'denied',
          async ctx => {
            const web = await ctx.browser(SIZE)
            await ctx.browserPermission('notifications', 'denied', { on: web })
          },
          /^mason-gap:browser-permission-deny: /,
          ['lease', 'attach', 'detach', 'release']
        ]
      ]
      for (const [name, scenario, reason, steps] of cases) {
        const calls: string[] = []
        const result = await runScenario(
          webSpec(scenario),
          'go',
          meshHandoff(),
          {
            maestro: meshClient(calls, [], {
              command: async (step: string) => {
                throw new Error(`unknown command: ${step}`)
              }
            }),
            browser: meshPool(calls, ['browser-generic-1@node-m'])
          },
          deps
        )
        expect(result.status, name).equals('blocked')
        expect(result.reason, name).match(reason)
        expect(
          calls.map(call => call.split(' ')[0]),
          name
        ).deep.equals(steps)
      }
    })

    it('U3 network log: probes the log of a browser asked to observe it, and asks for bodies only when the row does', async function () {
      const cases: Array<
        [unknown, Record<string, unknown>, string[], string | undefined]
      > = [
        [undefined, { windowSize: '1280x800' }, [], undefined],
        [false, { windowSize: '1280x800' }, [], undefined],
        [true, { windowSize: '1280x800' }, ['log'], undefined],
        [
          'bodies',
          { windowSize: '1280x800', networkLog: { bodies: true } },
          ['log'],
          'read'
        ]
      ]
      for (const [observeNetwork, extra, probes, body] of cases) {
        const name = String(observeNetwork)
        const calls: string[] = []
        const attached: Array<Record<string, unknown>> = []
        const steps: unknown[] = []
        let read: string | undefined
        const result = await runScenario(
          webSpec(async ctx => {
            const { network } = await ctx.browser(SIZE, { observeNetwork })
            read = await network
              .exchanges({ url: '/api' }, { need: 'body' })
              .then(
                () => 'read',
                () => undefined
              )
          }),
          'go',
          meshHandoff(),
          {
            maestro: meshClient(calls, attached, {
              getNetworkLog: async (step: { entries?: boolean }) => {
                steps.push(step)
                if (step.entries === false) calls.push('log')
                return { data: { entries: [], nextSeq: 7, dropped: 0 } }
              }
            }),
            browser: meshPool(calls, ['browser-generic-1@node-m'])
          },
          deps
        )
        expect(result.status, name).equals('passed', result.reason)
        expect(attached[0].extra, name).deep.equals(extra)
        expect(
          calls.filter(call => call === 'log'),
          name
        ).deep.equals(probes)
        expect(read, name).equals(body)
      }
    })

    it('U3 network log: blocks a client or a node without the step, fails on any other error, and releases the lease', async function () {
      const cases: Array<[string, unknown, string, RegExp]> = [
        [
          'an older node',
          async () =>
            await Promise.reject(
              Object.assign(new Error('unknown command: getNetworkLog'), {
                code: 'UNSUPPORTED'
              })
            ),
          'blocked',
          /^mason-gap:browser-network-log: /
        ],
        [
          'an older client',
          undefined,
          'blocked',
          /^mason-gap:browser-network-log: TypeError/
        ],
        [
          'a broken socket',
          async () => await Promise.reject(new Error('socket hang up')),
          'failed',
          /socket hang up/
        ],
        [
          'an answer that is no log',
          async () => ({ data: {} }),
          'harness-error',
          /getNetworkLog answered no log/
        ]
      ]
      for (const [name, getNetworkLog, status, reason] of cases) {
        const calls: string[] = []
        let after = false
        const result = await runScenario(
          webSpec(async ctx => {
            await ctx.browser(SIZE, { observeNetwork: true })
            after = true
          }),
          'go',
          meshHandoff(),
          {
            maestro: meshClient(calls, [], { getNetworkLog }),
            browser: meshPool(calls, ['browser-generic-1@node-m'])
          },
          deps
        )
        expect(result.status, name).equals(status)
        expect(result.reason, name).match(reason)
        expect(after, name).equals(false)
        expect(calls.slice(-2), name).deep.equals([
          'detach browser-generic-1@node-m',
          'release browser-generic-1@node-m'
        ])
      }
    })

    /**
     * A Mason device whose page draws SIZE and runs in `zone` (a non-string
     * answer when undefined), recording each script by what it reads. Its
     * `setDeviceEmulation`, sent by name through `command` as a client older
     * than the step sends it (or through its own method, `named`), moves the
     * page to the zone asked, or does what `set` says.
     */
    const zoned = (
      calls: string[],
      zone: unknown,
      set: 'moves' | 'stays' | Error = 'moves',
      named = false
    ): Record<string, unknown> => {
      let runs = zone
      const emulate = async (
        via: string,
        value: { timezone: string }
      ): Promise<unknown> => {
        calls.push(`${via} ${JSON.stringify(value)}`)
        if (set instanceof Error) throw set
        if (set === 'moves') runs = value.timezone
        return { mediaFeatures: {}, timezone: value.timezone }
      }
      return {
        evalBrowserScript: async ({ script }: { script: string }) => {
          if (script.includes('innerWidth')) {
            calls.push('viewport')
            return { data: '[1280,800]' }
          }
          if (script.includes('timeZone')) {
            calls.push('zone')
            return { data: runs }
          }
          calls.push(`script ${script}`)
          return { data: undefined }
        },
        ...(named
          ? {
              setDeviceEmulation: async (value: { timezone: string }) =>
                await emulate('setDeviceEmulation', value)
            }
          : {
              command: async (name: string, value: { timezone: string }) =>
                await emulate(`command ${name}`, value)
            })
      }
    }

    it('U1 time zone: serves the zone a leased browser already runs in, reading it once after the viewport and setting nothing', async function () {
      const calls: string[] = []
      let opened: unknown
      const result = await runScenario(
        webSpec(async ctx => {
          opened = await ctx.browser(SIZE, { timeZone: 'America/Los_Angeles' })
        }),
        'go',
        meshHandoff(),
        {
          maestro: meshClient(calls, [], zoned(calls, 'America/Los_Angeles')),
          browser: meshPool(calls, ['browser-generic-1@node-m'])
        },
        deps
      )
      expect(result.status).equals('passed', result.reason)
      expect(opened).to.have.property(
        'deviceClass',
        'chromium-1280x800-158-mesh'
      )
      expect(calls).deep.equals([
        'lease browser-generic-1@node-m',
        'attach browser-generic-1@node-m',
        'viewport',
        'zone',
        'detach browser-generic-1@node-m',
        'release browser-generic-1@node-m'
      ])
    })

    it('U2 time zone: sets a browser that runs in another zone, or answers none, through setDeviceEmulation, by name or by the client method, then reads it again', async function () {
      const cases: Array<[unknown, boolean, string]> = [
        ['Europe/Zurich', false, 'command setDeviceEmulation'],
        [undefined, false, 'command setDeviceEmulation'],
        ['', false, 'command setDeviceEmulation'],
        ['Europe/Zurich', true, 'setDeviceEmulation']
      ]
      for (const [zone, named, via] of cases) {
        const calls: string[] = []
        let after = false
        const result = await runScenario(
          webSpec(async ctx => {
            await ctx.browser(SIZE, { timeZone: 'UTC' })
            after = true
          }),
          'go',
          meshHandoff(),
          {
            maestro: meshClient(calls, [], zoned(calls, zone, 'moves', named)),
            browser: meshPool(calls, ['browser-generic-1@node-m'])
          },
          deps
        )
        const name = `${String(zone)} ${via}`
        expect(result.status, name).equals('passed', result.reason)
        expect(after, name).equals(true)
        expect(calls, name).deep.equals([
          'lease browser-generic-1@node-m',
          'attach browser-generic-1@node-m',
          'viewport',
          'zone',
          `${via} {"timezone":"UTC"}`,
          'zone',
          'detach browser-generic-1@node-m',
          'release browser-generic-1@node-m'
        ])
      }
    })

    it('U2b time zone: blocks a browser Mason cannot set, or that still runs in another zone, naming it, fails on any other error, and releases its lease', async function () {
      const unsupported = Object.assign(new Error('not on this device'), {
        code: 'UNSUPPORTED'
      })
      const cases: Array<[string, 'stays' | Error, string, string]> = [
        [
          'an older daemon',
          new Error('unknown command: setDeviceEmulation'),
          'blocked',
          'mason-gap:browser-emulation: Error: unknown command: setDeviceEmulation'
        ],
        [
          'a device without it',
          unsupported,
          'blocked',
          'mason-gap:browser-emulation: Error: not on this device'
        ],
        [
          'a zone that does not move',
          'stays',
          'blocked',
          'mason-gap:browser-emulation: setDeviceEmulation did not set the time zone (ctx.browser timeZone: asked UTC, the browser runs in Europe/Zurich)'
        ],
        ['a broken socket', new Error('socket hang up'), 'failed', '']
      ]
      for (const [name, set, status, reason] of cases) {
        const calls: string[] = []
        let after = false
        const result = await runScenario(
          webSpec(async ctx => {
            await ctx.browser(SIZE, { timeZone: 'UTC' })
            after = true
          }),
          'go',
          meshHandoff(),
          {
            maestro: meshClient(calls, [], zoned(calls, 'Europe/Zurich', set)),
            browser: meshPool(calls, ['browser-generic-1@node-m'])
          },
          deps
        )
        expect(result.status, name).equals(status)
        if (status === 'blocked') expect(result.reason, name).equals(reason)
        else expect(result.reason, name).match(/socket hang up/)
        expect(after, name).equals(false)
        expect(calls, name).deep.equals([
          'lease browser-generic-1@node-m',
          'attach browser-generic-1@node-m',
          'viewport',
          'zone',
          'command setDeviceEmulation {"timezone":"UTC"}',
          ...(set === 'stays' ? ['zone'] : []),
          'detach browser-generic-1@node-m',
          'release browser-generic-1@node-m'
        ])
      }
    })

    it('U3 time zone: still refuses a clock or a script before load asked beside a zone, before any lease', async function () {
      const cases: Array<[Record<string, unknown>, RegExp]> = [
        [
          { clock: '2026-06-01T17:00:00Z', timeZone: 'America/Los_Angeles' },
          /^mason-gap:browser-init-script: mason#80: no script runs before a page \(ctx\.browser clock\)$/
        ],
        [
          { beforeLoad: 'window.x = 1', timeZone: 'America/Los_Angeles' },
          /^mason-gap:browser-init-script: mason#80: no script runs before a page \(ctx\.browser beforeLoad\)$/
        ]
      ]
      for (const [emulation, reason] of cases) {
        const calls: string[] = []
        const name = Object.keys(emulation)[0]
        const result = await runScenario(
          webSpec(async ctx => {
            await ctx.browser(SIZE, emulation)
          }),
          'go',
          meshHandoff(),
          {
            maestro: meshClient(calls, [], zoned(calls, 'America/Los_Angeles')),
            browser: meshPool(calls, ['browser-generic-1@node-m'])
          },
          deps
        )
        expect(result.status, name).equals('blocked')
        expect(result.reason, name).match(reason)
        expect(calls, name).deep.equals([])
      }
    })

    it('U4 time zone: reads no zone for a browser that asks none', async function () {
      const calls: string[] = []
      const result = await runScenario(
        webSpec(async ctx => {
          await ctx.browser(SIZE)
        }),
        'go',
        meshHandoff(),
        {
          maestro: meshClient(calls, [], zoned(calls, 'Europe/Zurich')),
          browser: meshPool(calls, ['browser-generic-1@node-m'])
        },
        deps
      )
      expect(result.status).equals('passed', result.reason)
      expect(calls).deep.equals([
        'lease browser-generic-1@node-m',
        'attach browser-generic-1@node-m',
        'viewport',
        'detach browser-generic-1@node-m',
        'release browser-generic-1@node-m'
      ])
    })

    it('U5 time zone: serves a zone asked by another of its IANA names as it is, and sets an alias of another zone', async function () {
      const cases: Array<[string, string, boolean]> = [
        ['US/Pacific', 'America/Los_Angeles', false],
        ['Etc/UTC', 'UTC', false],
        ['Asia/Kolkata', 'Asia/Calcutta', false],
        ['US/Eastern', 'America/Los_Angeles', true]
      ]
      for (const [asked, zone, sets] of cases) {
        const calls: string[] = []
        const result = await runScenario(
          webSpec(async ctx => {
            await ctx.browser(SIZE, { timeZone: asked })
          }),
          'go',
          meshHandoff(),
          {
            maestro: meshClient(calls, [], zoned(calls, zone)),
            browser: meshPool(calls, ['browser-generic-1@node-m'])
          },
          deps
        )
        expect(result.status, asked).equals('passed', result.reason)
        expect(calls, asked).deep.equals([
          'lease browser-generic-1@node-m',
          'attach browser-generic-1@node-m',
          'viewport',
          'zone',
          ...(sets
            ? [`command setDeviceEmulation {"timezone":"${asked}"}`, 'zone']
            : []),
          'detach browser-generic-1@node-m',
          'release browser-generic-1@node-m'
        ])
      }
    })

    /**
     * A Mason device whose page draws SIZE and runs in `zone`, recording each
     * script by what it reads. Its `setDeviceEmulation`, sent by name through
     * `command` (or through its own method, `named`), moves a zone to the one
     * asked, and for touch does what `set` says: `on` makes the touch script
     * answer `read`, an Error is thrown. Before the touch set the page answers
     * no touch.
     */
    const touched = (
      calls: string[],
      read: unknown,
      set: 'on' | Error = 'on',
      named = false,
      zone = 'America/Los_Angeles'
    ): Record<string, unknown> => {
      let runs = zone
      let touch: unknown = '[0,false]'
      const emulate = async (
        via: string,
        value: { timezone?: string; touch?: unknown }
      ): Promise<unknown> => {
        calls.push(`${via} ${JSON.stringify(value)}`)
        if (value.timezone != null) {
          runs = value.timezone
          return { timezone: value.timezone }
        }
        if (set instanceof Error) throw set
        touch = read
        return { touch: { enabled: true, maxTouchPoints: 1 } }
      }
      return {
        evalBrowserScript: async ({ script }: { script: string }) => {
          if (script.includes('innerWidth')) {
            calls.push('viewport')
            return { data: '[1280,800]' }
          }
          if (script.includes('timeZone')) {
            calls.push('zone')
            return { data: runs }
          }
          if (script.includes('maxTouchPoints')) {
            calls.push('touch')
            return { data: touch }
          }
          calls.push(`script ${script}`)
          return { data: undefined }
        },
        ...(named
          ? {
              setDeviceEmulation: async (value: Record<string, unknown>) =>
                await emulate('setDeviceEmulation', value)
            }
          : {
              command: async (name: string, value: Record<string, unknown>) =>
                await emulate(`command ${name}`, value)
            })
      }
    }

    /** Runs `scenario` with console.error captured, answering the result and what it wrote. */
    const withStderr = async (
      run: () => Promise<RunResult>
    ): Promise<{ result: RunResult; stderr: string[] }> => {
      const stderr: string[] = []
      const original = console.error
      console.error = (...args: unknown[]) => {
        stderr.push(args.map(String).join(' '))
      }
      try {
        return { result: await run(), stderr }
      } finally {
        console.error = original
      }
    }

    it('T1 touch on: turns touch on through setDeviceEmulation, by name or by the client method, reads it back, and says so, on a generic or a GPU browser', async function () {
      const cases: Array<[boolean, string, string[], string]> = [
        [false, 'command setDeviceEmulation', [], 'chromium-1280x800-158-mesh'],
        [true, 'setDeviceEmulation', [], 'chromium-1280x800-158-mesh'],
        [
          false,
          'command setDeviceEmulation',
          ['gpu'],
          'chromium-1280x800-158-mesh-gpu'
        ]
      ]
      for (const [named, via, features, deviceClass] of cases) {
        const name = `${via} ${features.join(',')}`
        const calls: string[] = []
        let opened: unknown
        const { result, stderr } = await withStderr(
          async () =>
            await runScenario(
              webSpec(async ctx => {
                opened = await ctx.browser(SIZE, { touch: SIZE })
              }),
              'go',
              meshHandoff(),
              {
                maestro: meshClient(
                  calls,
                  [],
                  touched(calls, '[1,true]', 'on', named)
                ),
                browser: meshPool(calls, ['browser-generic-1@node-m'], features)
              },
              deps
            )
        )
        expect(result.status, name).equals('passed', result.reason)
        expect(opened, name).to.have.property('deviceClass', deviceClass)
        expect(calls, name).deep.equals([
          'lease browser-generic-1@node-m',
          'attach browser-generic-1@node-m',
          'viewport',
          `${via} {"touch":{"enabled":true,"maxTouchPoints":1}}`,
          'touch',
          'detach browser-generic-1@node-m',
          'release browser-generic-1@node-m'
        ])
        expect(stderr, name).includes(
          'mesh browser browser-generic-1@node-m: touch on (maxTouchPoints 1, pointer coarse)'
        )
      }
    })

    it('T2 touch: blocks a daemon or client without touch emulation naming mason#79 and its error, and releases its lease', async function () {
      const unsupported = Object.assign(new Error('UNSUPPORTED: touch'), {
        code: 'UNSUPPORTED'
      })
      const cases: Array<[string, Error, boolean, string]> = [
        [
          'an older daemon',
          new Error('unknown command: setDeviceEmulation'),
          false,
          'Error: unknown command: setDeviceEmulation'
        ],
        [
          'a daemon without the touch key',
          unsupported,
          false,
          'Error: UNSUPPORTED: touch'
        ],
        [
          'a client without the method',
          new TypeError('m.setDeviceEmulation is not a function'),
          true,
          'TypeError: m.setDeviceEmulation is not a function'
        ]
      ]
      for (const [name, set, named, said] of cases) {
        const calls: string[] = []
        let after = false
        const result = await runScenario(
          webSpec(async ctx => {
            await ctx.browser(SIZE, { touch: SIZE })
            after = true
          }),
          'go',
          meshHandoff(),
          {
            maestro: meshClient(
              calls,
              [],
              touched(calls, '[1,true]', set, named)
            ),
            browser: meshPool(calls, ['browser-generic-1@node-m'])
          },
          deps
        )
        expect(result.status, name).equals('blocked')
        expect(result.reason, name).match(
          /^mason-gap:browser-emulation: mason#79: the mesh browser's daemon has no touch emulation/
        )
        expect(result.reason, name).equals(
          `mason-gap:browser-emulation: mason#79: the mesh browser's daemon has no touch emulation (setDeviceEmulation touch, Mason 2.13): ${said}`
        )
        expect(after, name).equals(false)
        expect(calls.slice(-2), name).deep.equals([
          'detach browser-generic-1@node-m',
          'release browser-generic-1@node-m'
        ])
        expect(calls, name).not.includes('touch')
      }
    })

    it('T3 touch: blocks a page that still shows no touch after the set, naming what it read, and releases its lease', async function () {
      const cases: Array<[unknown, string]> = [
        ['[0,false]', 'maxTouchPoints 0, pointer: coarse false'],
        ['[5,false]', 'maxTouchPoints 5, pointer: coarse false'],
        ['[0,true]', 'maxTouchPoints 0, pointer: coarse true'],
        [undefined, 'maxTouchPoints unread, pointer: coarse unread']
      ]
      for (const [read, named] of cases) {
        const name = String(read)
        const calls: string[] = []
        const result = await runScenario(
          webSpec(async ctx => {
            await ctx.browser(SIZE, { touch: SIZE })
          }),
          'go',
          meshHandoff(),
          {
            maestro: meshClient(calls, [], touched(calls, read)),
            browser: meshPool(calls, ['browser-generic-1@node-m'])
          },
          deps
        )
        expect(result.status, name).equals('blocked')
        expect(result.reason, name).equals(
          `mason-gap:browser-emulation: mason#79: setDeviceEmulation did not turn on touch (ctx.browser touch: ${named})`
        )
        expect(calls, name).deep.equals([
          'lease browser-generic-1@node-m',
          'attach browser-generic-1@node-m',
          'viewport',
          'command setDeviceEmulation {"touch":{"enabled":true,"maxTouchPoints":1}}',
          'touch',
          'detach browser-generic-1@node-m',
          'release browser-generic-1@node-m'
        ])
      }
    })

    it('T4 touch: fails on any other error of the set, and releases its lease', async function () {
      const calls: string[] = []
      const result = await runScenario(
        webSpec(async ctx => {
          await ctx.browser(SIZE, { touch: SIZE })
        }),
        'go',
        meshHandoff(),
        {
          maestro: meshClient(
            calls,
            [],
            touched(calls, '[1,true]', new Error('read ECONNRESET'))
          ),
          browser: meshPool(calls, ['browser-generic-1@node-m'])
        },
        deps
      )
      expect(result.status).equals('failed')
      expect(result.reason).match(/ECONNRESET/)
      expect(calls.slice(-2)).deep.equals([
        'detach browser-generic-1@node-m',
        'release browser-generic-1@node-m'
      ])
    })

    it('T5 zone and touch: sets the zone of a browser in another zone, then touch, each read back, in that order', async function () {
      const calls: string[] = []
      const { result } = await withStderr(
        async () =>
          await runScenario(
            webSpec(async ctx => {
              await ctx.browser(SIZE, { timeZone: 'UTC', touch: SIZE })
            }),
            'go',
            meshHandoff(),
            {
              maestro: meshClient(
                calls,
                [],
                touched(calls, '[1,true]', 'on', false, 'Europe/Zurich')
              ),
              browser: meshPool(calls, ['browser-generic-1@node-m'])
            },
            deps
          )
      )
      expect(result.status).equals('passed', result.reason)
      expect(calls).deep.equals([
        'lease browser-generic-1@node-m',
        'attach browser-generic-1@node-m',
        'viewport',
        'zone',
        'command setDeviceEmulation {"timezone":"UTC"}',
        'zone',
        'command setDeviceEmulation {"touch":{"enabled":true,"maxTouchPoints":1}}',
        'touch',
        'detach browser-generic-1@node-m',
        'release browser-generic-1@node-m'
      ])
    })

    /** `touched`, with a page that answers `unmet` for the media features it was asked for. */
    const reducing = (
      calls: string[],
      unmet: string | undefined,
      set?: Error
    ): Record<string, unknown> => {
      const device = touched(calls, '[1,true]', set) as Record<string, any>
      return {
        ...device,
        evalBrowserScript: async (step: { script: string }) => {
          if (!step.script.includes('prefers-'))
            return await device.evalBrowserScript(step)
          calls.push('media')
          return { data: unmet }
        }
      }
    }
    const REDUCE =
      'command setDeviceEmulation {"mediaFeatures":{"prefers-reduced-motion":"reduce"}}'

    it('U1 reduced motion: sets it after touch, reads it back, and says so', async function () {
      for (const touch of [false, true]) {
        const calls: string[] = []
        const { result, stderr } = await withStderr(
          async () =>
            await runScenario(
              webSpec(async ctx => {
                await ctx.browser(SIZE, {
                  reducedMotion: true,
                  ...(touch ? { touch: SIZE } : {})
                })
              }),
              'go',
              meshHandoff(),
              {
                maestro: meshClient(calls, [], reducing(calls, '[]')),
                browser: meshPool(calls, ['browser-generic-1@node-m'])
              },
              deps
            )
        )
        expect(result.status).equals('passed', result.reason)
        expect(calls).deep.equals([
          'lease browser-generic-1@node-m',
          'attach browser-generic-1@node-m',
          'viewport',
          ...(touch
            ? [
                'command setDeviceEmulation {"touch":{"enabled":true,"maxTouchPoints":1}}',
                'touch'
              ]
            : []),
          REDUCE,
          'media',
          'detach browser-generic-1@node-m',
          'release browser-generic-1@node-m'
        ])
        expect(stderr).includes(
          'mesh browser browser-generic-1@node-m: reduced motion on'
        )
      }
    })

    it('U1 reduced motion: blocks a page that does not take it, or a daemon without the step, and releases its lease', async function () {
      const cases: Array<[string | undefined, Error | undefined, string]> = [
        [
          '["(prefers-reduced-motion: reduce)"]',
          undefined,
          'setDeviceEmulation did not set (prefers-reduced-motion: reduce)'
        ],
        [
          undefined,
          undefined,
          'setDeviceEmulation did not set (prefers-reduced-motion: reduce)'
        ],
        [
          '[]',
          new Error('unknown command: setDeviceEmulation'),
          'Error: unknown command: setDeviceEmulation'
        ]
      ]
      for (const [unmet, set, said] of cases) {
        const calls: string[] = []
        const result = await runScenario(
          webSpec(async ctx => {
            await ctx.browser(SIZE, { reducedMotion: true })
          }),
          'go',
          meshHandoff(),
          {
            maestro: meshClient(calls, [], reducing(calls, unmet, set)),
            browser: meshPool(calls, ['browser-generic-1@node-m'])
          },
          deps
        )
        expect(result.status, said).equals('blocked')
        expect(result.reason).equals(`mason-gap:browser-emulation: ${said}`)
        expect(calls.slice(-2), said).deep.equals([
          'detach browser-generic-1@node-m',
          'release browser-generic-1@node-m'
        ])
      }
    })

    it('T6 touch: still refuses a clock beside touch before any lease', async function () {
      const cases: Array<[Record<string, unknown>, RegExp]> = [
        [
          { clock: '2026-06-01T17:00:00Z', touch: SIZE },
          /^mason-gap:browser-init-script: mason#80: no script runs before a page \(ctx\.browser clock\)$/
        ]
      ]
      for (const [emulation, reason] of cases) {
        const calls: string[] = []
        const name = JSON.stringify(emulation)
        const result = await runScenario(
          webSpec(async ctx => {
            await ctx.browser(SIZE, emulation)
          }),
          'go',
          meshHandoff(),
          {
            maestro: meshClient(calls, [], touched(calls, '[1,true]')),
            browser: meshPool(calls, ['browser-generic-1@node-m'])
          },
          deps
        )
        expect(result.status, name).equals('blocked')
        expect(result.reason, name).match(reason)
        expect(calls, name).deep.equals([])
      }
    })

    it('sizes the page through setViewport: at the open for a page drawn at another size or a touch of another size, and at each resize, keeping the class of the opening', async function () {
      const phone = { width: 390, height: 844 }
      const cases: Array<[Record<string, unknown>, unknown[], typeof SIZE?]> = [
        [{}, []],
        [{}, [SIZE], { width: 500, height: 800 }],
        [{ widest: { width: 1600, height: 900 } }, []],
        [{ touch: SIZE }, []],
        [{ touch: phone }, [phone]],
        [{ phoneLayout: true }, [{ ...SIZE, mobile: true }]]
      ]
      for (const [emulation, opened, drawn = SIZE] of cases) {
        const name = JSON.stringify([emulation, drawn])
        const calls: string[] = []
        const attached: Array<Record<string, unknown>> = []
        const sent: unknown[] = []
        const fake = touched(calls, '[1,true]')
        const answer = fake.evalBrowserScript as (step: {
          script: string
        }) => Promise<unknown>
        let page = drawn
        const result = await runScenario(
          webSpec(async ctx => {
            const web = await ctx.browser(SIZE, emulation)
            expect(sent, name).deep.equals(opened)
            const { deviceClass } = web
            await web.resize({ width: 1440, height: 900 })
            expect(page).deep.include({ width: 1440, height: 900 })
            expect(web.deviceClass).equals(deviceClass)
            expect(deviceClass).contains('1280x800')
          }),
          'go',
          meshHandoff(),
          {
            maestro: meshClient(calls, attached, {
              ...fake,
              evalBrowserScript: async (step: { script: string }) =>
                step.script.includes('innerWidth')
                  ? { data: JSON.stringify([page.width, page.height]) }
                  : await answer(step),
              setViewport: async (size: typeof SIZE) => {
                sent.push(size)
                page = size
              }
            }),
            browser: meshPool(calls, ['browser-generic-1@node-m'])
          },
          deps
        )
        expect(result.status, name).equals('passed', result.reason)
        expect(attached[0].extra, name).deep.equals({ windowSize: '1280x800' })
        expect(sent, name).deep.equals([
          ...opened,
          {
            width: 1440,
            height: 900,
            ...('phoneLayout' in emulation ? { mobile: true } : {})
          }
        ])
        expect(calls.at(-1)).equals('release browser-generic-1@node-m')
      }
    })

    it('T7 touch: sends no touch step and reads no touch for a browser that asks none', async function () {
      const calls: string[] = []
      const result = await runScenario(
        webSpec(async ctx => {
          await ctx.browser(SIZE, { timeZone: 'America/Los_Angeles' })
        }),
        'go',
        meshHandoff(),
        {
          maestro: meshClient(calls, [], touched(calls, '[1,true]')),
          browser: meshPool(calls, ['browser-generic-1@node-m'])
        },
        deps
      )
      expect(result.status).equals('passed', result.reason)
      expect(calls).deep.equals([
        'lease browser-generic-1@node-m',
        'attach browser-generic-1@node-m',
        'viewport',
        'zone',
        'detach browser-generic-1@node-m',
        'release browser-generic-1@node-m'
      ])
    })

    it("records Blocked when a scenario's next browser is one the mesh cannot give, and releases the first", async function () {
      const calls: string[] = []
      const result = await runScenario(
        webSpec(async ctx => {
          await ctx.browser(SIZE)
          await ctx.browser(SIZE)
        }),
        'go',
        meshHandoff(),
        {
          maestro: meshClient(calls, []),
          browser: meshPool(calls, ['browser-generic-1@node-m'])
        },
        deps
      )
      expect(result.status).equals('blocked', result.reason)
      expect(result.reason).contains(
        'runner:needs-mason-browser:generic: none left'
      )
      expect(calls).includes('release browser-generic-1@node-m')
    })

    it('attaches a browser with no start address when the row has no stack, as a remote caller may open only web addresses', async function () {
      const attached: Array<Record<string, unknown>> = []
      const result = await runScenario(
        specWith(
          async ctx => {
            await ctx.browser(SIZE)
          },
          {
            surfaces: { 'web-chromium': { devices: [] } },
            apps: [],
            stack: 'none',
            services: []
          }
        ),
        'go',
        { ...meshHandoff(), stack: { kind: 'none', origin: '', services: [] } },
        {
          maestro: meshClient([], attached),
          browser: meshPool([], ['browser-generic-1@node-m'])
        },
        deps
      )
      expect(result.status).equals('passed', result.reason)
      expect(attached).deep.equals([
        {
          device: 'browser-generic-1@node-m',
          platform: 'web',
          extra: { windowSize: '1280x800' }
        }
      ])
    })

    it('releases the lease of a browser whose attach fails, and fails the run with that error', async function () {
      const calls: string[] = []
      const result = await runScenario(
        webSpec(async ctx => {
          await ctx.browser(SIZE)
        }),
        'go',
        meshHandoff(),
        {
          maestro: {
            attach: async () => {
              calls.push('attach')
              throw new Error('the browser is attached by another session')
            }
          },
          browser: meshPool(calls, ['browser-generic-1@node-m'])
        },
        deps
      )
      expect(result.status).not.equals('passed')
      expect(result.reason).equals('the browser is attached by another session')
      expect(calls).deep.equals([
        'lease browser-generic-1@node-m',
        'attach',
        'release browser-generic-1@node-m'
      ])
    })

    it('grants and resets a permission by Mason steps, for the stack origin, before and after the browser opens, granting back the others a reset clears', async function () {
      const calls: string[] = []
      const result = await runScenario(
        webSpec(async ctx => {
          await ctx.browserPermission('notifications', 'granted')
          const web = await ctx.browser(SIZE)
          await ctx.browserPermission('notifications', 'prompt', { on: web })
        }),
        'go',
        meshHandoff(),
        {
          maestro: meshClient(calls, [], {
            grantPermissions: async (params: unknown) => {
              calls.push(`grantPermissions ${JSON.stringify(params)}`)
            },
            // As Mason's client: resetPermissions takes no value.
            resetPermissions: async (...args: unknown[]) => {
              if (args.length > 0)
                throw new TypeError('resetPermissions takes no value')
              calls.push('resetPermissions')
            }
          }),
          browser: meshPool(calls, ['browser-generic-1@node-m'])
        },
        deps
      )
      expect(result.status).equals('passed', result.reason)
      expect(calls.slice(0, 4)).deep.equals([
        'lease browser-generic-1@node-m',
        'attach browser-generic-1@node-m',
        'grantPermissions {"permissions":["notifications"],"origin":"https://stack.example.test"}',
        'resetPermissions'
      ])
    })

    it('grants back, after a reset that clears every permission, what the browser keeps granted to other origins', async function () {
      const calls: string[] = []
      const browser = masonPermissionBrowser({
        grantPermissions: async (params: unknown) => {
          calls.push(`grant ${JSON.stringify(params)}`)
        },
        resetPermissions: async (...args: unknown[]) => {
          if (args.length > 0)
            throw new TypeError('resetPermissions takes no value')
          calls.push('reset')
        }
      } as any)
      const notifications = { name: 'notifications' as const }
      await browser.setPermission('https://a.test', {
        permission: notifications,
        state: 'granted'
      })
      await browser.setPermission('https://b.test', {
        permission: notifications,
        state: 'granted'
      })
      await browser.setPermission('https://a.test', {
        permission: notifications,
        state: 'prompt'
      })
      expect(calls).deep.equals([
        'grant {"permissions":["notifications"],"origin":"https://a.test"}',
        'grant {"permissions":["notifications"],"origin":"https://b.test"}',
        'reset',
        'grant {"permissions":["notifications"],"origin":"https://b.test"}'
      ])
      let denied: unknown
      await browser
        .setPermission('https://a.test', {
          permission: notifications,
          state: 'denied'
        })
        .catch((error: unknown) => (denied = error))
      expect(denied).instanceOf(BlockedError)
    })

    it("is the harness's error when the handoff names a Mason browser and the runner handed no pool, or a pool for a local browser", async function () {
      const local = await runScenario(
        webSpec(async ctx => {
          await ctx.browser(SIZE)
        }),
        'go',
        meshHandoff(),
        { maestro: meshClient([], []), browser: meshClient([], []) },
        deps
      )
      expect(local.status).equals('harness-error')
      expect(local.reason).equals(
        "the handoff names a Mason browser, and the runner handed no pool of the mesh's browsers"
      )
      const mixed = await runScenario(
        webSpec(async ctx => {
          await ctx.browser(SIZE)
        }),
        'go',
        handoff({
          surface: 'web-chromium',
          devices: {},
          apps: {},
          browser: { daemon: 'local', placement: 'mac' }
        }),
        { maestro: meshClient([], []), browser: meshPool([], ['b@n']) },
        deps
      )
      expect(mixed.status).equals('harness-error')
      expect(mixed.reason).equals(
        "the runner handed the Mason mesh's browsers for a mac browser"
      )
    })
  })

  it("sets a browser's notification permission for the stack's origin, before and after it opens", async function () {
    const calls: string[] = []
    const connectPage = (async () => ({
      browser: {
        version: async () => 'HeadlessChrome/153.0.8010.36',
        setPermission: async (
          origin: string,
          ...permissions: Array<{ permission: { name: string }; state: string }>
        ) => {
          for (const { permission, state } of permissions) {
            calls.push(`setPermission ${origin} ${permission.name} ${state}`)
          }
        },
        disconnect: async () => {
          calls.push('disconnect')
        }
      },
      page: { createCDPSession: async () => ({ send: async () => undefined }) }
    })) as any
    const result = await runScenario(
      specWith(
        async ctx => {
          expect(await ctx.browserPermission('notifications', 'denied')).equals(
            true
          )
          calls.push('opening')
          const web = await ctx.browser({ width: 390, height: 844 })
          calls.push('opened')
          await ctx.browserPermission('notifications', 'granted', { on: web })
          await web.close()
          await ctx.browserPermission('notifications', 'prompt')
        },
        { surfaces: { 'web-chromium': { devices: [] } }, apps: [] }
      ),
      'go',
      handoff({
        surface: 'web-chromium',
        devices: {},
        browser: { daemon: 'local', placement: 'droplet' }
      }),
      { maestro: fakeClient(['hub']), browser: fakeClient([]) },
      { ...deps, connectPage }
    )
    expect(result.status).equals('passed')
    expect(calls).deep.equals([
      'opening',
      'setPermission https://stack.example.test notifications denied',
      'opened',
      'setPermission https://stack.example.test notifications granted',
      // Closed by the scenario, then by the run's end: set no more.
      'disconnect',
      'disconnect'
    ])
  })

  it('blocks a notification permission on Safari, naming the surface, and degrades an optional one', async function () {
    const spec = specWith(
      async ctx => {
        await ctx.browserPermission('notifications', 'granted', {
          optional: true
        })
        await ctx.browserPermission('notifications', 'granted')
      },
      {
        surfaces: {
          'web-safari-ios': {
            devices: [{ role: 'coach', needs: ['ios-phone'] }]
          }
        }
      }
    )
    const result = await runScenario(
      spec,
      'go',
      handoff({
        surface: 'web-safari-ios',
        devices: {
          coach: { id: 'PHONE-A@node-a', deviceClass: 'ios-phone', real: true }
        }
      }),
      { maestro: fakeClient([]) },
      deps
    )
    expect(result.status).equals('blocked')
    expect(result.reason).equals(
      'notification permission is not settable on web-safari-ios'
    )
    expect(result.degradations).deep.equals([
      'notification permission is not settable on web-safari-ios'
    ])
  })

  it("gives the installed phone build's app-link origin and scheme, from its app id", async function () {
    const seen: string[] = []
    const result = await runScenario(
      specWith(async ctx => {
        seen.push(ctx.appLinkOrigin, ctx.appLinkScheme)
        seen.push(ctx.appLinks('coach').appId)
      }),
      'go',
      handoff({ apps: { 'teamstation-ios': 'app.teamstation.develop' } }),
      { maestro: fakeClient([]) },
      deps
    )
    expect(result.status).equals('passed')
    expect(seen).deep.equals([
      'https://develop.teamstation.app',
      'teamstation-develop://',
      'app.teamstation.develop'
    ])

    const unknown = await runScenario(
      specWith(async ctx => {
        seen.push(ctx.appLinkOrigin)
      }),
      'go',
      handoff(),
      { maestro: fakeClient([]) },
      deps
    )
    expect(unknown.status).equals('blocked')
    expect(unknown.reason).equals(
      'teamstation-ios is app.example.ios, which no TeamStation phone build in Masonfile.ts publishes, so its app links are unknown'
    )
  })

  it('runs platform/dump-world/sign-in on its dump world account, in the local browser', async function () {
    const attached: any[] = []
    const metrics: Array<[string, unknown]> = []
    const spec = loadSpec('e2e/tests/platform/dump-world/sign-in.e2e.ts', ROOT)
    const seen: string[] = []
    const browserDevice = {
      openLink: async (options: { link: string }) => {
        seen.push(`open ${options.link}`)
      },
      assertVisible: async (selector: { text: string }) => {
        seen.push(`see ${selector.text}`)
      },
      tapOn: async () => undefined,
      eraseText: async () => undefined,
      inputText: async (options: { text: string }) => {
        seen.push(`type ${options.text.includes('@') ? options.text : '…'}`)
      },
      hierarchy: async () => ({ text: 'Hosts' }),
      screenshot: async () => new Uint8Array([1]),
      getConsoleLogs: async () => ({ data: [] }),
      detach: async () => undefined
    }
    const result = await runScenario(
      spec,
      'coach-sees-team',
      handoff({
        surface: 'web-chromium',
        devices: {},
        apps: {},
        browser: { daemon: 'local', placement: 'droplet' }
      }),
      {
        maestro: {
          attach: async (options: any) => {
            attached.push(options)
            return browserDevice as any
          }
        }
      },
      {
        ...deps,
        connectPage: (async () => ({
          browser: {
            version: async () => 'HeadlessChrome/128.0.0.0',
            disconnect: async () => undefined
          },
          page: {
            createCDPSession: async () => ({
              send: async (method: string, params: unknown) => {
                metrics.push([method, params])
              }
            })
          }
        })) as any
      }
    )
    expect(result.status).equals('passed')
    // Without Emulation.widest the window is the size the scenario asked for,
    // and the page is not resized.
    expect(attached[0].extra.windowSize).equals('402x874')
    expect(metrics).deep.equals([])
    const coach = JSON.parse(
      readFileSync(
        join(ROOT, 'e2e/fixtures/dumps/coach-division-dump.accounts.json'),
        'utf8'
      )
    ).accounts.coach
    const mark = signedInMark(coach)
    expect(seen).deep.equals([
      // The form's password view, from whichever view it shows.
      'open https://stack.example.test/',
      'see Use a sign-in code',
      'see Use a password instead',
      // No save-password sheet over the form, then the link, still there,
      // before it is tapped.
      'see ^Not [Nn]ow$',
      'see Use a password instead',
      'see Use a sign-in code',
      `type ${String(coach.email)}`,
      'type …',
      // The send, then the try's wait, each look for the account's own button.
      `see ${mark}`,
      `see ${mark}`,
      'see Hosts'
    ])
  })

  /** A version-`version` pool stack handle file, as the runner writes it. */
  const handleFile = (version = 4): string => {
    const file = join(scratch, `handle-${n++}.json`)
    writeFileSync(
      file,
      JSON.stringify({
        version,
        id: 'stack-a',
        name: 'stack-a',
        origin: 'https://stack.example.test/',
        api: 'https://stack.example.test/api/v1',
        machine: 'tm-abcdefghij',
        serverLog: '/srv/api.log',
        hlsRoot: '/srv/hls',
        databaseUrl: 'postgres://e2e:secret@127.0.0.1:5432/stack'
      })
    )
    return file
  }
  /**
   * Machines whose forwards answer 40123, recording each call; `ended` says
   * whether and why a forward ended, `dropped` why the relay last dropped it.
   */
  const machines = (
    ended: () => string | undefined = () => undefined,
    dropped: () => string | undefined = () => undefined
  ): {
    remoteFor: (machine: string) => MachineRemote
    calls: string[]
  } => {
    const calls: string[] = []
    const remoteFor = (machine: string): MachineRemote =>
      ({
        machine,
        forward: async (port: number) => {
          calls.push(`forward ${machine} ${port}`)
          return {
            port: 40123,
            ended,
            dropped,
            close: async () => {
              calls.push('close')
            }
          }
        }
      }) as unknown as MachineRemote
    return { remoteFor, calls }
  }
  const withHandle = (file: string): Partial<Handoff> => ({
    stack: {
      kind: 'isolated',
      origin: 'https://stack.example.test',
      services: ['stream-publisher'],
      handle: file
    }
  })
  /** A spec that needs the stack's publisher, so the handed stack is opened for it. */
  const streamingSpec = (scenario: (ctx: any) => Promise<void>): E2eSpec =>
    specWith(scenario, { services: ['stream-publisher'] })

  it('opens the handed stack for the scenario as ctx.stack.attached, its database on the forward, and closes it after', async function () {
    const { remoteFor, calls } = machines()
    const file = handleFile()
    let attached: any
    const result = await runScenario(
      streamingSpec(async ctx => {
        attached = ctx.stack.attached
        calls.push('scenario')
      }),
      'go',
      handoff(withHandle(file)),
      { maestro: fakeClient([]) },
      { ...deps, remoteFor }
    )
    expect(result.status).equals('passed')
    expect(attached.id).equals('stack-a')
    expect(attached.machine).equals('tm-abcdefghij')
    expect(new URL(attached.databaseUrl).port).equals('40123')
    expect(new URL(attached.databaseUrl).hostname).equals('127.0.0.1')
    // The streaming rigs find all they reach the stack through.
    expect(requireStreamingHandle(attached).hlsRoot).equals('/srv/hls')
    expect(calls).deep.equals([
      'forward tm-abcdefghij 5432',
      'scenario',
      'close'
    ])
    // The handle file is the runner's: the run leaves it as it was.
    expect(JSON.parse(readFileSync(file, 'utf8')).databaseUrl).equals(
      'postgres://e2e:secret@127.0.0.1:5432/stack'
    )
  })

  it('closes the forward when the scenario throws or is blocked', async function () {
    for (const [thrown, status] of [
      [new Error('the app broke'), 'failed'],
      [new BlockedError('no picture'), 'blocked']
    ] as const) {
      const { remoteFor, calls } = machines()
      const result = await runScenario(
        streamingSpec(async () => {
          throw thrown
        }),
        'go',
        handoff(withHandle(handleFile())),
        { maestro: fakeClient([]) },
        { ...deps, remoteFor }
      )
      expect(result.status).equals(status)
      expect(calls).deep.equals(['forward tm-abcdefghij 5432', 'close'])
    }
  })

  it('fails as the harness a scenario whose forward ended for good, and keeps a pass', async function () {
    const why = 'mason ssh exited 255'
    const failing = machines(() => why)
    const failed = await runScenario(
      streamingSpec(async () => {
        throw new Error('connection refused')
      }),
      'go',
      handoff(withHandle(handleFile())),
      { maestro: fakeClient([]) },
      { ...deps, remoteFor: failing.remoteFor }
    )
    expect(failed.status).equals('harness-error')
    expect(failed.reason).equals(`forward to tm-abcdefghij ended: ${why}`)
    expect(failing.calls).contains('close')

    const checked = machines(() => why)
    const unchecked = await runScenario(
      streamingSpec(async () => undefined),
      'go',
      handoff(withHandle(handleFile())),
      { maestro: fakeClient([]) },
      { ...deps, remoteFor: checked.remoteFor }
    )
    expect(unchecked.status).equals('passed')
  })

  it('fails as the harness a failing scenario whose forward dropped and restarted, and keeps a pass', async function () {
    const why = 'the relay closed the channel'
    const failing = machines(undefined, () => why)
    const failed = await runScenario(
      streamingSpec(async ctx => {
        await ctx.checkpoint('home', { expect: [{ text: 'Home' }] })
      }),
      'go',
      handoff(withHandle(handleFile())),
      {
        maestro: fakeClient([], {
          assertVisible: async () => {
            const error = new Error('Element not found: Home')
            error.name = 'MaestroError'
            throw error
          }
        })
      },
      { ...deps, remoteFor: failing.remoteFor }
    )
    expect(failed.status).equals('harness-error')
    expect(failed.reason).equals(
      `forward to tm-abcdefghij dropped and restarted: ${why}`
    )
    expect(failing.calls).contains('close')

    const kept = machines(undefined, () => why)
    const passed = await runScenario(
      streamingSpec(async () => undefined),
      'go',
      handoff(withHandle(handleFile())),
      { maestro: fakeClient([]) },
      { ...deps, remoteFor: kept.remoteFor }
    )
    expect(passed.status).equals('passed')
  })

  it('keeps Blocked a scenario blocked after its forward dropped and restarted', async function () {
    const why = 'the relay closed the channel'
    const failing = machines(undefined, () => why)
    const result = await runScenario(
      streamingSpec(async () => {
        throw new BlockedError(
          'mason-gap:memory-profiling: no device samples memory'
        )
      }),
      'go',
      handoff(withHandle(handleFile())),
      { maestro: fakeClient([]) },
      { ...deps, remoteFor: failing.remoteFor }
    )
    expect(result.status).equals('blocked')
    expect(result.reason).equals(
      'mason-gap:memory-profiling: no device samples memory'
    )
    expect(failing.calls).contains('close')
  })

  it('opens nothing for a spec that needs no stream-publisher or rtmp-bench, though a handle is handed', async function () {
    const { remoteFor, calls } = machines()
    let attached: unknown = 'unread'
    const result = await runScenario(
      specWith(async ctx => {
        attached = ctx.stack.attached
      }),
      'go',
      handoff(withHandle(handleFile())),
      { maestro: fakeClient([]) },
      { ...deps, remoteFor }
    )
    expect(result.status).equals('passed')
    expect(attached).equals(undefined)
    expect(calls).deep.equals([])
  })

  it('leaves ctx.stack.attached unset without a handle, and opens nothing', async function () {
    const { remoteFor, calls } = machines()
    let attached: unknown = 'unread'
    const result = await runScenario(
      streamingSpec(async ctx => {
        attached = ctx.stack.attached
      }),
      'go',
      handoff({
        stack: {
          kind: 'isolated',
          origin: 'https://stack.example.test',
          services: ['stream-publisher']
        }
      }),
      { maestro: fakeClient([]) },
      { ...deps, remoteFor }
    )
    expect(result.status).equals('passed')
    expect(attached).equals(undefined)
    expect(calls).deep.equals([])
  })

  it('is a harness error for a handle file that is missing or older than version 4, naming it, before any device', async function () {
    const missing = join(scratch, 'no-such-handle.json')
    const old = handleFile(3)
    for (const [file, reason] of [
      [missing, `No handle ${missing}`],
      [old, `${old} is a version 3 stack handle; the runner writes 4 or later`]
    ]) {
      const calls: string[] = []
      const { remoteFor, calls: opened } = machines()
      const result = await runScenario(
        streamingSpec(async () => undefined),
        'go',
        handoff(withHandle(file)),
        { maestro: fakeClient(calls) },
        { ...deps, remoteFor }
      )
      expect(result.status).equals('harness-error')
      expect(result.reason).equals(reason)
      expect(calls).deep.equals([])
      expect(opened).deep.equals([])
    }
  })

  it("launches a TV role's teamstation-tvos app, and an iPhone's and an Android phone's as before", async function () {
    const calls: string[] = []
    const result = await runScenario(
      specWith(async () => undefined, {
        surfaces: {
          'ios-app': {
            devices: [
              { role: 'phone', needs: ['ios-phone'], hardware: 'required' },
              {
                role: 'android',
                needs: ['android-phone'],
                hardware: 'required'
              },
              { role: 'tv', needs: ['apple-tv'], hardware: 'required' }
            ]
          }
        },
        apps: ['teamstation-ios', 'teamstation-android', 'teamstation-tvos']
      }),
      'go',
      handoff({
        devices: {
          phone: { id: 'PHONE@node-a', deviceClass: 'ios-phone', real: true },
          android: {
            id: 'PIXEL@node-a',
            deviceClass: 'android-phone',
            real: true
          },
          tv: { id: 'TV@node-a', deviceClass: 'apple-tv', real: true }
        },
        apps: {
          'teamstation-ios': 'app.example.ios',
          'teamstation-android': 'app.example.android',
          'teamstation-tvos': 'app.example.tv'
        }
      }),
      { maestro: fakeClient(calls) },
      deps
    )
    expect(result.status).equals('passed')
    expect(calls.filter(call => call.startsWith('attach'))).deep.equals([
      'attach PHONE@node-a app.example.ios',
      'attach PIXEL@node-a app.example.android',
      'attach TV@node-a app.example.tv'
    ])
    expect(buildPlatformOf('apple-tv')).equals('tvos')
    expect(buildPlatformOf('ipad')).equals('ios')
    expect(buildPlatformOf('android-tablet')).equals('android')
  })

  it('names the platforms it attaches by', function () {
    expect(platformOf('ipad')).equals('ios')
    expect(platformOf('android-tablet')).equals('android')
    expect(platformOf('web')).equals(undefined)
  })
})

describe('the needs vocabulary', function () {
  it('takes stream-publisher and rtmp-bench as pool services, and tv-picture and memory-profiling as real-only features', function () {
    const spec = specWith(async () => undefined, {
      stack: 'none',
      services: ['stream-publisher', 'rtmp-bench'],
      surfaces: {
        'ios-app': {
          devices: [
            {
              role: 'tv',
              needs: ['apple-tv', 'tv-picture'],
              simulator: 'allowed'
            },
            {
              role: 'phone',
              needs: ['ios-phone', 'memory-profiling'],
              simulator: 'allowed'
            }
          ]
        }
      }
    })
    const needs = normalizedNeeds(spec)
    expect(needs.stack).equals('isolated')
    expect(needs.services).deep.equals(['stream-publisher', 'rtmp-bench'])
    expect(
      needs.surfaces['ios-app']!.devices.map(role => role.simulator)
    ).deep.equals(['never', 'never'])
    expect(
      needProblems({
        surfaces: {},
        services: ['stream-publisher', 'rtmp-bench']
      })
    ).deep.equals([])
  })

  it('maps an old spec, stack none with tess-model, to isolated with real-model', function () {
    // real-model.integration.ts as it was before M4 converted it.
    const spec = {
      ...loadSpec('e2e/tests/assistant/chat/real-model.integration.ts', ROOT),
      stack: 'none' as const,
      services: ['tess-model']
    }
    const needs = normalizedNeeds(spec)
    expect(needs.stack).equals('isolated')
    expect(needs.services).deep.equals(['real-model'])
    const surface = Object.keys(
      needs.surfaces
    )[0] as keyof typeof needs.surfaces
    const given: Handoff = {
      surface,
      devices: Object.fromEntries(
        (needs.surfaces[surface]?.devices ?? []).map(role => [
          role.role,
          { id: 'D', deviceClass: 'ios-phone', real: true }
        ])
      ),
      apps: Object.fromEntries(needs.apps.map(kind => [kind, 'app.x'])),
      browser: { daemon: 'local', placement: 'droplet' },
      stack: { kind: 'isolated', origin: 'o', services: ['real-model'] },
      secrets: Object.fromEntries(needs.secrets.map(name => [name, 'v'])),
      aiBudgetUsd: 0,
      runDir: '/nowhere'
    }
    expect(handoffProblem(needs, given)).equals(undefined)
  })

  it('maps the old fields: seat to isolated, smtp to mail-capture, api and web dropped, a role without simulator to never', function () {
    const needs = normalizedNeeds(
      specWith(async () => undefined, {
        stack: 'seat',
        services: ['api', 'web', 'smtp', 'reverse-proxy']
      })
    )
    expect(needs.stack).equals('isolated')
    expect(needs.services).deep.equals(['mail-capture', 'reverse-proxy'])
    expect(
      needs.surfaces['ios-app']?.devices.map(role => role.simulator)
    ).deep.equals(['never', 'never'])
    expect(mapService('dictation-model')).equals('dictation-model')
    const dictation = normalizedNeeds(
      specWith(async () => undefined, {
        stack: 'isolated',
        services: ['real-dictation']
      })
    )
    expect(dictation.stack).equals('isolated')
    expect(dictation.services).deep.equals(['real-dictation'])
    const maps = normalizedNeeds(
      specWith(async () => undefined, {
        stack: 'none',
        services: ['google-maps']
      })
    )
    expect(maps.stack).equals('isolated')
    expect(maps.services).deep.equals(['google-maps'])
    expect(mapService('web')).equals(undefined)
    const none = normalizedNeeds(
      specWith(async () => undefined, { stack: 'none', services: [] })
    )
    expect(none.stack).equals('none')
  })

  it('keeps allowed for a role that says so, but never with camera, push or gpu', function () {
    const needs = normalizedNeeds(
      specWith(async () => undefined, {
        surfaces: {
          'android-app': {
            devices: [
              {
                role: 'a',
                needs: ['android-phone'],
                hardware: 'none',
                simulator: 'allowed'
              },
              {
                role: 'b',
                needs: ['android-phone', 'camera'],
                hardware: 'none',
                simulator: 'allowed'
              }
            ]
          },
          'web-chromium': {
            devices: [],
            browser: { role: 'browser', needs: ['video'], codecs: ['hevc'] }
          }
        }
      })
    )
    expect(
      needs.surfaces['android-app']?.devices.map(role => role.simulator)
    ).deep.equals(['allowed', 'never'])
    expect(needs.surfaces['web-chromium']?.browser?.placement).equals('mac')
  })

  it('adds a scenario’s declared features to its roles, and answers the spec’s own needs without one', function () {
    const spec = specWith(async () => undefined, {
      surfaces: {
        'ios-app': {
          devices: [
            { role: 'coach', needs: ['ios-phone'], simulator: 'allowed' },
            { role: 'player', needs: ['ios-phone'], simulator: 'allowed' }
          ]
        }
      },
      scenarios: { go: async () => undefined, look: async () => undefined },
      scenarioNeeds: { go: ['network-shaping'], look: ['appearance'] }
    })
    const own = normalizedNeeds(spec)
    expect(own.surfaces['ios-app']?.devices).deep.equals([
      { role: 'coach', needs: ['ios-phone'], simulator: 'allowed' },
      { role: 'player', needs: ['ios-phone'], simulator: 'allowed' }
    ])
    expect(own.scenarioNeeds).deep.equals({
      go: ['network-shaping'],
      look: ['appearance']
    })
    // A copy: the answer cannot change the spec.
    own.scenarioNeeds.go.push('gpu')
    expect(spec.scenarioNeeds?.go).deep.equals(['network-shaping'])
    expect(
      normalizedNeeds(spec, 'go').surfaces['ios-app']?.devices
    ).deep.equals([
      {
        role: 'coach',
        needs: ['ios-phone', 'network-shaping'],
        simulator: 'never'
      },
      {
        role: 'player',
        needs: ['ios-phone', 'network-shaping'],
        simulator: 'never'
      }
    ])
    expect(
      normalizedNeeds(spec, 'look').surfaces['ios-app']?.devices
    ).deep.equals([
      {
        role: 'coach',
        needs: ['ios-phone', 'appearance'],
        simulator: 'allowed'
      },
      {
        role: 'player',
        needs: ['ios-phone', 'appearance'],
        simulator: 'allowed'
      }
    ])
    // A spec without the map answers an empty one, with or without a scenario.
    const plain = specWith(async () => undefined)
    expect(normalizedNeeds(plain).scenarioNeeds).deep.equals({})
    expect(normalizedNeeds(plain, 'go')).deep.equals(normalizedNeeds(plain))
  })

  it('checks scenarioNeeds when given, and a call without scenarios or the map stays clean', function () {
    const surfaces = {
      'ios-app': {
        devices: [
          {
            role: 'coach',
            needs: ['ios-phone'],
            simulator: 'never' as const
          }
        ]
      }
    }
    expect(needProblems({ surfaces, services: [] })).deep.equals([])
    expect(
      needProblems({
        surfaces,
        services: [],
        scenarios: { go: async () => undefined },
        scenarioNeeds: { go: ['network-shaping'] }
      })
    ).deep.equals([])
    expect(
      needProblems({
        surfaces,
        services: ['carrier-pigeon'],
        scenarios: { go: async () => undefined },
        scenarioNeeds: { go: ['ipad'], gone: ['appearance'] }
      })
    ).deep.equals([
      'scenarioNeeds "go": "ipad" is a device class, not a feature',
      'scenarioNeeds: "gone" names no scenario',
      'unknown service "carrier-pigeon"'
    ])
  })

  it('names a disabled entry that names no scenario, and hands the disabled reasons on in the needs', function () {
    const off = {
      issue: 'https://github.com/TeamStationApp/teamstation/issues/626',
      reason: 'inert'
    }
    expect(
      needProblems({
        surfaces: {},
        services: [],
        scenarios: { go: async () => undefined },
        disabled: { go: off, gone: off }
      })
    ).deep.equals(['disabled: "gone" names no scenario'])
    expect(
      normalizedNeeds(
        specWith(async () => undefined, { disabled: { go: off } })
      ).disabled
    ).deep.equals({
      go: 'disabled: known app bug #626 (https://github.com/TeamStationApp/teamstation/issues/626): inert'
    })
    expect(
      normalizedNeeds(specWith(async () => undefined)).disabled
    ).deep.equals({})
  })

  it('leaves a surface-scoped disable out of the needs, and names a surface the spec does not run on', function () {
    const scoped = {
      ...appBug(242, 'held'),
      surfaces: ['web-safari-ios' as const]
    }
    expect(
      normalizedNeeds(
        specWith(async () => undefined, { disabled: { go: scoped } })
      ).disabled
    ).deep.equals({})
    expect(
      needProblems({
        surfaces: { 'web-chromium': { devices: [] } },
        services: [],
        scenarios: { go: async () => undefined },
        disabled: { go: scoped }
      })
    ).deep.equals([
      'disabled: "go" names web-safari-ios, which it does not run on'
    ])
    // An empty list switches nothing off while the row still says disabled.
    expect(
      needProblems({
        surfaces: { 'web-chromium': { devices: [] } },
        services: [],
        scenarios: { go: async () => undefined },
        disabled: { go: { ...scoped, surfaces: [] } }
      })
    ).deep.equals([
      'disabled: "go" lists no surfaces; leave `surfaces` out to switch it off everywhere'
    ])
  })

  it("still validates 'seat' and the old service names in M2", function () {
    expect(
      needProblems({
        surfaces: {
          'ios-app': {
            devices: [{ role: 'r', needs: ['ios'], hardware: 'required' }]
          }
        },
        services: ['api', 'web', 'smtp', 'tess-model', 'mail-capture']
      })
    ).deep.equals([])
    expect(
      needProblems({ surfaces: {}, services: ['carrier-pigeon'] })
    ).deep.equals(['unknown service "carrier-pigeon"'])
  })
})

describe('compare: ai checkpoints', function () {
  let scratch: string
  before(function () {
    scratch = mkdtempSync(join(tmpdir(), 'ai-checkpoint-test-'))
  })
  after(function () {
    rmSync(scratch, { recursive: true, force: true })
  })

  const answer = (
    verdict: 'pass' | 'fail' | 'unsure',
    confidence: number,
    costUsd = 0.01
  ): Record<string, unknown> => ({
    verdict,
    confidence,
    model: 'claude-haiku-5-5',
    escalations: [{ model: 'jev-1.14.0', verdict: 'unsure' }],
    observed: `the screen, ${verdict}`,
    costUsd
  })

  function checkpoints(
    authoritative: boolean,
    budget = new Budget(1)
  ): Checkpoints {
    return new Checkpoints({
      scenarioId: 'a/b/c#d',
      surface: 'ios-app',
      runDir: join(scratch, `run-${Math.random()}`),
      root: scratch,
      settings: {},
      serverErrors: async () => undefined,
      alone: true,
      worldIds: () => [],
      ai: { budget, authoritative }
    })
  }

  /** A device whose assertWithAI resolves as the real client does: the answer in the step's data. */
  function device(
    replies: Array<Record<string, unknown>>,
    asked: Array<Record<string, unknown>>
  ): any {
    return {
      hierarchy: async () => ({ text: 'Home' }),
      screenshot: async () => new Uint8Array([1]),
      state: async () => ({}),
      assertWithAI: async (options: Record<string, unknown>) => {
        asked.push(options)
        return { success: true, data: replies.shift() }
      }
    }
  }

  const target = (d: any): any => ({
    device: d,
    deviceClass: 'ios-device',
    consoleSeen: 0
  })

  it('passes a pass, and keeps the whole answer in record.ai', async function () {
    const asked: Array<Record<string, unknown>> = []
    const run = checkpoints(false)
    await run.check(
      'home',
      { compare: 'ai', prompt: 'The home screen lists the team' },
      target(device([answer('pass', 0.9)], asked))
    )
    expect(run.records[0].ask).deep.include({
      verdict: 'pass',
      question: 'The home screen lists the team',
      model: 'claude-haiku-5-5',
      costUsd: 0.01
    })
    expect(run.records[0].ai?.confidence).equals(0.9)
    expect(asked[0].assertion).equals('The home screen lists the team')
  })

  it('makes unsure needs-review, a fail below the bar needs-review, and a fail at the bar failed', async function () {
    const asked: Array<Record<string, unknown>> = []
    const below = checkpoints(false)
    await below.check(
      'a',
      { compare: 'ai', prompt: 'p' },
      target(device([answer('unsure', 0.5)], asked))
    )
    await below.check(
      'b',
      { compare: 'ai', prompt: 'p' },
      target(device([answer('fail', 0.95)], asked))
    )
    expect(below.records.map(row => row.ask?.verdict)).deep.equals([
      'needs-review',
      'needs-review'
    ])
    expect(below.records[1].ask?.detail).contains('not reached the bar')
    const { statusFromCheckpoints } = await import('./checkpoint')
    expect(statusFromCheckpoints(below.records).status).equals('needs-review')

    const at = checkpoints(true)
    await at.check(
      'c',
      { compare: 'ai', prompt: 'p' },
      target(device([answer('fail', 0.95)], asked))
    )
    expect(at.records[0].ask?.verdict).equals('fail')
    expect(statusFromCheckpoints(at.records).status).equals('failed')
  })

  it('hands assertWithAI an earlier screen of the run as its reference, and refuses one outside the run', async function () {
    const asked: Array<Record<string, unknown>> = []
    const run = checkpoints(false)
    const runDir = (run as any).env.runDir as string
    const earlier = join(runDir, 'artifacts', 'before.png')
    mkdirSync(dirname(earlier), { recursive: true })
    writeFileSync(earlier, 'png')
    await run.check(
      'after',
      {
        compare: 'ai',
        prompt: 'One more line than the reference',
        reference: earlier
      },
      target(device([answer('pass', 0.9)], asked))
    )
    expect(asked[0].reference).equals(earlier)
    expect(run.records[0].ask?.reference).equals('artifacts/before.png')

    await run.check(
      'alone',
      { compare: 'ai', prompt: 'p' },
      target(device([answer('pass', 0.9)], asked))
    )
    expect(asked[1]).not.have.property('reference')
    expect(run.records[1].ask).not.have.property('reference')

    const outside = join(scratch, 'outside.png')
    writeFileSync(outside, 'png')
    for (const reference of [
      outside,
      join(runDir, 'artifacts', 'missing.png'),
      join(runDir, 'artifacts', 'before.txt')
    ]) {
      if (reference.endsWith('.txt')) writeFileSync(reference, 'text')
      let message = 'no error'
      try {
        await run.check(
          'x',
          { compare: 'ai', prompt: 'p', reference },
          target(device([answer('pass', 0.9)], asked))
        )
      } catch (error) {
        message = `${(error as Error).constructor.name}: ${(error as Error).message}`
      }
      expect(message).contains('HarnessError')
      expect(message).contains('is not an image under the run directory')
    }
    expect(asked).length(2)
  })

  it("lowers the second call's budgetUsd by the first call's costUsd", async function () {
    const asked: Array<Record<string, unknown>> = []
    const budget = new Budget(1)
    const run = checkpoints(false, budget)
    const d = device(
      [answer('pass', 0.9, 0.25), answer('pass', 0.9, 0.5)],
      asked
    )
    await run.check('a', { compare: 'ai', prompt: 'p' }, target(d))
    await run.check('b', { compare: 'ai', prompt: 'p' }, target(d))
    expect(asked.map(row => row.budgetUsd)).deep.equals([1, 0.75])
    expect(budget.spentUsd).equals(0.75)
  })

  it('reads a bare answer too, and is a harness error for no verdict, no prompt or a failed call', async function () {
    const run = checkpoints(false)
    const bare: any = {
      hierarchy: async () => ({ text: 'Home' }),
      screenshot: async () => new Uint8Array([1]),
      state: async () => ({}),
      assertWithAI: async () => answer('pass', 0.8)
    }
    await run.check('a', { compare: 'ai', prompt: 'p' }, target(bare))
    expect(run.records[0].ask?.verdict).equals('pass')
    const broken = async (spec: any, overrides: any): Promise<string> => {
      try {
        await run.check('x', spec, target({ ...bare, ...overrides }))
      } catch (error) {
        return (
          (error as Error).constructor.name + ': ' + (error as Error).message
        )
      }
      return 'no error'
    }
    expect(await broken({ compare: 'ai' }, {})).contains('needs a prompt')
    expect(
      await broken(
        { compare: 'ai', prompt: 'p' },
        { assertWithAI: async () => ({ data: {} }) }
      )
    ).contains('no verdict')
    expect(
      await broken(
        { compare: 'ai', prompt: 'p' },
        {
          assertWithAI: async () => {
            throw new Error('no screenshot')
          }
        }
      )
    ).contains('HarnessError: Checkpoint "x": assertWithAI: no screenshot')
    expect(
      await broken({ compare: 'ai', prompt: 'p' }, { assertWithAI: undefined })
    ).contains('has no assertWithAI')
  })

  it('compares the golden of a checkpoint with golden and no compare, and nothing for one with neither', async function () {
    const goldensDir = join(scratch, 'goldens')
    // The first checkpoint's golden is in the directory; the third's is not.
    const golden = join(
      goldensDir,
      'a/b/c#d/with-golden/ios-app@ios-device.png'
    )
    mkdirSync(dirname(golden), { recursive: true })
    writeFileSync(golden, 'golden')
    const shots: unknown[] = []
    const d: any = {
      hierarchy: async () => ({ text: 'Home' }),
      screenshot: async () => new Uint8Array([1]),
      state: async () => ({}),
      assertScreenshot: async (options: unknown) => {
        shots.push(options)
        return { data: { matchPercentage: 100 } }
      }
    }
    const run = new Checkpoints({
      scenarioId: 'a/b/c#d',
      surface: 'ios-app',
      runDir: join(scratch, 'compare-run'),
      root: scratch,
      settings: {},
      serverErrors: async () => undefined,
      alone: true,
      worldIds: () => [],
      goldensDir
    })
    await run.check('with-golden', { golden: {} }, target(d))
    await run.check(
      'with-neither',
      { expect: [] },
      target({ ...d, assertVisible: async () => undefined })
    )
    await run.check('compare-golden', { compare: 'golden' }, target(d))
    expect(shots.length).equals(2)
    expect(run.records[0].visual?.verdict).equals('pass')
    expect(run.records[1].visual).equals(undefined)
    expect(run.records[2].visual?.verdict).equals('unbaselined')
    expect((shots[0] as { path: string }).path).equals(
      join(goldensDir, 'a/b/c#d/with-golden/ios-app@ios-device.png')
    )
  })

  it('answers needs-review with no AI runtime, as under run.ts', async function () {
    const run = new Checkpoints({
      scenarioId: 'a/b/c#d',
      surface: 'ios-app',
      runDir: join(scratch, 'no-ai'),
      root: scratch,
      settings: {},
      serverErrors: async () => undefined,
      alone: true,
      worldIds: () => []
    })
    await run.check(
      'a',
      { compare: 'ai', prompt: 'p' },
      target({
        hierarchy: async () => ({ text: 'Home' }),
        screenshot: async () => new Uint8Array([1]),
        state: async () => ({})
      })
    )
    expect(run.records[0].ask?.verdict).equals('needs-review')
  })
})

describe('the fault-detection row', function () {
  it('is the same row detect.ts built, from detectRow.ts', function () {
    const result: RunResult = {
      scenario: 's',
      surface: 'web-chromium',
      ref: 'r',
      deviceClass: 'd',
      status: 'failed',
      durationMs: 1,
      costUsd: 0,
      degradations: [],
      checkpoints: [
        { id: 'c', basis: 'MEASURED', expect: 'pass', readBack: 'fail' }
      ]
    }
    const row = detectRow(
      result,
      { scenario: 's', surface: 'web-chromium', fault: 'not-saved' },
      new Date('2026-11-26T00:00:00Z')
    )
    expect(row).deep.equals({
      kind: 'detect',
      at: '2026-11-26T00:00:00.000Z',
      scenario: 's',
      surface: 'web-chromium',
      fault: 'not-saved',
      ref: 'r',
      caught: true,
      caughtBy: 'read-back',
      expectedLayer: true,
      status: 'failed'
    })
    expect(
      caughtByLayer({ ...result, checkpoints: [], failureKind: 'crash' })
    ).equals('test-crash')
    expect(
      detectRow(
        { ...result, checkpoints: [], failureKind: 'crash' },
        {
          scenario: 's',
          surface: 'web-chromium',
          fault: 'api-500'
        }
      ).caught
    ).equals(false)
    expect(
      caughtByLayer(
        { ...result, checkpoints: [], serverErrors: [{}] },
        'api-500'
      )
    ).equals('invariant')
  })
})

describe('defineSplash under the harness', function () {
  const target = {
    platform: 'ios' as const,
    statusBar: 54,
    name: 'phone'
  }
  const spec = defineSplash({
    behaviour: 'phone-launch-test',
    title: 't',
    surface: 'ios-app',
    needs: ['ios-phone'],
    covers: ['x'],
    target,
    scenarios: {
      launch: async (_ctx, device, given) => {
        await device.launchApp({ appId: given.appId })
      }
    }
  })

  function context(calls: string[], statusBar: (mode: string) => void): any {
    const device = {
      launchApp: async (options: { appId: string }) => {
        calls.push(`launch ${options.appId}`)
      },
      setStatusBar: async (options: { mode: string }) => {
        calls.push(`status bar ${options.mode}`)
        statusBar(options.mode)
      }
    }
    return {
      attach: async (_role: string, options: { appId: string }) => {
        calls.push(`attach ${options.appId}`)
        return device
      },
      app: (kind: string) => `caller.${kind}`
    }
  }

  it("attaches and launches ctx.app('teamstation-ios'), with a demo status bar given back", async function () {
    const calls: string[] = []
    await spec.scenarios.launch(context(calls, () => undefined))
    expect(calls).deep.equals([
      'attach caller.teamstation-ios',
      'status bar demo',
      'launch caller.teamstation-ios',
      'status bar live'
    ])
    expect(
      targetFor(
        context([], () => undefined),
        {
          ...target,
          platform: 'android'
        }
      ).appId
    ).equals('caller.teamstation-android')
  })

  it('goes on where a physical iPhone has no status bar override, and fails on anything else', async function () {
    const calls: string[] = []
    await spec.scenarios.launch(
      context(calls, () => {
        throw new Error(
          'UNSUPPORTED: status bar override on a physical iOS device'
        )
      })
    )
    expect(calls).contains('launch caller.teamstation-ios')
    let failed = ''
    try {
      await spec.scenarios.launch(
        context([], () => {
          throw new Error('device gone')
        })
      )
    } catch (error) {
      failed = (error as Error).message
    }
    expect(failed).equals('device gone')
  })
})

/** Node's fetch failing as undici does: "fetch failed", the real error its cause. */
function fetchFailed(code: string, message: string): TypeError {
  return new TypeError('fetch failed', {
    cause: Object.assign(new Error(message), { code })
  })
}

describe('the stack control client', function () {
  it('calls each control route with the token, and names a refusal', async function () {
    const seen: string[] = []
    const fetchFn = (async (url: string, init: any) => {
      seen.push(`${String(init.method)} ${url}`)
      if (url.endsWith('nope')) return new Response('gone', { status: 404 })
      if (url.includes('errors')) {
        return new Response(JSON.stringify({ errors: [{ status: 500 }] }))
      }
      if (url.includes('api-log')) {
        return new Response(
          JSON.stringify({ lines: [{ at: 6, text: 'worker 1 listening' }] })
        )
      }
      return new Response('{}')
    }) as unknown as typeof fetch
    const control = stackControl(
      { url: 'https://s/__e2e', token: 't' },
      fetchFn
    )
    await control.rateLimits()
    await control.restartApi()
    await control.valkey('scoreboard:g 1')
    await control.store('down')
    expect(await control.serverLog(5)).deep.equals([{ status: 500 }])
    expect(await control.apiLog!(6)).deep.equals([
      { at: 6, text: 'worker 1 listening' }
    ])
    await control.jev.read()
    await control.jev.set({ passThrough: true })
    await control.remux({ id: 1 })
    await control.mail('a+b@example.test', 7)
    await control.push(8)
    await control.pages.script({ '/x': { type: 'text/html', body: 'x' } })
    await control.pages.requests(9)
    await control.sql('SELECT 1')
    await control.sql('SELECT $1', [2])
    await control.call('GET', '/model/calls')
    expect(seen).deep.equals([
      'POST https://s/__e2e/rate-limits',
      'POST https://s/__e2e/restart-api',
      'GET https://s/__e2e/valkey?key=scoreboard%3Ag%201',
      'POST https://s/__e2e/store',
      'GET https://s/__e2e/errors?since=5',
      'GET https://s/__e2e/api-log?since=6',
      'GET https://s/__e2e/jev',
      'PUT https://s/__e2e/jev',
      'POST https://s/__e2e/remux',
      'GET https://s/__e2e/mail?to=a%2Bb%40example.test&since=7',
      'GET https://s/__e2e/push?since=8',
      'PUT https://s/__e2e/pages',
      'GET https://s/__e2e/pages/requests?since=9',
      'POST https://s/__e2e/sql',
      'POST https://s/__e2e/sql',
      'GET https://s/__e2e/model/calls'
    ])
    const nope = stackControl(
      { url: 'https://s/', token: 't' },
      async () => new Response('gone', { status: 404 })
    )
    let message = ''
    try {
      await nope.push(0)
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).equals(
      "the stack's control answered GET push?since=0 with 404: gone"
    )
  })

  it('waits out a remux that encodes inside the request, and gives up other calls sooner', async function () {
    // A stack that takes 60 ms to answer anything, and drops a call whose
    // client gave up, as a socket closed under it would.
    const fetchFn = (async (_url: string, init: RequestInit) =>
      await new Promise<Response>((resolve, reject) => {
        const answer = setTimeout(() => {
          resolve(new Response('{}'))
        }, 60)
        init.signal?.addEventListener('abort', () => {
          clearTimeout(answer)
          reject(init.signal?.reason)
        })
      })) as unknown as typeof fetch
    const control = stackControl({ url: 'https://s/', token: 't' }, fetchFn, {
      default: 20,
      remux: 500
    })
    expect(
      await control.remux({ action: 'singleFile', seconds: 600 })
    ).deep.equals({})
    // Reached through the generic route too.
    expect(await control.call('POST', '/remux', { action: 'x' })).deep.equals(
      {}
    )
    let message = ''
    try {
      await control.seed('world')
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).match(/timeout|aborted/i)
    // The real limits: remux outlasts the stack's own 20-minute FFmpeg limit.
    expect(CONTROL_TIMEOUTS_MS.default).equals(120_000)
    expect(CONTROL_TIMEOUTS_MS.remux).greaterThan(20 * 60_000)
  })

  it('sends a call again that never reached the stack, as on a stack whose CPUs are all encoding', async function () {
    const sent: string[] = []
    let stalls = 2
    const stalling = (async (url: string, init: any) => {
      sent.push(`${String(init.method)} ${url}`)
      if (stalls-- > 0)
        throw fetchFailed('UND_ERR_CONNECT_TIMEOUT', 'Connect Timeout Error')
      return new Response('{}')
    }) as unknown as typeof fetch
    const control = stackControl(
      { url: 'https://s/', token: 't' },
      stalling,
      undefined,
      [1, 1]
    )
    await control.rateLimits()
    expect(sent).deep.equals(Array(3).fill('POST https://s/rate-limits'))
    // A third stall, with no wait left: it fails, its cause named.
    stalls = 3
    sent.length = 0
    let message = ''
    try {
      await control.seed('world')
    } catch (error) {
      message = (error as Error).message
    }
    expect(sent).has.length(3)
    expect(message).equals(
      'fetch failed (UND_ERR_CONNECT_TIMEOUT: Connect Timeout Error)'
    )
  })

  it('reads again after a lost connection, and never writes twice', async function () {
    const sent: string[] = []
    let resets = 1
    const resetting = (async (url: string, init: any) => {
      sent.push(`${String(init.method)} ${url}`)
      if (resets-- > 0) throw fetchFailed('ECONNRESET', 'socket hang up')
      return new Response(JSON.stringify({ errors: [] }))
    }) as unknown as typeof fetch
    const control = stackControl(
      { url: 'https://s/', token: 't' },
      resetting,
      undefined,
      [1, 1]
    )
    expect(await control.serverLog(5)).deep.equals([])
    expect(sent).deep.equals([
      'GET https://s/errors?since=5',
      'GET https://s/errors?since=5'
    ])
    // A write whose connection went may have been done: it fails at once.
    resets = 1
    sent.length = 0
    let failed = false
    try {
      await control.setFault('api-500')
    } catch {
      failed = true
    }
    expect(failed).equals(true)
    expect(sent).deep.equals(['PUT https://s/fault'])
  })

  it("sends a scenario's own requests again when they never reached the stack, while any scenario runs", async function () {
    const plain = globalThis.fetch
    let stalls = 1
    const sent: string[] = []
    const stalling = (async (url: string) => {
      sent.push(url)
      if (stalls-- > 0)
        throw fetchFailed('UND_ERR_CONNECT_TIMEOUT', 'Connect Timeout Error')
      return new Response('{}')
    }) as unknown as typeof fetch
    globalThis.fetch = stalling
    try {
      // Two scenarios at once in one sweep: the wrapper stays until the last ends.
      const first = holdScenarioFetch([1])
      const second = holdScenarioFetch([1])
      expect(globalThis.fetch).not.equals(stalling)
      expect((await fetch('https://s/api/v1/me')).status).equals(200)
      expect(sent).deep.equals(['https://s/api/v1/me', 'https://s/api/v1/me'])
      first()
      first()
      expect(globalThis.fetch).not.equals(stalling)
      second()
      expect(globalThis.fetch).equals(stalling)
    } finally {
      globalThis.fetch = plain
    }
  })

  it('navigates a browser session once more when Chrome never reached the stack, and only then', async function () {
    const opened: string[] = []
    let failures = [
      new Error(
        'openBrowser: Failed to open https://s/games/g1 (net::ERR_TIMED_OUT)'
      )
    ]
    const m: any = {
      openLink: async ({ link }: { link: string }) => {
        opened.push(link)
        const next = failures.shift()
        if (next != null) throw next
      }
    }
    retryNavigation(m, 1)
    await m.openLink({ link: 'https://s/games/g1' })
    expect(opened).deep.equals(['https://s/games/g1', 'https://s/games/g1'])
    // What a mesh browser shows for an address it cannot reach.
    opened.length = 0
    failures = [new Error('net::ERR_SOCKS_CONNECTION_FAILED')]
    await m.openLink({ link: 'https://s/games/g1' })
    expect(opened).has.length(2)
    // A refused connection is retried too; a page that answered with an error is not.
    opened.length = 0
    failures = [
      new Error('net::ERR_CONNECTION_RESET'),
      new Error('net::ERR_CONNECTION_RESET')
    ]
    let failure = ''
    await m.openLink({ link: 'https://s/x' }).catch((error: unknown) => {
      failure = (error as Error).message
    })
    expect([opened.length, failure]).deep.equals([
      2,
      'net::ERR_CONNECTION_RESET'
    ])
    opened.length = 0
    failures = [new Error('Element not found: Sign in')]
    await m.openLink({ link: 'https://s/y' }).catch(() => undefined)
    expect(opened).has.length(1)
  })

  it('names the cause of a request that got no answer, and not its token', async function () {
    const control = stackControl(
      { url: 'https://s/', token: 'secret-token' },
      async () => {
        throw fetchFailed('ECONNRESET', 'socket hang up')
      }
    )
    let message = ''
    try {
      await control.seed('world')
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).equals('fetch failed (ECONNRESET: socket hang up)')
  })
})

describe('defineHarness', function () {
  it('answers the spec it is given, typed for runScenario alone', function () {
    const base = specWith(async () => undefined)
    const spec: HarnessSpec = defineHarness({
      ...base,
      scenarios: {
        go: async ctx => {
          ctx.app('teamstation-ios')
        }
      }
    })
    expect(spec.id).equals(base.id)
  })
})

describe("a stack control that keeps a run's request rules", function () {
  const refusal = (method: string, route: string, status: number): Error =>
    new Error(`the stack's control answered ${method} ${route} with ${status}`)

  it('deletes each rule still kept, forgets one deleted or cleared, and counts a 404 as gone', async function () {
    const calls: string[] = []
    let next = 0
    const inner = {
      call: async (method: string, route: string) => {
        calls.push(`${method} ${route}`)
        if (method === 'PUT') return { rule: { id: `r${++next}` } }
        if (route === 'rules/r4') throw refusal(method, route, 404)
        return {}
      }
    } as unknown as StackControl
    const { control, clearRules } = keptRules(inner)
    await control.call('PUT', 'rules', {})
    await control.call('PUT', 'rules', {})
    await control.call('DELETE', 'rules/r1')
    await control.call('GET', 'rules')
    calls.length = 0
    await clearRules()
    expect(calls).deep.equals(['DELETE rules/r2'])
    await control.call('PUT', 'rules', {})
    await control.call('DELETE', 'rules')
    await control.call('PUT', 'rules', {})
    calls.length = 0
    await clearRules()
    await clearRules()
    expect(calls).deep.equals(['DELETE rules/r4'])
  })

  it('rethrows a failed delete after trying the rest, and tries it again next time', async function () {
    const calls: string[] = []
    let next = 0
    let stuck = true
    const inner = {
      call: async (method: string, route: string) => {
        calls.push(`${method} ${route}`)
        if (method === 'PUT') return { rule: { id: `r${++next}` } }
        if (stuck && route === 'rules/r1') throw refusal(method, route, 500)
        return {}
      }
    } as unknown as StackControl
    const { control, clearRules } = keptRules(inner)
    await control.call('PUT', 'rules', {})
    await control.call('PUT', 'rules', {})
    calls.length = 0
    let thrown: unknown
    try {
      await clearRules()
    } catch (error) {
      thrown = error
    }
    expect(String(thrown)).contains('DELETE rules/r1 with 500')
    expect(calls).deep.equals(['DELETE rules/r1', 'DELETE rules/r2'])
    stuck = false
    calls.length = 0
    await clearRules()
    expect(calls).deep.equals(['DELETE rules/r1'])
  })

  it('keeps and forgets a rule by its route with a leading slash or a query', async function () {
    const calls: string[] = []
    let next = 0
    const inner = {
      call: async (method: string, route: string) => {
        calls.push(`${method} ${route}`)
        if (method === 'PUT') return { rule: { id: `r${++next}` } }
        return {}
      }
    } as unknown as StackControl
    const { control, clearRules } = keptRules(inner)
    await control.call('PUT', '/rules', {})
    await control.call('PUT', '//rules?note=1', {})
    await control.call('PUT', 'rules', {})
    await control.call('DELETE', '/rules/r3')
    calls.length = 0
    await clearRules()
    expect(calls).deep.equals(['DELETE rules/r1', 'DELETE rules/r2'])
    await control.call('PUT', '/rules', {})
    await control.call('DELETE', '/rules?all=1')
    calls.length = 0
    await clearRules()
    expect(calls).deep.equals([])
  })
})

describe('a stack control around an API restart', function () {
  const refused = (at: number, cause = 'ECONNREFUSED'): ServerError => ({
    at,
    method: 'GET',
    path: '/api/v1/me/notifications/summary',
    status: 502,
    cause
  })

  it('leaves out the 502s of the API down for a restart the scenario asked for, and keeps every other', async function () {
    let clock = 10_000
    let log: ServerError[] = []
    const inner = {
      restartApi: async () => {
        clock = 40_000
        return { restarted: 'teamstation' }
      },
      serverLog: async () => log
    } as unknown as StackControl
    const control = quietDuringRestarts(inner, () => clock)
    log = [refused(9_000)]
    expect(await control.serverLog(0)).deep.equals(log)
    expect(await control.restartApi()).deep.equals({ restarted: 'teamstation' })
    const during = [
      refused(10_000),
      refused(25_000, 'ECONNRESET'),
      refused(40_000 + RESTART_GRACE_MS)
    ]
    const counted = [
      // Before and after the window, past its grace.
      refused(10_000 - RESTART_GRACE_MS - 1),
      refused(40_000 + RESTART_GRACE_MS + 1),
      // Inside it, but not the API being down.
      { ...refused(20_000), status: 500 },
      refused(20_000, 'ETIMEDOUT'),
      { ...refused(20_000), cause: undefined }
    ]
    log = [...during, ...counted]
    expect(await control.serverLog(0)).deep.equals(counted)
  })

  it('keeps the window of a restart that fails', async function () {
    let clock = 0
    const inner = {
      restartApi: async () => {
        clock = 5_000
        throw new Error(
          "the stack's control answered POST restart-api with 504"
        )
      },
      serverLog: async () => [refused(3_000)]
    } as unknown as StackControl
    const control = quietDuringRestarts(inner, () => clock)
    let thrown: unknown
    try {
      await control.restartApi()
    } catch (error) {
      thrown = error
    }
    expect(String(thrown)).contains('504')
    expect(await control.serverLog(0)).deep.equals([])
  })
})

describe("the stack's builds", function () {
  /** A control whose `call` records each call and answers from `answer`. */
  const recording = (
    answer: (method: string, route: string, body?: unknown) => unknown
  ): { control: StackControl; calls: string[] } => {
    const calls: string[] = []
    const control = {
      call: async (method: string, route: string, body?: unknown) => {
        calls.push(
          `${method} ${route}${body === undefined ? '' : ' ' + JSON.stringify(body)}`
        )
        return answer(method, route, body)
      }
    } as unknown as StackControl
    return { control, calls }
  }
  const exclusive = { id: 'platform/harness/builds', exclusive: true }

  it('asks for a build and polls every 10 s until it is ready', async function () {
    const states = ['building', 'building', 'ready']
    const { control, calls } = recording((method, route) =>
      method === 'POST'
        ? { name: 'baseline', job: 1 }
        : { state: states.shift(), sha: 'a'.repeat(40), log: ['done'] }
    )
    const waits: number[] = []
    const builds = stackBuilds(control, exclusive, {
      sleep: async ms => {
        waits.push(ms)
      },
      clock: () => 0
    })
    const build = await builds.build('baseline', {
      ref: 'b'.repeat(40),
      api: true
    })
    expect(build).deep.equals({
      state: 'ready',
      sha: 'a'.repeat(40),
      log: ['done']
    })
    expect(calls).deep.equals([
      `POST builds {"name":"baseline","ref":"${'b'.repeat(40)}","api":true}`,
      'GET builds/baseline',
      'GET builds/baseline',
      'GET builds/baseline'
    ])
    expect(waits).deep.equals([10_000, 10_000])
  })

  it('fails with the log when the build failed', async function () {
    const { control } = recording((method, route) =>
      method === 'POST'
        ? {}
        : { state: 'failed', sha: null, log: ['npm ci', 'ERR! no'] }
    )
    const builds = stackBuilds(control, exclusive, { sleep: async () => {} })
    const error = await builds.build('age-18-18').then(
      () => undefined,
      (caught: unknown) => caught as Error
    )
    expect(error?.message).equals(
      "the stack's build age-18-18 failed:\nnpm ci\nERR! no"
    )
  })

  it('gives up after 25 minutes with the log so far', async function () {
    let now = 0
    const { control, calls } = recording((method, route) =>
      method === 'POST' ? {} : { state: 'building', sha: null, log: ['cargo'] }
    )
    const builds = stackBuilds(control, exclusive, {
      sleep: async ms => {
        now += ms
      },
      clock: () => now
    })
    const error = await builds.build('bench').then(
      () => undefined,
      (caught: unknown) => caught as Error
    )
    expect(error?.message).equals(
      "the stack's build bench was not ready in 25 minutes:\ncargo"
    )
    // Asked at 0 and every 10 s through the 25th minute.
    expect(calls.filter(call => call.startsWith('GET'))).lengthOf(151)
  })

  it('serves and restores, and says whether anything was served', async function () {
    const { control, calls } = recording(() => ({ web: 'baseline', api: null }))
    const builds = stackBuilds(control, exclusive)
    expect(builds.served()).equals(false)
    await builds.serve({ web: 'baseline' })
    expect(builds.served()).equals(true)
    await builds.serve({
      api: 'current',
      config: { chatHistoryRecoveryEnabled: false }
    })
    await builds.restore()
    expect(builds.served()).equals(false)
    expect(calls).deep.equals([
      'POST serve {"web":"baseline"}',
      'POST serve {"api":"current","config":{"chatHistoryRecoveryEnabled":false}}',
      'POST serve {"web":"current","api":"current"}'
    ])
  })

  it('restores only what was served, so a web-only serve never restarts the API', async function () {
    const web = recording(() => ({}))
    const webOnly = stackBuilds(web.control, exclusive)
    await webOnly.restore()
    expect(web.calls).deep.equals([])
    await webOnly.serve({ web: 'baseline' })
    await webOnly.restore()
    expect(webOnly.served()).equals(false)
    await webOnly.restore()
    expect(web.calls).deep.equals([
      'POST serve {"web":"baseline"}',
      'POST serve {"web":"current"}'
    ])
    const api = recording(() => ({}))
    const apiOnly = stackBuilds(api.control, exclusive)
    await apiOnly.serve({ api: 'current', config: { a: 1 } })
    expect(apiOnly.served()).equals(true)
    await apiOnly.restore()
    expect(api.calls).deep.equals([
      'POST serve {"api":"current","config":{"a":1}}',
      'POST serve {"api":"current"}'
    ])
  })

  it('refuses a serve, before any call, on a spec that is not exclusive', async function () {
    const { control, calls } = recording(() => ({}))
    const builds = stackBuilds(control, {
      id: 'platform/harness/shared',
      exclusive: false
    })
    const error = await builds.serve({ web: 'baseline' }).then(
      () => undefined,
      (caught: unknown) => caught as Error
    )
    expect(error?.message).contains(
      'platform/harness/shared: serving another build needs `exclusive: true`'
    )
    expect(calls).deep.equals([])
    expect(builds.served()).equals(false)
  })

  describe('under runScenario', function () {
    let scratch: string
    let n = 0
    before(function () {
      scratch = mkdtempSync(join(tmpdir(), 'harness-builds-'))
    })
    after(function () {
      rmSync(scratch, { recursive: true, force: true })
    })
    const webSpec = (
      scenario: HarnessSpec['scenarios'][string],
      overrides: Partial<HarnessSpec> = {}
    ): HarnessSpec =>
      defineHarness({
        id: 'platform/harness/builds',
        title: 'A fake spec for the stack builds',
        kind: 'e2e',
        covers: ['e2e/core/harness.ts'],
        stack: 'isolated',
        fixtures: [],
        exclusive: true,
        surfaces: { 'ios-app': { devices: [] } },
        services: [],
        apps: [],
        secrets: [],
        costUsd: 0,
        minutes: 1,
        guards: [],
        faults: [],
        manual: false,
        scenarios: { go: scenario },
        ...overrides
      })
    const given = (services: string[]): Handoff => ({
      surface: 'ios-app',
      devices: {},
      apps: {},
      stack: {
        kind: 'isolated',
        origin: 'https://stack.example.test',
        services,
        control: { url: 'https://stack.example.test/__e2e/', token: 't' }
      },
      secrets: {},
      aiBudgetUsd: 0,
      runDir: join(scratch, `run-${n++}`)
    })
    const fetching = (asked: string[]): typeof fetch =>
      (async (url: string, init?: RequestInit) => {
        const route = url.replace('https://stack.example.test/__e2e/', '')
        if (route.startsWith('serve') || route.startsWith('builds'))
          asked.push(
            `${init?.method ?? 'GET'} ${route} ${typeof init?.body === 'string' ? init.body : 'none'}`
          )
        return new Response(
          JSON.stringify(
            route.startsWith('builds/')
              ? { state: 'ready', sha: 'c'.repeat(40), log: [] }
              : { errors: [] }
          )
        )
      }) as unknown as typeof fetch

    it('restores what a scenario served, though the scenario threw', async function () {
      const asked: string[] = []
      const result = await runScenario(
        webSpec(async ctx => {
          await ctx.stack.builds.build('baseline', { ref: 'd'.repeat(40) })
          await ctx.stack.builds.serve({ web: 'baseline' })
          throw new Error('the old page differed')
        }),
        'go',
        given(['stack-builds']),
        { maestro: fakeClient([]) },
        { ref: 'abc1234', fetchFn: fetching(asked) }
      )
      expect(result.status).equals('failed')
      expect(asked).deep.equals([
        `POST builds {"name":"baseline","ref":"${'d'.repeat(40)}"}`,
        'GET builds/baseline none',
        'POST serve {"web":"baseline"}',
        // Only the web build was served, so the API is left running.
        'POST serve {"web":"current"}'
      ])
    })

    it('restores nothing for a scenario that served nothing', async function () {
      const asked: string[] = []
      const result = await runScenario(
        webSpec(async ctx => {
          await ctx.stack.builds.build('baseline')
        }),
        'go',
        given(['stack-builds']),
        { maestro: fakeClient([]) },
        { ref: 'abc1234', fetchFn: fetching(asked) }
      )
      expect(result.status).equals('passed')
      expect(asked).deep.equals([
        'POST builds {"name":"baseline"}',
        'GET builds/baseline none'
      ])
    })

    it('blocks a scenario that reads them on a stack without stack-builds', async function () {
      const asked: string[] = []
      const result = await runScenario(
        webSpec(async ctx => {
          await ctx.stack.builds.serve({ web: 'baseline' })
        }),
        'go',
        given([]),
        { maestro: fakeClient([]) },
        { ref: 'abc1234', fetchFn: fetching(asked) }
      )
      expect(result.status).equals('blocked')
      expect(result.reason).equals(NO_STACK_BUILDS)
      expect(asked).deep.equals([])
    })

    it('is a harness error to serve from a spec that is not exclusive', async function () {
      const asked: string[] = []
      const result = await runScenario(
        webSpec(
          async ctx => {
            await ctx.stack.builds.serve({ web: 'baseline' })
          },
          { exclusive: false }
        ),
        'go',
        given(['stack-builds']),
        { maestro: fakeClient([]) },
        { ref: 'abc1234', fetchFn: fetching(asked) }
      )
      expect(result.status).equals('harness-error')
      expect(result.reason).contains('needs `exclusive: true`')
      expect(asked).deep.equals([])
    })
  })
})

describe('emulation set on an open Mason browser, and read back', function () {
  /** A device whose page is `window`, recording each value it is set to. */
  const device = (window: Record<string, any>): { m: any; set: unknown[] } => {
    const set: unknown[] = []
    return {
      set,
      m: {
        setDeviceEmulation: async (value: unknown) => {
          set.push(value)
        },
        evalBrowserScript: async ({ script }: { script: string }) => ({
          data: await window.eval(`(async () => { ${script} })()`)
        })
      }
    }
  }
  const failure = async (run: Promise<void>): Promise<any> =>
    await run.then(
      () => undefined,
      (error: unknown) => error
    )

  it('U2 emulateMedia: sets every feature asked, and is Blocked on those the page does not match', async function () {
    const window = new JSDOM('', { runScripts: 'outside-only' })
      .window as unknown as Record<string, any>
    let refused: string[] = []
    window.matchMedia = (query: string) => ({
      matches: !refused.includes(query)
    })
    const { m, set } = device(window)
    const features = {
      'prefers-reduced-motion': 'reduce',
      'prefers-contrast': 'more',
      'prefers-color-scheme': 'dark',
      'forced-colors': 'active'
    } as const
    await emulateMedia(m, features)
    expect(set).deep.equals([{ mediaFeatures: features }])
    refused = ['(prefers-contrast: more)', '(forced-colors: active)']
    const error = await failure(emulateMedia(m, features))
    expect(error).instanceOf(BlockedError)
    expect(error.message).equals(
      'mason-gap:browser-emulation: setDeviceEmulation did not set (prefers-contrast: more), (forced-colors: active)'
    )
  })

  it('U2 emulateSafeArea: sets four sides, reads them from an element it removes, and is Blocked on others', async function () {
    const window = new JSDOM('', { runScripts: 'outside-only' })
      .window as unknown as Record<string, any>
    let probed = 0
    window.getComputedStyle = (element: { isConnected: boolean }) => {
      expect(element.isConnected).equals(true)
      probed++
      return {
        paddingTop: '30px',
        paddingRight: '0px',
        paddingBottom: '21px',
        paddingLeft: '0px'
      }
    }
    const { m, set } = device(window)
    await emulateSafeArea(m, { top: 30, bottom: 21 })
    expect(set).deep.equals([
      { safeAreaInsets: { top: 30, right: 0, bottom: 21, left: 0 } }
    ])
    const error = await failure(emulateSafeArea(m, {}))
    expect(error).instanceOf(BlockedError)
    expect(error.message).equals(
      'mason-gap:browser-emulation: setDeviceEmulation did not set the safe-area insets (top, right, bottom, left: asked [0,0,0,0], the page reads [30,0,21,0])'
    )
    expect(probed).equals(2)
    expect(window.document.querySelectorAll('div').length).equals(0)
    m.evalBrowserScript = async () => ({})
    expect((await failure(emulateSafeArea(m, {}))).message).includes(
      'the page reads nothing'
    )
  })
})
