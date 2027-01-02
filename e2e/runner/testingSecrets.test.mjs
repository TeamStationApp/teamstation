import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import { spaceClient } from './goldens.mjs'
import { redact } from './secrets.mjs'
import { testingSpace } from './site.mjs'
import { fakeSecrets, fakeSpace, masonVariants } from './test/fakes.mjs'
import {
  checkTestingSecrets,
  contentsOf,
  defaultVariant,
  fetchTestingSecrets,
  FIXTURE_SECRETS,
  fixturePath,
  neededSecrets,
  PROJECT,
  TESTING_SECRETS,
  testingSecretsFor
} from './testingSecrets.mjs'

const TESTING_SPACE = testingSpace()

const TARGET = {
  origin: 'https://mason.test',
  key: 'mason-key-value-22',
  source: 'MASON_API_KEY'
}
const LIST = `/api/v2/projects/${PROJECT}/secrets`

describe('the testing secrets a scenario needs', () => {
  it('always the testing Space; the declared ones, a fixture secret among them', () => {
    assert.deepEqual(neededSecrets(), { names: ['testingSpace'], optional: [] })
    assert.deepEqual(
      neededSecrets({ secrets: ['anthropic', 'directorTake'] }).names,
      ['testingSpace', 'anthropic', 'directorTake']
    )
  })

  it("each stack service's, the webcam for a bench-webcam role, the keyring for the mail fixture", () => {
    assert.deepEqual(
      neededSecrets({ services: ['real-dictation', 'mail-capture'] }).names,
      ['testingSpace', 'speech', 'anthropic']
    )
    assert.deepEqual(neededSecrets({ services: ['google-maps'] }).names, [
      'testingSpace',
      'googleMaps'
    ])
    assert.deepEqual(
      neededSecrets({
        roles: [{ needs: ['ios-phone'] }, { needs: ['ipad', 'bench-webcam'] }]
      }).names,
      ['testingSpace', 'webcam']
    )
    // The capture card's stream, for a tv-picture role and no other.
    assert.equal(TESTING_SECRETS.benchTv, 'BENCH_TV_URL')
    assert.deepEqual(
      neededSecrets({ roles: [{ needs: ['apple-tv', 'tv-picture'] }] }).names,
      ['testingSpace', 'benchTv']
    )
    assert.deepEqual(
      neededSecrets({ roles: [{ needs: ['apple-tv'] }] }).names,
      ['testingSpace']
    )
    // The feature `webcam` only says the screen is in view: no stream goes with it.
    assert.deepEqual(
      neededSecrets({
        roles: [
          { needs: ['ios-phone', 'webcam'] },
          { needs: ['ios-phone', 'camera', 'stopwatch', 'apple-music'] }
        ]
      }).names,
      ['testingSpace']
    )
    assert.deepEqual(neededSecrets({ roles: [{}] }).names, ['testingSpace'])
    assert.deepEqual(
      neededSecrets({ fixtures: ['mail', 'team-with-roster'] }).names,
      ['testingSpace', 'gogKeyring']
    )
  })

  it('no soak block for a spec under e2e/tests/streaming/, which needs what any other spec does', () => {
    assert.deepEqual(
      neededSecrets({ file: 'e2e/tests/streaming/targeted/owner-panel.e2e.ts' })
        .names,
      ['testingSpace']
    )
    assert.deepEqual(
      neededSecrets({
        file: 'e2e/tests/streaming/targeted/gap-seek.e2e.ts',
        services: ['stream-publisher', 'rtmp-bench']
      }).names,
      ['testingSpace']
    )
    assert.deepEqual(
      neededSecrets({ file: 'e2e/tests/app-shell/splash/phone-launch.e2e.ts' })
        .names,
      ['testingSpace']
    )
    assert.ok(!Object.hasOwn(TESTING_SECRETS, 'soak'))
    assert.ok(!Object.values(TESTING_SECRETS).includes('STREAMING_SOAK'))
    // The dev Space is Mason's DEV_SPACE: a pool stack's caller asks for it, never a spec's needs.
    assert.equal(TESTING_SECRETS.devSpace, 'DEV_SPACE')
    // Eleven, and the site's two (site.mjs).
    assert.equal(Object.keys(TESTING_SECRETS).length, 13)
  })

  it("fetches no AI key for a browser row: a Mason mesh browser runs its AI checks on the hub's keys", () => {
    assert.deepEqual(neededSecrets({ browser: { role: 'browser' } }), {
      names: ['testingSpace'],
      optional: []
    })
    assert.deepEqual(neededSecrets({ secrets: ['anthropic'], browser: {} }), {
      names: ['testingSpace', 'anthropic'],
      optional: []
    })
  })
})

describe('fetching from Mason', () => {
  let dir
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'e2e-secrets-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('lists, then fetches each named one by the id of its default variant, as value, text or base64 contents', async () => {
    const mason = fakeSecrets([
      { id: 1, name: 'ANTHROPIC', value: 'anthropic-fetched-1' },
      // A variant limited to a build config is passed over for the default.
      {
        id: 2,
        name: 'SPEECH',
        configs: ['release'],
        value: 'speech-release-1'
      },
      { id: 3, name: 'SPEECH', value: 'speech-default-1' },
      {
        id: 4,
        name: 'GOG_KEYRING',
        contents: Buffer.from(
          'GOG_KEYRING_PASSWORD=keyring-fetched-1\n'
        ).toString('base64')
      },
      {
        id: 5,
        name: 'WEBCAM_URL',
        text: 'rtsps://camera.example.test/stream-fetched-1'
      },
      { id: 6, name: 'JEV', value: 'jev-unasked-1' }
    ])
    const said = []
    const fetched = await fetchTestingSecrets({
      target: TARGET,
      names: ['anthropic', 'speech', 'gogKeyring', 'webcam'],
      fetchFn: mason.fetchFn,
      say: line => said.push(line)
    })
    assert.deepEqual(fetched, {
      anthropic: 'anthropic-fetched-1',
      speech: 'speech-default-1',
      gogKeyring: 'GOG_KEYRING_PASSWORD=keyring-fetched-1\n',
      webcam: 'rtsps://camera.example.test/stream-fetched-1'
    })
    // Only the named ones; the list carries no contents.
    assert.deepEqual(
      mason.calls.map(call => call.path),
      [LIST, `${LIST}/1`, `${LIST}/3`, `${LIST}/4`, `${LIST}/5`]
    )
    assert.ok(
      mason.calls.every(
        call => call.authorization === 'Bearer mason-key-value-22'
      )
    )
    assert.deepEqual(said, [
      `testing secrets from Mason's teamstation-e2e (https://mason.test): anthropic, speech, gogKeyring, webcam`
    ])
    // Every value is redacted from then on.
    assert.equal(
      redact('a anthropic-fetched-1 b speech-default-1'),
      'a <hidden> b <hidden>'
    )
  })

  it('knows no soak block: asked for one, it blocks as a secret it does not know', async () => {
    await assert.rejects(
      fetchTestingSecrets({
        target: TARGET,
        names: ['soak'],
        fetchFn: fakeSecrets([{ id: 1, name: 'STREAMING_SOAK', text: '{}' }])
          .fetchFn
      }),
      error =>
        error.name === 'Blocked' &&
        /^secret soak is not a testing secret the runner knows/.test(
          error.message
        )
    )
  })

  it('fetches apns as its JSON text, unparsed, needed by real-push, and redacts it from then on', async () => {
    const text = JSON.stringify({
      keyId: 'APNSKEY02',
      teamId: 'APNSTEAM02',
      p8Key: 'apns-p8-fetched-1',
      topic: 'app.teamstation.develop'
    })
    assert.equal(TESTING_SECRETS.apns, 'APNS')
    assert.deepEqual(neededSecrets({ services: ['real-push'] }).names, [
      'testingSpace',
      'apns'
    ])
    assert.deepEqual(
      await fetchTestingSecrets({
        target: TARGET,
        names: ['apns'],
        fetchFn: fakeSecrets([{ id: 1, name: 'APNS', text }]).fetchFn
      }),
      { apns: text }
    )
    assert.equal(redact(`push ${text}`), 'push <hidden>')
    await assert.rejects(
      fetchTestingSecrets({
        target: TARGET,
        names: ['apns'],
        fetchFn: fakeSecrets([]).fetchFn
      }),
      error =>
        error.name === 'Blocked' &&
        error.message ===
          "secret apns is not among Mason's teamstation-e2e secrets (APNS)"
    )
  })

  it("blocks, naming the capture card's stream, when Mason does not hold it", async () => {
    await assert.rejects(
      fetchTestingSecrets({
        target: TARGET,
        names: ['benchTv'],
        fetchFn: fakeSecrets([]).fetchFn
      }),
      error =>
        error.name === 'Blocked' &&
        error.message ===
          "secret benchTv is not among Mason's teamstation-e2e secrets (BENCH_TV_URL)"
    )
    const url = 'rtsp://card.example.test/stream-fetched-3'
    assert.deepEqual(
      await fetchTestingSecrets({
        target: TARGET,
        names: ['benchTv'],
        fetchFn: fakeSecrets([{ id: 1, name: 'BENCH_TV_URL', value: url }])
          .fetchFn
      }),
      { benchTv: url }
    )
    assert.equal(redact(`card ${url}`), 'card <hidden>')
  })

  it('takes an optional name only when Mason has its default, and never blocks on one', async () => {
    const mason = fakeSecrets([
      { id: 1, name: 'TESTING_SPACE', value: 'AK:space-secret-1' },
      { id: 2, name: 'ANTHROPIC', configs: ['ci'], value: 'x-value-1' }
    ])
    assert.deepEqual(
      await fetchTestingSecrets({
        target: TARGET,
        names: ['testingSpace'],
        optional: ['jev', 'anthropic', 'directorTake', 'testingSpace'],
        fetchFn: mason.fetchFn
      }),
      { testingSpace: 'AK:space-secret-1' }
    )
    // Nothing asked: nothing fetched, not even the list.
    const idle = fakeSecrets([])
    assert.deepEqual(
      await fetchTestingSecrets({ target: TARGET, fetchFn: idle.fetchFn }),
      {}
    )
    assert.deepEqual(idle.calls, [])
  })

  it('blocks naming a secret Mason lacks, one with only config-limited variants, and one the runner does not know', async () => {
    const mason = fakeSecrets([
      { id: 2, name: 'SPEECH', configs: ['release'], value: 'speech-release-1' }
    ])
    await assert.rejects(
      fetchTestingSecrets({
        target: TARGET,
        names: ['googleMaps'],
        fetchFn: mason.fetchFn
      }),
      error =>
        error.name === 'Blocked' &&
        error.message ===
          "secret googleMaps is not among Mason's teamstation-e2e secrets (GOOGLE_MAPS)"
    )
    await assert.rejects(
      fetchTestingSecrets({
        target: TARGET,
        names: ['speech'],
        fetchFn: mason.fetchFn
      }),
      error =>
        error.name === 'Blocked' &&
        error.message ===
          "secret speech has no default variant in Mason's teamstation-e2e secrets (SPEECH)"
    )
    await assert.rejects(
      fetchTestingSecrets({
        target: TARGET,
        names: ['places'],
        fetchFn: mason.fetchFn
      }),
      error =>
        error.name === 'Blocked' &&
        error.message ===
          'secret places is not a testing secret the runner knows (e2e/runner/testingSecrets.mjs)'
    )
  })

  it('blocks mason-gap:testing-secrets when the project answers 404 or 403; a refused key, other statuses and broken answers are said', async () => {
    for (const status of [404, 403]) {
      await assert.rejects(
        fetchTestingSecrets({
          target: TARGET,
          names: ['jev'],
          fetchFn: fakeSecrets([], { status }).fetchFn
        }),
        error =>
          error.name === 'Blocked' &&
          error.message ===
            `mason-gap:testing-secrets: Mason answered ${status} for the list of the teamstation-e2e project's secrets on https://mason.test`
      )
    }
    await assert.rejects(
      fetchTestingSecrets({
        target: TARGET,
        names: ['jev'],
        fetchFn: fakeSecrets([], { status: 401 }).fetchFn
      }),
      error =>
        error.name === 'Blocked' &&
        /refused the key from MASON_API_KEY \(401\)/.test(error.message)
    )
    await assert.rejects(
      fetchTestingSecrets({
        target: TARGET,
        names: ['jev'],
        fetchFn: fakeSecrets([], { status: 500 }).fetchFn
      }),
      error =>
        error.name === 'HarnessFault' &&
        /answered 500 for the list/.test(error.message)
    )
    await assert.rejects(
      fetchTestingSecrets({
        target: TARGET,
        names: ['jev'],
        fetchFn: async () => Promise.reject(new Error('connect ECONNREFUSED'))
      }),
      error =>
        error.name === 'HarnessFault' &&
        /did not answer the list: connect ECONNREFUSED/.test(error.message)
    )
    await assert.rejects(
      fetchTestingSecrets({
        target: TARGET,
        names: ['jev'],
        fetchFn: async () => new Response('<html>', { status: 200 })
      }),
      /answer for the list of the teamstation-e2e secrets is not JSON/
    )
    await assert.rejects(
      fetchTestingSecrets({
        target: TARGET,
        names: ['jev'],
        fetchFn: async () => Response.json({ nope: true })
      }),
      /list of the teamstation-e2e secrets is not a list/
    )
    // A list under `secrets` reads the same.
    assert.deepEqual(
      await fetchTestingSecrets({
        target: TARGET,
        names: ['jev'],
        fetchFn: async url =>
          String(url).endsWith('/secrets')
            ? Response.json({ secrets: [{ id: 9, name: 'JEV', configs: [] }] })
            : Response.json({ value: 'jev-wrapped-1' })
      }),
      { jev: 'jev-wrapped-1' }
    )
  })

  it('reads the default variant and the contents of an answer, or says what is wrong', () => {
    assert.deepEqual(
      defaultVariant(
        [
          { name: 'A', configs: ['x'] },
          { name: 'A', id: 2 }
        ],
        'A'
      ),
      { variant: { name: 'A', id: 2 } }
    )
    assert.deepEqual(defaultVariant([], 'A'), { missing: 'missing' })
    assert.throws(
      () => contentsOf({}, 'jev'),
      /answered no value, text or contents for the testing secret jev/
    )
  })

  it('downloads the director take once into the state directory with the testing Space key, reuses it while size and ETag match, and blocks without it', async () => {
    const space = fakeSpace()
    const client = spaceClient({
      key: { accessKey: 'AK', secretKey: 'SK' },
      space: TESTING_SPACE,
      fetchFn: space.fetchFn
    })
    const key = FIXTURE_SECRETS.directorTake
    await client.put(key, Buffer.from('a director take'), 'video/quicktime')
    const mason = fakeSecrets([
      { id: 1, name: 'TESTING_SPACE', value: 'AK:SK' }
    ])
    const made = []
    const makeSpace = options => {
      made.push(options)
      return spaceClient({ ...options, fetchFn: space.fetchFn })
    }
    const stateDir = join(dir, 'state')
    const said = []
    const fetchTake = async () =>
      await fetchTestingSecrets({
        target: TARGET,
        names: ['directorTake'],
        fetchFn: mason.fetchFn,
        stateDir,
        testingSpace: TESTING_SPACE,
        space: makeSpace,
        say: line => said.push(line)
      })
    const first = await fetchTake()
    const file = join(stateDir, 'fixtures', 'director-take', 'take.mov')
    // The Space's key comes with it, as a fixture secret pulls it in.
    assert.deepEqual(first, { testingSpace: 'AK:SK', directorTake: file })
    assert.deepEqual(made[0].key, { accessKey: 'AK', secretKey: 'SK' })
    assert.equal(readFileSync(file, 'utf8'), 'a director take')
    assert.equal(statSync(file).mode & 0o777, 0o600)
    const gets = () =>
      space.calls.filter(
        call => call.method === 'GET' && call.path.endsWith('take.mov')
      ).length
    assert.equal(gets(), 1)
    // Kept: listed again, not downloaded again.
    await fetchTake()
    assert.equal(gets(), 1)
    assert.ok(
      said.includes(
        `directorTake: ${key} as kept in the state directory (size and ETag match)`
      )
    )
    // A new object, of the same size, downloads again: its ETag differs.
    await client.put(key, Buffer.from('a fresher take!'), 'video/quicktime')
    await fetchTake()
    assert.equal(gets(), 2)
    assert.equal(readFileSync(file, 'utf8'), 'a fresher take!')
    await client.put(
      key,
      Buffer.from('a longer director take'),
      'video/quicktime'
    )
    await fetchTake()
    assert.equal(gets(), 3)
    assert.equal(readFileSync(file, 'utf8'), 'a longer director take')
    // Gone from the Space: blocked, naming the key.
    await client.remove(key)
    await assert.rejects(
      fetchTake(),
      error =>
        error.name === 'Blocked' &&
        error.message ===
          'the director take is not in the testing Space (fixtures/director-take/take.mov)'
    )
    assert.ok(existsSync(file))
  })

  describe('the director take on disk', () => {
    const key = FIXTURE_SECRETS.directorTake
    const md5 = bytes => createHash('md5').update(bytes).digest('hex')
    /** The take's GET answered as `body(bytes)` streams it; every other call is the fake Space's. */
    const streamed =
      (space, body) =>
      async (url, init = {}) => {
        if (
          (init.method ?? 'GET') !== 'GET' ||
          !url.pathname.endsWith('take.mov')
        )
          return await space.fetchFn(url, init)
        space.calls.push({
          method: 'GET',
          path: decodeURIComponent(url.pathname).replace(/^\//, ''),
          query: url.search,
          signed: true
        })
        const bytes = space.objects.get(key).bytes
        return {
          status: 200,
          headers: new Headers({ etag: `"${md5(bytes)}"` }),
          body: body(bytes),
          arrayBuffer: () => assert.fail('the take is buffered whole'),
          text: () => assert.fail('the take is buffered whole'),
          blob: () => assert.fail('the take is buffered whole')
        }
      }
    /** A body of `bytes` in `size`-byte chunks, each after `delayMs`; `failAt` errors the stream at that chunk, `endAt` ends it there. */
    const chunks =
      ({ size = 4, delayMs = 0, failAt, endAt } = {}) =>
      bytes => {
        let at = 0
        let index = 0
        return new ReadableStream({
          pull: async controller => {
            if (delayMs > 0)
              await new Promise(resolve => setTimeout(resolve, delayMs))
            if (index === failAt)
              return controller.error(new Error('connection reset mid-take'))
            if (at >= bytes.length || index === endAt) return controller.close()
            controller.enqueue(new Uint8Array(bytes.subarray(at, at + size)))
            at += size
            index += 1
          }
        })
      }
    const setup = async () => {
      const space = fakeSpace()
      const client = spaceClient({
        key: { accessKey: 'AK', secretKey: 'SK' },
        space: TESTING_SPACE,
        fetchFn: space.fetchFn
      })
      const stateDir = join(dir, 'state')
      const folder = join(stateDir, 'fixtures', 'director-take')
      return {
        space,
        client,
        stateDir,
        folder,
        file: join(folder, 'take.mov'),
        stamp: join(folder, 'take.mov.etag')
      }
    }
    const take = (space, stateDir, body) =>
      fixturePath('directorTake', {
        stateDir,
        space: spaceClient({
          key: { accessKey: 'AK', secretKey: 'SK' },
          space: TESTING_SPACE,
          fetchFn: body == null ? space.fetchFn : streamed(space, body)
        })
      })

    it('streams the take to a temporary file chunk by chunk, never buffering it whole, then renames it and its stamp into place', async () => {
      const { space, client, stateDir, folder, file, stamp } = await setup()
      const bytes = Buffer.from(
        'a director take, streamed in many small chunks'
      )
      await client.put(key, bytes, 'video/quicktime')
      const pulled = []
      const body = all => {
        const inner = chunks({ size: 5 })(all)
        const reader = inner.getReader()
        return new ReadableStream({
          pull: async controller => {
            // Nothing is in place until the whole object is down.
            assert.equal(existsSync(file), false)
            const { done, value } = await reader.read()
            if (done) return controller.close()
            pulled.push(value.length)
            controller.enqueue(value)
          }
        })
      }
      assert.equal(await take(space, stateDir, body), file)
      assert.ok(pulled.length >= 9, `pulled in ${pulled.length} chunks`)
      assert.deepEqual(readFileSync(file), bytes)
      assert.equal(readFileSync(stamp, 'utf8'), `${md5(bytes)}\n`)
      assert.equal(statSync(file).mode & 0o777, 0o600)
      assert.equal(statSync(stamp).mode & 0o777, 0o600)
      // No temporary file is left beside the take, nor in .partial/: both were renamed into place.
      assert.deepEqual(readdirSync(folder).sort(), [
        '.partial',
        'take.mov',
        'take.mov.etag'
      ])
      assert.deepEqual(readdirSync(join(folder, '.partial')), [])
    })

    it('lets two runs that miss at once each rename a whole take into place, and never truncates the take a run is reading', async () => {
      const { space, client, stateDir, folder, file, stamp } = await setup()
      const first = Buffer.from('the first director take')
      await client.put(key, first, 'video/quicktime')
      await take(space, stateDir)
      // A scenario reading the kept take, as a later download replaces it.
      const reading = openSync(file, 'r')
      try {
        const fresher = Buffer.from(
          'a fresher director take, longer than the first'
        )
        await client.put(key, fresher, 'video/quicktime')
        const both = await Promise.all([
          take(space, stateDir, chunks({ size: 3, delayMs: 1 })),
          take(space, stateDir, chunks({ size: 7, delayMs: 2 }))
        ])
        assert.deepEqual(both, [file, file])
        assert.equal(
          space.calls.filter(
            call => call.method === 'GET' && call.path.endsWith('take.mov')
          ).length,
          3
        )
        assert.deepEqual(readFileSync(file), fresher)
        assert.equal(readFileSync(stamp, 'utf8'), `${md5(fresher)}\n`)
        assert.deepEqual(readdirSync(folder).sort(), [
          '.partial',
          'take.mov',
          'take.mov.etag'
        ])
        assert.deepEqual(readdirSync(join(folder, '.partial')), [])
        // The reader still has the first take whole: a rename replaced the name, not its bytes.
        const held = Buffer.alloc(first.length + 8)
        assert.deepEqual(
          held.subarray(0, readSync(reading, held, 0, held.length, 0)),
          first
        )
      } finally {
        closeSync(reading)
      }
      // The next run reuses the finished take.
      await take(space, stateDir)
      assert.equal(
        space.calls.filter(
          call => call.method === 'GET' && call.path.endsWith('take.mov')
        ).length,
        3
      )
    })

    it('leaves the kept take and its stamp as they were, and a partial download only in .partial/, named, when a download fails mid-way, ends short or answers another ETag', async () => {
      const { space, client, stateDir, folder, file, stamp } = await setup()
      const kept = Buffer.from('the kept director take')
      await client.put(key, kept, 'video/quicktime')
      await take(space, stateDir)
      const fresher = Buffer.from(
        'a fresher director take that fails to arrive'
      )
      await client.put(key, fresher, 'video/quicktime')
      const untouched = () => {
        assert.deepEqual(readFileSync(file), kept)
        assert.equal(readFileSync(stamp, 'utf8'), `${md5(kept)}\n`)
        assert.deepEqual(readdirSync(folder).sort(), [
          '.partial',
          'take.mov',
          'take.mov.etag'
        ])
      }
      await assert.rejects(
        take(space, stateDir, chunks({ size: 4, failAt: 3 })),
        /connection reset mid-take/
      )
      untouched()
      await assert.rejects(
        take(space, stateDir, chunks({ size: 4, endAt: 3 })),
        error =>
          error.name === 'HarnessFault' &&
          error.message.startsWith(
            `the director take downloaded 12 bytes, not the ${fresher.length} the testing Space lists (${key}); the partial download is left at ${join(folder, '.partial', 'take.mov-')}`
          )
      )
      untouched()
      const otherTag = async (url, init = {}) => {
        const response = await space.fetchFn(url, init)
        if (
          (init.method ?? 'GET') !== 'GET' ||
          !url.pathname.endsWith('take.mov')
        )
          return response
        return new Response(response.body, {
          status: 200,
          headers: { etag: '"0123"' }
        })
      }
      await assert.rejects(
        fixturePath('directorTake', {
          stateDir,
          space: spaceClient({
            key: { accessKey: 'AK', secretKey: 'SK' },
            space: TESTING_SPACE,
            fetchFn: otherTag
          })
        }),
        error =>
          error.name === 'HarnessFault' &&
          error.message.startsWith(
            `the director take downloaded has ETag 0123, not the ${md5(fresher)} the testing Space lists (${key}); the partial download is left at`
          )
      )
      untouched()
      // A Space that answers an error to the GET downloads nothing either.
      const refusing = async (url, init = {}) =>
        (init.method ?? 'GET') === 'GET' && url.pathname.endsWith('take.mov')
          ? new Response('<Error/>', { status: 500 })
          : await space.fetchFn(url, init)
      await assert.rejects(
        fixturePath('directorTake', {
          stateDir,
          space: spaceClient({
            key: { accessKey: 'AK', secretKey: 'SK' },
            space: TESTING_SPACE,
            fetchFn: refusing
          })
        }),
        /the testing Space answered 500 to reading fixtures\/director-take\/take.mov/
      )
      untouched()
      // Once the Space answers whole, the fresher take replaces it.
      await take(space, stateDir)
      assert.deepEqual(readFileSync(file), fresher)
    })
  })
})

describe('the merged secrets', () => {
  it('fetches nothing, and needs no target, when the caller handed every name over, optional ones included', async () => {
    const merged = await testingSecretsFor({
      given: { testingSpace: 'a:b', jev: 'j' },
      names: ['testingSpace'],
      optional: ['jev'],
      resolveTarget: () => assert.fail('no target is resolved')
    })
    assert.deepEqual(merged, { testingSpace: 'a:b', jev: 'j' })
  })

  it('still fetches the optional names the caller left out when it handed every required one, and never blocks on them', async () => {
    const asked = []
    const merged = await testingSecretsFor({
      given: { testingSpace: 'a:b' },
      names: ['testingSpace'],
      optional: ['jev', 'anthropic'],
      resolveTarget: () => TARGET,
      fetchSecrets: async options => {
        asked.push([options.names, options.optional])
        return { anthropic: 'anthropic-fetched' }
      }
    })
    assert.deepEqual(merged, {
      testingSpace: 'a:b',
      anthropic: 'anthropic-fetched'
    })
    assert.deepEqual(asked, [[[], ['jev', 'anthropic']]])
    // Mason serving no project: said, and what the caller handed is all there is.
    const said = []
    const gap = Object.assign(
      new Error('mason-gap:testing-secrets: Mason answered 404'),
      { name: 'Blocked' }
    )
    assert.deepEqual(
      await testingSecretsFor({
        given: { testingSpace: 'a:b' },
        names: ['testingSpace'],
        optional: ['jev'],
        say: line => said.push(line),
        fetchSecrets: async () => Promise.reject(gap)
      }),
      { testingSpace: 'a:b' }
    )
    assert.deepEqual(said, [
      'optional testing secrets not fetched: mason-gap:testing-secrets: Mason answered 404'
    ])
    // Anything else still fails.
    await assert.rejects(
      testingSecretsFor({
        given: {},
        optional: ['jev'],
        fetchSecrets: async () => Promise.reject(new Error('socket hang up'))
      }),
      /socket hang up/
    )
  })

  it('fetches what the caller left out, and keeps what it handed over', async () => {
    const asked = []
    const merged = await testingSecretsFor({
      given: { digitalocean: 'd', testingSpace: 'a:b', jev: 'jev-handed' },
      names: ['testingSpace', 'anthropic'],
      optional: ['jev'],
      resolveTarget: () => TARGET,
      fetchSecrets: async options => {
        asked.push([
          options.resolveTarget(),
          options.names,
          options.optional,
          options.spaceKey
        ])
        return { anthropic: 'anthropic-fetched' }
      }
    })
    assert.deepEqual(merged, {
      digitalocean: 'd',
      testingSpace: 'a:b',
      jev: 'jev-handed',
      anthropic: 'anthropic-fetched'
    })
    // The handed Space key goes along, for a fixture secret's download.
    assert.deepEqual(asked, [[TARGET, ['anthropic'], [], 'a:b']])
  })

  it('downloads a fixture secret with the Space key the caller handed, asking no Mason target (a browser droplet run has none)', async () => {
    const space = fakeSpace()
    const key = FIXTURE_SECRETS.directorTake
    await spaceClient({
      key: { accessKey: 'AK', secretKey: 'SK' },
      space: TESTING_SPACE,
      fetchFn: space.fetchFn
    }).put(key, Buffer.from('a director take'), 'video/quicktime')
    const made = []
    const said = []
    const stateDir = mkdtempSync(join(tmpdir(), 'e2e-secrets-'))
    try {
      const merged = await testingSecretsFor({
        given: { testingSpace: 'AK:SK' },
        names: ['testingSpace', 'directorTake'],
        optional: ['jev', 'anthropic'],
        resolveTarget: () => {
          throw Object.assign(
            new Error(
              'no Mason target (MASON_URL and MASON_API_KEY are not handed)'
            ),
            { name: 'Blocked' }
          )
        },
        stateDir,
        testingSpace: TESTING_SPACE,
        space: options => {
          made.push(options.key)
          return spaceClient({ ...options, fetchFn: space.fetchFn })
        },
        say: line => said.push(line)
      })
      assert.deepEqual(merged, {
        testingSpace: 'AK:SK',
        directorTake: join(stateDir, 'fixtures', 'director-take', 'take.mov')
      })
      assert.deepEqual(made, [{ accessKey: 'AK', secretKey: 'SK' }])
      // The optional AI keys are skipped without a target, never blocking.
      assert.ok(
        said.includes(
          'optional testing secrets not fetched: no Mason target (MASON_URL and MASON_API_KEY are not handed)'
        ),
        said.join('\n')
      )
      // A target that fails otherwise still fails.
      await assert.rejects(
        fetchTestingSecrets({
          resolveTarget: () => assert.fail('broken'),
          optional: ['jev']
        }),
        /broken/
      )
    } finally {
      rmSync(stateDir, { recursive: true, force: true })
    }
  })

  it('fetches the variants all at once, not one after another', async () => {
    const mason = fakeSecrets(
      masonVariants(
        { anthropic: 'a-1', speech: 's-1', jev: 'j-1' },
        TESTING_SECRETS
      )
    )
    let open = 0
    let most = 0
    const fetchFn = async (url, init) => {
      if (String(url).endsWith('/secrets'))
        return await mason.fetchFn(url, init)
      open++
      most = Math.max(most, open)
      await new Promise(resolve => setImmediate(resolve))
      open--
      return await mason.fetchFn(url, init)
    }
    assert.deepEqual(
      await fetchTestingSecrets({
        target: TARGET,
        names: ['anthropic', 'speech', 'jev'],
        fetchFn
      }),
      { anthropic: 'a-1', speech: 's-1', jev: 'j-1' }
    )
    assert.equal(most, 3)
  })

  it('checks which mapped names Mason has, by name only', async () => {
    const mason = fakeSecrets([
      { id: 1, name: 'ANTHROPIC', value: 'a-value-1' },
      { id: 2, name: 'JEV', configs: ['ci'], value: 'j-value-1' }
    ])
    const rows = await checkTestingSecrets({
      target: TARGET,
      fetchFn: mason.fetchFn
    })
    assert.deepEqual(rows.slice(0, 3), [
      { name: 'anthropic', masonName: 'ANTHROPIC', state: 'present' },
      { name: 'jev', masonName: 'JEV', state: 'no default variant' },
      { name: 'speech', masonName: 'SPEECH', state: 'missing' }
    ])
    assert.equal(rows.length, Object.keys(TESTING_SECRETS).length)
    assert.deepEqual(
      mason.calls.map(call => call.path),
      [LIST]
    )
  })
})
