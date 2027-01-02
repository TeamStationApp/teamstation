import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'
import type { Client } from 'pg'

import { lintFile, noInfraProblems } from '../../core/lint'
import { ROOT } from '../../core/manifest'
import { BlockedError, HarnessError } from '../../core/result'
import { HANDOVER_ENV } from '../../core/settings'
import type { E2eContext } from '../../core/spec'
import type { StreamingHandle } from '../../core/streamingStack'
import type { SoakFixtureManifest } from './soakFixture'
import type { SignInStack } from './soakSignIn'
import {
  DEVELOP_APP,
  deviceKit,
  openWorld,
  recordSessions,
  refuseRealAccounts,
  REVOKE_SESSIONS,
  signInTv,
  TV_APP,
  TV_JOIN_STEPS,
  tvKit,
  TvSignInError,
  type WorldDeps
} from './streamingSession'
import { awaitable, fakeDevice, png } from './surfaces/fakes.test'
import type { TvPictures } from './surfaces/tv'

const HANDLE: StreamingHandle = {
  version: 4,
  id: 'streamtest-1',
  origin: 'https://streamtest.example.test/',
  api: 'https://streamtest.example.test/api/v1',
  machine: 'tm-abcdefgh23',
  serverLog: '/example/api.log',
  hlsRoot: '/example/hls',
  databaseUrl: 'postgres://u:p@db.example.test/ts?sslmode=require',
  rtmp: 'rtmp://203.0.113.7:1935',
  serverConfig: { sessionSecret: 's', live: { rtmpPort: 1935 } }
}

const MANIFEST = {
  gameId: 'g1',
  streams: [],
  accounts: {
    owner: { email: 'owner@example.test', userId: 'u-owner' },
    viewer: { email: 'viewer@example.test', userId: 'u-viewer' }
  }
} as unknown as SoakFixtureManifest

function context(attached: unknown = HANDLE): {
  ctx: E2eContext
  dir: string
  attached: Array<[string, Record<string, unknown>]>
} {
  const dir = mkdtempSync(join(tmpdir(), 'streaming-session-'))
  const attachedCalls: Array<[string, Record<string, unknown>]> = []
  const ctx = {
    stack: { attached },
    artifact: (name: string) => join(dir, name),
    device: (role: string) => `id-${role}`,
    attach: async (role: string, options: Record<string, unknown>) => {
      attachedCalls.push([role, options])
      return awaitable(fakeDevice().device)
    }
  } as unknown as E2eContext
  return { ctx, dir, attached: attachedCalls }
}

/** A database that records each statement and answers with `rows`. */
function database(rows: unknown[] = []): {
  onDatabase: WorldDeps['onDatabase']
  queries: string[]
} {
  const queries: string[] = []
  return {
    queries,
    onDatabase: async (handle, work) => {
      expect(handle.id).equals('streamtest-1')
      await work({
        query: async (sql: string) => {
          queries.push(sql)
          return { rows }
        }
      } as unknown as Client)
    }
  }
}

function worldDeps(overrides: Partial<WorldDeps> = {}): {
  deps: WorldDeps
  queries: string[]
  seeded: unknown[]
  signedIn: string[]
  stopped: string[]
} {
  const { onDatabase, queries } = database()
  const seeded: unknown[] = []
  const signedIn: string[] = []
  const stopped: string[] = []
  const deps: WorldDeps = {
    runOnStack: async options => {
      seeded.push(options)
      return MANIFEST
    },
    mirror: (_handle, dir) => ({
      apiLog: join(dir, 'api.log'),
      stop: async () => {
        stopped.push(dir)
      }
    }),
    onDatabase,
    sessionToken: async (_stack, email) => {
      signedIn.push(`session ${email}`)
      return 'owner-token'
    },
    signInToken: async (_stack, email) => {
      signedIn.push(`link ${email}`)
      return `tok-${email}`
    },
    mailbox: () => 'bench@example.test',
    sleep: async () => {},
    ...overrides
  }
  return { deps, queries, seeded, signedIn, stopped }
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
  return await promise.then(
    () => {
      throw new Error('expected a rejection')
    },
    (error: unknown) => error as Error
  )
}

describe('opening a streaming world', function () {
  it('seeds labelled cameras, ends old sessions, signs the owner in and hands out links', async function () {
    const { ctx, dir } = context()
    const { deps, queries, seeded, signedIn, stopped } = worldDeps()
    const world = await openWorld(
      { ctx, cwd: '/repo', synthetic: ['SynthA', 'SynthB'] },
      deps
    )
    const seed = seeded[0] as {
      cwd: string
      script: string
      args: string[]
      config: unknown
      scratch: string
    }
    expect(seed.cwd).equals('/repo')
    // Its scratch is the run directory's, never the machine's temp directory.
    expect(seed.scratch).equals(join(dir, 'soak-fixture'))
    expect(seed.script).equals('e2e/rigs/streaming/soakFixture.ts')
    expect(seed.args).deep.equals([
      '--json',
      '--mailbox',
      'bench@example.test',
      '--synthetic',
      'SynthA,SynthB'
    ])
    expect(seed.config).deep.equals({
      sessionSecret: 's',
      live: { rtmpPort: 1935 }
    })
    expect(world.emails).deep.equals({
      owner: 'owner@example.test',
      viewer: 'viewer@example.test'
    })
    expect(world.links.web).equals(
      'https://streamtest.example.test/games/g1?tab=watch'
    )
    expect(world.ownerToken).equals('owner-token')
    expect(world.stack.serverLog).equals(join(dir, 'mirror', 'api.log'))
    // The addresses are read before anybody is signed out.
    expect(queries).deep.equals([
      'select email from user_emails',
      REVOKE_SESSIONS
    ])
    await world.stack.resetLimits!()
    expect(queries[2]).contains('delete from rate_events')
    expect(await world.link('viewer')()).equals('tok-viewer@example.test')
    expect(signedIn).deep.equals([
      'session owner@example.test',
      'link viewer@example.test'
    ])
    await world.close()
    expect(stopped).deep.equals([join(dir, 'mirror')])
  })

  it('stops the log mirror when signing the owner in fails', async function () {
    const { ctx, dir } = context()
    const { deps, stopped } = worldDeps({
      sessionToken: async () => {
        throw new Error('no code in the log')
      }
    })
    const error = await rejection(openWorld({ ctx, cwd: '/repo' }, deps))
    expect(error.message).equals('no code in the log')
    expect(stopped).deep.equals([join(dir, 'mirror')])
  })

  it("seeds the soak's own world when no cameras are named", async function () {
    const { ctx } = context()
    const { deps, seeded } = worldDeps()
    await openWorld({ ctx, cwd: '/repo' }, deps)
    expect((seeded[0] as { args: string[] }).args).deep.equals([
      '--json',
      '--mailbox',
      'bench@example.test'
    ])
  })

  it('signs nobody out of a database that holds a real address', async function () {
    const seen: string[] = []
    const client = (
      emails: string[]
    ): {
      query: (sql: string) => Promise<{ rows: Array<{ email: string }> }>
    } => ({
      query: async (sql: string) => {
        seen.push(sql)
        return { rows: emails.map(email => ({ email })) }
      }
    })
    await refuseRealAccounts(
      client(['qa+soak-owner@example.test']) as never,
      'qa@example.test'
    )
    // The runner's baseline accounts (harness mailbox) and a restored dump's pass.
    await refuseRealAccounts(
      client([
        'qa+soak-owner@example.test',
        'e2e+admin@example.test',
        'dumps+coach@example.test'
      ]) as never,
      'qa@example.test'
    )
    expect(
      await rejection(
        refuseRealAccounts(
          client([
            'qa+soak-owner@example.test',
            'someone@example.test'
          ]) as never,
          'qa@example.test'
        )
      )
    ).instanceOf(HarnessError)
    expect(seen).deep.equals([
      'select email from user_emails',
      'select email from user_emails',
      'select email from user_emails'
    ])
  })

  it('blocks without an attached stack or a mailbox', async function () {
    const bare = context(null)
    expect(
      await rejection(openWorld({ ctx: bare.ctx, cwd: '/' }, worldDeps().deps))
    ).instanceOf(BlockedError)
    const { ctx } = context()
    const noMail = await rejection(
      openWorld({ ctx, cwd: '/' }, worldDeps({ mailbox: () => undefined }).deps)
    )
    expect(noMail).instanceOf(BlockedError)
    expect(noMail.message).equals('the handed settings name no mailbox')
  })

  it('refuses a stack reached over its own SSH rather than a Mason machine', async function () {
    const { machine, ...rest } = HANDLE
    expect(machine).equals('tm-abcdefgh23')
    const { ctx } = context({ ...rest, ssh: 'stack@203.0.113.7' })
    const refused = await rejection(
      openWorld({ ctx, cwd: '/' }, worldDeps().deps)
    )
    expect(refused).instanceOf(HarnessError)
    expect(refused.message).includes('its handle has no machine')
  })
})

describe('the device kit', function () {
  it('attaches the develop app on iOS and Android', async function () {
    const { ctx, attached } = context()
    const kit = deviceKit(ctx, {
      write: () => {},
      log: () => {},
      settleMs: 0
    })
    await kit.attachIos('iphone')
    await kit.attachAndroid('android')
    expect(attached).deep.equals([
      [
        'iphone',
        {
          platform: 'ios',
          appId: DEVELOP_APP
        }
      ],
      ['android', { platform: 'android', appId: DEVELOP_APP }]
    ])
  })

  it('opens a game in the leased develop app through the hub', async function () {
    const { ctx } = context()
    const { device, calls } = fakeDevice()
    ctx.device = () => 'phone@hub'
    ctx.attach = async () => awaitable(device)
    const kit = deviceKit(ctx, {
      write: () => {},
      log: () => {},
      settleMs: 0,
      sleep: async () => {}
    })
    await kit.attachIos('iphone')
    await kit.openIn('iphone', 'ios')('teamstation://games/test?tab=watch')
    // The link goes through the leased device, and iOS's Open is tapped only when shown.
    expect(calls.map(([name]) => name)).deep.equals([
      'stopApp',
      'openLink',
      'hierarchy'
    ])
    expect(calls[1]).deep.equals([
      'openLink',
      { link: 'teamstation-develop://games/test?tab=watch' }
    ])
  })

  it('refuses a device that is not a Mason lease, naming its role, and saves screenshots', async function () {
    const { ctx, dir } = context()
    const written: Array<[string, Uint8Array]> = []
    const kit = deviceKit(ctx, {
      write: (file, data) => {
        written.push([file, data])
      },
      log: () => {},
      settleMs: 0
    })
    for (const [role, platform] of [
      ['iphone', 'ios'],
      ['android', 'android']
    ] as const) {
      const refused = await rejection(
        kit.openIn(role, platform)('teamstation://games/g1')
      )
      expect(refused).instanceOf(HarnessError)
      expect(refused.message).equals(
        `${role}: id-${role} is not a device leased through Mason, and only a leased device is driven`
      )
    }
    const leased = context().ctx
    leased.device = () => 'phone@hub'
    const unattached = await rejection(
      deviceKit(leased, { write: () => {}, log: () => {}, settleMs: 0 }).openIn(
        'iphone',
        'ios'
      )('teamstation://games/g1')
    )
    expect(unattached.message).equals('Attach iphone before opening its app')
    const shot = png(2, 2)
    expect(kit.saveShot('join-iphone.png', shot)).equals('join-iphone.png')
    expect(written).deep.equals([[join(dir, 'join-iphone.png'), shot]])
  })

  it('attaches a device again when its driver dies, and says so', async function () {
    const { dir } = context()
    const opened: string[] = []
    let fails = 1
    const session = (how: string) => async (role: string) => {
      opened.push(`${how} ${role}`)
      return awaitable(
        fakeDevice({
          state: () => {
            if (fails-- > 0) throw new Error('read: connection reset by peer')
            return { foregroundApp: DEVELOP_APP }
          }
        }).device
      )
    }
    const ctx = {
      artifact: (name: string) => join(dir, name),
      device: (role: string) => `id-${role}`,
      attach: session('attach'),
      // The harness's `attach` answers the session it holds: a new one comes from `reattach`.
      reattach: session('reattach')
    } as unknown as E2eContext
    const lines: string[] = []
    const kit = deviceKit(ctx, {
      write: () => {},
      log: line => {
        lines.push(line)
      },
      settleMs: 0
    })
    const device = await kit.attachIos('iphone')
    expect(await device.state()).deep.equals({ foregroundApp: DEVELOP_APP })
    expect(opened).deep.equals(['attach iphone', 'reattach iphone'])
    expect(lines).deep.equals(['iphone: driver lost in state; attached again'])
    const recovery = JSON.parse(
      readFileSync(join(dir, 'recoveries.jsonl'), 'utf8')
    ) as { role: string; call: string }
    expect([recovery.role, recovery.call]).deep.equals(['iphone', 'state'])
  })
})

/** Runs `work` with `settings` as the handover file's. */
async function handed(
  settings: Record<string, unknown>,
  work: () => Promise<void>
): Promise<void> {
  const file = join(
    mkdtempSync(join(tmpdir(), 'streaming-handover-')),
    'handover.json'
  )
  writeFileSync(file, JSON.stringify({ settings }))
  const kept = process.env[HANDOVER_ENV]
  process.env[HANDOVER_ENV] = file
  try {
    await work()
  } finally {
    if (kept == null) Reflect.deleteProperty(process.env, HANDOVER_ENV)
    else process.env[HANDOVER_ENV] = kept
  }
}

describe("the TV's kit", function () {
  const pictures: TvPictures = [png(8, 4), png(4, 2)]
  const readPictures = async (): Promise<TvPictures> => pictures

  it('restarts the leased TV with its pairing intact for each live join, attached once', async function () {
    const { ctx } = context()
    const { device, calls } = fakeDevice()
    const attaches: Array<[string, Record<string, unknown>]> = []
    ctx.attach = async (role, options) => {
      attaches.push([role, options])
      return awaitable(device)
    }
    expect(TV_JOIN_STEPS).deep.equals(['watchLive'])
    const { tv } = tvKit(ctx, {
      write: () => {},
      sleep: async () => {},
      readPictures
    })
    for (let i = 0; i < 2; i++) {
      expect(
        await tv.join().catch((error: unknown) => (error as Error).message)
      ).equals('tv: refreshed home did not show Watch Live')
    }
    expect(attaches).deep.equals([
      ['tv', { platform: 'ios', appId: TV_APP, noAppInstall: true }]
    ])
    const restart = [
      ['stopApp', { appId: TV_APP }],
      ['launchApp', { appId: TV_APP, stopApp: false }]
    ]
    const looks = calls.filter(([name]) => name !== 'hierarchy')
    expect(looks.slice(0, 2)).deep.equals(restart)
  })

  it('presses the leased TV, reads its hierarchy, and saves the picture its card gives, never one Mason takes', async function () {
    const { ctx, dir } = context()
    const { device, calls } = fakeDevice({
      hierarchy: () => ({
        type: 'Application',
        text: 'TeamStation TV',
        children: [
          {
            type: 'Button',
            id: 'tv-sign-out',
            text: 'Sign out',
            bounds: { x: 1680, y: 26, width: 164, height: 64 }
          }
        ]
      })
    })
    ctx.attach = async () => awaitable(device)
    const written: Array<[string, Uint8Array]> = []
    const kit = tvKit(ctx, {
      write: (file, data) => {
        written.push([file, data])
      },
      now: () => 5000,
      readPictures
    })
    const shown = await kit.remote(['select', 'dump'])
    expect(shown).contains("identifier: 'tv-sign-out', label: 'Sign out'")
    expect(calls.slice(0, 2)).deep.equals([
      ['pressKey', { key: 'select' }],
      ['hierarchy', undefined]
    ])
    expect(await kit.capture()).equals(pictures)
    expect(written).deep.equals([[join(dir, 'tv-picture.png'), pictures[1]]])
    expect(await kit.device()).equals(await kit.device())
    // Each look is a line in the run directory.
    await kit.tv.probe()
    await kit.tv.probe()
    const looks = readFileSync(join(dir, 'tv-looks.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as { atMs: number })
    expect(looks.map(look => look.atMs)).deep.equals([5000, 5000])
    expect(calls.map(([name]) => name)).not.includes('screenshot')
  })

  it('is Blocked at once without the capture card, and reads the one handed over', async function () {
    await handed({}, async () => {
      const { ctx } = context()
      expect(() => tvKit(ctx)).throws(
        BlockedError,
        "settings.benchTv.url, the stream of the TV's capture card, was not handed over"
      )
    })
    await handed(
      { benchTv: { url: 'https://card.example.test/' } },
      async () => {
        const { ctx } = context()
        const error = await rejection(tvKit(ctx).capture())
        expect(error).instanceOf(BlockedError)
        expect(error.message).equals(
          'setup-gap:tv-picture: the capture card gave no picture of the TV: its address is not an rtsp:// or rtsps:// address'
        )
      }
    )
  })

  it('attaches the TV again after an attach that failed', async function () {
    const { ctx } = context()
    const { device } = fakeDevice({})
    let attaches = 0
    ctx.attach = async () => {
      attaches++
      if (attaches === 1) throw new Error('the relay dropped the attach')
      return awaitable(device)
    }
    const kit = tvKit(ctx, { write: () => {}, readPictures })
    expect((await rejection(kit.device())).message).equals(
      'the relay dropped the attach'
    )
    expect(await kit.device()).equals(await kit.device())
    expect(attaches).equals(2)
  })
})

describe('signing the TV in', function () {
  function stack(approved: string[]): SignInStack {
    return {
      api: 'https://streamtest.example.test/api/v1',
      serverLog: '/example/api.log',
      fetch: (async (url: string, init: RequestInit) => {
        approved.push(`${url} ${init.body as string}`)
        return new Response(null, { status: 204 })
      }) as unknown as typeof fetch
    }
  }

  it('waits past the brand screen, approves the code the TV shows as the owner, and sees it signed in', async function () {
    const approved: string[] = []
    const asked: string[][] = []
    const screens = [
      'Other, identifier: tv-brand-screen',
      'Other, identifier: tv-login-panel; StaticText, label: TV login code ABCD–EFGH',
      "Button, 0x5, label: 'Sign out'"
    ]
    const shown = await signInTv(
      async steps => {
        asked.push(steps)
        return screens.shift() ?? ''
      },
      { stack: stack(approved), ownerToken: 'owner-token' }
    )
    expect(shown).equals(true)
    expect(asked).deep.equals([
      [`app:${TV_APP}`, 'wait:4', 'dump'],
      [`app:${TV_APP}`, 'wait:5', 'dump'],
      [`app:${TV_APP}`, 'wait:5', 'dump']
    ])
    expect(approved).deep.equals([
      'https://streamtest.example.test/api/v1/auth/tv/approve {"code":"abcdefgh"}'
    ])
  })

  it('approves nothing when the TV is signed in already', async function () {
    const approved: string[] = []
    expect(
      await signInTv(async () => "Other, 0x1, identifier: 'tv-player'", {
        stack: stack(approved),
        ownerToken: 'owner-token'
      })
    ).equals(false)
    expect(approved).deep.equals([])
  })

  it('throws when the TV never gets past signing in', async function () {
    let looks = 0
    const failed = await signInTv(
      async () => {
        looks++
        return looks % 2 === 0 ? '' : 'Other, identifier: tv-brand-screen'
      },
      { stack: stack([]), ownerToken: 'owner-token' },
      3
    ).catch((error: unknown) => error)
    expect((failed as Error).message).equals(
      'the TV is still signing in after 3 looks'
    )
    expect(looks).equals(3)
    // What the screen last held comes with it, for the run's record.
    expect(failed).instanceOf(TvSignInError)
    expect((failed as TvSignInError).lastDump).equals(
      'Other, identifier: tv-brand-screen'
    )
  })
})

describe('recording the live sessions', function () {
  it('names the account each live session holds', async function () {
    const { dir } = context()
    const file = join(dir, 'sessions.json')
    const { onDatabase, queries } = database([
      {
        user_id: 'u-viewer',
        device_name: 'iPhone',
        user_agent: 'ua',
        created_at: 't1'
      },
      {
        user_id: 'u-owner',
        device_name: 'Apple TV',
        user_agent: 'tv',
        created_at: 't2'
      },
      { user_id: 'u-x', device_name: null, user_agent: null, created_at: 't3' }
    ])
    await recordSessions({ handle: HANDLE, world: MANIFEST }, file, onDatabase)
    expect(queries[0]).contains('from auth_sessions where revoked_at is null')
    expect(JSON.parse(readFileSync(file, 'utf8'))).deep.equals([
      { account: 'viewer', device: 'iPhone', userAgent: 'ua', createdAt: 't1' },
      {
        account: 'owner',
        device: 'Apple TV',
        userAgent: 'tv',
        createdAt: 't2'
      },
      { account: 'other', device: null, userAgent: null, createdAt: 't3' }
    ])
  })
})

describe('the streaming rigs', function () {
  it('pass no-infra and the lint: every device action is a call on a leased Mason device', function () {
    const files = (
      readdirSync(join(ROOT, 'e2e/rigs/streaming'), {
        recursive: true
      }) as string[]
    )
      .map(file => `e2e/rigs/streaming/${file}`)
      .filter(file => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    expect(files).includes('e2e/rigs/streaming/streamingSession.ts')
    const problems = files.flatMap(file => {
      const text = readFileSync(join(ROOT, file), 'utf8')
      return [...noInfraProblems(file, text), ...lintFile(file, text)].map(
        problem => `${problem.file}: ${problem.rule}: ${problem.detail}`
      )
    })
    expect(problems).deep.equals([])
  })
})
