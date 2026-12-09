import type { MaestroDevice } from '../../core/maestro'

/**
 * A maestro-d device that comes back when its driver is lost. An iPhone's
 * WebDriverAgent has died mid-soak (every call then answers "connection reset
 * by peer" from its forwarded port) and maestro-d did not bring it back, so
 * the rest of the run was lost for that phone. On such an error this detaches,
 * attaches again (a new driver session), and retries the call once. A phone
 * that has dropped off USB for a moment is not there to attach to at once, so
 * the attach is tried a few times, some seconds apart.
 *
 * A maestro-d sampler belongs to the attach session, and closing the session
 * drops it unread. So a sampler started through this device is handed in on
 * the old session before the detach (when that session still answers) and
 * started again on the new one; its final `stopSampler` answers every sample
 * kept, each `atMs` from the first start. Samples the old session could not
 * hand in are lost, and the recovery says so.
 */

/** An error that means the driver is gone, not that the app said no. */
export function driverLost(message: string): boolean {
  if (/connection reset by peer|connection refused|broken pipe/i.test(message))
    return true
  // maestro-d stops a daemon left idle for half an hour, as a publisher's is
  // between starting its broadcast and stopping it: attaching again starts one.
  if (/DAEMON_UNAVAILABLE|daemon\.sock: connect ENOENT/.test(message))
    return true
  // The phone itself dropped off USB for a moment: maestro-d lets go of it.
  if (
    /DEVICE_NOT_ATTACHED|is not attached|not found\. Is it attached/.test(
      message
    )
  )
    return true
  // A request that never got its headers is a hung driver, except a long
  // press, which holds the request open as long as the press lasts.
  return (
    message.includes('Client.Timeout exceeded while awaiting headers') &&
    !/long_click|Failed to press at point/.test(message)
  )
}

export interface Recovery {
  atMs: number
  role: string
  call: string
  error: string
  /** When the device answered again, or null when it did not. */
  recoveredMs: number | null
  reattachError?: string
  /** What became of each running sampler, by kind: "kept N samples, restarted" or why not. */
  samplers?: Record<string, string>
}

interface SamplerSample {
  atMs?: unknown
  value?: unknown
}

/** A sampler started through the device, kept across reattaches. */
interface RunningSampler {
  options: { kind: string }
  /** When the first start answered, and when the latest one did. */
  startMs: number
  restartMs: number
  /** Samples handed in by earlier sessions, `atMs` from `startMs`. */
  earlier: SamplerSample[]
  /** Why the sampler is not running on the current session. */
  lostError?: string
  /** Whether a reattach has happened since the first start. */
  carried: boolean
}

/** The samples in a `stopSampler` answer, with or without its `data` wrapper. */
function answerSamples(answer: unknown): SamplerSample[] {
  const body = ((answer as { data?: unknown } | null)?.data ?? answer) as {
    samples?: unknown
  } | null
  return Array.isArray(body?.samples) ? (body.samples as SamplerSample[]) : []
}

/** Samples timed from the latest start, retimed from the first. */
function rebased(running: RunningSampler, answer: unknown): SamplerSample[] {
  const shift = running.restartMs - running.startMs
  return answerSamples(answer).map(sample =>
    typeof sample.atMs === 'number'
      ? { ...sample, atMs: sample.atMs + shift }
      : sample
  )
}

export interface RecoveringOptions {
  role: string
  attach: () => Promise<MaestroDevice>
  /**
   * Opens a new session on the device after the old one is detached; `attach`
   * when not given. Under the harness, `ctx.attach` answers the session it
   * already holds, so a recovery must use `ctx.reattach`.
   */
  reattach?: () => Promise<MaestroDevice>
  /** Told each time the driver was lost, recovered or not. */
  onRecovery?: (recovery: Recovery) => void
  now?: () => number
  /** How many times one recovery tries to attach, and how far apart. */
  attempts?: number
  retryGapMs?: number
  sleep?: (ms: number) => Promise<void>
  /** At most one reattach in this long: a device that keeps dying stays down. */
  cooldownMs?: number
}

export async function recoveringDevice(
  options: RecoveringOptions
): Promise<MaestroDevice> {
  const now = options.now ?? Date.now
  const sleep =
    options.sleep ??
    (async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  let current = await options.attach()
  let lastAttachMs = -Infinity
  let reattaching: Promise<boolean> | undefined
  const samplers = new Map<string, RunningSampler>()

  /** Hands in the old session's samples before it closes. */
  const keepSamples = async (notes: Record<string, string>): Promise<void> => {
    for (const [kind, running] of samplers) {
      running.carried = true
      if (running.lostError != null) continue
      try {
        const kept = rebased(running, await current.stopSampler({ kind }))
        running.earlier.push(...kept)
        notes[kind] = `kept ${kept.length} samples`
      } catch (error) {
        notes[kind] =
          `samples since the last start lost: ${(error as Error).message}`
      }
    }
  }

  /** Starts each sampler again on the new session. */
  const restartSamplers = async (
    notes: Record<string, string>,
    recovered: boolean
  ): Promise<void> => {
    for (const [kind, running] of samplers) {
      const before = notes[kind] != null ? `${notes[kind]}; ` : ''
      if (!recovered) {
        running.lostError ??= 'the device was not attached again'
        notes[kind] = `${before}not restarted`
        continue
      }
      try {
        await current.startSampler(running.options)
        running.restartMs = now()
        delete running.lostError
        notes[kind] = `${before}restarted`
      } catch (error) {
        running.lostError = (error as Error).message
        notes[kind] = `${before}not restarted: ${running.lostError}`
      }
    }
  }

  const reattach = async (call: string, error: string): Promise<boolean> => {
    const atMs = now()
    if (atMs - lastAttachMs < (options.cooldownMs ?? 60_000)) return false
    lastAttachMs = atMs
    const recovery: Recovery = {
      atMs,
      role: options.role,
      call,
      error,
      recoveredMs: null
    }
    const notes: Record<string, string> = {}
    await keepSamples(notes)
    await current.detach().catch(() => undefined)
    const attempts = options.attempts ?? 4
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        current = await (options.reattach ?? options.attach)()
        recovery.recoveredMs = now()
        break
      } catch (reason) {
        recovery.reattachError = (reason as Error).message
        if (attempt < attempts) await sleep(options.retryGapMs ?? 20_000)
      }
    }
    if (recovery.recoveredMs != null) delete recovery.reattachError
    await restartSamplers(notes, recovery.recoveredMs != null)
    if (samplers.size > 0) recovery.samplers = notes
    options.onRecovery?.(recovery)
    return recovery.recoveredMs != null
  }

  const call = async (name: string, args: unknown[]): Promise<any> => {
    const used = current
    try {
      return await used[name](...args)
    } catch (error) {
      const message = (error as Error).message ?? String(error)
      if (name === 'detach' || !driverLost(message)) throw error
      // Another call has attached a new driver since this one began.
      if (current !== used) return await current[name](...args)
      // Calls that fail together share one reattach.
      reattaching ??= reattach(name, message).finally(() => {
        reattaching = undefined
      })
      if (!(await reattaching)) throw error
      return await current[name](...args)
    }
  }

  const startSampler = async (options: { kind: string }): Promise<unknown> => {
    const answer = await call('startSampler', [options])
    const startMs = now()
    samplers.set(options.kind, {
      options,
      startMs,
      restartMs: startMs,
      earlier: [],
      carried: false
    })
    return answer
  }

  const stopSampler = async (options: { kind: string }): Promise<unknown> => {
    const running = samplers.get(options.kind)
    if (running == null) return await call('stopSampler', [options])
    try {
      // A stop that loses the driver reattaches and restarts this sampler
      // first, so `running` is read after the call.
      const later =
        running.lostError == null
          ? await call('stopSampler', [options])
          : undefined
      // Never carried across a reattach: the session's own answer.
      if (!running.carried) return later
      if (running.lostError != null && running.earlier.length === 0)
        throw new Error(
          `the ${options.kind} sampler was lost in a reattach: ${running.lostError}`
        )
      return {
        samples: [
          ...running.earlier,
          ...(later === undefined ? [] : rebased(running, later))
        ]
      }
    } finally {
      samplers.delete(options.kind)
    }
  }

  return new Proxy<MaestroDevice>(Object.create(null), {
    get(_target, name: string) {
      // Not a promise: `await` on the device must give the device.
      if (name === 'then') return undefined
      if (typeof current[name] !== 'function') return current[name]
      if (name === 'startSampler') return startSampler
      if (name === 'stopSampler') return stopSampler
      return async (...args: unknown[]) => await call(name, args)
    }
  })
}
