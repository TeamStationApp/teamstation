import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { PageDevtools } from '../../../core/devtoolsForward'
import { BlockedError } from '../../../core/result'
import {
  jsHeapUsed,
  rendererMemory,
  rendererSampler,
  sampleHeap,
  type TraceEvent
} from './chromeProcess'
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

/** A trace's `process_name` event. */
const named = (pid: number, name: string): TraceEvent => ({
  ph: 'M',
  name: 'process_name',
  pid,
  args: { name }
})

/** A trace's memory dump of one process, its totals in bytes. */
const dump = (pid: number, totals: Record<string, number>): TraceEvent => ({
  ph: 'v',
  name: 'explicitly_triggered',
  pid,
  args: {
    dumps: {
      process_totals: Object.fromEntries(
        Object.entries(totals).map(([name, bytes]) => [
          name,
          bytes.toString(16)
        ])
      )
    }
  }
})

/** A page whose Chrome answers each trace with the next of `traces`. */
function tracedPage(
  traces: TraceEvent[][],
  options: { success?: boolean; dumpError?: Error; endless?: boolean } = {}
): { page: PageDevtools; sent: Array<[string, unknown]>; heard: () => number } {
  const sent: Array<[string, unknown]> = []
  const listeners = new Map<string, Set<(params: unknown) => void>>()
  const tell = (event: string, params: unknown): void => {
    for (const listener of listeners.get(event) ?? []) listener(params)
  }
  return {
    sent,
    heard: () => [...listeners.values()].reduce((n, set) => n + set.size, 0),
    page: {
      send: async (method, params) => {
        sent.push([method, params])
        if (method === 'Tracing.requestMemoryDump') {
          if (options.dumpError != null) throw options.dumpError
          return { success: options.success ?? true }
        }
        if (method === 'Tracing.end' && options.endless !== true) {
          // Chrome hands the events in after it answered, in more than one part.
          setImmediate(() => {
            for (const event of traces.shift() ?? []) {
              tell('Tracing.dataCollected', { value: [event] })
            }
            tell('Tracing.tracingComplete', {})
          })
        }
        return {}
      },
      on: (event, listener) => {
        const set = listeners.get(event) ?? new Set()
        listeners.set(event, set.add(listener))
        return () => {
          set.delete(listener)
        }
      },
      close: () => {}
    }
  }
}

const PROCESSES = [
  named(1, 'Browser'),
  named(2, 'GPU Process'),
  named(3, 'Utility: Network Service'),
  named(4, 'Renderer'),
  named(5, 'Renderer')
]

describe('the Chrome samplers', function () {
  it("U14 reads the largest renderer's figure among the browser's, GPU's and utilities' larger ones", function () {
    expect(
      rendererMemory([
        dump(1, { resident_set_bytes: 900 }),
        dump(2, { resident_set_bytes: 800 }),
        dump(3, { resident_set_bytes: 700 }),
        dump(4, { resident_set_bytes: 40, private_footprint_bytes: 600 }),
        dump(5, { resident_set_bytes: 255, private_footprint_bytes: 30 }),
        ...PROCESSES
      ])
    ).deep.equals({ metric: 'resident_set_bytes', bytes: 255, pid: 5 })
  })

  it('U14 keeps the figure its first sample used, and names it in the process', async function () {
    const { page, sent, heard } = tracedPage([
      [...PROCESSES, dump(4, { private_footprint_bytes: 100 })],
      // Resident memory comes later: the run stays on the figure it began with.
      [
        ...PROCESSES,
        dump(4, { private_footprint_bytes: 110, resident_set_bytes: 999 })
      ],
      [...PROCESSES, dump(4, { resident_set_bytes: 999 })]
    ])
    const sample = rendererSampler(page)
    const row = (atMs: number, bytes: number): unknown => ({
      device: 'chrome',
      process: 'renderer (private_footprint_bytes)',
      atMs,
      bytes,
      pid: 4
    })
    expect(await sample(7)).deep.equals([row(7, 100)])
    expect(await sample(8)).deep.equals([row(8, 110)])
    const error = await sample(9).catch((thrown: unknown) => thrown)
    expect((error as Error).message).equals(
      'the memory dump gives no private_footprint_bytes for a renderer process'
    )
    expect(sent.slice(0, 3)).deep.equals([
      [
        'Tracing.start',
        {
          transferMode: 'ReportEvents',
          traceConfig: {
            includedCategories: ['disabled-by-default-memory-infra'],
            excludedCategories: ['*'],
            memoryDumpConfig: { triggers: [] }
          }
        }
      ],
      ['Tracing.requestMemoryDump', { levelOfDetail: 'light' }],
      ['Tracing.end', undefined]
    ])
    expect(heard()).equals(0)
  })

  it('U14 names both figures when the dump has neither', function () {
    for (const events of [
      [],
      PROCESSES,
      [...PROCESSES, dump(4, {})],
      [...PROCESSES, dump(1, { resident_set_bytes: 9 })]
    ]) {
      expect(() => rendererMemory(events)).throws(
        'the memory dump gives no resident_set_bytes or private_footprint_bytes for a renderer process'
      )
    }
  })

  it('ends the trace when the dump fails, and fails a dump Chrome did not make or a trace that never ends', async function () {
    const refused = tracedPage([], { dumpError: new Error('no such method') })
    const failure = async (page: PageDevtools): Promise<string> =>
      await rendererSampler(page, { traceTimeoutMs: 20 })(0).then(
        () => '',
        (error: unknown) => (error as Error).message
      )
    expect(await failure(refused.page)).equals('no such method')
    expect(refused.sent.at(-1)).deep.equals(['Tracing.end', undefined])
    expect(refused.heard()).equals(0)
    expect(
      await failure(tracedPage([PROCESSES], { success: false }).page)
    ).equals('Chrome made no memory dump')
    expect(await failure(tracedPage([], { endless: true }).page)).equals(
      'the memory trace gave no end in 20 ms'
    )
  })

  it("reads the page's JS heap, and fails when Chrome gives none", async function () {
    const sent: string[] = []
    const samples = await sampleHeap(
      {
        send: async method => {
          sent.push(method)
          return {
            metrics: [
              { name: 'Nodes', value: 9 },
              { name: 'JSHeapUsedSize', value: 4_000_000 }
            ]
          }
        }
      },
      7
    )
    expect(samples).deep.equals([
      { device: 'chrome', process: 'jsHeap', atMs: 7, bytes: 4_000_000 }
    ])
    expect(sent).deep.equals(['Performance.enable', 'Performance.getMetrics'])
    expect(jsHeapUsed({})).equals(null)
    const none = await sampleHeap({ send: async () => ({}) }, 0).catch(
      (error: unknown) => error
    )
    expect((none as Error).message).equals('Chrome gave no JSHeapUsedSize')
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
