import * as files from 'node:fs/promises'
import { join } from 'node:path'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import {
  encodeFragmented,
  stampFile,
  writeLive
} from '../../test/wallClockFixtures'
import { deleteVideo } from '../media/deleteVideo'
import { listSpaceObjects } from '../media/spacesVideo'
import { parseMediaPlaylist, readRecordingStamps } from '../media/wallClockScan'
import {
  drainLiveController,
  drainPublishForTest,
  finishStream,
  localTickForTest,
  queueLiveWorkForTest,
  RECONNECT_GRACE_MS,
  stopLiveController,
  sweepLocalCopies,
  sync
} from './controller'
import * as finishVideo from './finishVideo'
import { originFixture, until } from './originFixtures'
import { placeSegmentOnTimeline, timelineStartSec } from './segmentClock'
import {
  configureIngest,
  forcePublishForTest,
  WRITER_INIT_NAME,
  WRITER_PLAYLIST_NAME,
  writerForTest
} from './splitter'

describe('closing a live Space origin', function () {
  this.timeout(60000)
  let f: Awaited<ReturnType<typeof originFixture>>
  beforeEach(async () => {
    f = await originFixture()
  })
  afterEach(async () => {
    await f?.close()
  })

  async function published(seconds = 3): Promise<void> {
    await f.stage(seconds)
    await f.begin()
    await drainPublishForTest(f.videoId)
    expect((await f.row())?.storage).equals('spaces')
  }
  async function finish(): Promise<void> {
    await finishStream(f.options, f.stream.id, 'Finished')
    await drainPublishForTest(f.videoId)
  }
  async function retry(): Promise<void> {
    await f.f.h.db
      .updateTable('videos')
      .set({ updated_at: new Date(Date.now() - 3600000) })
      .where('id', '=', f.videoId)
      .execute()
    await sweepLocalCopies(f.options)
    await drainPublishForTest(f.videoId)
  }

  it('closes the same objects, drains more than one scan batch, and removes scratch after verification', async () => {
    await published(12)
    f.requests.length = 0
    await finish()
    const row = await f.row()
    expect(row?.spaces_verified_at).not.equals(null)
    expect(row?.local_delete_after).equals(null)
    expect(row?.status).equals('ready')
    expect(await f.body()).contains('#EXT-X-ENDLIST')
    expect(await files.stat(f.dir).catch(() => undefined)).equals(undefined)
    // The origin's own pieces are the recording, kept as they were published.
    // The fake Space keeps each object's headers in files beside it.
    const names = (await files.readdir(f.remoteDir)).filter(
      name => !/\.(acl|cache-control|content-type)$/.test(name)
    )
    expect(names).not.contains('video.mp4')
    expect(names).contains('index.m3u8')
    expect(names.some(name => /^init\d*\.mp4$/.test(name))).equals(true)
    expect(names.filter(name => /^seg\d{6}\.m4s$/.test(name)).length).equals(12)
    if (process.env.TS_PROOF_TRACE != null) {
      console.log(
        `\n    closed origin recording, ${names.length} objects:\n${[...names]
          .sort((a, b) => a.localeCompare(b))
          .map(name => `      ${name}`)
          .join('\n')}`
      )
    }
    const stills = await files.readdir(join(f.oldRemoteDir, 'stills'))
    expect(stills.some(name => name.endsWith('.jpg'))).equals(true)
    expect(
      f.requests.filter(r => r.method === 'PUT' && r.key.endsWith('.m4s'))
    ).length(0)
    const anchors = await f.f.h.db
      .selectFrom('video_wall_anchors')
      .select('media_ms')
      .where('video_id', '=', f.videoId)
      .orderBy('media_ms')
      .execute()
    expect(anchors).length(12)
    expect(anchors.at(-1)?.media_ms).equals(11000)
    console.log(
      'closed playlist:',
      await f.body(),
      'objects:',
      names,
      'scratch removed:',
      true
    )
  })

  /**
   * A published recording of three seconds, and what a camera that came back
   * ten seconds in left when this process died under its writer: two closed
   * pieces that nothing placed, still on the writer's own clock. Each file was
   * last written as its second ended, the first a minute ago.
   */
  async function crashedReturn(): Promise<number> {
    const startMs = Date.now() - 60_000
    const writtenAt = async (name: string, atSec: number): Promise<void> => {
      const at = new Date(startMs + atSec * 1000)
      await files.utimes(join(f.dir, name), at, at)
    }
    const date = (atSec: number): string =>
      `#EXT-X-PROGRAM-DATE-TIME:${new Date(startMs + atSec * 1000).toISOString()}`
    await f.stage(3, 'libx265')
    const path = join(f.dir, 'master.m3u8')
    const playlist = await files.readFile(path, 'utf8')
    await files.writeFile(
      path,
      playlist.replace('#EXTINF', `${date(0)}\n#EXTINF`)
    )
    for (const at of [0, 1, 2]) await writtenAt(`seg00000${at}.m4s`, at + 1)
    await f.begin()
    await drainPublishForTest(f.videoId)
    for (const [from, to] of [
      ['init.mp4', WRITER_INIT_NAME],
      ['seg000000.m4s', 'seg000003.m4s'],
      ['seg000001.m4s', 'seg000004.m4s']
    ]) {
      await files.copyFile(join(f.dir, from), join(f.dir, to))
    }
    await writtenAt('seg000003.m4s', 11)
    await writtenAt('seg000004.m4s', 12)
    await files.writeFile(
      join(f.dir, WRITER_PLAYLIST_NAME),
      [
        '#EXTM3U',
        `#EXT-X-MAP:URI="${WRITER_INIT_NAME}"`,
        '#EXTINF:1.000000,',
        date(10),
        'seg000003.m4s',
        '#EXTINF:1.000000,',
        date(11),
        'seg000004.m4s',
        ''
      ].join('\n')
    )
    return startMs
  }

  it('sends what a crashed writer left, each piece at its time, before the local copy goes', async () => {
    await crashedReturn()
    await finish()
    const names = parseMediaPlaylist(await f.body()).segments.map(
      piece => piece.uri
    )
    expect(names).deep.equals(
      [0, 1, 2, 3, 4].map(number => `seg00000${number}.m4s`)
    )
    const init = await files.readFile(join(f.remoteDir, 'init.mp4'))
    const startOf = async (name: string): Promise<number> =>
      timelineStartSec(init, await files.readFile(join(f.remoteDir, name))) ??
      Number.NaN
    expect(await startOf('seg000003.m4s')).closeTo(10, 0.001)
    expect(await startOf('seg000004.m4s')).closeTo(11, 0.001)
    expect((await f.row())?.spaces_verified_at).not.equals(null)
    expect(await files.stat(f.dir).catch(() => undefined)).equals(undefined)
  })

  it('stores when a crashed writer’s pieces arrived, not when the close placed them', async () => {
    const startMs = await crashedReturn()
    await finish()
    const points = await f.f.h.db
      .selectFrom('video_wall_anchors')
      .select(['wall', 'source'])
      .where('video_id', '=', f.videoId)
      .orderBy('media_ms')
      .execute()
    // These pieces carry no wall clock, so each goes by its file's own time.
    expect(
      points.map(point => [
        point.source,
        new Date(point.wall).getTime() - startMs
      ])
    ).deep.equals(
      [0, 1000, 2000, 10_000, 11_000].map(wallMs => ['arrival', wallMs])
    )
  })

  it('keeps the file of a piece it could not read, through the close and a later sweep, until the video is deleted', async () => {
    await crashedReturn()
    const cut = (await files.readFile(join(f.dir, 'seg000003.m4s'))).subarray(
      0,
      20
    )
    await files.writeFile(join(f.dir, 'seg000003.m4s'), cut)
    const said: string[] = []
    f.options.log = message => said.push(message)
    await finish()

    // The rest of the recording is sent and verified without it.
    const body = await f.body()
    expect(body).contains('seg000004.m4s')
    expect(body).not.contains('seg000003.m4s')
    expect((await f.row())?.spaces_verified_at).not.equals(null)
    expect((await f.row())?.local_delete_after).equals(null)
    expect(said.join('\n')).contains('; seg000003.m4s stay unlisted')
    expect(said).contains(
      `live: ${f.videoId}: seg000003.m4s kept in ${f.dir}: the recording does not list them`
    )
    const pieces = async (): Promise<string[]> =>
      (await files.readdir(f.dir)).filter(name => name.endsWith('.m4s'))
    expect(await pieces()).deep.equals(['seg000003.m4s'])

    // Even a sweep told to take the local copy leaves it.
    await f.f.h.db
      .updateTable('videos')
      .set({ local_delete_after: new Date(0) })
      .where('id', '=', f.videoId)
      .execute()
    await sweepLocalCopies(f.options)
    expect((await f.row())?.local_delete_after).equals(null)
    expect(await pieces()).deep.equals(['seg000003.m4s'])
    expect(await files.readFile(join(f.dir, 'seg000003.m4s'))).deep.equals(cut)

    await deleteVideo(
      { db: f.f.h.db, space: f.f.h.space, mediaRoot: f.root },
      f.videoId
    )
    expect(await files.stat(f.dir).catch(() => undefined)).equals(undefined)
  })

  it('ends a recording on its largest part: the Space’s master and the row', async () => {
    await published()
    // A later part: the same fragments under an init segment saying 1280x720.
    const first = await files.readFile(join(f.dir, 'init.mp4'))
    const entry = first.indexOf(Buffer.from('avc1', 'latin1'))
    expect(entry).above(0)
    const later = Buffer.from(first)
    later.writeUInt16BE(1280, entry + 4 + 24)
    later.writeUInt16BE(720, entry + 4 + 26)
    await files.writeFile(join(f.dir, 'init000003.mp4'), later)
    await files.copyFile(
      join(f.dir, 'seg000000.m4s'),
      join(f.dir, 'seg000003.m4s')
    )
    const playlist = await files.readFile(join(f.dir, 'master.m3u8'), 'utf8')
    await files.writeFile(
      join(f.dir, 'master.m3u8'),
      `${playlist.replace('#EXT-X-ENDLIST\n', '')}#EXT-X-DISCONTINUITY\n#EXT-X-MAP:URI="init000003.mp4"\n#EXTINF:1,\nseg000003.m4s\n`
    )
    expect((await f.row())?.width).equals(160)

    await finish()
    const row = await f.row()
    expect(row?.spaces_verified_at).not.equals(null)
    expect(row?.width).equals(1280)
    expect(row?.height).equals(720)
    expect(
      await files.readFile(join(f.remoteDir, 'master.m3u8'), 'utf8')
    ).contains('RESOLUTION=1280x720')
  })

  it('says its span on the clock when a later part starts apart from the earlier one', async () => {
    await published()
    const init = await files.readFile(join(f.dir, 'init.mp4'))
    await files.writeFile(join(f.dir, 'init000003.mp4'), init)
    await files.writeFile(
      join(f.dir, 'seg000003.m4s'),
      placeSegmentOnTimeline(
        init,
        await files.readFile(join(f.dir, 'seg000000.m4s')),
        300
      )!
    )
    const playlist = await files.readFile(join(f.dir, 'master.m3u8'), 'utf8')
    const lengthBefore = [...playlist.matchAll(/#EXTINF:([\d.]+)/g)].reduce(
      (sum, found) => sum + Number(found[1]),
      0
    )
    expect(lengthBefore).below(300)
    await files.writeFile(
      join(f.dir, 'master.m3u8'),
      `${playlist.replace('#EXT-X-ENDLIST\n', '')}#EXT-X-DISCONTINUITY\n#EXT-X-MAP:URI="init000003.mp4"\n#EXTINF:1,\nseg000003.m4s\n`
    )

    await finish()
    const row = await f.row()
    expect(row?.spaces_verified_at).not.equals(null)
    expect(row?.duration_sec).closeTo(301, 0.5)
  })

  for (const fault of ['put', 'read', 'different'] as const) {
    it(`retains scratch when the ${fault} close fails and retries after restart`, async () => {
      await published()
      f.store.faults.set(
        fault === 'put'
          ? { method: 'PUT', key: /index\.m3u8$/, status: 503 }
          : fault === 'read'
            ? { method: 'GET', key: /index\.m3u8$/, status: 503 }
            : {
                method: 'GET',
                key: /index\.m3u8$/,
                readBack: Buffer.from('#EXTM3U\n')
              }
      )
      await finish()
      expect((await f.row())?.spaces_verified_at).equals(null)
      expect((await f.row())?.status_message).equals(
        'Not yet copied off this machine'
      )
      expect((await files.stat(f.dir)).isDirectory()).equals(true)
      console.log('failed close:', (await f.row())?.status_message)
      stopLiveController()
      await drainLiveController()
      f.store.faults.clear()
      await retry()
      expect((await f.row())?.spaces_verified_at).not.equals(null)
      expect(await files.stat(f.dir).catch(() => undefined)).equals(undefined)
      expect(await f.body()).contains('#EXT-X-ENDLIST')
      console.log('retried close:', await f.body())
    })
  }

  for (const phase of [
    'queued close',
    'finish',
    'retry',
    'sweep',
    'sync'
  ] as const) {
    it(`does not restart publication when stopped during a ${phase} query`, async () => {
      await published()
      if (phase === 'retry' || phase === 'sweep') {
        await f.f.h.db
          .updateTable('videos')
          .set({ status: 'ready', updated_at: new Date(Date.now() - 3600000) })
          .where('id', '=', f.videoId)
          .execute()
      }
      if (phase === 'sync') {
        await f.f.h.db
          .updateTable('live_streams')
          .set({ closes_at: new Date(Date.now() - 1000) })
          .where('id', '=', f.stream.id)
          .execute()
      }
      const db = f.options.db
      let release!: () => void
      const blocked = new Promise<void>(resolve => {
        release = resolve
      })
      let entered = false
      let paused = false
      f.options.db = db.withPlugin({
        transformQuery: ({ node }) => node,
        transformResult: async ({ result }) => {
          const retryRow = result.rows.some(row => 'streamId' in row)
          if (!paused && (phase !== 'retry' || retryRow)) {
            paused = true
            entered = true
            await blocked
          }
          return result
        }
      })
      let unblockQueue!: () => void
      let pending: Promise<void> = Promise.resolve()
      try {
        if (phase === 'queued close') {
          const queued = new Promise<void>(resolve => {
            unblockQueue = resolve
          })
          queueLiveWorkForTest(`publish:${f.videoId}`, async () => {
            await queued
          })
          // Finalization completes first; pause only the queued close's lookup.
          const finishingOptions = { ...f.options, db }
          await finishStream(finishingOptions, f.stream.id, 'Finished')
          finishingOptions.db = f.options.db
          unblockQueue()
          pending = drainPublishForTest(f.videoId)
        } else {
          pending =
            phase === 'finish'
              ? finishStream(f.options, f.stream.id, 'Finished')
              : phase === 'sync'
                ? sync(f.options)
                : sweepLocalCopies(f.options)
        }
        await until(async () => entered)
        stopLiveController()
        f.requests.length = 0
        release()
        await pending
        await drainPublishForTest(f.videoId)
        expect(f.requests.filter(request => request.method === 'PUT')).length(0)
        expect((await f.row())?.spaces_verified_at).equals(null)
        expect((await files.stat(f.dir)).isDirectory()).equals(true)
      } finally {
        release()
        unblockQueue?.()
        await pending
        f.options.db = db
      }
      // The next controller can still finish the retained recording.
      await retry()
      expect((await f.row())?.spaces_verified_at).not.equals(null)
      expect(await f.body()).contains('#EXT-X-ENDLIST')
    })
  }

  it('removes a deleted video after its origin close failed, retrying a failed prefix deletion', async () => {
    await published()
    f.store.faults.set({ method: 'PUT', key: /index\.m3u8$/, status: 503 })
    await finish()
    expect((await f.row())?.spaces_verified_at).equals(null)
    await f.f.h.db.deleteFrom('videos').where('id', '=', f.videoId).execute()
    f.store.faults.clear()
    f.store.faults.set({ method: 'DELETE', status: 503 })
    await sync(f.options)
    await drainPublishForTest(f.videoId)
    expect(await files.stat(f.dir).catch(() => undefined)).equals(undefined)
    f.store.faults.clear()
    await sync(f.options)
    await drainPublishForTest(f.videoId)
    expect(await files.readdir(f.remoteDir)).deep.equals([])
    expect(await f.objects()).deep.equals([])
  })

  it('retries prefix deletion when a queued close finds its video already deleted', async () => {
    await published()
    let release!: () => void
    const blocked = new Promise<void>(resolve => {
      release = resolve
    })
    queueLiveWorkForTest(`publish:${f.videoId}`, async () => {
      await blocked
    })
    try {
      await finishStream(f.options, f.stream.id, 'Finished')
      await f.f.h.db.deleteFrom('videos').where('id', '=', f.videoId).execute()
      f.store.faults.set({ method: 'DELETE', status: 503 })
      release()
      await drainPublishForTest(f.videoId)
      expect(await files.stat(f.dir).catch(() => undefined)).equals(undefined)
      expect((await files.readdir(f.remoteDir)).length).greaterThan(0)
      f.store.faults.clear()
      await sync(f.options)
      await sweepLocalCopies(f.options)
      await drainPublishForTest(f.videoId)
      expect(await files.readdir(f.remoteDir)).deep.equals([])
      expect(await f.objects()).deep.equals([])
    } finally {
      release()
    }
  })

  it('queues a stale local retry behind the initial remux', async () => {
    await f.stage()
    f.store.faults.set({ method: 'PUT', status: 503 })
    await f.begin()
    await drainPublishForTest(f.videoId)
    const mutableFinish = finishVideo as {
      toRecording: typeof finishVideo.toRecording
    }
    const original = mutableFinish.toRecording
    let calls = 0
    let release!: () => void
    const blocked = new Promise<void>(resolve => {
      release = resolve
    })
    mutableFinish.toRecording = async (...args) => {
      calls++
      await blocked
      return await original(...args)
    }
    try {
      await finishStream(f.options, f.stream.id, 'Finished')
      await until(async () => calls === 1)
      await f.f.h.db
        .updateTable('videos')
        .set({ updated_at: new Date(Date.now() - 3600000) })
        .where('id', '=', f.videoId)
        .execute()
      await sweepLocalCopies(f.options)
      await new Promise(resolve => setTimeout(resolve, 100))
      expect(calls).equals(1)
      release()
      await drainPublishForTest(f.videoId)
      expect(calls).equals(1)
      expect(
        (await files.stat(join(f.dir, 'recording', 'video.m3u8'))).isFile()
      ).equals(true)
    } finally {
      release()
      await drainPublishForTest(f.videoId)
      mutableFinish.toRecording = original
    }
  })

  it('leaves durable cleanup work if removal fails after verification', async () => {
    await published()
    const mutableFiles = require('node:fs/promises') as { rm: typeof files.rm }
    const original = mutableFiles.rm
    let failed = false
    mutableFiles.rm = async (...args: Parameters<typeof files.rm>) => {
      if (args[0] === f.dir && !failed) {
        failed = true
        throw new Error('Synthetic removal failure')
      }
      await original(...args)
    }
    try {
      await finish()
    } finally {
      mutableFiles.rm = original
    }
    expect(failed).equals(true)
    expect((await f.row())?.spaces_verified_at).not.equals(null)
    expect((await f.row())?.local_delete_after).not.equals(null)
    expect((await files.stat(f.dir)).isDirectory()).equals(true)
    // The sweep takes rows whose marker is strictly before its own now.
    await new Promise(resolve => setTimeout(resolve, 5))
    await sweepLocalCopies(f.options)
    expect((await f.row())?.local_delete_after).equals(null)
    expect(await files.stat(f.dir).catch(() => undefined)).equals(undefined)
  })

  it('lets a first-segment acknowledgement race ready without blocking finish', async () => {
    await f.stage()
    f.store.faults.set({ method: 'PUT', key: /seg000000/, delayMs: 2500 })
    await f.begin()
    await until(async () =>
      f.requests.some(
        r => r.method === 'PUT' && r.key.endsWith('seg000000.m4s')
      )
    )
    await finishStream(f.options, f.stream.id, 'Finished')
    expect((await f.row())?.status).equals('ready')
    expect((await f.row())?.storage).equals('local')
    const viewerRoot = f.media.mediaRoot
    for (const root of [viewerRoot, f.options.mediaRoot]) {
      f.media.mediaRoot = root
      const reply = await f.f.h.request(
        'GET',
        `/videos/${f.videoId}/playback`,
        undefined,
        105
      )
      expect(await reply.json()).includes({
        url: null,
        unavailable: true,
        pending: true
      })
    }
    f.media.mediaRoot = viewerRoot
    await drainPublishForTest(f.videoId)
    expect((await f.row())?.storage).equals('spaces')
    expect((await f.row())?.spaces_verified_at).not.equals(null)
    expect(await f.body()).contains('#EXT-X-ENDLIST')
    const playable = await f.f.h.request(
      'GET',
      `/videos/${f.videoId}/playback`,
      undefined,
      105
    )
    expect((await playable.json()).url).contains('/hls/index.m3u8?')
  })

  it('keeps no Space recordings on the existing local path', async () => {
    f.options.space = undefined
    await f.stage()
    await f.begin()
    await finish()
    expect((await f.row())?.storage).equals('local')
    expect(
      (await files.stat(join(f.dir, 'recording', 'video.m3u8'))).isFile()
    ).equals(true)
    expect(f.requests).length(0)
  })

  it('uses the existing recording fallback when the Space took no live fragment', async () => {
    await f.stage()
    f.store.faults.set({ method: 'PUT', status: 503 })
    await f.begin()
    await drainPublishForTest(f.videoId)
    expect((await f.row())?.storage).equals('local')
    f.store.faults.clear()
    await finish()
    expect((await f.row())?.spaces_verified_at).not.equals(null)
    expect(
      await files.readFile(join(f.remoteDir, 'master.m3u8'), 'utf8')
    ).contains('video.m3u8')
    // The fallback's recording, segments as it lies, and no single file.
    expect((await files.stat(join(f.remoteDir, 'init.mp4'))).isFile()).equals(
      true
    )
    expect(
      await files.readFile(join(f.remoteDir, 'video.m3u8'), 'utf8')
    ).does.not.contain('BYTERANGE')
    await files.stat(join(f.remoteDir, 'video.mp4')).then(
      () => expect.fail('no single file in the Space'),
      () => undefined
    )
  })

  it('puts a fallback recording under a new secret when the origin left pieces of the same names', async () => {
    // The origin published, but the row never heard (its first-segment
    // update did not land): the end goes the no-origin way, over the same
    // prefix, where `seg000000.m4s` is a live piece a CDN may hold.
    await f.stage()
    await f.begin()
    await drainPublishForTest(f.videoId)
    const left = (await files.readdir(f.remoteDir)).filter(name =>
      /^seg\d{6}\.m4s$/.test(name)
    )
    expect(left.length).greaterThan(0)
    await f.f.h.db
      .updateTable('videos')
      .set({ storage: 'local', spaces_verified_at: null })
      .where('id', '=', f.videoId)
      .execute()
    await finish()
    const row = await f.row()
    expect(row?.spaces_verified_at).not.equals(null)
    expect(row?.space_secret).not.equals(f.spaceSecret)
    const fresh = join(
      f.remoteDir,
      '..',
      `${f.videoId}-${row?.space_secret ?? ''}`
    )
    expect(await files.readFile(join(fresh, 'video.m3u8'), 'utf8')).contains(
      'seg000000.m4s'
    )
    expect((await files.stat(join(fresh, 'init.mp4'))).isFile()).equals(true)
    // What the origin left is gone, so nothing old answers for the new names.
    expect(
      (await files.readdir(f.remoteDir).catch(() => [])).filter(name =>
        /\.(m4s|mp4|m3u8)$/.test(name)
      )
    ).deep.equals([])
  })

  it('takes back a copy under a new secret that did not verify, and makes no third one on the retry', async () => {
    await f.stage()
    await f.begin()
    await drainPublishForTest(f.videoId)
    await f.f.h.db
      .updateTable('videos')
      .set({ storage: 'local', spaces_verified_at: null })
      .where('id', '=', f.videoId)
      .execute()
    // Every verify GET of a piece fails; uploads still land.
    f.store.faults.set({
      method: 'GET',
      key: /-[0-9a-f]{32}\/seg\d{6}\.m4s$/,
      status: 404
    })
    await finish()
    expect((await f.row())?.storage).equals('local')
    expect((await f.row())?.space_secret).equals(f.spaceSecret)
    const prefixes = async (): Promise<string[]> =>
      [
        ...new Set(
          (
            await listSpaceObjects(f.options.space!, `videos/${f.videoId}-`)
          ).map(key => key.split('/')[1])
        )
      ].sort((a, b) => a.localeCompare(b))
    // Only the row's own prefix: the copy that did not verify was removed.
    expect(await prefixes()).deep.equals([`${f.videoId}-${f.spaceSecret}`])
    f.store.faults.clear()
    await retry()
    const row = await f.row()
    expect(row?.storage).equals('spaces')
    expect(await prefixes()).deep.equals([
      `${f.videoId}-${row?.space_secret ?? ''}`
    ])
  })

  it('reconciles settled frame clocks at close and preserves unstamped arrival spans', async () => {
    const plain = join(f.root, 'plain.mp4')
    const stamped = join(f.root, 'stamped.mp4')
    await encodeFragmented(plain, { codec: 'hevc', seconds: 8 })
    await stampFile(plain, stamped, 1700000000000)
    await files.mkdir(f.dir, { recursive: true })
    await writeLive(stamped, f.dir, { seconds: 2 })
    await f.begin()
    await sync(f.options)
    await localTickForTest(f.options)
    await drainPublishForTest(f.videoId)
    await writeLive(plain, f.dir, { fromSec: 2, seconds: 2, startNumber: 2 })
    await sync(f.options)
    await localTickForTest(f.options)
    await writeLive(stamped, f.dir, { fromSec: 5, seconds: 2, startNumber: 4 })
    await sync(f.options)
    await localTickForTest(f.options)
    const init = await files.readFile(join(f.dir, 'init.mp4'))
    const playlist = parseMediaPlaylist(
      await files.readFile(join(f.dir, 'master.m3u8'), 'utf8')
    )
    for (const segment of playlist.segments.slice(4)) {
      const path = join(f.dir, segment.uri)
      await files.writeFile(
        path,
        placeSegmentOnTimeline(init, await files.readFile(path), 1.1)!
      )
    }
    const expected = await readRecordingStamps(f.dir, {
      playlistFile: 'master.m3u8'
    })
    const arrivals = await f.f.h.db
      .selectFrom('video_wall_anchors')
      .selectAll()
      .where('video_id', '=', f.videoId)
      .where('source', '=', 'arrival')
      .orderBy('media_ms')
      .execute()
    await finish()
    const actual = await f.f.h.db
      .selectFrom('video_wall_anchors')
      .selectAll()
      .where('video_id', '=', f.videoId)
      .orderBy('media_ms')
      .execute()
    expect(actual.filter(a => a.source === 'arrival')).deep.equals(arrivals)
    expect(
      actual
        .filter(a => a.source === 'sei')
        .map(a => [a.media_ms, new Date(a.wall).getTime()])
    ).deep.equals(expected.points.map(p => [p.mediaMs, p.wallMs]))
    expect((await f.row())?.spaces_verified_at).not.equals(null)
  })

  it('closes an uploaded replacement’s Space copy while retaining its restoration relationship', async () => {
    await published()
    const replacement = `${f.videoId}_replacement`
    await f.f.h.db
      .insertInto('videos')
      .values({
        id: replacement,
        game_id: 'gam_origin',
        kind: 'program',
        title: 'Replacement',
        storage: 'local',
        status: 'ready'
      })
      .execute()
    await f.f.h.db
      .updateTable('videos')
      .set({ replaced_by: replacement, hidden: true })
      .where('id', '=', f.videoId)
      .execute()
    await finish()
    expect((await f.row())?.replaced_by).equals(replacement)
    expect((await f.row())?.spaces_verified_at).not.equals(null)
    expect(await f.body()).contains('#EXT-X-ENDLIST')
    expect(await files.stat(f.dir).catch(() => undefined)).equals(undefined)
  })

  it('publishes a grace close and the reopened growing playlist with a one-second cache', async () => {
    await published()
    await f.f.h.db
      .updateTable('live_streams')
      .set({
        state: 'idle',
        last_published_at: new Date(Date.now() - RECONNECT_GRACE_MS - 1000)
      })
      .where('id', '=', f.stream.id)
      .execute()
    await sync(f.options)
    await drainPublishForTest(f.videoId)
    const playback = await (
      await f.f.h.request(
        'GET',
        `/videos/${f.videoId}/playback`,
        undefined,
        105
      )
    ).json()
    const url = playback.url.replace('/api/v1', '')
    const closed = await f.f.h.request('GET', url, undefined, null)
    expect(closed.headers.get('cache-control')).contains('max-age=1')
    expect(await closed.text()).contains('#EXT-X-ENDLIST')
    const fake = join(f.root, 'writer.sh')
    await files.writeFile(fake, '#!/bin/sh\nexec sleep 30\n')
    await files.chmod(fake, 0o755)
    configureIngest({
      ...f.options.live,
      ffmpegPath: fake,
      log: () => {},
      onEvent: () => {}
    })
    forcePublishForTest(f.stream.key, true)
    await until(async () => writerForTest(f.stream.key) != null)
    await drainPublishForTest(f.videoId)
    expect(await f.body()).not.contains('#EXT-X-ENDLIST')
    await new Promise(resolve => setTimeout(resolve, 1100))
    const reopened = await f.f.h.request('GET', url, undefined, null)
    expect(reopened.headers.get('cache-control')).contains('max-age=1')
    expect(await reopened.text()).not.contains('#EXT-X-ENDLIST')
    console.log(
      'grace close and reopen:',
      closed.headers.get('cache-control'),
      await f.body()
    )
  })
})
