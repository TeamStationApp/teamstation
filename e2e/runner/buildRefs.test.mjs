import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import {
  atCommit,
  LISTING_MS,
  namedByCommit,
  readBuildRef,
  refsSaid,
  resolveAppBuild
} from './buildRefs.mjs'
import { execFile, TIMED_OUT } from './mason/remote.mjs'

/** A commit no checkout here has. */
const AWAY = 'beef000123456789beef000123456789beef0001'

/** git in `cwd`, as an example person. */
const git = (cwd, ...args) =>
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Example',
      '-c',
      'user.email=dev@example.test',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'tag.gpgSign=false',
      ...args
    ],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  ).trim()

describe('the app build a run installs', () => {
  let dir
  let checkout
  // A second clone, whose pushes the checkout has not fetched.
  let elsewhere
  let calls
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'build-refs-'))
    const origin = join(dir, 'origin.git')
    checkout = join(dir, 'ts')
    elsewhere = join(dir, 'elsewhere')
    git(dir, 'init', '-q', '--bare', '-b', 'master', origin)
    for (const clone of [checkout, elsewhere]) {
      git(dir, 'init', '-q', '-b', 'start', clone)
      git(clone, 'remote', 'add', 'origin', origin)
    }
    calls = []
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  let made = 0
  /** A new commit on `from` (none, a root), pushed to each of `branches`; its full commit. */
  const commit = (from, branches, clone = checkout) => {
    if (from == null) git(clone, 'checkout', '-q', '--orphan', `o${++made}`)
    else git(clone, 'checkout', '-q', '--detach', from)
    git(clone, 'commit', '-q', '--allow-empty', '-m', `commit ${++made}`)
    const at = git(clone, 'rev-parse', 'HEAD')
    push(at, branches, clone)
    return at
  }
  const push = (at, branches, clone = checkout) => {
    for (const branch of branches)
      git(clone, 'push', '-q', '-f', 'origin', `${at}:refs/heads/${branch}`)
  }

  /** The runner's exec on real git, recording each git command; `listing` answers `ls-remote` in its place (called with its options, when a function). */
  const execOf = listing => async (file, args, options) => {
    calls.push(args[2])
    if (listing != null && args[2] === 'ls-remote')
      return typeof listing === 'function' ? listing(options) : listing
    return await execFile(file, args, options)
  }
  const OFFLINE = { code: 128, stdout: '', stderr: 'fatal: unable to access\n' }
  const resolve = async (options, listing) => {
    calls = []
    return await resolveAppBuild({
      checkout,
      checkoutCommit: options.serverCommit,
      exec: execOf(listing),
      ...options
    })
  }
  const read = async (options, listing) => {
    calls = []
    const { listing: taken, ...named } = await readBuildRef({
      git: async args =>
        await execOf(listing)('git', ['-C', checkout, ...args]),
      ...options
    })
    return named
  }

  it('reads --build-ref as a branch or a commit, asking git only when a value may be either', async () => {
    const older = commit(undefined, ['develop'])
    const server = commit(older, ['paul/x'])
    const at = { own: 'paul/x', checkoutCommit: older, serverCommit: server }
    for (const [buildRef, own, expected] of [
      [undefined, 'paul/x', { branch: 'paul/x' }],
      ['', 'paul/x', { branch: 'paul/x' }],
      [undefined, undefined, { commit: server }],
      [AWAY.toUpperCase(), 'paul/x', { commit: AWAY }],
      ['HEAD', 'paul/x', { commit: older }],
      ['paul/y', 'paul/x', { branch: 'paul/y' }],
      ['bad', 'paul/x', { branch: 'bad' }],
      ['feedback', 'paul/x', { branch: 'feedback' }]
    ]) {
      assert.deepEqual(await read({ ...at, own, buildRef }), expected)
      assert.deepEqual(calls, [], String(buildRef))
    }
    // The server's commit shortened needs no object here; another of this checkout's is read in full.
    assert.deepEqual(
      await read({ ...at, serverCommit: AWAY, buildRef: 'BEEF0001' }),
      { commit: AWAY }
    )
    assert.deepEqual(calls, ['ls-remote'])
    assert.deepEqual(await read({ ...at, buildRef: older.slice(0, 12) }), {
      commit: older
    })
    assert.deepEqual(calls, ['ls-remote', 'rev-parse'])
    // A branch of exactly that name wins over the commit.
    push(older, [server.slice(0, 8)])
    assert.deepEqual(await read({ ...at, buildRef: server.slice(0, 8) }), {
      branch: server.slice(0, 8)
    })
  })

  it('blocks a shortened value that names nothing, a local tag included, and one it cannot tell from a branch', async () => {
    const server = commit(undefined, ['develop'])
    const at = { own: 'paul/x', checkoutCommit: server, serverCommit: server }
    git(checkout, 'tag', 'cafe0001', server)
    for (const buildRef of ['cafe0001', 'beef0001'])
      await assert.rejects(read({ ...at, buildRef }), {
        name: 'Blocked',
        message: `--build-ref ${buildRef} names no branch on origin, is not the server's commit (${server.slice(0, 7)}) and is no commit of this checkout: fetch it, or give the full commit`
      })
    await assert.rejects(
      read({ ...at, buildRef: server.slice(0, 10) }, OFFLINE),
      {
        name: 'Blocked',
        message: `--build-ref ${server.slice(0, 10)} may be a branch or a shortened commit, and origin's branches could not be listed to tell which (fatal: unable to access): give the full commit`
      }
    )
    await assert.rejects(
      read(
        { ...at, buildRef: server.slice(0, 10) },
        { code: 128, stdout: '', stderr: '' }
      ),
      /to tell which \(git exited 128\)/
    )
  })

  it('asks for more characters of a shortened commit that several commits here start with', async () => {
    const server = commit(undefined, ['develop'])
    // Two commits written out whole, so that their names are the same on every run: both start with 8c2d.
    for (const n of [78, 216])
      execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], {
        cwd: checkout,
        input: `tree 4b825dc642cb6eb9a060e54bf8d69288fbee4904\nauthor Example <dev@example.test> 1700000000 +0000\ncommitter Example <dev@example.test> 1700000000 +0000\n\nlike ${n}\n`
      })
    const short = '8c2d'
    await assert.rejects(
      read({
        own: 'paul/x',
        checkoutCommit: server,
        serverCommit: server,
        buildRef: short
      }),
      {
        name: 'Blocked',
        message: `--build-ref ${short} names no branch on origin, is not the server's commit (${server.slice(0, 7)}) and names no single commit of this checkout, where 2 objects start with it: give more characters, or the full commit`
      }
    )
  })

  it("is the server's commit on the branch named, with no git call, and for a commit one ls-remote and one for-each-ref", async () => {
    const serverCommit = commit(undefined, ['paul/x'])
    for (const [options, name] of [
      [{ branch: 'paul/x' }, 'paul/x'],
      [{ branch: 'paul/x', buildRef: 'paul/y' }, 'paul/y'],
      [{ branch: 'HEAD', buildRef: 'paul/y' }, 'paul/y']
    ]) {
      assert.deepEqual(await resolve({ ...options, serverCommit }), {
        commit: serverCommit,
        branches: [name],
        refs: [name]
      })
      assert.deepEqual(calls, [])
    }
    for (const options of [
      { branch: 'HEAD' },
      { branch: '', buildRef: 'HEAD' },
      { buildRef: serverCommit },
      { buildRef: serverCommit.slice(0, 10) }
    ]) {
      assert.deepEqual(await resolve({ ...options, serverCommit }), {
        commit: serverCommit,
        branches: ['paul/x'],
        refs: [serverCommit, 'paul/x']
      })
      assert.deepEqual(calls, ['ls-remote', 'for-each-ref'])
    }
  })

  it("shows the checkout's own branch first, then develop for its tip, then another's tip, then develop for an older commit, then the first by name", async () => {
    const base = commit(undefined, ['develop'])
    commit(base, ['develop'])
    const own = commit(base, ['paul/own'])
    const held = async (serverCommit, branch) => {
      const { branches, refs } = await resolve({
        serverCommit,
        buildRef: serverCommit,
        branch
      })
      assert.equal(refs[0], serverCommit)
      return [branches, refs.slice(1)]
    }
    // Behind develop's tip: its own, else develop, never another's that only started there, until the commit is that one's tip.
    const both = ['paul/own', 'develop']
    assert.deepEqual(await held(base, 'paul/own'), [['paul/own'], both])
    for (const branch of ['paul/z', undefined, 'develop'])
      assert.deepEqual(await held(base, branch), [['develop'], ['develop']])
    push(base, ['paul/tip', 'paul/tipToo'])
    for (const branch of ['paul/z', undefined, 'develop'])
      assert.deepEqual(await held(base, branch), [
        ['paul/tip'],
        ['paul/tip', 'develop']
      ])
    assert.deepEqual(await held(base, 'paul/own'), [['paul/own'], both])
    // develop's tip: its own and then develop, the one second choice; without its own, develop, though others hold it.
    push(own, ['develop'])
    assert.deepEqual(await held(own, 'paul/own'), [both, both])
    for (const branch of ['paul/z', undefined, 'develop'])
      assert.deepEqual(await held(own, branch), [['develop'], ['develop']])
    // develop's own commits since, which no other branch holds.
    const older = commit(base, ['develop'])
    commit(older, ['develop'])
    for (const branch of ['paul/own', undefined, 'develop'])
      assert.deepEqual(await held(older, branch), [['develop'], ['develop']])
    // Several without develop: the tip, though another comes first by name.
    commit(own, ['paul/a', 'paul/b'])
    assert.deepEqual(await held(own, undefined), [['paul/own'], ['paul/own']])
    // No tip: the first by name.
    git(checkout, 'push', '-q', 'origin', ':refs/heads/paul/own')
    assert.deepEqual(await held(own, undefined), [['paul/a'], ['paul/a']])
    assert.deepEqual(await held(own, 'paul/b'), [['paul/b'], ['paul/b']])
    // None: the checkout's own, or nothing.
    const unpushed = commit(own, [])
    assert.deepEqual(await held(unpushed, 'paul/b'), [['paul/b'], ['paul/b']])
    assert.deepEqual(await held(unpushed, undefined), [[], []])
  })

  it('shows a backup branch only when no other holds the commit, a tip among them first', async () => {
    const older = commit(undefined, ['develop'])
    const held = commit(older, ['paul/aBackup202701010900', 'backup/a-r1'])
    const newer = commit(held, ['develop', 'paul/aBackup202701010800'])
    const chosen = async () =>
      (await resolve({ serverCommit: held, buildRef: held })).branches
    // develop, then a live branch, though each has moved on and the backups' tip is the commit.
    assert.deepEqual(await chosen(), ['develop'])
    push(older, ['develop'])
    push(newer, ['paul/z'])
    assert.deepEqual(await chosen(), ['paul/z'])
    git(checkout, 'push', '-q', 'origin', ':refs/heads/paul/z')
    assert.deepEqual(await chosen(), ['backup/a-r1'])
    git(checkout, 'push', '-q', 'origin', ':refs/heads/backup/a-r1')
    assert.deepEqual(await chosen(), ['paul/aBackup202701010900'])
    git(
      checkout,
      'push',
      '-q',
      'origin',
      ':refs/heads/paul/aBackup202701010900'
    )
    assert.deepEqual(await chosen(), ['paul/aBackup202701010800'])
  })

  it("takes develop's tip from origin's listing, not from the last fetch", async () => {
    const serverCommit = commit(undefined, ['develop', 'paul/own'])
    const at = { serverCommit, buildRef: serverCommit, branch: 'paul/own' }
    assert.deepEqual((await resolve(at)).branches, ['paul/own', 'develop'])
    git(elsewhere, 'fetch', '-q', 'origin')
    commit(serverCommit, ['develop'], elsewhere)
    const moved = await resolve(at)
    assert.deepEqual(moved.branches, ['paul/own'])
    assert.deepEqual(moved.refs, [serverCommit, 'paul/own', 'develop'])
  })

  it('never chooses master, nor origin/HEAD that points at it, with a listing or without', async () => {
    const serverCommit = commit(undefined, ['master'])
    git(checkout, 'remote', 'set-head', 'origin', 'master')
    for (const listing of [undefined, OFFLINE]) {
      assert.deepEqual(
        (await resolve({ serverCommit, buildRef: serverCommit }, listing))
          .branches,
        []
      )
      assert.deepEqual(
        (
          await resolve(
            { serverCommit, buildRef: serverCommit, branch: 'paul/x' },
            listing
          )
        ).branches,
        ['paul/x']
      )
      // Nor as the checkout's own: a lookup on it could take production's TV app.
      const onMaster = await resolve(
        { serverCommit, buildRef: serverCommit, branch: 'master' },
        listing
      )
      assert.deepEqual(onMaster.branches, [])
      assert.deepEqual(onMaster.refs, [serverCommit])
    }
  })

  it('leaves out a branch origin no longer has, or has elsewhere since the last fetch, and keeps develop, which only moves on', async () => {
    const serverCommit = commit(undefined, [
      'develop',
      'paul/gone',
      'paul/moved'
    ])
    const chosen = async listing =>
      (await resolve({ serverCommit, buildRef: serverCommit }, listing))
        .branches
    git(elsewhere, 'fetch', '-q', 'origin')
    git(elsewhere, 'push', '-q', 'origin', ':refs/heads/paul/gone')
    commit(undefined, ['paul/moved'], elsewhere)
    commit(serverCommit, ['develop'], elsewhere)
    assert.deepEqual(await chosen(), ['develop'])
    git(elsewhere, 'push', '-q', 'origin', ':refs/heads/develop')
    assert.deepEqual(await chosen(), [])
    // With no listing the last fetch's serve alone, a tip there first, and it is said.
    const said = []
    git(checkout, 'update-ref', '-d', 'refs/remotes/origin/develop')
    const offline = await resolve(
      { serverCommit, buildRef: serverCommit, say: line => said.push(line) },
      OFFLINE
    )
    assert.deepEqual(offline.branches, ['paul/gone'])
    assert.deepEqual(said, [
      `origin's branches could not be listed (fatal: unable to access): the branch of ${serverCommit.slice(0, 7)} is chosen from those last fetched`
    ])
  })

  it('gives origin a minute to list its branches, then goes by those last fetched', async () => {
    const serverCommit = commit(undefined, ['paul/x'])
    const said = []
    const given = []
    const { branches } = await resolve(
      { serverCommit, buildRef: serverCommit, say: line => said.push(line) },
      options => {
        given.push(options)
        return {
          code: TIMED_OUT,
          stdout: '',
          stderr: 'git did not finish within 60000 ms\n'
        }
      }
    )
    assert.deepEqual(given, [{ timeoutMs: 60_000 }])
    assert.equal(LISTING_MS, 60_000)
    assert.deepEqual(branches, ['paul/x'])
    assert.match(said[0], /could not be listed \(git did not finish within/)
  })

  it("refuses a commit other than the server's, full or short, older or newer, naming both and --app-at-build-ref, and with the flag answers exactly that commit", async () => {
    const older = commit(undefined, ['develop'])
    const newer = commit(older, ['paul/x'])
    const s = at => at.slice(0, 7)
    for (const [serverCommit, app, branches] of [
      [newer, older, ['develop']],
      [older, newer, ['paul/x']]
    ])
      for (const buildRef of [app, app.slice(0, 10)]) {
        await assert.rejects(resolve({ serverCommit, buildRef }), {
          name: 'Blocked',
          message: `--build-ref ${buildRef} is at commit ${s(app)} and the server runs ${s(serverCommit)}: the app is installed at the server's commit, so leave --build-ref out or name a branch; to run the app of ${s(app)} against this server on purpose, add --app-at-build-ref`
        })
        assert.ok(!calls.includes('for-each-ref'))
        const answer = await resolve({
          serverCommit,
          buildRef,
          atBuildRef: true
        })
        assert.equal(answer.commit, app)
        assert.deepEqual(answer.branches, branches)
        assert.equal(answer.refs[0], app)
        for (const command of ['ls-remote', 'for-each-ref'])
          assert.equal(calls.filter(call => call === command).length, 1)
      }
    // HEAD is the checkout's commit, which a stack's handle may not be at.
    const head = { serverCommit: newer, checkoutCommit: older }
    await assert.rejects(
      resolve({ ...head, buildRef: 'HEAD' }),
      /add --app-at-build-ref$/
    )
    assert.equal(
      (await resolve({ ...head, buildRef: 'HEAD', atBuildRef: true })).commit,
      older
    )
    // The server's own commit is the same with the flag or without.
    for (const buildRef of [newer, newer.slice(0, 10), newer.toUpperCase()])
      assert.deepEqual(
        await resolve({
          serverCommit: newer,
          buildRef,
          atBuildRef: true,
          acceptGoldens: ['home'],
          fault: 'api-hang'
        }),
        await resolve({ serverCommit: newer, buildRef })
      )
  })

  it('refuses --app-at-build-ref with no --build-ref, or with a branch', async () => {
    const serverCommit = commit(undefined, ['develop', 'beef0001'])
    const needs =
      '--app-at-build-ref needs --build-ref <commit>, the commit the app is built at'
    for (const buildRef of [undefined, ''])
      for (const branch of ['paul/x', 'HEAD']) {
        await assert.rejects(
          resolve({ serverCommit, branch, buildRef, atBuildRef: true }),
          { name: 'Blocked', message: needs }
        )
        assert.deepEqual(calls, [])
      }
    for (const buildRef of ['paul/y', 'beef0001'])
      await assert.rejects(
        resolve({ serverCommit, buildRef, atBuildRef: true }),
        {
          name: 'Blocked',
          message: `${needs}, and --build-ref ${buildRef} is a branch`
        }
      )
  })

  it('goes by the tips alone for a commit the checkout lacks', async () => {
    commit(undefined, ['develop'])
    const serverCommit = commit(undefined, ['paul/new'], elsewhere)
    assert.deepEqual(await resolve({ serverCommit, buildRef: serverCommit }), {
      commit: serverCommit,
      branches: ['paul/new'],
      refs: [serverCommit, 'paul/new']
    })
    assert.deepEqual(calls, ['ls-remote', 'for-each-ref'])
  })

  it("chooses no branch, its own included, for a commit the checkout lacks that is no branch's tip, and says so at once", async () => {
    const fetched = commit(undefined, ['develop', 'paul/own'])
    git(elsewhere, 'fetch', '-q', 'origin')
    // An older commit of develop's, pushed from another clone since the last fetch.
    const serverCommit = commit(fetched, ['develop'], elsewhere)
    commit(serverCommit, ['develop'], elsewhere)
    const lacks = `this checkout lacks commit ${serverCommit.slice(0, 7)}, so which branch on origin holds it is not known`
    const used = `${lacks}: a build or a run under way at it is used, and no run is requested`
    for (const [branch, buildRef, places] of [
      ['paul/own', serverCommit, ['paul/own', 'develop']],
      ['paul/own', serverCommit.slice(0, 10), ['paul/own', 'develop']],
      ['develop', serverCommit, ['develop']],
      ['HEAD', undefined, ['develop']],
      ['master', serverCommit, ['develop']]
    ])
      for (const listing of buildRef?.length === 10
        ? [undefined]
        : [undefined, OFFLINE]) {
        const said = []
        assert.deepEqual(
          await resolve(
            { serverCommit, buildRef, branch, say: line => said.push(line) },
            listing
          ),
          {
            commit: serverCommit,
            branches: [],
            refs: [serverCommit, ...places],
            noBranch: `${lacks}: fetch the commit and run again`
          }
        )
        assert.deepEqual(said, [
          ...(listing == null
            ? []
            : [
                "origin's branches could not be listed (fatal: unable to access)"
              ]),
          used
        ])
        assert.deepEqual(calls, ['ls-remote', 'for-each-ref'])
      }
    // master's tip: any other branch may hold it too.
    push(serverCommit, ['master'], elsewhere)
    assert.deepEqual(
      (await resolve({ serverCommit, buildRef: serverCommit })).branches,
      []
    )
    // Fetched, it is develop's.
    git(checkout, 'fetch', '-q', 'origin')
    const known = await resolve({
      serverCommit,
      buildRef: serverCommit,
      branch: 'paul/own'
    })
    assert.deepEqual(known, {
      commit: serverCommit,
      branches: ['develop'],
      refs: [serverCommit, 'develop']
    })
  })

  it('matches a commit in full alone, in either case, and says its refs with it shortened', () => {
    assert.equal(atCommit(AWAY.toUpperCase(), AWAY), true)
    assert.equal(atCommit(AWAY.slice(0, 10), AWAY), false)
    assert.equal(atCommit(undefined, undefined), false)
    assert.equal(namedByCommit([AWAY, 'paul/x']), true)
    assert.equal(namedByCommit(['paul/x']), false)
    assert.equal(
      refsSaid({ commit: AWAY, refs: [AWAY, 'paul/x', 'develop'] }),
      'beef000, then paul/x, then develop'
    )
  })
})
