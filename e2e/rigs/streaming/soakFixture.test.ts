import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  GAME_TITLE,
  parseArgs,
  runCli,
  runSoakFixture,
  seedSoakFixture,
  type SoakFixtureDeps,
  syntheticLabels,
  WORLD
} from './soakFixture'

const LIVE = JSON.parse('{"enabled": true}') as never

function fakeDb(emails: string[] = []): {
  db: never
  rows: Array<[string, unknown]>
  destroyed: () => boolean
} {
  const rows: Array<[string, unknown]> = []
  let destroyed = false
  const db = {
    selectFrom: () => ({
      select: () => ({
        execute: async () => emails.map(email => ({ email }))
      })
    }),
    insertInto: (table: string) => ({
      values: (values: unknown) => ({
        execute: async () => {
          rows.push([table, values])
        }
      })
    }),
    destroy: async () => {
      destroyed = true
    }
  }
  return { db: db as never, rows, destroyed: () => destroyed }
}

/** `known` is the owner's user id when the stack has one, `knownViewer` the viewer's. */
function fakeDeps(
  known?: string,
  knownViewer?: string
): {
  deps: SoakFixtureDeps
  calls: unknown[][]
} {
  const calls: unknown[][] = []
  let n = 0
  return {
    calls,
    deps: {
      makeNonce: () => 'n0n0',
      findUser: async (_db, email) => {
        calls.push(['find', email])
        return email.includes('-viewer-') ? knownViewer : known
      },
      makeId: kind => `${kind}_${++n}`,
      createAccount: async (context, world, role, person) => {
        calls.push([
          'account',
          context.mailbox,
          context.nonce,
          world,
          role,
          person
        ])
        return {
          role,
          email: `qa+${world}-${role}-${context.nonce}@example.test`,
          password: 'p4ss-placeholder',
          userId: role === 'viewer' ? 'user_2' : 'user_1',
          displayName: `${person.first} ${person.last}`
        }
      },
      createTeam: async (_db, body, creator) => {
        calls.push(['team', body.name, creator])
        return { id: 'team_home' }
      },
      createLiveStream: async (_db, options) => {
        calls.push([
          'stream',
          options.label,
          options.slot,
          options.gameId,
          options.source,
          options.videoTitle
        ])
        return {
          id: `stream_${options.slot}`,
          videoId: options.slot === 3 ? null : `video_${options.slot}`,
          key: `sk_${options.slot}`
        }
      }
    }
  }
}

describe('the soak fixture', function () {
  it('seeds an account, a team, a division, the game and its synthetic camera', async function () {
    const { db, rows } = fakeDb()
    const { deps, calls } = fakeDeps()
    const now = new Date(Date.UTC(2026, 10, 12, 18))
    const manifest = await seedSoakFixture(
      {
        db,
        mailbox: 'qa@example.test',
        sessionSecret: 's',
        live: LIVE,
        now: () => now
      },
      deps
    )
    expect(manifest.world).equals(WORLD)
    expect(manifest.nonce).equals('n0n0')
    expect(manifest.accounts.owner.displayName).equals('Clayton Kershaw')
    expect(manifest.accounts.viewer.displayName).equals('Shohei Ohtani')
    expect(
      manifest.streams.map(stream => [stream.label, stream.key])
    ).deep.equals([['Synthetic', 'sk_3']])
    expect(manifest.streams[0].videoId).equals('')
    expect(manifest.ids).deep.include({
      team: 'team_home',
      game: manifest.gameId,
      'stream:Synthetic': 'stream_3'
    })
    expect(rows.map(row => row[0])).deep.equals([
      'memberships',
      'teams',
      'divisions',
      'division_teams',
      'games'
    ])
    const game = rows[4][1] as Record<string, unknown>
    expect(game).deep.include({
      home_team_id: 'team_home',
      notes: GAME_TITLE,
      start_at: now,
      status: 'inProgress'
    })
    const division = rows[2][1] as Record<string, unknown>
    expect(division.starts_on).equals('2026-01-01')
    expect(
      calls.filter(call => call[0] === 'stream').map(call => call[4])
    ).deep.equals(['rtmp'])
    expect(calls.find(call => call[0] === 'team')).deep.equals([
      'team',
      'Soak Hosts n0n0',
      { userId: 'user_1', isAdmin: false }
    ])
  })

  it('seeds nothing into a database that holds a real address, and lets go of it', async function () {
    const { db, rows, destroyed } = fakeDb(['someone@example.test'])
    let failure: unknown
    try {
      await runSoakFixture({
        databaseUrl: 'postgres://soak@db.example.test/soak',
        mailbox: 'qa@example.test',
        sessionSecret: 'secret',
        live: LIVE,
        makeDatabase: () => db,
        deps: fakeDeps().deps
      })
    } catch (error) {
      failure = error
    }
    expect(String(failure)).includes('not test addresses')
    expect(rows).deep.equals([])
    expect(destroyed()).equals(true)
  })

  it("seeds beside a handed stack's baseline accounts on the harness mailbox, and still refuses a real address", async function () {
    const baseline = [
      'e2e+baseline-admin-n0@example.test',
      'e2e+baseline-member-n0@example.test'
    ]
    const handed = fakeDb(baseline)
    const manifest = await runSoakFixture({
      databaseUrl: 'postgres://soak@db.example.test/soak',
      mailbox: 'qa@example.test',
      sessionSecret: 'secret',
      live: LIVE,
      makeDatabase: () => handed.db,
      deps: fakeDeps().deps
    })
    expect(manifest).not.equals(undefined)
    expect(handed.destroyed()).equals(true)
    const mixed = fakeDb([...baseline, 'someone@gmail.com'])
    const failure = await runSoakFixture({
      databaseUrl: 'postgres://soak@db.example.test/soak',
      mailbox: 'qa@example.test',
      sessionSecret: 'secret',
      live: LIVE,
      makeDatabase: () => mixed.db,
      deps: fakeDeps().deps
    }).catch((error: unknown) => error)
    expect(String(failure)).includes('1 address(es) are not test addresses')
    expect(mixed.rows).deep.equals([])
  })

  it('runs against the database a URL names, and lets go of it after', async function () {
    const { db, destroyed } = fakeDb()
    const urls: string[] = []
    const manifest = await runSoakFixture({
      databaseUrl: 'postgres://soak@db.example.test/soak',
      mailbox: 'qa@example.test',
      sessionSecret: 'secret',
      live: LIVE,
      makeDatabase: url => {
        urls.push(url)
        return db
      },
      deps: fakeDeps().deps
    })
    expect(urls).deep.equals(['postgres://soak@db.example.test/soak'])
    expect(manifest.streams).length(1)
    const several = await runSoakFixture({
      databaseUrl: 'postgres://soak@db.example.test/soak',
      mailbox: 'qa@example.test',
      sessionSecret: 'secret',
      live: LIVE,
      makeDatabase: () => fakeDb().db,
      deps: fakeDeps().deps,
      syntheticAngles: ['SynthA', 'SynthB']
    })
    expect(several.streams.map(stream => stream.label)).deep.equals([
      'SynthA',
      'SynthB'
    ])
    expect(destroyed()).equals(true)
    const failing = fakeDb()
    const deps = fakeDeps().deps
    deps.createTeam = async () => {
      throw new Error('no team')
    }
    const error = await runSoakFixture({
      databaseUrl: 'x',
      mailbox: 'qa@example.test',
      sessionSecret: 's',
      live: LIVE,
      makeDatabase: () => failing.db,
      deps
    }).then(
      () => '',
      (e: unknown) => (e as Error).message
    )
    expect(error).equals('no team')
    expect(failing.destroyed()).equals(true)
    expect(
      await runSoakFixture({
        databaseUrl: 'x',
        mailbox: 'm@x',
        sessionSecret: '',
        live: LIVE,
        makeDatabase: () => failing.db
      }).then(
        () => '',
        (e: unknown) => (e as Error).message
      )
    ).match(/session secret/)
  })

  it('seeds every synthetic camera it is asked for over RTMP, by slot, with its own label', async function () {
    const { db, rows } = fakeDb()
    const { deps, calls } = fakeDeps()
    const manifest = await seedSoakFixture(
      {
        db,
        mailbox: 'qa@example.test',
        sessionSecret: 's',
        live: LIVE,
        syntheticAngles: ['SynthA', 'SynthB', 'SynthC']
      },
      deps
    )
    expect(
      calls
        .filter(call => call[0] === 'stream')
        .map(call => [call[1], call[2], call[4]])
    ).deep.equals([
      ['SynthA', 1, 'rtmp'],
      ['SynthB', 2, 'rtmp'],
      ['SynthC', 3, 'rtmp']
    ])
    expect(manifest.streams.map(stream => stream.label)).deep.equals([
      'SynthA',
      'SynthB',
      'SynthC'
    ])
    expect(manifest.ids['stream:SynthB']).equals('stream_2')
    expect(Object.keys(manifest.accounts)).deep.equals(['owner', 'viewer'])
    expect(rows.some(row => row[0] === 'scope_roles')).equals(false)
  })

  it('refuses a camera list it cannot seed', function () {
    expect(syntheticLabels()).deep.equals(['Synthetic'])
    expect(() => syntheticLabels([])).throws(/1 to 4/)
    expect(syntheticLabels(['A', 'B', 'C', 'D'])).length(4)
    expect(() => syntheticLabels(['A', 'B', 'C', 'D', 'E'])).throws(/not 5/)
    expect(() => syntheticLabels(['Synth A'])).throws(/letters and digits/)
    expect(() => syntheticLabels(['SynthA', 'SynthA'])).throws(/repeat/)
  })

  it('runs as a command only where test settings are on, and prints the manifest', async function () {
    expect(parseArgs(['--json', '--mailbox', 'qa@example.test'])).deep.equals({
      mailbox: 'qa@example.test'
    })
    expect(
      parseArgs([
        '--mailbox',
        'qa@example.test',
        '--synthetic',
        'SynthA,SynthB'
      ])
    ).deep.equals({
      mailbox: 'qa@example.test',
      syntheticAngles: ['SynthA', 'SynthB']
    })
    expect(() =>
      parseArgs(['--mailbox', 'qa@example.test', '--synthetic'])
    ).throws(/comma-separated/)
    expect(() =>
      parseArgs(['--mailbox', 'qa@example.test', '--synthetic', '--json'])
    ).throws(/comma-separated/)
    expect(() => parseArgs(['--json'])).throws(/Usage/)
    const said: string[] = []
    const out = {
      log: (line: string) => said.push(line),
      error: (line: string) => said.push(`error: ${line}`)
    }
    const config = {
      testSettings: false,
      databaseUrl: 'x',
      sessionSecret: 's',
      live: LIVE
    }
    expect(
      await runCli(
        ['--mailbox', 'qa@example.test'],
        () => ({ config, makeDatabase: () => fakeDb().db }),
        out
      )
    ).equals(1)
    expect(said.at(-1)).match(/testSettings/)
    // The real helpers cannot load in a unit test (they need the server's native addon),
    // so with test settings on the command reaches them and reports what stopped it.
    const code = await runCli(
      ['--mailbox', 'qa@example.test'],
      () => ({
        config: { ...config, testSettings: true },
        makeDatabase: () => fakeDb().db
      }),
      out
    )
    expect(code).equals(1)
    expect(
      await runCli([], () => ({ config, makeDatabase: () => fakeDb().db }), out)
    ).equals(1)
    expect(
      await runCli(
        ['--mailbox', 'q@x'],
        () => {
          // eslint-disable-next-line @typescript-eslint/only-throw-error
          throw 'raw'
        },
        out
      )
    ).equals(1)
    expect(said.at(-1)).equals('error: raw')
  })

  it('makes the viewer a member of the home team with no role, so it cannot manage cameras', async function () {
    const { db, rows } = fakeDb()
    const { deps } = fakeDeps()
    const manifest = await seedSoakFixture(
      { db, mailbox: 'qa@example.test', sessionSecret: 's', live: LIVE },
      deps
    )
    expect(manifest.accounts.viewer).deep.include({
      role: 'viewer',
      email: 'qa+streaming-soak-viewer-stack@example.test',
      userId: 'user_2'
    })
    const membership = rows.find(row => row[0] === 'memberships')![1]
    expect(membership).deep.include({
      user_id: 'user_2',
      team_id: 'team_home',
      role: 'member',
      is_player: false
    })
    expect(rows.some(row => row[0] === 'scope_roles')).equals(false)
  })

  it('creates password accounts for both soak roles on every fresh run', async function () {
    const { deps, calls } = fakeDeps('earlier-owner', 'earlier-viewer')
    const input = {
      db: fakeDb().db,
      mailbox: 'qa@example.test',
      sessionSecret: 'test',
      live: LIVE,
      freshAccounts: true
    }
    for (const nonce of ['first', 'second']) {
      const { accounts } = await seedSoakFixture({ ...input, nonce }, deps)
      for (const role of ['owner', 'viewer']) {
        expect(accounts[role].email).equals(
          `qa+${WORLD}-${role}-${nonce}@example.test`
        )
        expect(accounts[role].password.length).greaterThan(0)
      }
    }
    expect(calls.filter(call => call[0] === 'find')).deep.equals([])
    expect(
      parseArgs(['--mailbox', input.mailbox, '--fresh-accounts'])
    ).deep.equals({ mailbox: input.mailbox, freshAccounts: true })
  })

  it('makes the stack its owner once, and every later run reuses it', async function () {
    const first = fakeDeps()
    const made = await seedSoakFixture(
      {
        db: fakeDb().db,
        mailbox: 'qa@example.test',
        sessionSecret: 's',
        live: LIVE
      },
      first.deps
    )
    expect(first.calls[0]).deep.equals([
      'find',
      'qa+streaming-soak-owner-stack@example.test'
    ])
    expect(first.calls[1].slice(0, 5)).deep.equals([
      'account',
      'qa@example.test',
      'stack',
      'streaming-soak',
      'owner'
    ])
    expect(first.calls[2]).deep.equals([
      'find',
      'qa+streaming-soak-viewer-stack@example.test'
    ])
    expect(first.calls[3].slice(0, 5)).deep.equals([
      'account',
      'qa@example.test',
      'stack',
      'streaming-soak',
      'viewer'
    ])
    expect(made.accounts.owner.userId).equals('user_1')
    const again = fakeDeps('user_9', 'user_8')
    const reused = await seedSoakFixture(
      {
        db: fakeDb().db,
        mailbox: 'qa@example.test',
        sessionSecret: 's',
        live: LIVE
      },
      again.deps
    )
    expect(again.calls.some(call => call[0] === 'account')).equals(false)
    expect(reused.accounts.owner).deep.include({
      userId: 'user_9',
      email: 'qa+streaming-soak-owner-stack@example.test',
      displayName: 'Clayton Kershaw'
    })
    expect(reused.accounts.viewer).deep.include({
      userId: 'user_8',
      email: 'qa+streaming-soak-viewer-stack@example.test',
      displayName: 'Shohei Ohtani'
    })
    expect(again.calls.find(call => call[0] === 'team')![2]).deep.equals({
      userId: 'user_9',
      isAdmin: false
    })
  })
})
