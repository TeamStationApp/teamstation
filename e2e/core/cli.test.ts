import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { attachStack, forgetStack, STACKS } from './attach'
import { main, needsOf, passed } from './cli'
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
  it('blocks stack up, down and prune, naming the runner’s own command; attach and list stay', async function () {
    for (const sub of ['up', 'down', 'prune']) {
      const error = await failure(
        async () =>
          await main([
            'stack',
            sub,
            'x',
            '--for',
            'streaming/basic/four-synthetic#scrub'
          ])
      )
      expect(error).instanceOf(BlockedError)
      expect(String(error)).contains(
        `stack ${sub} runs through teamstation-devops: npm run e2e -- stack ${sub}`
      )
    }
    expect(
      String(await failure(async () => await main(['stack', 'attach'])))
    ).contains('stack attach wants <handle.json>')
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

describe('the commands narrowed to the streaming freeze', function () {
  const refusal = async (argv: string[]): Promise<HarnessError> => {
    const error = await failure(async () => await main(argv))
    expect(error).instanceOf(HarnessError)
    return error as HarnessError
  }

  it('sends run on a scenario outside streaming/ to the devops runner', async function () {
    expect(
      (
        await refusal([
          'run',
          'app-shell/splash/phone-launch#frames',
          '--surface',
          'ios-app'
        ])
      ).message
    ).equals(
      'run app-shell/splash/phone-launch#frames: runs through teamstation-devops: npm run e2e -- run e2e/tests/app-shell/splash/phone-launch.e2e.ts'
    )
  })

  it('sends detect to the runner’s run --fault', async function () {
    expect(
      (
        await refusal([
          'detect',
          'assistant/chat/split-view#video-keeps-playing',
          '--fault',
          'api-hang',
          '--surface',
          'web-chromium'
        ])
      ).message
    ).equals(
      'detect assistant/chat/split-view#video-keeps-playing: runs through teamstation-devops: npm run e2e -- run e2e/tests/assistant/chat/split-view.e2e.ts --fault api-hang'
    )
  })

  it('refuses stack and prepare for a scenario outside streaming/, naming a file it has no row for', async function () {
    expect(
      (await refusal(['stack', 'up', '--for', 'no/such/spec#x'])).message
    ).equals(
      'stack no/such/spec#x: runs through teamstation-devops: npm run e2e -- run e2e/tests/no/such/spec.e2e.ts'
    )
    expect(
      (
        await refusal([
          'prepare',
          '--for',
          'account/sign-in/password#baseline-account'
        ])
      ).message
    ).contains('npm run e2e -- run e2e/tests/account/sign-in/password.e2e.ts')
  })

  it('leaves streaming scenarios on their own path', async function () {
    // The streaming path goes on to its own checks, unchanged.
    const error = await failure(
      async () => await main(['run', 'streaming/basic/four-synthetic#scrub'])
    )
    expect(String(error)).contains('run wants <scenario-id> --surface <s>')
    // --goldens-dir is an option run knows (parseArgs is strict).
    const withGoldens = await failure(
      async () =>
        await main([
          'run',
          'streaming/basic/four-synthetic#scrub',
          '--goldens-dir',
          '/runs/goldens'
        ])
    )
    expect(String(withGoldens)).contains(
      'run wants <scenario-id> --surface <s>'
    )
    const prepare = await failure(
      async () =>
        await main(['prepare', '--for', 'streaming/basic/four-synthetic#scrub'])
    )
    expect(String(prepare)).contains('prepare wants --app and --device')
  })

  it('has no plan, run-many or golden command', async function () {
    for (const command of ['plan', 'run-many', 'golden']) {
      expect(String(await failure(async () => await main([command])))).contains(
        `Unknown command "${command}"`
      )
    }
  })
})

describe('the commands on an attached stack', function () {
  const SCENARIO = 'streaming/basic/four-synthetic#scrub'

  /** A stack registered from `handle` under an id of its own, forgotten after `fn`. */
  async function withAttached(
    handle: Record<string, unknown>,
    fn: (id: string, dir: string) => Promise<void>
  ): Promise<void> {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-cli-stack-'))
    const id = `e2e-cli-${process.pid}-${Date.now()}`
    const file = join(dir, 'handle.json')
    writeFileSync(
      file,
      JSON.stringify({
        id,
        name: 'e2e-09',
        origin: 'https://e2e-09.example.test',
        api: 'https://e2e-09.example.test/api/v1',
        serverLog: '/example/log/api.log',
        hlsRoot: '/example/media/videos',
        databaseUrl: 'postgres://e2e_role:pw@127.0.0.1:5432/teamstation',
        ...handle
      })
    )
    attachStack(STACKS, file)
    try {
      await fn(id, dir)
    } finally {
      forgetStack(STACKS, id)
    }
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

  /** `main`'s answer, its printing kept out of the test's output. */
  async function quietly(run: () => Promise<number>): Promise<number> {
    const log = console.log
    console.log = () => undefined
    try {
      return await run()
    } finally {
      console.log = log
    }
  }

  it('refuses a version 3 handle in dump, run and detect, reaching no machine', async function () {
    await withAttached(
      { version: 3, ssh: 'observer@203.0.113.9' },
      async id => {
        const { remoteFor, calls } = machines()
        for (const argv of [
          ['dump', 'team-with-roster', '--stack', id],
          ['run', SCENARIO, '--surface', 'web-chromium', '--stack', id],
          [
            'detect',
            SCENARIO,
            '--fault',
            'api-500',
            '--surface',
            'web-chromium',
            '--stack',
            id
          ]
        ]) {
          const error = await failure(
            async () => await main(argv, { remoteFor })
          )
          expect(error, argv[0]).instanceOf(HarnessError)
          expect(String(error), argv[0]).contains(
            'has a version 3 handle: take it down and bring it up again through teamstation-devops: npm run e2e -- stack up'
          )
        }
        expect(calls).deep.equals([])
      }
    )
  })

  it("opens a version 4 stack's database forward once for each command, and closes it when the command ends", async function () {
    await withAttached(
      { version: 4, machine: 'tm-abcdefgh23' },
      async (id, dir) => {
        const { remoteFor, calls } = machines()
        // A dump world that does not exist ends the dump inside its forward.
        const dump = await failure(
          async () =>
            await main(['dump', 'no-such-world', '--stack', id], { remoteFor })
        )
        expect(String(dump)).contains('no dump world "no-such-world"')
        expect(calls).deep.equals([
          'remote tm-abcdefgh23',
          'forward 5432',
          'close'
        ])
        // A surface the scenario has no row for ends the run inside its forward.
        calls.length = 0
        const ran = await quietly(
          async () =>
            await main(
              [
                'run',
                SCENARIO,
                '--surface',
                'no-such-surface',
                '--stack',
                id,
                '--run-dir',
                join(dir, 'run')
              ],
              { remoteFor }
            )
        )
        expect(ran).not.equals(0)
        expect(calls).deep.equals([
          'remote tm-abcdefgh23',
          'forward 5432',
          'close'
        ])
        calls.length = 0
        const detected = await quietly(
          async () =>
            await main(
              [
                'detect',
                SCENARIO,
                '--fault',
                'api-500',
                '--surface',
                'no-such-surface',
                '--stack',
                id,
                '--run-dir',
                join(dir, 'detect')
              ],
              { remoteFor }
            )
        )
        expect(detected).not.equals(0)
        expect(calls).deep.equals([
          'remote tm-abcdefgh23',
          'forward 5432',
          'close'
        ])
      }
    )
  })

  it('keeps a dump that finished, though its forward ended after it', async function () {
    await withAttached({ version: 4, machine: 'tm-abcdefgh23' }, async id => {
      const why = 'forward to tm-abcdefgh23 ended: relay gone'
      const { remoteFor, calls } = machines(() => why)
      const printed: string[] = []
      const log = console.log
      console.log = (line: string) => printed.push(line)
      let code: number
      try {
        code = await main(['dump', 'team-with-roster', '--stack', id], {
          remoteFor,
          makeDump: async () => ({
            dump: '/d.dump',
            accounts: '/a.json',
            bytes: 9
          })
        })
      } finally {
        console.log = log
      }
      expect(code).equals(0)
      expect(JSON.parse(printed.join('\n'))).deep.equals({
        dump: '/d.dump',
        accounts: '/a.json',
        bytes: 9
      })
      expect(calls).deep.equals([
        'remote tm-abcdefgh23',
        'forward 5432',
        'close'
      ])
    })
  })

  it('fails a run or detect that did not pass as the harness when its forward ended, and keeps a pass', async function () {
    expect(passed({ exitCode: 0 })).equals(true)
    expect(passed({ exitCode: 1 })).equals(false)
    expect(passed({ exitCode: 3 })).equals(false)
    await withAttached(
      { version: 4, machine: 'tm-abcdefgh23' },
      async (id, dir) => {
        const why = 'forward to tm-abcdefgh23 ended: relay gone'
        const { remoteFor } = machines(() => why)
        for (const argv of [
          ['run', SCENARIO, '--surface', 'no-such-surface'],
          [
            'detect',
            SCENARIO,
            '--fault',
            'api-500',
            '--surface',
            'no-such-surface'
          ]
        ]) {
          const error = await failure(
            async () =>
              await quietly(
                async () =>
                  await main(
                    [...argv, '--stack', id, '--run-dir', join(dir, argv[0])],
                    { remoteFor }
                  )
              )
          )
          expect(error, argv[0]).instanceOf(HarnessError)
          expect(String(error), argv[0]).contains(why)
        }
      }
    )
  })
})
