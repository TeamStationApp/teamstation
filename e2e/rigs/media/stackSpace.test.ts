import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BlockedError } from '../../core/result'
import type { HarnessContext } from '../../core/spec'
import {
  type BroadcastStatus,
  type MediaJob,
  stackApi,
  stackControl,
  stackMedia,
  untilBroadcast,
  untilMediaJob
} from './stackSpace'

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

describe('the stack’s media actions', function () {
  it('sends each action to the remux route and answers what it said', async function () {
    const sent: unknown[] = []
    const answers: Record<string, unknown> = {
      programme: { path: '/p.mp4', bytes: 3 },
      'single-file': { videoId: 'vid_1' },
      segment: { output: 'done\n' },
      objects: { objects: [{ key: 'videos/a', size: 1 }] },
      play: { eventId: 'evt_1' },
      machine: { vcpus: 2, memGiB: 4 },
      take: { path: '/t.mp4', bytes: 9, streams: ['video/h264'], firstDts: 0 },
      broadcast: { id: 'bc1', t0: 5, events: [], exit: null },
      'broadcast-group': { t0: 5, lead: 1, broadcasts: [] },
      'broadcast-status': { events: [], exit: null },
      'broadcast-stop': { events: [], exit: 143 },
      'ingest-files': { live: {}, names: [], sizes: {}, master: '' }
    }
    const media = stackMedia({
      remux: async body => {
        sent.push(body)
        return answers[(body as { action: string }).action]
      }
    })
    expect(await media.programme({ seconds: 1, path: '/p.mp4' })).deep.equals(
      answers.programme
    )
    expect(
      await media.singleFile({
        videoId: 'vid_1',
        gameId: 'gam_1',
        title: 't',
        startAt: 'now',
        seconds: 1
      })
    ).deep.equals({ videoId: 'vid_1' })
    expect(await media.segment(['--all'])).equals('done\n')
    expect(await media.objects('videos/')).deep.equals([
      { key: 'videos/a', size: 1 }
    ])
    expect(
      await media.play({
        gameId: 'g',
        battingTeamId: 't',
        videoId: 'v',
        secondsIn: 1,
        atBatIndex: 0
      })
    ).equals('evt_1')
    expect(await media.machine()).deep.equals({ vcpus: 2, memGiB: 4 })
    expect(await media.take({ seconds: 2, path: '/t.mp4' })).deep.equals(
      answers.take
    )
    expect(
      await media.broadcast({ url: 'rtmp://x/live/k', duration: 9 })
    ).deep.equals(answers.broadcast)
    expect(
      await media.broadcastGroup([{ url: 'rtmp://x/live/k', duration: 9 }])
    ).deep.equals(answers['broadcast-group'])
    expect(await media.broadcastStatus('bc1')).deep.equals({
      events: [],
      exit: null
    })
    expect((await media.broadcastStop('bc1')).exit).equals(143)
    expect((await media.ingestFiles('vid_1')).names).deep.equals([])
    expect(sent.slice(-6)).deep.equals([
      { action: 'take', seconds: 2, path: '/t.mp4' },
      { action: 'broadcast', url: 'rtmp://x/live/k', duration: 9 },
      {
        action: 'broadcast-group',
        broadcasts: [{ url: 'rtmp://x/live/k', duration: 9 }]
      },
      { action: 'broadcast-status', id: 'bc1' },
      { action: 'broadcast-stop', id: 'bc1' },
      { action: 'ingest-files', videoId: 'vid_1' }
    ])
  })

  it('blocks a stack with no control routes, and names its API', function () {
    const ctx = { stack: { origin: 'https://e2e.example.test/' } }
    expect(() => stackControl(ctx as unknown as HarnessContext)).throws(
      BlockedError,
      'no control routes'
    )
    const control = { remux: async () => null }
    expect(
      stackControl({
        stack: { ...ctx.stack, control }
      } as unknown as HarnessContext)
    ).equals(control)
    expect(stackApi(ctx as unknown as HarnessContext)).equals(
      'https://e2e.example.test/api/v1'
    )
  })
})

describe('waiting on a broadcast', function () {
  const media = (
    statuses: BroadcastStatus[]
  ): { broadcastStatus: () => Promise<BroadcastStatus> } => ({
    broadcastStatus: async () =>
      statuses.length > 1 ? statuses.shift()! : statuses[0]
  })
  const publishing: BroadcastStatus = {
    events: [{ at: 1, event: 'publish' }],
    exit: null
  }

  it('answers the first status that is done', async function () {
    const done = await untilBroadcast(
      media([{ events: [], exit: null }, publishing]),
      'bc1',
      'the publish',
      status => status.events.some(one => one.event === 'publish'),
      { everyMs: 1 }
    )
    expect(done).equals(publishing)
  })

  it('names a broadcast that ended first, and one that never gets there', async function () {
    try {
      await untilBroadcast(
        media([{ events: [{ at: 1, event: 'stopped' }], exit: 1 }]),
        'bc1',
        'the publish',
        () => false
      )
      expect.fail('expected the end to be named')
    } catch (error) {
      expect((error as Error).message)
        .contains('ended (exit 1) before the publish')
        .and.contains('stopped')
    }
    try {
      await untilBroadcast(
        media([{ events: [], exit: null }]),
        'bc1',
        'the publish',
        () => false,
        { timeoutMs: 5, everyMs: 2 }
      )
      expect.fail('expected a timeout')
    } catch (error) {
      expect((error as Error).message).equals(
        'timed out waiting for the publish'
      )
    }
  })
})

describe('the stack’s catalogue and generated media', function () {
  const job = (over: Partial<MediaJob>): MediaJob => ({
    id: 'mj1',
    action: 'test-pattern',
    state: 'running',
    done: 0,
    total: 4,
    startedAt: 1,
    updatedAt: 1,
    ...over
  })

  it('asks for a long action without waiting, then follows its job to its result', async function () {
    const sent: Array<Record<string, unknown>> = []
    const jobs = [
      job({}),
      job({ done: 2, updatedAt: 2 }),
      job({
        state: 'done',
        done: 4,
        updatedAt: 3,
        result: { videoId: 'vid_1' }
      })
    ]
    const media = stackMedia(
      {
        remux: async body => {
          sent.push(body as Record<string, unknown>)
          const { action } = body as { action: string }
          if (action === 'media-job') return jobs.shift()
          if (['test-pattern', 'recording', 'copy-video'].includes(action))
            return { job: 'mj1' }
          return { path: '/x', bytes: 1, id: 'tp1' }
        }
      },
      { jobEveryMs: 1 }
    )
    expect(
      await media.testPattern({
        gameId: 'gam_1',
        label: 'Home',
        startAt: '2026-12-02T00:00:00Z'
      })
    ).deep.equals({ videoId: 'vid_1' })
    jobs.push(
      job({
        state: 'done',
        result: { videoId: 'vid_2', durationSec: 120, bytes: 9 }
      })
    )
    expect(
      await media.recording({
        gameId: 'gam_1',
        title: 'Home Plate',
        startAt: '2026-12-02T00:00:00Z',
        seconds: 120
      })
    ).deep.equals({ videoId: 'vid_2', durationSec: 120, bytes: 9 })
    expect(sent[0]).deep.equals({
      action: 'test-pattern',
      gameId: 'gam_1',
      label: 'Home',
      startAt: '2026-12-02T00:00:00Z',
      wait: false
    })
    expect(sent[1]).deep.equals({ action: 'media-job', id: 'mj1' })
    expect(sent.find(one => one.action === 'recording')).deep.include({
      wait: false
    })
    jobs.push(job({ state: 'done', result: { videoId: 'vid_4', copied: 7 } }))
    expect(
      await media.copyVideo({ videoId: 'vid_3', toVideoId: 'vid_4' })
    ).deep.equals({ videoId: 'vid_4', copied: 7 })
    expect(sent.find(one => one.action === 'copy-video')).deep.equals({
      action: 'copy-video',
      videoId: 'vid_3',
      toVideoId: 'vid_4',
      wait: false
    })

    await media.testPatternLive({
      url: 'rtmp://x/live/k',
      label: 'Home',
      seconds: 60
    })
    await media.still({
      width: 1,
      height: 1,
      source: 'testsrc2',
      path: '/s.png'
    })
    await media.clip({
      width: 2,
      height: 2,
      fps: 1,
      seconds: 1,
      path: '/c.mp4'
    })
    await media.blob({ bytes: 3, path: '/b' })
    expect(sent.slice(-4).map(one => one.action)).deep.equals([
      'test-pattern-live',
      'still',
      'clip',
      'blob'
    ])
  })

  it('names a job that failed, and one that stopped moving', async function () {
    const failed = await untilMediaJob(
      { mediaJob: async () => job({ state: 'failed', error: 'no Space' }) },
      'mj1',
      'the test pattern’s Home'
    ).catch(messageOf)
    expect(failed).equals(
      'the test pattern’s Home failed on the stack: no Space'
    )
    const stuck = await untilMediaJob(
      { mediaJob: async () => job({ done: 1 }) },
      'mj1',
      'the recording Home Plate',
      { stallMs: 5, everyMs: 2 }
    ).catch(messageOf)
    expect(stuck).equals(
      'the recording Home Plate stopped moving on the stack: 1 of 4 done, nothing for 0 s'
    )
  })

  it('waits as long as the job keeps moving', async function () {
    let at = 0
    const answer = await untilMediaJob(
      {
        mediaJob: async () =>
          ++at < 5
            ? job({ updatedAt: at })
            : job({ state: 'done', result: 'ok' })
      },
      'mj1',
      'the copy',
      { stallMs: 1, everyMs: 2 }
    )
    expect(answer).equals('ok')
  })
})
