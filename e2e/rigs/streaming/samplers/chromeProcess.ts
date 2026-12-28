import type { PageDevtools } from '../../../core/devtoolsForward'
import type { MemorySample } from './sample'

/**
 * Memory in Chrome, read over one DevTools session on the watched page: the
 * page's `JSHeapUsedSize` from `Performance.getMetrics`, and its renderer
 * process's memory from a memory-infra trace, as a leased browser's processes
 * are on another machine.
 */

/** The figures a memory dump may give for a process, the one preferred first. */
export const RENDERER_METRICS = [
  'resident_set_bytes',
  'private_footprint_bytes'
] as const
export type RendererMetric = (typeof RENDERER_METRICS)[number]

const MEMORY_INFRA = 'disabled-by-default-memory-infra'

/** How long a trace may take to hand its events in once it is ended. */
const TRACE_TIMEOUT_MS = 30_000

/** One trace event, as `Tracing.dataCollected` gives it. */
export interface TraceEvent {
  ph?: string
  name?: string
  pid?: number
  args?: {
    /** A `process_name` event's. */
    name?: string
    /** A memory dump's; its sizes are hexadecimal. */
    dumps?: {
      process_totals?: Partial<Record<RendererMetric, string>>
    }
  }
}

export interface RendererMemory {
  metric: RendererMetric
  bytes: number
  pid: number
}

export function jsHeapUsed(metrics: unknown): number | null {
  const list =
    (metrics as { metrics?: Array<{ name: string; value: number }> }).metrics ??
    []
  return list.find(metric => metric.name === 'JSHeapUsedSize')?.value ?? null
}

/**
 * The renderer's memory in a trace: the largest renderer's, as the watched
 * browser has one tab. `metric` holds a run to the figure its first sample
 * used; without it the first of `RENDERER_METRICS` the dump has is taken.
 */
export function rendererMemory(
  events: TraceEvent[],
  metric?: RendererMetric
): RendererMemory {
  const renderers = new Set(
    events
      .filter(
        event =>
          event.ph === 'M' &&
          event.name === 'process_name' &&
          event.args?.name === 'Renderer'
      )
      .map(event => event.pid)
  )
  const dumps = events.filter(
    event =>
      event.ph === 'v' &&
      renderers.has(event.pid) &&
      event.args?.dumps?.process_totals != null
  )
  for (const wanted of metric == null ? RENDERER_METRICS : [metric]) {
    const found = dumps
      .map(event => ({
        metric: wanted,
        bytes: parseInt(event.args?.dumps?.process_totals?.[wanted] ?? '', 16),
        pid: event.pid!
      }))
      .filter(row => row.bytes > 0)
      .sort((a, b) => b.bytes - a.bytes)
    if (found.length > 0) return found[0]
  }
  throw new Error(
    `the memory dump gives no ${metric ?? RENDERER_METRICS.join(' or ')} for a renderer process`
  )
}

/** One memory dump of the browser's processes, as the events of a trace that holds nothing else. */
async function memoryTrace(
  page: PageDevtools,
  timeoutMs: number
): Promise<TraceEvent[]> {
  const events: TraceEvent[] = []
  let complete = (): void => {}
  const completed = new Promise<void>(resolve => {
    complete = resolve
  })
  const stopListening = [
    page.on('Tracing.dataCollected', params => {
      for (const event of (params as { value?: TraceEvent[] }).value ?? []) {
        events.push(event)
      }
    }),
    page.on('Tracing.tracingComplete', () => {
      complete()
    })
  ]
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await page.send('Tracing.start', {
      transferMode: 'ReportEvents',
      traceConfig: {
        includedCategories: [MEMORY_INFRA],
        excludedCategories: ['*'],
        // No periodic dumps: only the one asked for below.
        memoryDumpConfig: { triggers: [] }
      }
    })
    let dumped: { success?: boolean }
    try {
      dumped = (await page.send('Tracing.requestMemoryDump', {
        levelOfDetail: 'light'
      })) as { success?: boolean }
    } finally {
      // Ended even after a dump that failed: Chrome refuses a second trace while one runs.
      await page.send('Tracing.end')
    }
    await Promise.race([
      completed,
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`the memory trace gave no end in ${timeoutMs} ms`))
        }, timeoutMs)
      })
    ])
    if (dumped.success !== true) throw new Error('Chrome made no memory dump')
    return events
  } finally {
    clearTimeout(timer)
    for (const stop of stopListening) stop()
  }
}

/**
 * Samples the renderer's memory. The first sample fixes which figure the run
 * reads, and the process is named for it, so the report says which.
 */
export function rendererSampler(
  page: PageDevtools,
  options: { traceTimeoutMs?: number } = {}
): (now: number) => Promise<MemorySample[]> {
  let metric: RendererMetric | undefined
  return async now => {
    const events = await memoryTrace(
      page,
      options.traceTimeoutMs ?? TRACE_TIMEOUT_MS
    )
    const read = rendererMemory(events, metric)
    metric = read.metric
    return [
      {
        device: 'chrome',
        process: `renderer (${metric})`,
        atMs: now,
        bytes: read.bytes,
        pid: read.pid
      }
    ]
  }
}

/** Samples the page's JavaScript heap. */
export async function sampleHeap(
  page: Pick<PageDevtools, 'send'>,
  now: number
): Promise<MemorySample[]> {
  await page.send('Performance.enable')
  const bytes = jsHeapUsed(await page.send('Performance.getMetrics'))
  if (bytes == null) throw new Error('Chrome gave no JSHeapUsedSize')
  return [{ device: 'chrome', process: 'jsHeap', atMs: now, bytes }]
}
