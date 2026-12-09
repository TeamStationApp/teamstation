import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BlockedError } from '../../../core/result'
import { jsHeapUsed, rendererPids, sampleChrome } from './chromeProcess'
import { sampleDroplet } from './droplet'
import {
  masonMemorySampler,
  type MemoryDevice,
  memorySamples
} from './masonMemory'
import { parsePsRss } from './sample'

describe('the Mason memory sampler', function () {
  function device(
    answer: () => unknown,
    start: () => unknown = () => ({ kind: 'memory' })
  ): { m: MemoryDevice; calls: unknown[][] } {
    const calls: unknown[][] = []
    return {
      calls,
      m: {
        startSampler: async options => {
          calls.push(['startSampler', options])
          return start()
        },
        stopSampler: async options => {
          calls.push(['stopSampler', options])
          return answer()
        }
      }
    }
  }

  it("samples the app's memory on the leased device, in the shape soakMemory judges", async function () {
    const { m, calls } = device(() => ({
      data: {
        kind: 'memory',
        unit: 'bytes',
        samples: [
          { atMs: 0, value: 100_000_000 },
          { atMs: 10_000, value: 120_000_000 },
          { atMs: 20_000, value: 'n/a' }
        ]
      }
    }))
    let clock = 1_000
    const sampler = masonMemorySampler(
      'iphone',
      m,
      'app.example.develop',
      () => clock
    )
    expect(sampler.name).equals('iphone-memory')
    expect(sampler.informational).equals(undefined)
    await sampler.start!()
    clock = 99_000
    expect(await sampler.stop!()).deep.equals([
      {
        device: 'iphone',
        process: 'app.example.develop',
        atMs: 1_000,
        bytes: 100_000_000
      },
      {
        device: 'iphone',
        process: 'app.example.develop',
        atMs: 11_000,
        bytes: 120_000_000
      }
    ])
    expect(calls).deep.equals([
      [
        'startSampler',
        { kind: 'memory', appId: 'app.example.develop', intervalMs: 10_000 }
      ],
      ['stopSampler', { kind: 'memory' }]
    ])
    // Stopped once, it has nothing more to hand in.
    expect(await sampler.stop!()).deep.equals([])
    expect(calls).length(2)
    expect(
      memorySamples(
        { samples: [{ atMs: 5, value: 7 }] },
        {
          role: 'tv',
          appId: 'app.example.tv',
          startMs: 10
        }
      )
    ).deep.equals([
      { device: 'tv', process: 'app.example.tv', atMs: 15, bytes: 7 }
    ])
    expect(
      memorySamples(null, { role: 'tv', appId: 'a', startMs: 0 })
    ).deep.equals([])
  })

  it('is Blocked mason-gap:memory-profiling on a device Mason cannot sample', async function () {
    const unsupported = Object.assign(new Error('startSampler: UNSUPPORTED'), {
      code: 'UNSUPPORTED'
    })
    const { m, calls } = device(
      () => ({}),
      () => {
        throw unsupported
      }
    )
    const sampler = masonMemorySampler('tv', m, 'app.example.tv')
    const refused = await sampler.start!().catch((error: unknown) => error)
    expect(refused).instanceOf(BlockedError)
    expect((refused as Error).message).equals(
      "mason-gap:memory-profiling: Mason cannot sample tv's memory (Error: startSampler: UNSUPPORTED)"
    )
    // A sampler that never started asks nothing when it stops.
    expect(await sampler.stop!()).deep.equals([])
    expect(calls).length(1)
    // A refusal by its text alone blocks too; any other failure is the device's own.
    const late = device(() => {
      throw new Error('stopSampler failed: UNSUPPORTED kind')
    })
    const stopping = masonMemorySampler(
      'android',
      late.m,
      'app.example.develop'
    )
    await stopping.start!()
    expect(
      ((await stopping.stop!().catch((error: unknown) => error)) as Error)
        .message
    ).match(/^mason-gap:memory-profiling: /)
    const broken = device(() => {
      throw new Error('session lost')
    })
    const lost = masonMemorySampler('ipad', broken.m, 'app.example.develop')
    await lost.start!()
    const error = await lost.stop!().catch((thrown: unknown) => thrown)
    expect(error).not.instanceOf(BlockedError)
    expect((error as Error).message).equals('session lost')
  })

  it('is Blocked on the same wordings as the gesture path: an unknown command, a client without the sampler', async function () {
    const unknown = device(
      () => ({}),
      () => {
        throw new Error('unknown command: startSampler')
      }
    )
    const asked = await masonMemorySampler('tv', unknown.m, 'app.example.tv')
      .start!().catch((error: unknown) => error)
    expect(asked).instanceOf(BlockedError)
    expect((asked as Error).message).match(/^mason-gap:memory-profiling: /)
    // A Mason client that has no sampler method at all.
    const bare = {
      stopSampler: async () => ({})
    } as unknown as Parameters<typeof masonMemorySampler>[1]
    const missing = await masonMemorySampler(
      'ipad',
      bare,
      'app.example.develop'
    ).start!().catch((error: unknown) => error)
    expect(missing).instanceOf(BlockedError)
    expect((missing as Error).message).contains('is not a function')
  })
})

describe('the Chrome sampler', function () {
  it("takes the largest renderer's RSS and the page's JS heap", async function () {
    const sent: string[] = []
    const samples = await sampleChrome({
      browser: async method => {
        sent.push(method)
        return {
          processInfo: [
            { type: 'browser', id: 100, cpuTime: 1 },
            { type: 'renderer', id: 101, cpuTime: 1 },
            { type: 'renderer', id: 102, cpuTime: 1 }
          ]
        }
      },
      page: async method => {
        sent.push(method)
        return {
          metrics: [
            { name: 'Nodes', value: 9 },
            { name: 'JSHeapUsedSize', value: 4_000_000 }
          ]
        }
      },
      exec: async (command, args) => {
        expect([command, ...args]).deep.equals([
          'ps',
          '-o',
          'pid=,rss=',
          '-p',
          '101,102'
        ])
        return '  101  20000\n  102 250000\n'
      },
      now: () => 7
    })
    expect(samples).deep.equals([
      {
        device: 'chrome',
        process: 'renderer',
        atMs: 7,
        bytes: 250000 * 1024,
        pid: 102
      },
      { device: 'chrome', process: 'jsHeap', atMs: 7, bytes: 4_000_000 }
    ])
    expect(sent).deep.equals([
      'SystemInfo.getProcessInfo',
      'Performance.enable',
      'Performance.getMetrics'
    ])
  })

  it('samples nothing it cannot find', async function () {
    expect(rendererPids({})).deep.equals([])
    expect(jsHeapUsed({})).equals(null)
    const none = await sampleChrome({
      browser: async () => ({ processInfo: [{ type: 'renderer', id: 1 }] }),
      page: async () => ({}),
      exec: async () => '',
      now: () => 0
    })
    expect(none).deep.equals([])
    const noRenderer = await sampleChrome({
      browser: async () => ({}),
      page: async () => ({}),
      exec: async () => '',
      now: () => 0,
      device: 'c'
    })
    expect(noRenderer).deep.equals([])
  })
})

describe('the droplet sampler', function () {
  it("reads each process's pid by its own command, then its RSS", async function () {
    const samples = await sampleDroplet({
      exec: async (command, args) => {
        if (command === 'pid-of')
          return args[0] === 'api'
            ? '4100\n'
            : args[0] === 'ingest'
              ? '4200\n'
              : '0\n'
        return '4100 81920\n4200 40960\n9999 1\n'
      },
      processes: [
        { process: 'api', pidCommand: ['pid-of', 'api'] },
        { process: 'ingest', pidCommand: ['pid-of', 'ingest'] },
        { process: 'stopped', pidCommand: ['pid-of', 'other'] }
      ],
      now: () => 3
    })
    expect(samples).deep.equals([
      {
        device: 'stack',
        process: 'api',
        atMs: 3,
        bytes: 81920 * 1024,
        pid: 4100
      },
      {
        device: 'stack',
        process: 'ingest',
        atMs: 3,
        bytes: 40960 * 1024,
        pid: 4200
      }
    ])
    expect(
      await sampleDroplet({
        exec: async () => '',
        processes: [{ process: 'api', pidCommand: ['pid-of', 'a'] }],
        now: () => 0
      })
    ).deep.equals([])
    expect(parsePsRss('junk\n 1 2')).deep.equals(new Map([[1, 2048]]))
  })
})
