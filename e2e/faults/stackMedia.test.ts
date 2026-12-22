import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, describe, it } from 'mocha'

import { SpaceRefusal } from '../../src/server/media/images'
import type { SpaceSettings } from '../../src/server/media/spacesHls'
import type { StackDatabase } from './database'
import {
  copyAcrossBuckets,
  cutArgs,
  indexReader,
  type MediaCatalogue,
  type MediaIndex,
  patternKey,
  publicUrl,
  readCatalogue,
  stackMediaActions,
  type StackMediaDeps,
  stagedPrefix
} from './stackMedia'

const urlOf = (input: string | URL | Request): string =>
  typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.href
      : input.url
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)
const statusOf = (error: unknown): unknown =>
  (error as { status?: unknown }).status

const SPACE: SpaceSettings = {
  endpoint: 'https://sfo3.digitaloceanspaces.com',
  region: 'sfo3',
  bucket: 'stack-media-test',
  accessKeyId: 'AKID',
  secretAccessKey: 'SECRET'
}

const CATALOGUE: MediaCatalogue = {
  version: 1,
  source: {
    endpoint: 'https://sfo3.digitaloceanspaces.com',
    bucket: 'dev-media',
    prefix: 'e2e-fixtures/stack-media/abc'
  },
  index: { sha256: 'a'.repeat(64), bytes: 10 }
}

const INDEX: MediaIndex = {
  testPattern: {
    width: 1920,
    height: 1080,
    fps: 60,
    codecs: 'hvc1',
    durationSec: 5630.3,
    angles: {
      Home: {
        segments: {
          durationSec: 5630.3,
          bytes: 60,
          files: [
            ['init.mp4', 10],
            ['master.m3u8', 5],
            ['seg000000.m4s', 30],
            ['video.m3u8', 15]
          ]
        },
        'single-file': {
          durationSec: 5630.3,
          bytes: 50,
          files: [
            ['master.m3u8', 5],
            ['video.m3u8', 15],
            ['video.mp4', 30]
          ]
        }
      },
      Primary: {}
    }
  },
  recording: {
    name: 'recording.mp4',
    bytes: 4,
    durationSec: 3600,
    width: 640,
    height: 360,
    fps: 30,
    codecs: 'avc1'
  }
}

interface Fakes {
  deps: StackMediaDeps
  copiedAcross: string[]
  copiedWithin: Array<{ sourceKey: string; key: string; acl?: string }>
  put: string[]
  queries: Array<{ text: string; values: unknown[] }>
  space: Map<string, number>
  logs: string[]
}

function fakes(
  options: {
    across?: boolean
    rows?: Array<Record<string, unknown>>
    shortKey?: string
  } = {}
): Fakes {
  const scratch = mkdtempSync(join(tmpdir(), 'stack-media-test-'))
  const space = new Map<string, number>()
  const copiedAcross: string[] = []
  const copiedWithin: Fakes['copiedWithin'] = []
  const put: string[] = []
  const queries: Fakes['queries'] = []
  const logs: string[] = []
  const sizeOf = (key: string): number => {
    for (const [name, layouts] of Object.entries(INDEX.testPattern.angles)) {
      for (const [layout, packaged] of Object.entries(layouts)) {
        for (const [file, bytes] of packaged?.files ?? []) {
          if (key.endsWith(patternKey(name, layout as never, file)))
            return bytes
        }
      }
    }
    return 4
  }
  const database: StackDatabase = {
    query: async (text, values) => {
      queries.push({ text, values })
      if (text.includes('SELECT')) {
        return { rows: options.rows ?? [], rowCount: options.rows?.length ?? 0 }
      }
      return { rows: [], rowCount: 1 }
    },
    close: async () => undefined
  }
  let ids = 0
  let jobs = 0
  const deps: StackMediaDeps = {
    catalogue: () => CATALOGUE,
    index: async () => INDEX,
    space: () => SPACE,
    database,
    fetch: async () => new Response(new Uint8Array([1, 2, 3, 4])),
    copyAcross: async ({ sourceKey, key }) => {
      if (options.across === false) return false
      copiedAcross.push(sourceKey)
      space.set(key, sizeOf(sourceKey))
      return true
    },
    copyWithin: async ({ sourceKey, key, acl }) => {
      copiedWithin.push({ sourceKey, key, ...(acl == null ? {} : { acl }) })
      space.set(
        key,
        options.shortKey != null && key.endsWith(options.shortKey)
          ? 1
          : (space.get(sourceKey) ?? -1)
      )
    },
    putFile: async ({ key }) => {
      put.push(key)
      space.set(key, sizeOf(key))
    },
    list: async (_space, prefix) =>
      [...space.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, size]) => ({ key, size, etag: '"e"' })),
    retry: async work => await work(),
    ffmpeg: () => 'ffmpeg',
    run: async () => ({ stdout: '' }),
    ingest: async ({ title }) => ({
      videoId: `vid_${title}`,
      bytes: 9,
      durationSec: 120
    }),
    scratch,
    makeVideoId: () => `vid_${++ids}`,
    makeSecret: () => 'f'.repeat(32),
    makeJobId: () => `mj${++jobs}`,
    now: () => 1000 + ids,
    log: line => {
      logs.push(line)
    }
  }
  return { deps, copiedAcross, copiedWithin, put, queries, space, logs }
}

const ASK = {
  gameId: 'gam_1',
  label: 'Home',
  startAt: '2026-12-02T10:00:00.000Z',
  seconds: 5630.3
}

describe('the stack’s catalogue media', function () {
  it('copies a video’s objects to another video’s secret path, pieces first, and says when either is missing', async function () {
    const from = `videos/vid_src-${'a'.repeat(32)}/`
    const f = fakes({
      rows: [
        { id: 'vid_src', space_secret: 'a'.repeat(32) },
        { id: 'vid_copy', space_secret: 'c'.repeat(32) }
      ]
    })
    for (const [name, bytes] of [
      ['master.m3u8', 5],
      ['init.mp4', 10],
      ['seg000000.m4s', 30],
      ['video.m3u8', 15]
    ] as const)
      f.space.set(`${from}${name}`, bytes)
    f.space.set('videos/vid_src/stills/1.jpg', 3)
    const actions = stackMediaActions(f.deps)
    expect(
      await actions['copy-video']({ videoId: 'vid_src', toVideoId: 'vid_copy' })
    ).deep.equals({ videoId: 'vid_copy', copied: 4 })
    const to = `videos/vid_copy-${'c'.repeat(32)}/`
    expect(f.copiedWithin).deep.equals([
      {
        sourceKey: `${from}init.mp4`,
        key: `${to}init.mp4`,
        acl: 'public-read'
      },
      {
        sourceKey: `${from}seg000000.m4s`,
        key: `${to}seg000000.m4s`,
        acl: 'public-read'
      },
      { sourceKey: `${from}master.m3u8`, key: `${to}master.m3u8` },
      { sourceKey: `${from}video.m3u8`, key: `${to}video.m3u8` }
    ])
    expect(f.space.get(`${to}seg000000.m4s`)).equals(30)
    expect(f.queries[0].values).deep.equals([['vid_src', 'vid_copy']])

    // Without waiting: a job to follow.
    const asked = (await actions['copy-video']({
      videoId: 'vid_src',
      toVideoId: 'vid_copy',
      wait: false
    })) as { job: string }
    const followed = async (): Promise<Record<string, unknown>> => {
      for (;;) {
        const job = (await actions['media-job']({ id: asked.job })) as Record<
          string,
          unknown
        >
        if (job.state !== 'running') return job
        await new Promise(resolve => setTimeout(resolve, 1))
      }
    }
    expect(await followed()).deep.include({
      state: 'done',
      result: { videoId: 'vid_copy', copied: 4 }
    })

    const missing = stackMediaActions(
      fakes({ rows: [{ id: 'vid_src', space_secret: null }] }).deps
    )
    const refused = await missing['copy-video']({
      videoId: 'vid_src',
      toVideoId: 'vid_copy'
    }).catch((error: unknown) => error)
    expect(messageOf(refused)).equals('no video vid_copy')
    expect(statusOf(refused)).equals(404)
    const same = await actions['copy-video']({
      videoId: 'vid_src',
      toVideoId: 'vid_src'
    }).catch((error: unknown) => error)
    expect(statusOf(same)).equals(400)
  })

  it('copies an angle into the Space once, then into the video’s secret path, and writes its row', async function () {
    const f = fakes()
    const actions = stackMediaActions(f.deps)
    const made = (await actions['test-pattern'](ASK)) as Record<string, unknown>
    expect(made).deep.equals({
      videoId: 'vid_1',
      layout: 'segments',
      durationSec: 5630.3,
      bytes: 60,
      objects: 4,
      reused: false,
      staged: 4,
      copied: 4
    })
    const staged = stagedPrefix(CATALOGUE)
    expect(staged).equals('e2e-media/aaaaaaaaaaaaaaaa/')
    expect(f.copiedAcross).deep.equals(
      ['init.mp4', 'master.m3u8', 'seg000000.m4s', 'video.m3u8'].map(
        name =>
          `e2e-fixtures/stack-media/abc/test-pattern/Home/segments/${name}`
      )
    )
    const prefix = `videos/vid_1-${'f'.repeat(32)}/`
    // Pieces public, playlists private and last, as an upload puts them.
    expect(f.copiedWithin.map(one => [one.key, one.acl ?? null])).deep.equals([
      [`${prefix}init.mp4`, 'public-read'],
      [`${prefix}seg000000.m4s`, 'public-read'],
      [`${prefix}master.m3u8`, null],
      [`${prefix}video.m3u8`, null]
    ])
    const insert = f.queries.find(one => one.text.includes('INSERT'))!
    expect(insert.values).deep.equals([
      'vid_1',
      'gam_1',
      'Home',
      '2026-12-02T10:00:00.000Z',
      5630.3,
      1920,
      1080,
      'hvc1',
      '60',
      'f'.repeat(32)
    ])

    // A second angle of the same layout's objects is staged already.
    const again = (await actions['test-pattern']({
      ...ASK,
      title: 'Home again'
    })) as Record<string, unknown>
    expect(again.staged).equals(0)
    expect(f.copiedAcross).length(4)
  })

  it('answers a ready video of the game and title as it is', async function () {
    const f = fakes({
      rows: [{ id: 'vid_9', duration_sec: 5630.3, size_bytes: '60' }]
    })
    const made = (await stackMediaActions(f.deps)['test-pattern'](
      ASK
    )) as Record<string, unknown>
    expect(made).deep.include({ videoId: 'vid_9', reused: true, copied: 0 })
    expect(f.copiedWithin).length(0)
    expect(f.queries[0].values).deep.equals(['gam_1', 'Home'])
  })

  it('makes one video of two asks at once', async function () {
    const f = fakes()
    const actions = stackMediaActions(f.deps)
    const [one, two] = (await Promise.all([
      actions['test-pattern'](ASK),
      actions['test-pattern'](ASK)
    ])) as Array<Record<string, unknown>>
    expect(one.videoId).equals(two.videoId)
    expect(f.queries.filter(query => query.text.includes('INSERT'))).length(1)
  })

  it('reads and puts each object when the stack’s key may not copy across buckets', async function () {
    const f = fakes({ across: false })
    const made = (await stackMediaActions(f.deps)['test-pattern']({
      ...ASK,
      layout: 'single-file'
    })) as Record<string, unknown>
    expect(made).deep.include({ layout: 'single-file', staged: 3 })
    expect([...f.put].sort()).deep.equals(
      ['master.m3u8', 'video.m3u8', 'video.mp4'].map(
        name =>
          `e2e-media/aaaaaaaaaaaaaaaa/test-pattern/Home/single-file/${name}`
      )
    )
    expect(f.logs).length(1)
    expect(f.logs[0]).match(/may not copy from the dev Space/)
    // A single file keeps the old, private path.
    expect(
      f.copiedWithin.every(one => one.key.startsWith('videos/vid_1/'))
    ).equals(true)
    expect(f.copiedWithin.every(one => one.acl == null)).equals(true)
  })

  it('refuses a video whose objects did not all arrive, before any row', async function () {
    const f = fakes({ shortKey: 'seg000000.m4s' })
    let error: unknown
    try {
      await stackMediaActions(f.deps)['test-pattern'](ASK)
    } catch (caught) {
      error = caught
    }
    expect(String(error)).match(/1 of 4 objects of Home did not arrive whole/)
    expect(f.queries.some(query => query.text.includes('INSERT'))).equals(false)
  })

  it('refuses what the catalogue cannot give', async function () {
    const actions = stackMediaActions(fakes().deps)
    const refused = async (body: Record<string, unknown>): Promise<string> =>
      await actions['test-pattern']({ ...ASK, ...body }).then(
        () => 'made',
        (error: unknown) => String(error)
      )
    expect(await refused({ label: 'Left' })).match(
      /label is one of Home, Primary/
    )
    expect(await refused({ label: 'Primary' })).match(/has no segments Primary/)
    expect(await refused({ seconds: 600 })).match(/never encoded on the stack/)
    expect(await refused({ layout: 'tiles' })).match(
      /layout is segments or single-file/
    )
    expect(await refused({ startAt: 'soon' })).match(/startAt is a time/)
    expect(await refused({ gameId: 'a b' })).match(
      /gameId is not a valid gameId/
    )
    expect(await refused({ wait: 'yes' })).match(/wait is true or false/)
  })

  it('needs the stack’s Space and database', async function () {
    const f = fakes()
    const none = stackMediaActions({ ...f.deps, space: () => undefined })
    expect(await none['test-pattern'](ASK).catch(statusOf)).equals(501)
    const { database: _database, ...rest } = f.deps
    const noDb = stackMediaActions(rest)
    expect(await noDb['test-pattern'](ASK).catch(messageOf)).match(
      /no database/
    )
    const { ingest: _ingest, ...noIngest } = f.deps
    expect(
      await stackMediaActions(noIngest)
        .recording({ ...ASK, title: 'Home Plate', seconds: 60 })
        .catch(messageOf)
    ).match(/no database/)
  })

  it('answers a job at once when asked not to wait, and its progress until done', async function () {
    const f = fakes()
    const actions = stackMediaActions(f.deps)
    const { job } = (await actions['test-pattern']({
      ...ASK,
      wait: false
    })) as {
      job: string
    }
    expect(job).match(/^mj/)
    let state = (await actions['media-job']({ id: job })) as Record<
      string,
      unknown
    >
    for (let i = 0; i < 50 && state.state === 'running'; i++) {
      await new Promise(resolve => setImmediate(resolve))
      state = (await actions['media-job']({ id: job })) as Record<
        string,
        unknown
      >
    }
    expect(state).deep.include({ state: 'done', done: 8, total: 8 })
    expect((state.result as { videoId: string }).videoId).equals('vid_1')
    expect(
      await actions['media-job']({ id: 'mj_none' }).catch(statusOf)
    ).equals(404)

    const failing = stackMediaActions({
      ...f.deps,
      index: async () => {
        throw new Error('no index')
      }
    })
    const { job: bad } = (await failing['test-pattern']({
      ...ASK,
      wait: false
    })) as {
      job: string
    }
    await new Promise(resolve => setImmediate(resolve))
    expect(await failing['media-job']({ id: bad })).deep.include({
      state: 'failed',
      error: 'no index'
    })
  })

  it('cuts the recording and takes it in through the app’s ingest', async function () {
    const f = fakes()
    const ran: string[][] = []
    const ingested: unknown[] = []
    const actions = stackMediaActions({
      ...f.deps,
      run: async (file, args) => {
        ran.push([file, ...args])
        writeFileSync(args[args.length - 1], 'cut')
        return { stdout: '' }
      },
      ingest: async options => {
        ingested.push(options)
        return { videoId: 'vid_rec', bytes: 3, durationSec: 120 }
      }
    })
    const made = await actions.recording({
      gameId: 'gam_1',
      title: 'Home Plate',
      startAt: ASK.startAt,
      seconds: 120
    })
    expect(made).deep.equals({ videoId: 'vid_rec', bytes: 3, durationSec: 120 })
    expect(ran[0].slice(0, 1)).deep.equals(['ffmpeg'])
    expect(ran[0]).include.members(['-t', '120', '-c', 'copy'])
    expect(ran[0][ran[0].length - 1]).match(/home-plate\.mp4$/)
    expect(ingested[0]).deep.include({
      gameId: 'gam_1',
      title: 'Home Plate',
      startAt: new Date(ASK.startAt)
    })
    // The source is fetched once for every recording.
    await actions.recording({
      gameId: 'gam_1',
      title: 'First Base',
      startAt: ASK.startAt,
      seconds: 60
    })
    expect(ran).length(2)
    expect(
      await actions
        .recording({
          gameId: 'gam_1',
          title: 'x',
          startAt: ASK.startAt,
          seconds: 4000
        })
        .catch(messageOf)
    ).match(/at most the catalogue's recording, 3600/)
    expect(
      await actions
        .recording({
          gameId: 'gam_1',
          title: 'x',
          startAt: ASK.startAt,
          seconds: 0
        })
        .catch(messageOf)
    ).match(/seconds is a number of seconds/)
  })

  it('refuses a recording source of the wrong length', async function () {
    const f = fakes()
    const actions = stackMediaActions({
      ...f.deps,
      fetch: async () => new Response(new Uint8Array([1]))
    })
    expect(
      await actions
        .recording({
          gameId: 'gam_1',
          title: 'x',
          startAt: ASK.startAt,
          seconds: 9
        })
        .catch(messageOf)
    ).match(/is 1 bytes, not 4/)
  })
})

describe('the media catalogue’s index and objects', function () {
  const dirs: string[] = []
  after(function () {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  })

  it('reads the index once, checked against its sha256', async function () {
    const text = JSON.stringify(INDEX)
    const sha256 = createHash('sha256').update(text).digest('hex')
    const urls: string[] = []
    const read = indexReader(
      () => ({ ...CATALOGUE, index: { sha256, bytes: text.length } }),
      async input => {
        urls.push(urlOf(input))
        return new Response(text)
      }
    )
    expect(await read()).deep.equals(INDEX)
    expect(await read()).deep.equals(INDEX)
    expect(urls).deep.equals([
      'https://dev-media.sfo3.digitaloceanspaces.com/e2e-fixtures/stack-media/abc/index.json'
    ])
    const wrong = indexReader(
      () => CATALOGUE,
      async () => new Response(text)
    )
    expect(await wrong().catch(messageOf)).match(
      /is not the one mediaCatalogue.json names/
    )
    const missing = indexReader(
      () => CATALOGUE,
      async () => new Response('', { status: 404 })
    )
    expect(await missing().catch(messageOf)).match(/answered 404/)
  })

  it('names each object’s public URL, path style for a stand-in', function () {
    expect(
      publicUrl(CATALOGUE.source, patternKey('1st', 'segments', 'a b.m4s'))
    ).equals(
      'https://dev-media.sfo3.digitaloceanspaces.com/e2e-fixtures/stack-media/abc/test-pattern/1st/segments/a%20b.m4s'
    )
    expect(
      publicUrl(
        {
          ...CATALOGUE.source,
          endpoint: 'http://127.0.0.1:9199',
          pathStyle: true
        },
        'index.json'
      )
    ).equals(
      'http://127.0.0.1:9199/dev-media/e2e-fixtures/stack-media/abc/index.json'
    )
  })

  it('cuts without encoding, its index first', function () {
    expect(cutArgs('in.mp4', 120, 'out.mp4')).deep.equals([
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      'in.mp4',
      '-t',
      '120',
      '-map',
      '0',
      '-c',
      'copy',
      '-movflags',
      '+faststart',
      'out.mp4'
    ])
  })

  it('commits a catalogue that names its index’s sha256 and no bucket', function () {
    // Named apart from stackMedia.ts: require('./stackMedia') would load a
    // stackMedia.json before it.
    const committed = JSON.parse(
      readFileSync(join(__dirname, 'mediaCatalogue.json'), 'utf8')
    ) as Record<string, any>
    expect(committed.version).equals(1)
    expect(committed.source).not.have.property('bucket')
    expect(committed.source.prefix).equals(
      `e2e-fixtures/stack-media/${committed.index.sha256}`
    )
    expect(committed.index.sha256).match(/^[0-9a-f]{64}$/)
  })

  it('reads the checkout’s catalogue', function () {
    const checkout = mkdtempSync(join(tmpdir(), 'stack-media-checkout-'))
    dirs.push(checkout)
    mkdirSync(join(checkout, 'e2e', 'faults'), { recursive: true })
    const { bucket: _bucket, ...source } = CATALOGUE.source
    writeFileSync(
      join(checkout, 'e2e', 'faults', 'mediaCatalogue.json'),
      JSON.stringify({ ...CATALOGUE, source })
    )
    expect(readCatalogue(checkout, 'dev-media')).deep.equals(CATALOGUE)
    expect(() => readCatalogue(checkout, undefined)).throws(
      /no E2E_MEDIA_BUCKET/
    )
  })

  it('copies across buckets with a signed copy source, and says when the key may not', async function () {
    const sent: Array<{ url: string; headers: Record<string, string> }> = []
    const answer =
      (response: Response) =>
      async (
        input: string | URL | Request,
        init?: RequestInit
      ): Promise<Response> => {
        sent.push({
          url: urlOf(input),
          headers: init?.headers as Record<string, string>
        })
        return response
      }
    const copy = {
      space: SPACE,
      sourceBucket: 'dev-media',
      sourceKey: 'e2e-fixtures/a b/seg.m4s',
      key: 'e2e-media/x/seg.m4s',
      contentType: 'video/iso.segment'
    }
    expect(
      await copyAcrossBuckets(copy, answer(new Response('<CopyObjectResult/>')))
    ).equals(true)
    expect(sent[0].headers['x-amz-copy-source']).equals(
      '/dev-media/e2e-fixtures/a%20b/seg.m4s'
    )
    expect(sent[0].url).match(
      /^https:\/\/stack-media-test\.sfo3\.digitaloceanspaces\.com\/e2e-media\/x\/seg\.m4s\?/
    )
    expect(sent[0].url).match(/x-amz-copy-source/)
    expect(
      await copyAcrossBuckets(
        copy,
        answer(
          new Response('<Error><Code>AccessDenied</Code></Error>', {
            status: 403
          })
        )
      )
    ).equals(false)
    const failed = await copyAcrossBuckets(
      copy,
      answer(new Response('<Error><Code>InternalError</Code></Error>'))
    ).catch((error: unknown) => error)
    expect(failed).instanceOf(SpaceRefusal)
    expect((failed as SpaceRefusal).status).equals(500)
    const missing = await copyAcrossBuckets(
      copy,
      answer(
        new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 })
      )
    ).catch((error: unknown) => error)
    expect((missing as SpaceRefusal).status).equals(404)
  })
})
