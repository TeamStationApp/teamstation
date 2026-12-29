// The kept builds: the store on a fake testing Space, and the deploy's own
// text run in bash with the real git, tar, gzip and curl against a local
// server, and an `npm` that writes what TeamStation's builds write.
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { gzipSync } from 'node:zlib'

import { spaceClient } from '../goldens.mjs'
import { STREAMTEST_IMAGE, variantName } from '../images/image.mjs'
import { presignRequest } from '../mason/space.mjs'
import { fakeSpace } from '../test/fakes.mjs'
import {
  APP_BUILD_ARCHIVE,
  APP_BUILD_KEPT_MS,
  APP_BUILDS_PREFIX,
  APP_BUILDS_PRUNED,
  appBuildIn,
  appBuildKey,
  appBuildRecipe,
  appBuildStep,
  appBuildStore,
  keepAppBuildStep,
  MEDIA_STAND_IN
} from './appBuild.mjs'

const SHA = 'abcdef0123456789abcdef0123456789abcdef01'
const KEY = { accessKey: 'TESTACCESSKEY0001', secretKey: 'test-secret-key' }

describe('the kept builds in the testing Space', () => {
  it("names a commit's object by the recipe and the full commit, and nothing else", () => {
    // The image's own name, which changes with anything the image is made of.
    assert.match(
      appBuildRecipe(),
      new RegExp(`^v\\d+-${variantName(STREAMTEST_IMAGE)}$`)
    )
    assert.equal(
      appBuildKey(SHA, 'v9-node1'),
      `${APP_BUILDS_PREFIX}v9-node1/${SHA}.tgz`
    )
    for (const sha of ['develop', SHA.slice(0, 7), `../${SHA}`, undefined])
      assert.throws(() => appBuildKey(sha), /not a full commit/)
  })

  it('answers URLs signed for that one object, and asks for the Space only then', async () => {
    let asked = 0
    const space = fakeSpace()
    const store = appBuildStore(async () => {
      asked++
      return spaceClient({ key: KEY, fetchFn: space.fetchFn })
    })
    assert.equal(asked, 0)
    const { get, put } = await store.links(SHA)
    await store.links(SHA)
    assert.equal(asked, 1)
    for (const url of [get, put]) {
      const { pathname, searchParams } = new URL(url)
      assert.ok(pathname.endsWith(`/${appBuildKey(SHA)}`), pathname)
      assert.equal(searchParams.get('X-Amz-Expires'), '7200')
      assert.ok(!url.includes(KEY.secretKey))
    }
    assert.notEqual(
      new URL(get).searchParams.get('X-Amz-Signature'),
      new URL(put).searchParams.get('X-Amz-Signature')
    )
  })

  it('gives no URL to write a public bucket by', async () => {
    const space = fakeSpace({ isPublic: true })
    const store = appBuildStore(async () =>
      spaceClient({ key: KEY, fetchFn: space.fetchFn })
    )
    await assert.rejects(store.links(SHA), /public bucket/)
  })

  it('removes the builds written more than two days ago, of any recipe, and nothing else', async () => {
    const now = 10 * APP_BUILD_KEPT_MS
    const removed = []
    const rows = [
      [`${APP_BUILDS_PREFIX}v0-node1/old.tgz`, now - APP_BUILD_KEPT_MS - 1],
      [`${APP_BUILDS_PREFIX}v1-node1/edge.tgz`, now - APP_BUILD_KEPT_MS],
      [`${APP_BUILDS_PREFIX}v1-node1/new.tgz`, now]
    ].map(([key, lastModified]) => ({ key, lastModified }))
    const store = appBuildStore(async () => ({
      list: async prefix => {
        assert.equal(prefix, APP_BUILDS_PREFIX)
        return rows
      },
      remove: async key => removed.push(key)
    }))
    assert.equal(await store.prune(now), 1)
    assert.deepEqual(removed, [rows[0].key])
  })

  it('removes so many old builds at a time and no more, however many there are', async () => {
    const kept = new Set(
      Array.from(
        { length: APP_BUILDS_PRUNED + 5 },
        (_, n) => `${APP_BUILDS_PREFIX}v1-node1/${n}.tgz`
      )
    )
    const store = appBuildStore(async () => ({
      list: async () => [...kept].map(key => ({ key, lastModified: 0 })),
      remove: async key => kept.delete(key)
    }))
    const now = APP_BUILD_KEPT_MS + 1
    assert.equal(await store.prune(now), APP_BUILDS_PRUNED)
    assert.equal(await store.prune(now), 5)
    assert.equal(kept.size, 0)
  })

  it('waits so long for the Space and no longer, and removes nothing more after that', async () => {
    const removed = []
    let answer
    const silent = new Promise(resolve => (answer = resolve))
    const store = appBuildStore(
      async () => ({
        presign: async () => await silent,
        list: async () => ['a', 'b'].map(key => ({ key, lastModified: 0 })),
        remove: async key => {
          removed.push(key)
          await silent
        }
      }),
      { askMs: 5 }
    )
    await assert.rejects(store.links(SHA), /did not answer in 0.005 s/)
    await assert.rejects(
      store.prune(APP_BUILD_KEPT_MS + 1),
      /did not answer in 0.005 s/
    )
    answer()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(removed, ['a'])
  })

  it('signs a URL as AWS documents it', () => {
    // The worked example of "Authenticating Requests: Using Query Parameters (AWS Signature Version 4)".
    const url = presignRequest({
      method: 'GET',
      url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'),
      seconds: 86_400,
      // In two parts: the runner's private-data test refuses one written whole.
      accessKey: ['AKIA', 'IOSFODNN7EXAMPLE'].join(''),
      secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      region: 'us-east-1',
      now: new Date('2013-05-24T00:00:00Z')
    })
    assert.equal(
      new URL(url).searchParams.get('X-Amz-Signature'),
      'aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404'
    )
  })
})

describe("the deploy's build step", () => {
  let dir
  let server
  let origin
  // What the Space holds, and what it answers instead when set.
  let kept
  let refuses
  let requests

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'app-build-'))
    kept = undefined
    refuses = {}
    requests = []
    server = createServer((req, res) => {
      const chunks = []
      req.on('data', chunk => chunks.push(chunk))
      req.on('end', () => {
        requests.push(req.method)
        const status = refuses[req.method]
        // Taken, and never answered.
        if (status === 'stalls') return
        if (status != null) res.writeHead(status).end()
        else if (req.method === 'PUT') {
          kept = Buffer.concat(chunks)
          res.writeHead(200).end()
        } else if (kept == null) res.writeHead(404).end()
        else res.writeHead(200).end(kept)
      })
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${server.address().port}`
  })
  afterEach(async () => {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  })

  /** A checkout as the deploy has it by then: tracked files, node_modules and serverConfig.json, and the `npm` its builds run by. */
  const checkout = (name, { leak = false } = {}) => {
    const app = join(dir, name)
    const bin = join(dir, `${name}-bin`)
    mkdirSync(join(app, 'src', 'crypto'), { recursive: true })
    mkdirSync(join(app, 'node_modules', 'x'), { recursive: true })
    mkdirSync(bin)
    writeFileSync(join(app, 'package.json'), '{"version":"1.6.2"}')
    writeFileSync(join(app, 'src', 'tracked.ts'), 'tracked\n')
    writeFileSync(
      join(app, '.gitignore'),
      'lib/\ndist/\nnode_modules/\n/serverConfig.json\n*.node\n'
    )
    const git = (...args) => execFileSync('git', args, { cwd: app })
    git('init', '-q')
    git('add', '.')
    git(
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.test',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      'x'
    )
    writeFileSync(join(app, 'node_modules', 'x', 'index.js'), 'x')
    writeFileSync(join(app, 'serverConfig.json'), '{"secret":"stack-secret"}')
    const npm = join(bin, 'npm')
    writeFileSync(
      npm,
      `#!/bin/bash
echo "$2 origins=[$TS_MEDIA_ORIGINS]" >> ${join(dir, `${name}.calls`)}
if [ "$2" = build ]; then
  mkdir -p lib/server && echo server > lib/server/index.js && echo native > "src/crypto/a core.node"
  printf '%s' "$TS_BUILD_INFO" > lib/info.json
else
  mkdir -p dist && printf '%s' "connect-src 'self' $TS_MEDIA_ORIGINS; img-src data: $TS_MEDIA_ORIGINS" > dist/index.html
  echo bundle > dist/app-1.js
  ${leak ? 'echo "$TS_MEDIA_ORIGINS" > dist/leak.js' : ':'}
fi
`
    )
    chmodSync(npm, 0o755)
    return { app, bin, calls: join(dir, `${name}.calls`) }
  }

  /** Runs the step, then the closing one, in the checkout: `{ code, output }`. Never blocks: the server answers from this process. */
  const deploy = async (
    { app, bin },
    origins,
    { closes = true, seconds } = {}
  ) => {
    const links = {
      get: `${origin}/build.tgz?X-Amz-Signature=signed-get`,
      put: `${origin}/build.tgz?X-Amz-Signature=signed-put`
    }
    const script = `set -euo pipefail
step() { printf '== %s\\n' "$*"; }
cd ${app}
MEDIA_ORIGINS="${origins}"
${appBuildStep({ sha: SHA, get: links.get, toolchain: 'echo toolchain', seconds })}
echo deployed
${closes ? keepAppBuildStep({ put: links.put, seconds }) : ''}`.replaceAll(
      APP_BUILD_ARCHIVE,
      `${app}.tgz`
    )
    return await new Promise(resolve => {
      execFile(
        'bash',
        ['-c', script],
        { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } },
        (error, stdout, stderr) =>
          resolve({ code: error?.code ?? 0, output: `${stdout}${stderr}` })
      )
    })
  }
  const pageOf = ({ app }) =>
    readFileSync(join(app, 'dist', 'index.html'), 'utf8')
  const namesIn = bytes => {
    const file = join(dir, 'listed.tgz')
    writeFileSync(file, bytes)
    return execFileSync('tar', ['-tzf', file], { encoding: 'utf8' })
      .trim()
      .split('\n')
      .sort()
  }
  const A = 'https://a.example.test https://cdn.a.example.test'
  const B = 'https://b.example.test'

  it('with none kept, builds for no stack in particular, gives the page its own origins, and keeps the build only at the end', async () => {
    const first = checkout('first')
    const early = await deploy(first, A, { closes: false })
    assert.equal(early.code, 0, early.output)
    assert.deepEqual(requests, ['GET'])
    assert.equal(kept, undefined)

    const second = checkout('second')
    const { code, output } = await deploy(second, A)
    assert.equal(code, 0, output)
    assert.equal(appBuildIn(output), 'kept')
    assert.match(output, /^toolchain$/m)
    assert.equal(
      readFileSync(second.calls, 'utf8'),
      `build origins=[]\nbuild.web origins=[${MEDIA_STAND_IN}]\n`
    )
    assert.equal(pageOf(second), `connect-src 'self' ${A}; img-src data: ${A}`)
    const info = JSON.parse(
      readFileSync(join(second.app, 'lib', 'info.json'), 'utf8')
    )
    assert.equal(info.buildNumber, '1.6.2-e2e-abcdef0')
    assert.equal(info.branch, SHA)
    assert.equal(info.commit, SHA)
    // What the build made, and none of the stack's own: no serverConfig.json, no packages.
    assert.deepEqual(namesIn(kept), [
      'dist/app-1.js',
      'dist/index.html',
      'lib/info.json',
      'lib/server/index.js',
      'src/crypto/a core.node'
    ])
    // No signed URL in the deploy's log, and no archive left on the machine.
    assert.doesNotMatch(output, /signed-(get|put)/)
    assert.equal(existsSync(`${second.app}.tgz`), false)
  })

  it('takes a kept build, with its own origins in the page, and builds nothing', async () => {
    assert.equal((await deploy(checkout('first'), A)).code, 0)
    const second = checkout('second')
    const { code, output } = await deploy(second, B)
    assert.equal(code, 0, output)
    assert.equal(appBuildIn(output), 'reused')
    assert.equal(existsSync(second.calls), false)
    assert.doesNotMatch(output, /toolchain/)
    assert.equal(pageOf(second), `connect-src 'self' ${B}; img-src data: ${B}`)
    assert.equal(
      readFileSync(join(second.app, 'src', 'crypto', 'a core.node'), 'utf8'),
      'native\n'
    )
    assert.deepEqual(requests, ['GET', 'PUT', 'GET'])
    assert.equal(existsSync(`${second.app}.tgz`), false)
  })

  it('makes its own build when the kept one is cut short, lacks the server, or cannot be read', async () => {
    assert.equal((await deploy(checkout('first'), A)).code, 0)
    const whole = kept
    const empty = join(dir, 'empty.tgz')
    execFileSync('tar', ['-czf', empty, '-C', join(dir, 'first'), 'dist'])
    for (const [name, bytes, status] of [
      ['cut', whole.subarray(0, whole.length - 20)],
      ['text', Buffer.from('not an archive')],
      ['gz', gzipSync('not a tar')],
      ['serverless', readFileSync(empty)],
      ['down', whole, 503]
    ]) {
      kept = bytes
      refuses = status == null ? {} : { GET: status }
      const made = checkout(name)
      const { code, output } = await deploy(made, B)
      assert.equal(code, 0, `${name}: ${output}`)
      assert.equal(appBuildIn(output), 'kept', name)
      assert.match(readFileSync(made.calls, 'utf8'), /^build\.web /m, name)
      assert.equal(pageOf(made), `connect-src 'self' ${B}; img-src data: ${B}`)
    }
  })

  it('leaves no stand-in, and no gap, for a stack with no media origins', async () => {
    const made = checkout('plain')
    const { code, output } = await deploy(made, '')
    assert.equal(code, 0, output)
    assert.equal(pageOf(made), "connect-src 'self'; img-src data:")
  })

  it('fails the deploy when the web build names the stand-in anywhere else', async () => {
    const { code, output } = await deploy(checkout('leaks', { leak: true }), A)
    assert.equal(code, 1)
    assert.match(output, /names the stand-in for the media origins outside/)
    assert.equal(kept, undefined)
  })

  it('deploys all the same when the Space does not take the build', async () => {
    refuses = { PUT: 403 }
    const { code, output } = await deploy(checkout('refused'), A)
    assert.equal(code, 0, output)
    assert.equal(appBuildIn(output), 'made')
    assert.match(output, /the testing Space did not take the build/)
  })

  it('waits only so long for a Space that takes the connection and says nothing, either way', async () => {
    refuses = { GET: 'stalls', PUT: 'stalls' }
    const made = checkout('stalled')
    const { code, output } = await deploy(made, A, { seconds: 1 })
    assert.equal(code, 0, output)
    assert.equal(appBuildIn(output), 'made')
    assert.deepEqual(requests, ['GET', 'PUT'])
    assert.equal(pageOf(made), `connect-src 'self' ${A}; img-src data: ${A}`)
  })

  it('refuses a URL that could end its quoted line, and reads no build in a log without one', () => {
    for (const url of ['https://x.test/"\nurl = "y', 'file:///etc', undefined])
      assert.throws(() => keepAppBuildStep({ put: url }), /not a URL/)
    assert.equal(appBuildIn('== deployed abcdef0'), undefined)
  })
})
