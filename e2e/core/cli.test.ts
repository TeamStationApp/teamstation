import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { COMMANDS, main, needsOf, unknownCommand } from './cli'
import type { MachineRemote } from './machine'
import { buildManifest } from './manifest'
import { BlockedError, HarnessError } from './result'

async function failure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
  } catch (error) {
    return error
  }
  throw new Error('expected a failure')
}

describe('the commands that moved to teamstation-devops', function () {
  it('runs no spec: a removed command names the devops runner, before reading its options', async function () {
    expect([...COMMANDS]).deep.equals([
      'manifest',
      'list',
      'needs',
      'dump',
      'validate',
      'select',
      'scorecard',
      'judge-eval',
      'judge-corpus'
    ])
    for (const argv of [
      [
        'run',
        'streaming/targeted/gap-seek#paused',
        '--surface',
        'web-chromium'
      ],
      ['run', 'streaming/targeted/gap-seek#paused', '--stack', 'e2e-01'],
      ['stack', 'list'],
      ['stack', 'up', '--for', 'streaming/basic/four-synthetic#scrub'],
      ['stack', 'attach', 'handle.json'],
      ['prepare', '--app', 'x', '--device', 'y'],
      ['detect', 'a/b/c#d', '--fault', 'api-500'],
      ['freeze', '--out', 'x.json'],
      ['coverage-merge', 'dir', '--out', 'x.json'],
      ['plan'],
      ['run-many'],
      ['golden'],
      []
    ]) {
      const error = await failure(async () => await main(argv))
      expect(error, argv.join(' ')).instanceOf(Error)
      expect(error, argv.join(' ')).not.instanceOf(BlockedError)
      expect((error as Error).message, argv.join(' ')).equals(
        unknownCommand(argv[0])
      )
    }
    expect(unknownCommand('run')).equals(
      'Unknown command "run": TeamStation runs no spec; run one through teamstation-devops: npm run e2e -- run <this checkout>/e2e/tests/<category>/<feature>/<behaviour>.e2e.ts [--scenario s] [--surface s]'
    )
    // With no command, the kept commands are listed before the devops runner's.
    expect(unknownCommand(undefined)).equals(
      'usage: npm run -s e2e -- manifest | list | needs | dump | validate | select | scorecard | judge-eval | judge-corpus (e2e/README.md). TeamStation runs no spec; run one through teamstation-devops: npm run e2e -- run <this checkout>/e2e/tests/<category>/<feature>/<behaviour>.e2e.ts [--scenario s] [--surface s]'
    )
  })

  it('still reads a kept command’s options strictly', async function () {
    expect(
      String(
        await failure(async () => await main(['list', '--stack', 'e2e-01']))
      )
    ).contains("Unknown option '--stack'")
  })

  it('blocks judge-eval and judge-corpus, which read the golden store', async function () {
    const evalError = await failure(
      async () => await main(['judge-eval', '--judge', 'haiku'])
    )
    expect(evalError).instanceOf(BlockedError)
    expect(String(evalError)).contains('npm run e2e -- judge-eval')
    const corpus = await failure(
      async () => await main(['judge-corpus', 'add'])
    )
    expect(corpus).instanceOf(BlockedError)
    expect(String(corpus)).contains('npm run e2e -- goldens')
  })
})

describe('needs --json', function () {
  it('prints every field of the normalized needs, by file or by spec id', async function () {
    const byFile = needsOf(
      'e2e/tests/platform/dump-world/sign-in.e2e.ts'
    ) as Record<string, unknown>
    expect(Object.keys(byFile).sort()).deep.equals(
      [
        'apps',
        'costUsd',
        'disabled',
        'exclusive',
        'faults',
        'file',
        'fixtures',
        'id',
        'manual',
        'minutes',
        'scenarioNeeds',
        'scenarios',
        'secrets',
        'services',
        'stack',
        'surfaces'
      ].sort()
    )
    expect(byFile).deep.include({
      id: 'platform/dump-world/sign-in',
      file: 'e2e/tests/platform/dump-world/sign-in.e2e.ts',
      stack: 'isolated',
      fixtures: ['coach-season-dump'],
      scenarios: ['coach-sees-team'],
      scenarioNeeds: {},
      disabled: {},
      surfaces: {
        'web-chromium': {
          devices: [],
          browser: { role: 'browser', needs: [], placement: 'droplet' }
        }
      }
    })
    expect(needsOf('platform/dump-world/sign-in')).deep.equals(byFile)
    expect(() => needsOf('no/such/spec')).to.throw('No spec "no/such/spec"')
    const printed: string[] = []
    const log = console.log
    console.log = (line: string) => printed.push(line)
    try {
      expect(
        await main(['needs', 'platform/dump-world/sign-in', '--json'])
      ).equals(0)
    } finally {
      console.log = log
    }
    expect(JSON.parse(printed.join('\n'))).deep.equals(byFile)
    expect(String(await failure(async () => await main(['needs'])))).contains(
      'needs wants <test file | spec id>'
    )
    expect(
      String(await failure(async () => await main(['dump', 'x'])))
    ).contains('dump wants <world> --stack')
  })
})

describe('the declared scenario needs on the real tree', function () {
  this.timeout(60000)

  it('carry a disabled scenario’s own entry on its row alone', function () {
    const rows = buildManifest().scenarios
    const off = rows.filter(row => row.disabled != null)
    expect(off.map(row => row.id)).to.include.members([
      'messaging/history-anchor/attention-jumps#three-targets-and-badge-jumps',
      'messaging/history-anchor/cold-workspace#empty-older-page-keeps-reader',
      'messaging/history-anchor/phone-width-web#empty-older-page-keeps-reader-narrow'
    ])
    const enabled = rows.find(
      row =>
        row.id ===
        'messaging/history-anchor/phone-width-web#three-targets-and-badge-jumps-narrow'
    )
    expect(enabled).to.not.have.property('disabled')
    for (const row of off)
      expect(row.disabled!.issue).to.match(/\/issues\/\d+$/)
  })

  it('fold the shaped and appearance scenarios’ features into their rows alone', function () {
    const rows = new Map(
      buildManifest().scenarios.map(row => [row.id, row] as const)
    )
    const roles = (id: string, surface: string): unknown[] => {
      const row = rows.get(id)
      expect(row, id).to.not.equal(undefined)
      expect(row).to.not.have.property('scenarioNeeds')
      return (row!.surfaces as any)[surface].devices
    }
    for (const surface of ['ios-app', 'android-app']) {
      const phone = surface === 'ios-app' ? 'ios-phone' : 'android-phone'
      expect(
        roles('platform/offline/stalled-link#stall-deadline', surface)
      ).deep.equals([
        {
          role: 'phone',
          needs: [phone, 'gpu', 'network-shaping'],
          simulator: 'never'
        }
      ])
    }
    expect(
      roles('platform/offline/held-edits#offline-scoring', 'ios-app')
    ).deep.equals([
      {
        role: 'device',
        needs: ['ios-phone', 'gpu', 'network-shaping'],
        simulator: 'never'
      }
    ])
    expect(
      roles('platform/offline/held-edits#refused-state', 'ios-app')
    ).deep.equals([
      { role: 'device', needs: ['ios-phone', 'gpu'], simulator: 'never' }
    ])
    expect(
      roles('app-shell/tab-bar/system#unread-in-dark-appearance', 'ios-app')
    ).deep.equals([
      {
        role: 'device',
        needs: ['ios-phone', 'appearance'],
        simulator: 'allowed'
      }
    ])
    expect(roles('app-shell/tab-bar/system#five-tabs', 'ios-app')).deep.equals([
      { role: 'device', needs: ['ios-phone'], simulator: 'allowed' }
    ])
    const scorers = roles(
      'scoring/concurrent/two-phones#network-recovery-older-a',
      'web-safari-ios'
    ) as Array<{ role: string; needs: string[]; simulator: string }>
    expect(scorers.map(role => role.role)).deep.equals(['scorer-a', 'scorer-b'])
    for (const role of scorers) {
      expect(role.needs).to.include('network-shaping')
      expect(role.simulator).equals('never')
    }
    for (const role of roles(
      'scoring/concurrent/two-phones#follow',
      'web-safari-ios'
    ) as Array<{ needs: string[] }>) {
      expect(role.needs).to.not.include('network-shaping')
    }
  })

  it('print the spec’s scenarioNeeds in needs --json', function () {
    const needs = needsOf('platform/offline/stalled-link') as {
      scenarioNeeds: Record<string, string[]>
    }
    expect(needs.scenarioNeeds).deep.equals({
      'stall-deadline': ['network-shaping'],
      'swap-stalled': ['network-shaping'],
      'refresh-stalled': ['network-shaping'],
      'exit-stalled': ['network-shaping'],
      'drain-without-relaunch': ['network-shaping']
    })
    expect(
      (
        needsOf('app-shell/tab-bar/reduced-transparency') as {
          scenarioNeeds: Record<string, string[]>
        }
      ).scenarioNeeds
    ).deep.equals({ system: ['appearance'], capsule: ['appearance'] })
  })
})

describe('dump on a handed stack', function () {
  /** A handle file of its own, as `npm run e2e -- stack up` writes one. */
  function handleFile(handle: Record<string, unknown>): string {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-cli-stack-'))
    const file = join(dir, 'handle.json')
    writeFileSync(
      file,
      JSON.stringify({
        id: `e2e-cli-${process.pid}`,
        name: 'e2e-09',
        origin: 'https://e2e-09.example.test',
        api: 'https://e2e-09.example.test/api/v1',
        serverLog: '/example/log/api.log',
        hlsRoot: '/example/media/videos',
        databaseUrl: 'postgres://e2e_role:pw@127.0.0.1:5432/teamstation',
        ...handle
      })
    )
    return file
  }

  /** Machines whose forwards answer 40123, recording each call; `ended` says whether and why a forward ended. */
  function machines(ended: () => string | undefined = () => undefined): {
    remoteFor: (machine: string) => MachineRemote
    calls: string[]
  } {
    const calls: string[] = []
    const remoteFor = (machine: string): MachineRemote => {
      calls.push(`remote ${machine}`)
      return {
        machine,
        forward: async (port: number) => {
          calls.push(`forward ${port}`)
          return {
            port: 40123,
            ended,
            close: async () => {
              calls.push('close')
            }
          }
        }
      } as unknown as MachineRemote
    }
    return { remoteFor, calls }
  }

  it('wants a world and --stack-handle, and no longer takes --stack', async function () {
    expect(
      String(
        await failure(async () => await main(['dump', 'team-with-roster']))
      )
    ).contains(
      'dump wants <world> --stack-handle <the handle file of a fresh stack up stack>'
    )
    expect(
      String(
        await failure(
          async () => await main(['dump', 'team-with-roster', '--stack', 'x'])
        )
      )
    ).contains("Unknown option '--stack'")
  })

  it('refuses a missing handle file or one older than version 4, reaching no machine', async function () {
    const { remoteFor, calls } = machines()
    const old = handleFile({ version: 3, ssh: 'observer@203.0.113.9' })
    const refused = await failure(
      async () =>
        await main(['dump', 'team-with-roster', '--stack-handle', old], {
          remoteFor
        })
    )
    expect(refused).instanceOf(HarnessError)
    expect(String(refused)).contains(
      'is a version 3 stack handle; the runner writes 4 or later'
    )
    const missing = await failure(
      async () =>
        await main(
          ['dump', 'team-with-roster', '--stack-handle', `${old}.absent`],
          { remoteFor }
        )
    )
    expect(String(missing)).contains(`No handle ${old}.absent`)
    expect(calls).deep.equals([])
  })

  it("opens a version 4 stack's database forward once, and closes it when the dump ends", async function () {
    const { remoteFor, calls } = machines()
    // A dump world that does not exist ends the dump inside its forward.
    const dump = await failure(
      async () =>
        await main(
          [
            'dump',
            'no-such-world',
            '--stack-handle',
            handleFile({ version: 4, machine: 'tm-abcdefgh23' })
          ],
          { remoteFor }
        )
    )
    expect(String(dump)).contains('no dump world "no-such-world"')
    expect(calls).deep.equals(['remote tm-abcdefgh23', 'forward 5432', 'close'])
  })

  it('keeps a dump that finished, though its forward ended after it', async function () {
    const why = 'forward to tm-abcdefgh23 ended: relay gone'
    const { remoteFor, calls } = machines(() => why)
    const printed: string[] = []
    const log = console.log
    console.log = (line: string) => printed.push(line)
    let code: number
    try {
      code = await main(
        [
          'dump',
          'team-with-roster',
          '--stack-handle',
          handleFile({ version: 4, machine: 'tm-abcdefgh23' })
        ],
        {
          remoteFor,
          makeDump: async () => ({
            dump: '/d.dump',
            accounts: '/a.json',
            bytes: 9
          })
        }
      )
    } finally {
      console.log = log
    }
    expect(code).equals(0)
    expect(JSON.parse(printed.join('\n'))).deep.equals({
      dump: '/d.dump',
      accounts: '/a.json',
      bytes: 9
    })
    expect(calls).deep.equals(['remote tm-abcdefgh23', 'forward 5432', 'close'])
  })
})
