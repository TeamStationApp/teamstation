import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import { execFile } from '../mason/remote.mjs'
import * as fixtures from './synthetic.mjs'
import {
  anglesIn,
  digest,
  keyOf,
  LABELS,
  main,
  manifestOf,
  objectUrl,
  parseDevSpace,
  parseOptions,
  put,
  render,
  RENDER_FIXTURE,
  renderFixtureOf,
  upload,
  verify
} from './synthetic.mjs'

const sha = text => createHash('sha256').update(text).digest('hex')
/** Made-up settings, as the caller's flags give them. */
const SETTINGS_HERE = {
  devSpace: { bucket: 'example-bucket', region: 'sfo3' },
  seatHost: 'seat.example.test',
  seatSecretsPath: '/etc/example/secrets.json',
  seatNodePath: '/opt/example/bin/node'
}

let dir
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'e2eFixtures-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** Writes `<label>.flv` holding `<label> bytes` for each label. */
function files(labels = ['SynthA', 'SynthB']) {
  for (const label of labels)
    writeFileSync(join(dir, `${label}.flv`), `${label} bytes`)
}

/** An upload's staging directory of this test's own, under the only parent `put` takes. */
const stagingDir = () => mkdtempSync('/tmp/e2e-fixtures-')

const response = (status, body = '', headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: name => headers[name] ?? null },
  arrayBuffer: async () => new TextEncoder().encode(body).buffer
})

describe('the synthetic camera fixtures', () => {
  it('names each file by its sha256 under the fixtures prefix, relative to the bucket', async () => {
    files()
    assert.deepEqual(await digest(join(dir, 'SynthA.flv')), {
      sha256: sha('SynthA bytes'),
      bytes: 12
    })
    const manifest = await manifestOf({
      dir,
      labels: ['SynthA', 'SynthB'],
      minutes: 30,
      renderedFrom: 'abc'
    })
    assert.equal(
      manifest.angles[0].key,
      `e2e-fixtures/synthetic/${sha('SynthA bytes')}/SynthA.flv`
    )
    assert.equal(manifest.bucket, undefined)
    assert.equal(
      anglesIn(manifest, SETTINGS_HERE.devSpace)[0].url,
      `https://example-bucket.sfo3.digitaloceanspaces.com/e2e-fixtures/synthetic/${sha('SynthA bytes')}/SynthA.flv`
    )
    assert.deepEqual(
      manifest.angles.map(angle => angle.label),
      ['SynthA', 'SynthB']
    )
    assert.equal(manifest.renderedFrom, 'abc')
    assert.equal(
      keyOf({ label: 'X', sha256: 'f' }),
      'e2e-fixtures/synthetic/f/X.flv'
    )
    assert.equal(
      objectUrl({ bucket: 'b', region: 'r' }, 'k'),
      'https://b.r.digitaloceanspaces.com/k'
    )
    assert.deepEqual(LABELS, [
      'SynthA',
      'SynthB',
      'SynthC',
      'SynthD',
      'Synthetic'
    ])
  })

  it('takes the Space and the seat droplet from its flags, reads no local.json, and names a missing flag', async () => {
    // No settings reader is left, and a stray local.json under HOME changes nothing.
    assert.equal(fixtures.fixtureSettings, undefined)
    assert.equal(fixtures.SETTINGS, undefined)
    const home = join(dir, 'home')
    mkdirSync(join(home, '.config/teamstation-e2e'), { recursive: true })
    writeFileSync(
      join(home, '.config/teamstation-e2e/local.json'),
      JSON.stringify(SETTINGS_HERE)
    )
    const was = process.env.HOME
    process.env.HOME = home
    try {
      await assert.rejects(main(['verify']), /verify needs --dev-space/)
      await assert.rejects(
        main(['upload', '--dir', dir]),
        /upload needs --seat-host/
      )
      await assert.rejects(
        main(['upload', '--dir', dir, '--seat-host', 'h']),
        /upload needs --seat-secrets-path/
      )
      await assert.rejects(
        main([
          'upload',
          '--dir',
          dir,
          '--seat-host',
          'h',
          '--seat-secrets-path',
          's'
        ]),
        /upload needs --seat-node-path/
      )
      await assert.rejects(
        main(['verify', '--dev-space', 'nobucket']),
        /--dev-space takes <bucket>\/<region>, not nobucket/
      )
    } finally {
      process.env.HOME = was
    }
    // The flags reach upload and verify.
    const manifest = join(dir, 'manifest.json')
    writeFileSync(
      manifest,
      JSON.stringify({
        angles: [{ label: 'SynthA', sha256: sha('a'), bytes: 1, key: 'a' }]
      })
    )
    const asked = []
    assert.equal(
      await main(['verify', '--dev-space', 'flag-bucket/nyc3'], {
        manifest,
        fetchImpl: async url => {
          asked.push(url)
          return response(200, 'a')
        },
        say: () => {}
      }),
      0
    )
    assert.deepEqual(asked, [
      'https://flag-bucket.nyc3.digitaloceanspaces.com/a'
    ])
    const calls = []
    const exec = async (file, args) => {
      calls.push([file, ...args].join(' '))
      return { code: 0, stdout: '', stderr: '' }
    }
    assert.equal(
      await main(
        [
          'upload',
          '--dir',
          dir,
          '--seat-host',
          'flag.example.test',
          '--seat-secrets-path',
          '/s.json',
          '--seat-node-path',
          '/n/node'
        ],
        { manifest, exec, now: () => 7, say: () => {} }
      ),
      0
    )
    assert.match(
      calls[1],
      /^ssh flag\.example\.test '\/n\/node' \/tmp\/e2e-fixtures-7\/e2e\/runner\/fixtures\/synthetic\.mjs put --staging \/tmp\/e2e-fixtures-7 --secrets '\/s\.json'$/
    )
  })

  it('keeps the committed manifest free of any bucket, naming each fixture by its key', () => {
    const committed = JSON.parse(
      readFileSync(new URL('./synthetic.json', import.meta.url), 'utf8')
    )
    assert.equal(committed.bucket, undefined)
    for (const angle of committed.angles) {
      assert.equal(angle.url, undefined)
      assert.equal(angle.key, keyOf(angle))
    }
  })

  it('renders every angle at once from a teamstation checkout, and writes the manifest', async () => {
    const calls = []
    const exec = async (file, args, options) => {
      calls.push({ file, args, options })
      if (file === 'git') return { code: 0, stdout: 'cafe\n', stderr: '' }
      const label = args[args.indexOf('--label') + 1]
      writeFileSync(args[args.indexOf('--out') + 1], `${label} bytes`)
      return { code: 0, stdout: `${label} done\n`, stderr: '' }
    }
    const manifest = join(dir, 'manifest.json')
    const said = []
    await render({
      teamstation: '/ts',
      ffmpeg: '/ff',
      out: dir,
      minutes: 2,
      labels: ['SynthA', 'SynthB'],
      manifest,
      exec,
      say: line => said.push(line)
    })
    assert.equal(
      JSON.parse(readFileSync(manifest, 'utf8')).angles[0].key,
      `e2e-fixtures/synthetic/${sha('SynthA bytes')}/SynthA.flv`
    )
    const renders = calls.filter(call => call.file === 'node')
    assert.equal(renders.length, 2)
    // A checkout with neither file: the new path, whose run names it.
    assert.deepEqual(renders[0].args, [
      '-r',
      'sucrase/register',
      '/ts/e2e/publisher/renderFixture.ts',
      '--label',
      'SynthA',
      '--minutes',
      '2',
      '--out',
      join(dir, 'SynthA.flv'),
      '--ffmpeg',
      '/ff'
    ])
    assert.deepEqual(renders[0].options, { cwd: '/ts' })
    const written = JSON.parse(readFileSync(manifest, 'utf8'))
    assert.equal(written.renderedFrom, 'cafe')
    assert.equal(written.minutes, 2)
    assert.equal(written.angles[1].sha256, sha('SynthB bytes'))
    assert.ok(said.includes('SynthA done'))
  })

  it("runs the checkout's e2e/publisher/renderFixture.ts, else the old e2e/rigs/streaming/ one", async () => {
    assert.deepEqual(RENDER_FIXTURE, [
      'e2e/publisher/renderFixture.ts',
      'e2e/rigs/streaming/renderFixture.ts'
    ])
    const ts = join(dir, 'ts')
    mkdirSync(join(ts, 'e2e', 'rigs', 'streaming'), { recursive: true })
    writeFileSync(join(ts, 'e2e', 'rigs', 'streaming', 'renderFixture.ts'), '')
    assert.equal(
      renderFixtureOf(ts),
      join(ts, 'e2e', 'rigs', 'streaming', 'renderFixture.ts')
    )
    mkdirSync(join(ts, 'e2e', 'publisher'), { recursive: true })
    writeFileSync(join(ts, 'e2e', 'publisher', 'renderFixture.ts'), '')
    assert.equal(
      renderFixtureOf(ts),
      join(ts, 'e2e', 'publisher', 'renderFixture.ts')
    )
    // render runs it.
    const scripts = []
    const exec = async (file, args) => {
      if (file === 'git') return { code: 0, stdout: 'cafe\n', stderr: '' }
      scripts.push(args[2])
      writeFileSync(args[args.indexOf('--out') + 1], 'bytes')
      return { code: 0, stdout: '', stderr: '' }
    }
    await render({
      teamstation: ts,
      ffmpeg: '/ff',
      out: dir,
      labels: ['SynthA'],
      manifest: join(dir, 'm.json'),
      exec,
      say: () => {}
    })
    assert.deepEqual(scripts, [
      join(ts, 'e2e', 'publisher', 'renderFixture.ts')
    ])
  })

  it('stops when the checkout or a render fails', async () => {
    await assert.rejects(
      render({
        teamstation: '/x',
        ffmpeg: 'f',
        out: dir,
        exec: async () => ({
          code: 128,
          stdout: '',
          stderr: 'not a git repository'
        })
      }),
      /not a teamstation checkout: not a git repository/
    )
    const exec = async file =>
      file === 'git'
        ? { code: 0, stdout: 'c', stderr: '' }
        : { code: 1, stdout: '', stderr: 'no libx265' }
    await assert.rejects(
      render({
        teamstation: '/ts',
        ffmpeg: 'f',
        out: dir,
        labels: ['SynthA'],
        exec,
        say: () => {}
      }),
      /rendering SynthA failed: no libx265/
    )
  })

  it('uploads from the seat droplet, and never brings the key here', async () => {
    files(['SynthA'])
    const manifest = join(dir, 'manifest.json')
    writeFileSync(
      manifest,
      JSON.stringify(
        await manifestOf({
          dir,
          labels: ['SynthA'],
          minutes: 30,
          renderedFrom: 'c'
        })
      )
    )
    const calls = []
    const exec = async (file, args) => {
      calls.push([file, ...args].join(' '))
      return { code: 0, stdout: 'SynthA: put', stderr: '' }
    }
    const settings = SETTINGS_HERE
    await upload({
      dir,
      manifest,
      exec,
      now: () => 42,
      say: () => {},
      settings
    })
    assert.match(
      calls[0],
      /tar -C '.+' -cf - --exclude e2e\/runner\/node_modules e2e\/runner -C '.+' 'SynthA\.flv' \| ssh 'seat\.example\.test' 'mkdir -p \/tmp\/e2e-fixtures-42 && tar -C \/tmp\/e2e-fixtures-42 -xf -'/
    )
    assert.equal(
      calls[1],
      `ssh seat.example.test '/opt/example/bin/node' /tmp/e2e-fixtures-42/e2e/runner/fixtures/synthetic.mjs put --staging /tmp/e2e-fixtures-42 --secrets '/etc/example/secrets.json'`
    )
    assert.ok(calls.every(call => !/secretAccessKey|accessKeyId/.test(call)))
    await assert.rejects(
      upload({
        dir,
        manifest,
        exec: async () => ({ code: 255, stdout: '', stderr: 'no route' }),
        say: () => {},
        settings
      }),
      /copying to the seat droplet failed: no route/
    )
    let n = 0
    const failingPut = async () =>
      ++n === 1
        ? { code: 0, stdout: '', stderr: '' }
        : { code: 1, stdout: '', stderr: '403' }
    await assert.rejects(
      upload({ dir, manifest, exec: failingPut, say: () => {}, settings }),
      /the upload failed: 403/
    )
  })

  it('puts each file public-read, signed, unless it is there already, and clears its staging', async () => {
    const ok = stagingDir()
    mkdirSync(join(ok, 'e2e/runner/fixtures'), { recursive: true })
    for (const label of ['SynthA', 'SynthB'])
      writeFileSync(join(ok, `${label}.flv`), `${label} bytes`)
    const angles = ['SynthA', 'SynthB']
      .map(label => ({
        label,
        sha256: sha(`${label} bytes`),
        bytes: `${label} bytes`.length
      }))
      .map(angle => ({ ...angle, key: keyOf(angle) }))
    writeFileSync(
      join(ok, 'e2e/runner/fixtures/synthetic.json'),
      JSON.stringify({ angles })
    )
    const secrets = join(dir, 'secrets.json')
    writeFileSync(
      secrets,
      JSON.stringify({
        devSpace: {
          bucket: 'b',
          region: 'sfo3',
          accessKeyId: 'AK',
          secretAccessKey: 'SK'
        }
      })
    )
    const requests = []
    const fetchImpl = async (url, init) => {
      requests.push({
        url: String(url),
        method: init.method,
        headers: init.headers
      })
      if (init.method === 'HEAD')
        return String(url).endsWith('SynthA.flv')
          ? response(200, '', { 'content-length': '12' })
          : response(404)
      return response(200)
    }
    const said = []
    await put({
      staging: ok,
      secrets,
      fetchImpl,
      now: () => new Date('2026-11-16T12:00:00Z'),
      say: line => said.push(line)
    })
    assert.deepEqual(said, [
      'SynthA: already in the Space',
      'SynthB: put, 12 bytes'
    ])
    const putRequest = requests.find(r => r.method === 'PUT')
    assert.equal(
      putRequest.url,
      `https://b.sfo3.digitaloceanspaces.com/e2e-fixtures/synthetic/${sha('SynthB bytes')}/SynthB.flv`
    )
    assert.equal(putRequest.headers['x-amz-acl'], 'public-read')
    assert.match(
      putRequest.headers.Authorization,
      /^AWS4-HMAC-SHA256 Credential=AK\/20261116\/sfo3\/s3\/aws4_request/
    )
    assert.equal(existsSync(ok), false)
  })

  it('stages two runs that start in the same millisecond in directories of their own', t => {
    t.mock.timers.enable({ apis: ['Date'], now: 1000 })
    const [one, two] = [stagingDir(), stagingDir()]
    try {
      assert.notEqual(one, two)
      writeFileSync(join(one, 'SynthA.flv'), 'one')
      assert.equal(existsSync(join(two, 'SynthA.flv')), false)
    } finally {
      rmSync(one, { recursive: true, force: true })
      rmSync(two, { recursive: true, force: true })
    }
  })

  it('refuses a staging directory of any other name, a changed file and a refused put', async () => {
    for (const staging of [
      '/home/runner',
      '/tmp/e2e-fixtures-',
      '/tmp/e2e-fixtures-a/b',
      '/tmp/e2e-fixtures-a.b',
      '/tmp/e2e-fixtures-..',
      '/tmp/other-a'
    ])
      await assert.rejects(
        put({ staging, secrets: 'x' }),
        /not an upload's staging directory/
      )
    const ok = stagingDir()
    const stage = (body, sha256) => {
      mkdirSync(join(ok, 'e2e/runner/fixtures'), { recursive: true })
      writeFileSync(join(ok, 'SynthA.flv'), body)
      writeFileSync(
        join(ok, 'e2e/runner/fixtures/synthetic.json'),
        JSON.stringify({
          angles: [
            {
              label: 'SynthA',
              sha256,
              bytes: body.length,
              key: keyOf({ label: 'SynthA', sha256 })
            }
          ]
        })
      )
    }
    const secrets = join(dir, 'secrets.json')
    writeFileSync(
      secrets,
      JSON.stringify({
        devSpace: {
          bucket: 'b',
          region: 'sfo3',
          accessKeyId: 'AK',
          secretAccessKey: 'SK'
        }
      })
    )
    stage('changed', sha('original'))
    await assert.rejects(
      put({
        staging: ok,
        secrets,
        fetchImpl: async () => response(404),
        say: () => {}
      }),
      /SynthA\.flv is not the file the manifest names/
    )
    assert.equal(existsSync(ok), false)
    stage('original', sha('original'))
    await assert.rejects(
      put({
        staging: ok,
        secrets,
        fetchImpl: async (_url, init) =>
          response(init.method === 'HEAD' ? 404 : 403),
        say: () => {}
      }),
      /putting SynthA answered 403/
    )
  })

  it('verifies each fixture by its URL, size and sha256', async () => {
    const manifest = join(dir, 'manifest.json')
    const angles = [
      { label: 'SynthA', sha256: sha('a'), bytes: 1, key: 'a' },
      { label: 'SynthB', sha256: sha('b'), bytes: 1, key: 'b' },
      { label: 'SynthC', sha256: sha('c'), bytes: 1, key: 'c' }
    ]
    writeFileSync(manifest, JSON.stringify({ angles }))
    const at = 'https://example-bucket.sfo3.digitaloceanspaces.com'
    const bodies = {
      [`${at}/a`]: response(200, 'a'),
      [`${at}/b`]: response(200, 'changed'),
      [`${at}/c`]: response(404)
    }
    const said = []
    const settings = SETTINGS_HERE
    const bad = await verify({
      manifest,
      fetchImpl: async url => bodies[url],
      say: line => said.push(line),
      settings
    })
    assert.deepEqual(bad, [
      `SynthB: 7 bytes, sha256 ${sha('changed')}`,
      'SynthC: 404'
    ])
    assert.equal(said[0], `SynthA 1 ${sha('a')} ok`)
    assert.equal(
      await main(['verify', '--dev-space', 'example-bucket/sfo3'], {
        manifest,
        fetchImpl: async url => bodies[url],
        say: () => {}
      }),
      1
    )
    assert.equal(
      await main(['verify', '--dev-space', 'example-bucket/sfo3'], {
        manifest,
        fetchImpl: async () => response(200, 'a'),
        say: () => {}
      }).catch(() => 'threw'),
      1
    )
  })

  it('reads its command line', async () => {
    assert.deepEqual(parseOptions(['--dir', 'd', '--minutes', '5']), {
      dir: 'd',
      minutes: '5'
    })
    assert.throws(
      () => parseOptions(['--dir']),
      /unknown or empty option --dir/
    )
    await assert.rejects(
      main(['render', '--out', 'o']),
      /render needs --teamstation/
    )
    await assert.rejects(main(['upload']), /upload needs --dir/)
    await assert.rejects(main(['put', '--staging', 's']), /put needs --secrets/)
    await assert.rejects(
      main(['clean']),
      /wants render, upload or verify, not clean/
    )
    const exec = async (file, args) => {
      if (file === 'git') return { code: 0, stdout: 'c', stderr: '' }
      if (args.includes('--out'))
        writeFileSync(args[args.indexOf('--out') + 1], 'x')
      return { code: 0, stdout: '', stderr: '' }
    }
    const manifest = join(dir, 'm.json')
    assert.equal(
      await main(
        [
          'render',
          '--teamstation',
          '/ts',
          '--ffmpeg',
          'f',
          '--out',
          dir,
          '--minutes',
          '1'
        ],
        { exec, manifest, say: () => {} }
      ),
      0
    )
    assert.equal(JSON.parse(readFileSync(manifest, 'utf8')).minutes, 1)
    assert.equal(
      await main(
        [
          'upload',
          '--dir',
          dir,
          '--seat-host',
          SETTINGS_HERE.seatHost,
          '--seat-secrets-path',
          SETTINGS_HERE.seatSecretsPath,
          '--seat-node-path',
          SETTINGS_HERE.seatNodePath
        ],
        { exec, manifest, say: () => {} }
      ),
      0
    )
  })

  it('runs a program in the directory asked', async () => {
    const result = await execFile(
      'node',
      ['-e', 'process.stdout.write(process.cwd())'],
      { cwd: dir }
    )
    assert.match(result.stdout, /e2eFixtures-/)
  })
})

describe('--dev-space', () => {
  it('answers { bucket, region }, and names the flag on a value that is not <bucket>/<region>', () => {
    assert.deepEqual(parseDevSpace('example-bucket/sfo3'), {
      bucket: 'example-bucket',
      region: 'sfo3'
    })
    for (const bad of [
      'example-bucket',
      '/sfo3',
      'example-bucket/',
      'a/b/c',
      undefined
    ])
      assert.throws(
        () => parseDevSpace(bad),
        /^Error: --dev-space takes <bucket>\/<region>, not /
      )
  })
})
