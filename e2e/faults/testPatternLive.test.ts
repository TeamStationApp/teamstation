import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { type FlvTag, MSG } from '../publisher/rtmpPublish'
import type { MediaCatalogue, MediaIndex } from './stackMedia'
import {
  copyArgs,
  encodeArgs,
  ingestUrl,
  type LiveDeps,
  mediaToPipe,
  type PatternChild,
  type PatternPublisher,
  progressReader,
  relayFlv,
  testPatternLiveActions
} from './testPatternLive'

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const CATALOGUE: MediaCatalogue = {
  version: 1,
  source: {
    endpoint: 'https://sfo3.digitaloceanspaces.com',
    bucket: 'dev-media',
    prefix: 'e2e-fixtures/stack-media/abc'
  },
  index: { sha256: 'a'.repeat(64), bytes: 10 }
}

const INDEX = {
  testPattern: {
    angles: {
      Primary: { segments: { durationSec: 1, bytes: 1, files: [] } },
      Home: { segments: { durationSec: 1, bytes: 1, files: [] } }
    }
  }
} as unknown as MediaIndex

const URL = 'rtmp://ingest.example.test:1935/live/key-1.a'

/** A child FFmpeg whose output the test writes and whose exit it decides. */
class FakeChild extends EventEmitter implements PatternChild {
  media?: PassThrough
  stdout = new PassThrough()
  stderr = new PassThrough()
  killed: NodeJS.Signals[] = []
  constructor(
    readonly file: string,
    readonly args: string[]
  ) {
    super()
  }

  progress(outTimeUs: number, frame = 1): void {
    this.stdout.write(
      `frame=${frame}\nout_time_us=${outTimeUs}\nspeed=1.00x\nprogress=continue\n`
    )
  }

  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    this.killed.push(signal)
    setImmediate(() => this.emit('exit', null))
    return true
  }
}

/** One FLV tag's bytes: its header, its data and its length after it. */
function flvTag(type: number, timestamp: number, data: number[]): Buffer {
  const head = Buffer.alloc(11)
  head[0] = type
  head.writeUIntBE(data.length, 1, 3)
  head.writeUIntBE(timestamp, 4, 3)
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(11 + data.length)
  return Buffer.concat([head, Buffer.from(data), tail])
}

const FLV_HEADER = Buffer.from([0x46, 0x4c, 0x56, 1, 5, 0, 0, 0, 9, 0, 0, 0, 0])

/** An ingest that takes a publish when the test says, and may hang up. */
class FakePublisher implements PatternPublisher {
  sent: FlvTag[] = []
  closed = 0
  hungUp = false
  take: () => void = () => undefined
  refuse: (error: Error) => void = () => undefined
  private readonly opened = new Promise<void>((resolve, reject) => {
    this.take = resolve
    this.refuse = reject
  })

  async open(): Promise<void> {
    await this.opened
  }

  sendTag(tag: FlvTag): void {
    if (this.hungUp) throw new Error('the RTMP connection is closed')
    this.sent.push(tag)
  }

  close(): void {
    this.closed++
  }
}

const turn = async (): Promise<void> => {
  await new Promise(resolve => setImmediate(resolve))
}

function harness(onSpawn: (child: FakeChild) => void = () => undefined): {
  deps: LiveDeps
  children: FakeChild[]
  broadcastCalls: unknown[]
  publishers: Array<{ url: string; publisher: FakePublisher }>
  actions: ReturnType<typeof testPatternLiveActions>
} {
  const children: FakeChild[] = []
  const broadcastCalls: unknown[] = []
  const publishers: Array<{ url: string; publisher: FakePublisher }> = []
  let ids = 0
  const deps: LiveDeps = {
    catalogue: () => CATALOGUE,
    index: async () => INDEX,
    ffmpeg: () => '/srv/ffmpeg',
    livePort: () => 1936,
    publisher: url => {
      const publisher = new FakePublisher()
      publishers.push({ url, publisher })
      return publisher
    },
    spawn: (file, args, { media }) => {
      const child = new FakeChild(file, args)
      if (media) child.media = new PassThrough()
      children.push(child)
      setImmediate(() => {
        onSpawn(child)
      })
      return child
    },
    makeId: () => `tp${++ids}`,
    now: () => 5000,
    log: () => undefined,
    startedMs: 50
  }
  const broadcasts = {
    'broadcast-status': async (body: Record<string, unknown>) => {
      broadcastCalls.push(['status', body])
      return { events: [], exit: null }
    },
    'broadcast-stop': async (body: Record<string, unknown>) => {
      broadcastCalls.push(['stop', body])
      return { events: [], exit: 143 }
    }
  }
  return {
    deps,
    children,
    broadcastCalls,
    publishers,
    actions: testPatternLiveActions(deps, broadcasts)
  }
}

describe('the test pattern sent live', function () {
  it('sends a catalogue angle as it is, answering once it has sent pictures', async function () {
    const { actions, children } = harness(child => {
      child.progress(0, 0)
      child.progress(2_000_000, 120)
    })
    const sent = (await actions['test-pattern-live']({
      url: URL,
      label: 'Home',
      seconds: 3600
    })) as Record<string, any>
    expect(sent).deep.include({
      id: 'tp1',
      mode: 'copy',
      label: 'Home',
      t0: 5000
    })
    expect(sent.events[0]).deep.equals({
      at: 5000,
      event: 'started',
      mode: 'copy',
      label: 'Home'
    })
    expect(sent.events.at(-1)).deep.include({
      event: 'progress',
      frame: 120,
      outTimeSec: 2
    })
    expect(children[0].file).equals('/srv/ffmpeg')
    expect(children[0].args).deep.equals(
      copyArgs(
        'https://dev-media.sfo3.digitaloceanspaces.com/e2e-fixtures/stack-media/abc/test-pattern/Home/segments/video.m3u8',
        3600,
        'rtmp://127.0.0.1:1936/live/key-1.a'
      )
    )

    // broadcast-status and broadcast-stop take its id, and pass others on.
    const status = (await actions['broadcast-status']({ id: 'tp1' })) as any
    expect(status.exit).equals(null)
    const stopped = (await actions['broadcast-stop']({ id: 'tp1' })) as any
    expect(children[0].killed).deep.equals(['SIGTERM'])
    expect(stopped.exit).equals(143)
    expect(stopped.events.at(-1)).deep.include({ event: 'stopped', exit: 143 })
    // Stopping again changes nothing.
    expect(
      ((await actions['broadcast-stop']({ id: 'tp1' })) as any).exit
    ).equals(143)
    expect(children[0].killed).length(1)
  })

  it('passes a broadcast’s id on to the broadcaster', async function () {
    const { actions, broadcastCalls } = harness()
    await actions['broadcast-status']({ id: 'bc1' })
    await actions['broadcast-stop']({ id: 'bc1' })
    expect(broadcastCalls).deep.equals([
      ['status', { id: 'bc1' }],
      ['stop', { id: 'bc1' }]
    ])
  })

  it('encodes on the stack an angle the catalogue has not, or when asked', async function () {
    const { actions, children } = harness(child => {
      child.progress(500_000)
    })
    const sent = (await actions['test-pattern-live']({
      url: URL,
      label: 'Left Field',
      seconds: 60
    })) as Record<string, any>
    expect(sent.mode).equals('encode')
    const text = children[0].args.join(' ')
    expect(text).match(/^-progress pipe:1 -stats_period 2 /)
    expect(text).match(/testsrc2=size=1280x720:rate=30/)
    expect(text).match(
      /-c:v libx264 -preset ultrafast -tune zerolatency -bf 0 -threads 3/
    )
    expect(text).match(/-filter_threads 3/)
    expect(text).match(/-g 60 /)
    expect(text).match(/-f flv rtmp:\/\/127\.0\.0\.1:1936\/live\/key-1\.a$/)
    expect(text).not.match(/fontfile/)
    const asked = (await actions['test-pattern-live']({
      url: URL,
      label: 'Home',
      seconds: 60,
      mode: 'encode',
      size: '1920x1080',
      fps: 15
    })) as Record<string, any>
    expect(asked.mode).equals('encode')
    expect(children[1].args.join(' ')).match(/testsrc2=size=1920x1080:rate=15/)
  })

  it('encodes H.264 or HEVC as asked, at the size asked', async function () {
    const { actions, children } = harness(child => {
      child.progress(500_000)
    })
    const ask = async (body: Record<string, unknown>): Promise<string> => {
      await actions['test-pattern-live']({
        url: URL,
        label: 'Home',
        seconds: 60,
        mode: 'encode',
        ...body
      })
      return children[children.length - 1].args.join(' ')
    }
    expect(await ask({ codec: 'h264', size: '960x540' })).match(
      /size=960x540:.* -c:v libx264 -preset ultrafast -tune zerolatency -bf 0 -threads 3 /
    )
    expect(await ask({ codec: 'hevc', size: '2560x1440' })).match(
      /size=2560x1440:.* -c:v libx265 /
    )
  })

  it('sends H.264 as Enhanced RTMP through the publisher, and stops FFmpeg when the ingest hangs up', async function () {
    const { actions, children, publishers } = harness(child => {
      child.progress(500_000)
    })
    const sent = (await actions['test-pattern-live']({
      url: URL,
      label: 'Home',
      seconds: 60,
      mode: 'encode',
      codec: 'h264',
      flv: 'enhanced'
    })) as { id: string }
    expect(children[0].args.slice(-3)).deep.equals(['-f', 'flv', 'pipe:3'])
    expect(publishers[0].url).equals('rtmp://127.0.0.1:1936/live/key-1.a')
    const { publisher } = publishers[0]
    publisher.take()
    children[0].media!.write(
      Buffer.concat([FLV_HEADER, flvTag(MSG.video, 0, [0x17, 0, 0, 0, 0])])
    )
    await turn()
    expect(publisher.sent.map(tag => tag.type)).deep.equals([MSG.video])
    publisher.sendTag = () => {
      throw new Error('key-1.a: the RTMP connection is closed')
    }
    children[0].media!.write(flvTag(MSG.video, 33, [0x27, 1, 0, 0, 0]))
    await turn()
    await turn()
    expect(children[0].killed).deep.equals(['SIGTERM'])
    const status = (await actions['broadcast-status']({ id: sent.id })) as any
    expect(
      status.events.find((one: any) => one.event === 'closed').reason
    ).equals('<key>: the RTMP connection is closed')
  })

  it('kills a send outright when asked, with no RTMP goodbye', async function () {
    const { actions, children } = harness(child => {
      child.progress(500_000)
    })
    const sent = (await actions['test-pattern-live']({
      url: URL,
      label: 'Home',
      seconds: 60
    })) as { id: string }
    const stopped = (await actions['broadcast-stop']({
      id: sent.id,
      drop: true
    })) as any
    expect(children[0].killed).deep.equals(['SIGKILL'])
    expect(stopped.events.at(-1)).deep.include({ event: 'stopped' })
  })

  it('says why when FFmpeg ends or sends nothing', async function () {
    const ended = harness(child => {
      child.stderr.write('Connection refused\n')
      setImmediate(() => child.emit('exit', 1))
    })
    expect(
      await ended.actions['test-pattern-live']({
        url: URL,
        label: 'Home',
        seconds: 9
      }).catch(messageOf)
    ).match(/ended \(exit 1\) before it sent anything: Connection refused/)
    const silent = harness()
    expect(
      await silent.actions['test-pattern-live']({
        url: URL,
        label: 'Home',
        seconds: 9
      }).catch(messageOf)
    ).match(/sent nothing in time/)
    expect(silent.children[0].killed).deep.equals(['SIGTERM'])
    // Forgotten: its id is the broadcaster's to answer now.
    await silent.actions['broadcast-status']({ id: 'tp1' })
    expect(silent.broadcastCalls).length(1)
  })

  it('refuses what it cannot send', async function () {
    const { actions } = harness()
    const refused = async (body: Record<string, unknown>): Promise<string> =>
      await actions['test-pattern-live']({
        url: URL,
        label: 'Home',
        seconds: 9,
        ...body
      }).then(() => 'sent', messageOf)
    expect(await refused({ url: 'http://x/live/k' })).match(/rtmp:\/\/ URL/)
    expect(await refused({ url: 7 })).match(/rtmp:\/\/ URL/)
    expect(await refused({ label: '' })).match(/label is the angle’s name/)
    expect(await refused({ seconds: 0 })).match(
      /seconds is a number of seconds/
    )
    expect(await refused({ mode: 'live' })).match(/mode is copy or encode/)
    expect(await refused({ label: 'Left', mode: 'copy' })).match(
      /label is one of Primary, Home/
    )
    for (const encodes of [
      { size: '1280x720' },
      { fps: 30 },
      { codec: 'h264' },
      { pixels: 'yuv420p' },
      { flv: 'classic' }
    ]) {
      expect(await refused(encodes)).match(
        /codec, size, fps, pixels and flv are an encode’s/
      )
    }
    expect(await refused({ mode: 'encode', codec: 'vp9' })).match(
      /codec is h264 or hevc/
    )
    expect(await refused({ mode: 'encode', flv: 'new' })).match(
      /flv is classic or enhanced/
    )
    expect(
      await refused({ mode: 'encode', codec: 'hevc', flv: 'enhanced' })
    ).match(/flv enhanced is for h264/)
    expect(await refused({ mode: 'encode', size: 'big' })).match(
      /size is <width>x<height>/
    )
    expect(await refused({ mode: 'encode', fps: 61 })).match(
      /fps is a whole number, 1 to 60/
    )
    expect(await refused({ mode: 'encode', pixels: 'rgb24' })).match(
      /pixels is one of yuv420p, /
    )
  })

  it('reads FFmpeg’s progress a block at a time', function () {
    const blocks: Array<Record<string, string>> = []
    const read = progressReader(block => blocks.push(block))
    for (const line of [
      'frame=3',
      'junk',
      'out_time_us=100',
      'progress=continue',
      'frame=4',
      'progress=end'
    ])
      read(line)
    expect(blocks).deep.equals([
      { frame: '3', out_time_us: '100', progress: 'continue' },
      { frame: '4', progress: 'end' }
    ])
  })

  it('names the stack’s own ingest at the camera’s app and key', function () {
    expect(ingestUrl('rtmps://ingest.example.test/app_1/k.ey', 1935)).equals(
      'rtmp://127.0.0.1:1935/app_1/k.ey'
    )
    expect(
      encodeArgs({
        label: 'Home',
        startMs: 0,
        seconds: 5,
        out: 'rtmp://127.0.0.1:1935/a/b',
        codec: 'hevc',
        size: '1280x720',
        fps: 30
      }).slice(0, 4)
    ).deep.equals(['-progress', 'pipe:1', '-stats_period', '2'])
    const drawn = (pixels?: 'yuv422p10le'): string | undefined =>
      encodeArgs({
        label: 'Home',
        startMs: 0,
        seconds: 5,
        out: 'rtmp://127.0.0.1:1935/a/b',
        codec: 'h264',
        size: '1280x720',
        fps: 30,
        pixels
      })
        .find(arg => arg.includes('format=yuv'))
        ?.split('format=')
        .at(-1)
    expect(drawn()).equals('yuv420p')
    expect(drawn('yuv422p10le')).equals('yuv422p10le')
  })
})

describe('an FLV relayed to the ingest', function () {
  const relay = (): {
    media: PassThrough
    publisher: FakePublisher
    failures: string[]
  } => {
    const media = new PassThrough()
    const publisher = new FakePublisher()
    const failures: string[] = []
    relayFlv(media, publisher, reason => failures.push(reason))
    return { media, publisher, failures }
  }

  it('holds the tags until the ingest takes the publish, and closes at the end', async function () {
    const { media, publisher, failures } = relay()
    media.write(Buffer.concat([FLV_HEADER, flvTag(MSG.audio, 5, [1, 2])]))
    media.end(flvTag(MSG.video, 9, [3]))
    await turn()
    await turn()
    expect(publisher.sent).deep.equals([])
    expect(publisher.closed).equals(0)
    publisher.take()
    await turn()
    expect(publisher.sent.map(tag => tag.timestamp)).deep.equals([5, 9])
    expect(publisher.closed).equals(1)
    expect(failures).deep.equals([])
  })

  it('says once why the ingest refused, or what it read is no FLV', async function () {
    const refused = relay()
    refused.publisher.refuse(new Error('refused to publish'))
    await turn()
    refused.media.write(FLV_HEADER)
    await turn()
    expect(refused.failures).deep.equals(['refused to publish'])
    expect(refused.publisher.closed).equals(1)
    const junk = relay()
    junk.media.write(Buffer.alloc(20))
    await turn()
    expect(junk.failures).deep.equals(['not an FLV stream'])
  })

  it('writes FFmpeg’s FLV to fd 3 in place of the ingest', function () {
    expect(mediaToPipe(['-f', 'flv', 'rtmp://x/a/b'])).deep.equals([
      '-f',
      'flv',
      'pipe:3'
    ])
  })
})
