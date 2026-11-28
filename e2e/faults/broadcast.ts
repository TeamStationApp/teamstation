import { spawn } from 'node:child_process'
import { readdir, readFile, stat } from 'node:fs/promises'
import { cpus } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Readable } from 'node:stream'

import { liveVideoDir } from '../../src/server/live/controller'
import { CAMERA_URL, RemuxError } from './remux'

/**
 * The fake broadcaster on the stack: a camera publishing into the stack's own
 * ingest, so a playback scenario reaches its live streams and recordings as a
 * viewer does, and this machine encodes and publishes nothing. These are
 * actions of the fault server's `remux` route (`remux.ts`), and
 * `e2e/rigs/media/stackSpace.ts` is their client.
 *
 *   broadcast        { url, script?, stamped?, duration, outages?, stalls?,
 *                      jumps?, lead?, size?, fps?, sound? }
 *                    runs `node <script> --url rtmp://127.0.0.1:<live port>/<app>/<key> --t0 …`
 *                    in the checkout, the app and key taken from the camera's
 *                    `url`, its T0 planned by the encode queue (below)
 *                    → { id, t0, lead, margin, queued, events, stderr, exit }
 *   broadcast-group  { broadcasts: [{ url, duration, ... }, ...] }
 *                    the cameras of one game, each as `broadcast` takes it,
 *                    sharing one T0: the queue plans each member's encode
 *                    as it would alone, and the group's T0 is the latest
 *                    of their T0s, so every member's picture starts at the
 *                    same wall instant however long it waits for a slot
 *                    → { t0, lead, margin, broadcasts: [{ id, t0, lead,
 *                        queued, events, stderr, exit }] }, in the order asked
 *   broadcast-status { id }   every event it has printed, all its
 *                             standard error, whether it still waits for an
 *                             encode slot, and its exit code once it has
 *                             ended → { events, stderr, queued, exit }
 *   broadcast-stop   { id }   stops it (or takes it off the queue), and
 *                             answers once it has ended
 *   ingest-files     { videoId }
 *                    the ingest's own live directory for the video
 *                    (`liveVideoDir`), every name in it and its size, and
 *                    its `master.m3u8`, beside the stack's `live` settings
 *                    → { live, names, sizes, master }
 *
 * The encode queue. The broadcaster encodes its whole picture before T0, on
 * the same processors as the stack's API and ingest, so at most `encodeSlots`
 * broadcasters encode at once. A broadcast is given the slot that frees
 * first, by the queue's own plan, and a T0 once its encode is due to end
 * and some slack has passed (below), never sooner than the lead it asked
 * for; it answers at once with that T0.
 * Its broadcaster starts when a slot really frees (the one before it printed
 * `encoded`, or ended).
 *
 * The margin. An encode is planned to take `encodeSeconds` (a fit to an idle
 * 8-vCPU droplet) times the queue's margin. On a loaded stack, where the API
 * and other scenarios share the processors, encodes run slower than the fit,
 * so the queue learns: when a broadcaster prints `encoded`, its encode time
 * (from its start) over its `encodeSeconds` is kept, and the margin is the
 * largest of the last `MARGIN_WINDOW` of those, never below `MIN_MARGIN`
 * (twice the fit: the half as much again lane C planned with before the
 * queue still lost a group's queued members) and never above `MAX_MARGIN`.
 * Every later broadcast and group is planned with it.
 * The slots stay honest too: when an encode ends, or a queued one is taken
 * off, its slot's planned end is worked out again from what has really
 * happened and what is still planned on it, so a slow encode moves later
 * plans on, and a fast one brings them in.
 *
 * The slack. The margin covers each encode, not the wait for its slot: a
 * queued broadcaster starts when the encode before it really ends, later
 * than planned, and then spends a moment spawning. Lane C's queued angles
 * started 17 and 27 s late and, encoded within their margin, still ended 6
 * and 19 s after a T0 planned 0.9 s after their planned ends. So a T0 is
 * set `slackMs` after the planned end: at least `SLACK_MIN_MS`, and
 * `SLACK_SHARE` of the encoding planned on its slot from now to that end,
 * so a broadcast with encodes queued ahead of it, whose lateness piles up,
 * is given more.
 *
 * A group. The broadcaster burns its T0 into its picture as it encodes (its
 * wall-clock marker and stamps), so a T0 is fixed before its encode starts
 * and cannot move later. A group is therefore asked for in one call: all its
 * members are planned on the queue at once, then each is given the group's
 * T0, the latest of their own, before any starts. Its members still take
 * the slots one by one, and the ones that encode first wait to publish. A
 * member whose slot frees so late that it cannot be encoded by T0 still
 * fails, as its picture's T0 cannot move: one whose slot frees at or after
 * T0 is not started, and one whose encode ends after T0 exits; either way
 * the first line of its standard error names the group, its T0, when the
 * member started and the margin it was planned with.
 */

/** The broadcaster's two copies: `scoreboard` stamps, stalls and jumps; `outage` writes its clock in words too. */
export const BROADCASTERS = {
  scoreboard: 'scripts/e2e/scoreboardLog/fakeBroadcaster.mjs',
  outage: 'scripts/e2e/liveOutage/fakeBroadcaster.mjs'
} as const

/** What the `outage` copy has no flag for. */
const SCOREBOARD_ONLY = ['stamped', 'stalls', 'jumps'] as const

export interface BroadcastChild {
  stdout: Readable
  stderr: Readable
  on: (event: 'exit', listener: (code: number | null) => void) => unknown
  kill: (signal?: NodeJS.Signals) => boolean
}

export interface BroadcastDeps {
  /** The checkout the server runs from, where the broadcaster's script is. */
  checkout: string
  /** The stack's server config: its FFmpeg, media directory and live settings. */
  config: () => {
    ffmpegPath?: string
    mediaDir?: string
    live?: Record<string, unknown>
  }
  spawn: (
    file: string,
    args: string[],
    options: { cwd: string }
  ) => BroadcastChild
  readDir: (dir: string) => Promise<string[]>
  readText: (file: string) => Promise<string>
  /** A file's length in bytes. */
  sizeOf: (file: string) => Promise<number>
  makeId: () => string
  /** This machine's processors, which the encode slots and estimates scale with. */
  vcpus: () => number
  /** The wall clock, in ms. */
  now?: () => number
  /** Where the broadcaster's standard error is written as it comes. */
  log: (line: string) => void
  /** How long `broadcast` waits for `planned`. */
  plannedMs?: number
}

export interface BroadcastEvent {
  at: number
  event: string
  [key: string]: unknown
}

interface Running {
  child?: BroadcastChild
  /** Starts its broadcaster: run once a slot is free. */
  start: () => void
  events: BroadcastEvent[]
  exit: number | null
  /** Its standard error, which says why a broadcast failed. */
  stderr: string[]
  /** Holding an encode slot: started, and not yet `encoded` or ended. */
  encoding: boolean
  ended: Promise<void>
  end: (code: number) => void
  /** The slot it was planned on, and its encode as planned, in wall ms. */
  plan: MemberPlan
  /** Its encode as `encodeSeconds` estimates it, in ms, without the margin. */
  estimateMs: number
  /** The margin its encode was planned with. */
  margin: number
  /** When its broadcaster started, and when it printed `encoded`, in wall ms. */
  startedAt?: number
  encodedAt?: number
  /** Stopped by the queue or a `broadcast-stop`, not failed. */
  stopping: boolean
  /** The group it was asked for in, if any. */
  group?: { ids: string[]; t0: number }
}

/** A broadcast's place on the queue: its slot, and its encode's planned start and end, in wall ms. */
export interface MemberPlan {
  slot: number
  start: number
  encoded: number
}

const ID = /^[A-Za-z0-9_-]{1,64}$/
const SIZE = /^\d{2,4}x\d{2,4}$/
const MAX_SECONDS = 3600
/** The events kept for a broadcast: a long one prints one line a stretch, far fewer. */
const MAX_EVENTS = 10_000

function bad(message: string): never {
  throw new RemuxError(400, message)
}

function seconds(
  value: unknown,
  name: string,
  min = 1,
  max = MAX_SECONDS
): number {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < min ||
    value > max
  ) {
    bad(`${name} is a number of seconds, ${min} to ${max}`)
  }
  return value
}

function stretches(value: unknown, name: string): string[] {
  if (value == null) return []
  if (!Array.isArray(value)) bad(`${name} is a list of { at, seconds }`)
  return value.map((one: unknown) => {
    const { at, seconds: length } = (one ?? {}) as Record<string, unknown>
    return `${seconds(at, `${name}.at`)}:${seconds(length, `${name}.seconds`)}`
  })
}

/** How many broadcasters encode at once on a machine of `vcpus`: two on the pool's 8. */
export function encodeSlots(vcpus: number): number {
  return Math.max(1, Math.round(vcpus / 4))
}

/**
 * How long, in seconds, a broadcast of `duration` seconds takes to encode
 * while every slot of a `vcpus` machine encodes. On the pool's 8-vCPU
 * droplet one 60 s picture took 25 s to encode and four at once 66 s each,
 * close to 0.2 + 0.225 s a second of picture for each encode running, and
 * twenty seconds to start. The time to spare is the queue's margin's.
 */
export function encodeSeconds(duration: number, vcpus: number): number {
  const slots = encodeSlots(vcpus)
  const perSecond = (0.2 + 0.225 * slots) * (8 / Math.max(1, vcpus))
  return Math.ceil(20 + duration * perSecond)
}

/**
 * The least margin the queue plans with: twice the estimate. Half as much
 * again (1.5) still lost a group's queued members on a loaded stack.
 */
export const MIN_MARGIN = 2
/** The most: past it a stack is too slow to plan for, and its scenarios fail as late. */
export const MAX_MARGIN = 4
/** How many of the latest encodes the margin is taken from. */
export const MARGIN_WINDOW = 8

/**
 * The margin to plan with after encodes that took `ratios` times their
 * estimate, oldest first: the largest of the last `MARGIN_WINDOW`, from
 * `MIN_MARGIN` to `MAX_MARGIN`.
 */
export function encodeMargin(ratios: readonly number[]): number {
  const recent = ratios.slice(-MARGIN_WINDOW).filter(Number.isFinite)
  return Math.min(MAX_MARGIN, Math.max(MIN_MARGIN, ...recent))
}

/** How long, in ms on a whole second, the queue plans an encode of `duration` to take with `margin`. */
export function plannedEncodeMs(
  duration: number,
  vcpus: number,
  margin: number
): number {
  return Math.ceil(encodeSeconds(duration, vcpus) * margin) * 1000
}

/**
 * When a slot is next free, in wall ms, worked out again at `now` from the
 * encodes still planned on it, in order: a started one for what is left of
 * its planned length, a queued one for all of it.
 */
export function slotFreeAt(
  now: number,
  planned: ReadonlyArray<{ startedAt?: number; lengthMs: number }>
): number {
  let free = now
  for (const one of planned) {
    free +=
      one.startedAt == null
        ? one.lengthMs
        : Math.max(0, one.startedAt + one.lengthMs - now)
  }
  return free
}

/**
 * The least slack between an encode's planned end and its T0: a spawn, a
 * stamp and a slot freed a little late, as an idle slot's first encode has.
 */
export const SLACK_MIN_MS = 20_000
/**
 * The slack's share of the encoding planned on a slot up to an encode's
 * end: each encode ahead of it on the slot can end late, and its own start
 * slips by as much, so the slack grows with the chain.
 */
export const SLACK_SHARE = 0.15

/** The slack, in ms, a T0 is set after an encode planned to end at `encoded` on a slot planned from `now`. */
export function slackMs(now: number, encoded: number): number {
  return Math.max(SLACK_MIN_MS, SLACK_SHARE * (encoded - now))
}

/**
 * Plans a broadcast on the queue with `margin`: the slot that frees first
 * (`slotFree`, each slot's planned end in wall ms, moved on to this
 * encode's), and the T0, in wall ms on a whole second, `slackMs` after its
 * encode is due to end and no sooner than `askedLead` seconds from `now`.
 */
export function planBroadcast(
  slotFree: number[],
  now: number,
  duration: number,
  askedLead: number,
  vcpus: number,
  margin: number
): { t0: number; lead: number } & MemberPlan {
  let slot = 0
  for (let i = 1; i < slotFree.length; i++)
    if (slotFree[i] < slotFree[slot]) slot = i
  const start = Math.max(now, slotFree[slot])
  const encoded = start + plannedEncodeMs(duration, vcpus, margin)
  slotFree[slot] = encoded
  const t0 =
    Math.ceil(
      Math.max(encoded + slackMs(now, encoded), now + askedLead * 1000) / 1000
    ) * 1000
  return { t0, lead: (t0 - now) / 1000, slot, start, encoded }
}

/**
 * Plans a group on the queue with `margin`: each member as `planBroadcast`
 * would, in order, and one T0 for them all, the latest member's.
 */
export function planGroup(
  slotFree: number[],
  now: number,
  members: Array<{ duration: number; askedLead: number }>,
  vcpus: number,
  margin: number
): { t0: number; lead: number; members: MemberPlan[] } {
  let t0 = 0
  const plans: MemberPlan[] = []
  for (const member of members) {
    const {
      t0: own,
      slot,
      start,
      encoded
    } = planBroadcast(
      slotFree,
      now,
      member.duration,
      member.askedLead,
      vcpus,
      margin
    )
    plans.push({ slot, start, encoded })
    t0 = Math.max(t0, own)
  }
  return { t0, lead: (t0 - now) / 1000, members: plans }
}

/** When `at` is, for a message. */
const iso = (at: number): string => new Date(at).toISOString()

/**
 * Why a group's member could not be encoded by the group's T0: the group,
 * its T0, when the member started (`startedAt`, none if its slot freed too
 * late to start it) against its plan, and the margin it was planned with.
 */
export function lateMemberMessage(member: {
  id: string
  group: { ids: string[]; t0: number }
  plan: MemberPlan
  margin: number
  estimateMs: number
  startedAt?: number
  encodedAt?: number
  at: number
}): string {
  const { group, plan } = member
  const start = member.startedAt ?? member.at
  const before = (group.t0 - start) / 1000
  const encode =
    member.startedAt == null
      ? `its slot freed at ${iso(start)}, ${-before} s after T0, so it was not started`
      : `it started encoding at ${iso(start)}, ${before} s before T0, and ${
          member.encodedAt == null
            ? 'had not finished by T0'
            : `finished ${(member.encodedAt - group.t0) / 1000} s after T0`
        }`
  return (
    `broadcast group ${group.ids.join(', ')} (T0 ${iso(group.t0)}): ` +
    `member ${member.id} could not be encoded by T0: ${encode}; it was planned ` +
    `to start at ${iso(plan.start)} and encode in ${member.estimateMs / 1000} s ` +
    `× margin ${member.margin} by ${iso(plan.encoded)}`
  )
}

/** The most cameras a group publishes; the rig refuses a bigger one before asking (`broadcastTogether`). */
export const MAX_GROUP = 16

/** The broadcaster's own default lead: ten seconds and a quarter of the length. */
export function defaultLead(duration: number): number {
  return 10 + duration / 4
}

/** The broadcaster's command line for `body`, publishing to the ingest on `livePort`. */
export function broadcasterArgs(
  body: Record<string, unknown>,
  livePort: number,
  ffmpeg: string
): string[] {
  const script = body.script ?? 'scoreboard'
  if (script !== 'scoreboard' && script !== 'outage') {
    bad('script is scoreboard or outage')
  }
  if (typeof body.url !== 'string') bad('url is the camera’s rtmp:// URL')
  const camera = CAMERA_URL.exec(body.url)
  if (camera == null) bad('url is the camera’s rtmp:// URL')
  if (script === 'outage') {
    for (const name of SCOREBOARD_ONLY) {
      if (body[name] != null && body[name] !== false) {
        bad(`${name} is the scoreboard broadcaster’s alone`)
      }
    }
  }
  const args = [
    BROADCASTERS[script],
    '--url',
    `rtmp://127.0.0.1:${livePort}/${camera[1]}/${camera[2]}`,
    '--duration',
    String(seconds(body.duration, 'duration')),
    '--ffmpeg',
    ffmpeg
  ]
  for (const at of stretches(body.outages, 'outages')) args.push('--outage', at)
  for (const at of stretches(body.stalls, 'stalls')) args.push('--stall', at)
  for (const at of stretches(body.jumps, 'jumps')) args.push('--jump', at)
  if (body.t0 != null) {
    if (typeof body.t0 !== 'number' || !Number.isInteger(body.t0)) {
      bad('t0 is a wall time in whole ms')
    }
    args.push('--t0', String(body.t0))
  } else if (body.lead != null) {
    args.push('--lead', String(seconds(body.lead, 'lead', 0)))
  }
  if (body.size != null) {
    if (typeof body.size !== 'string' || !SIZE.test(body.size)) {
      bad('size is <width>x<height>')
    }
    args.push('--size', body.size)
  }
  if (body.fps != null) {
    if (
      typeof body.fps !== 'number' ||
      !Number.isInteger(body.fps) ||
      body.fps < 1 ||
      body.fps > 120
    ) {
      bad('fps is a whole number, 1 to 120')
    }
    args.push('--fps', String(body.fps))
  }
  for (const flag of ['stamped', 'sound'] as const) {
    if (body[flag] != null && typeof body[flag] !== 'boolean') {
      bad(`${flag} is true or false`)
    }
    if (body[flag] === true) args.push(`--${flag}`)
  }
  return args
}

/** The broadcast actions over `deps`, by action name. */
export function broadcastActions(
  deps: BroadcastDeps
): Record<string, (body: Record<string, unknown>) => Promise<unknown>> {
  const running = new Map<string, Running>()
  const now = deps.now ?? Date.now
  const vcpus = deps.vcpus()
  const slots = encodeSlots(vcpus)
  const slotFree: number[] = Array.from({ length: slots }, () => 0)
  /** The broadcasts planned on each slot whose encodes have not ended, in order. */
  const plannedOn: Running[][] = Array.from({ length: slots }, () => [])
  /** Each finished encode's time over its estimate, oldest first, the last `MARGIN_WINDOW`. */
  const ratios: number[] = []
  const margin = (): number => encodeMargin(ratios)
  /** Takes `one`'s encode off its slot, whose end is worked out again from what is left. */
  const settle = (one: Running): void => {
    const on = plannedOn[one.plan.slot]
    const at = on.indexOf(one)
    if (at < 0) return
    on.splice(at, 1)
    slotFree[one.plan.slot] = slotFreeAt(
      now(),
      on.map(other => ({
        startedAt: other.startedAt,
        lengthMs: other.plan.encoded - other.plan.start
      }))
    )
  }
  const queue: Running[] = []
  /** Starts queued broadcasters while a slot is free. */
  const next = (): void => {
    while (
      queue.length > 0 &&
      [...running.values()].filter(one => one.encoding).length < slots
    ) {
      queue.shift()!.start()
    }
  }
  const livePort = (): number => {
    const port = deps.config().live?.port
    if (typeof port !== 'number') {
      throw new RemuxError(501, 'the stack’s server config has no live port')
    }
    return port
  }
  const find = (body: Record<string, unknown>): Running => {
    const id = body.id
    if (typeof id !== 'string' || !ID.test(id)) bad('id is a broadcast’s id')
    const found = running.get(id)
    if (found == null) throw new RemuxError(404, `no broadcast ${id}`)
    return found
  }
  const status = (
    one: Running
  ): {
    events: BroadcastEvent[]
    exit: number | null
    stderr: string[]
    queued: boolean
  } => ({
    events: [...one.events],
    exit: one.exit,
    stderr: [...one.stderr],
    queued: one.child == null && one.exit == null
  })

  /** The lead `body` asks for, its own or the broadcaster's default. */
  const askedLead = (body: Record<string, unknown>): number => {
    const duration = seconds(body.duration, 'duration')
    return body.lead == null
      ? defaultLead(duration)
      : seconds(body.lead, 'lead', 0)
  }
  /** Checks `body` as the broadcaster would take it, before it takes a slot. */
  const check = (body: Record<string, unknown>): void => {
    askedLead(body)
    broadcasterArgs(
      { ...body, lead: undefined, t0: 0 },
      livePort(),
      deps.config().ffmpegPath ?? 'ffmpeg'
    )
  }
  /**
   * Puts a broadcast of `body` with its planned `t0` and `plan` on the
   * queue, in `group` if it is one's, and answers its id, its state and its
   * `planned`; `next` starts it once a slot is free.
   */
  const admit = (
    body: Record<string, unknown>,
    t0: number,
    plan: MemberPlan,
    planMargin: number,
    group?: { ids: string[]; t0: number }
  ): { id: string; one: Running; planned: Promise<BroadcastEvent> } => {
    const args = broadcasterArgs(
      { ...body, lead: undefined, t0 },
      livePort(),
      deps.config().ffmpegPath ?? 'ffmpeg'
    )
    const id = deps.makeId()
    let planned: (event: BroadcastEvent) => void = () => undefined
    const plannedEvent = new Promise<BroadcastEvent>(resolve => {
      planned = resolve
    })
    let resolveEnded: () => void = () => undefined
    const one: Running = {
      events: [],
      exit: null,
      stderr: [],
      encoding: false,
      plan,
      estimateMs:
        encodeSeconds(seconds(body.duration, 'duration'), vcpus) * 1000,
      margin: planMargin,
      stopping: false,
      group,
      ended: new Promise(resolve => {
        resolveEnded = resolve
      }),
      end: code => {
        if (one.exit != null) return
        one.exit = code
        one.encoding = false
        settle(one)
        resolveEnded()
        next()
      },
      start: () => {
        const at = now()
        if (one.group != null && at >= one.group.t0) {
          // Its slot freed too late: the broadcaster would only say its
          // T0 is not in the future, so the group says why instead.
          late(at)
          one.end(1)
          return
        }
        one.startedAt = at
        const child = deps.spawn(process.execPath, args, {
          cwd: deps.checkout
        })
        one.child = child
        one.encoding = true
        child.on('exit', code => {
          if (
            code !== 0 &&
            !one.stopping &&
            one.group != null &&
            (one.encodedAt ?? now()) > one.group.t0
          ) {
            late(now())
          }
          one.end(code ?? 1)
        })
        createInterface({ input: child.stderr }).on('line', line => {
          // All of it, in the status and in the fault server's own log,
          // which a stack's down keeps: the first line says why it failed.
          if (one.stderr.length < MAX_EVENTS) one.stderr.push(line)
          deps.log(`broadcast ${id}: ${line}`)
        })
        createInterface({ input: child.stdout }).on('line', line => {
          let event: BroadcastEvent
          try {
            event = JSON.parse(line) as BroadcastEvent
          } catch {
            event = { at: now(), event: 'output', line }
          }
          if (one.events.length < MAX_EVENTS) one.events.push(event)
          if (event.event === 'planned') planned(event)
          if (event.event === 'encoded' && one.encoding) {
            // How slow encodes really are here, for the margin of every
            // plan after this one, and this slot's end as it really is.
            one.encodedAt = now()
            const ratio = (one.encodedAt - at) / one.estimateMs
            ratios.push(ratio)
            ratios.splice(0, Math.max(0, ratios.length - MARGIN_WINDOW))
            // In the stack's fault log, so the margin's floor and cap can
            // be checked against real encodes.
            deps.log(
              `broadcast ${id}: encoded in ${Math.round((one.encodedAt - at) / 1000)} s, ` +
                `${ratio.toFixed(2)}× the ${Math.round(one.estimateMs / 1000)} s fit; ` +
                `margin now ${encodeMargin(ratios).toFixed(2)}`
            )
            one.encoding = false
            settle(one)
            next()
          }
        })
      }
    }
    /** Puts why `one`, a group's member, missed the group's T0 first in its standard error. */
    const late = (at: number): void => {
      if (one.group == null) return
      const why = lateMemberMessage({ id, ...one, group: one.group, at })
      one.stderr.unshift(why)
      deps.log(`broadcast ${id}: ${why}`)
    }
    running.set(id, one)
    plannedOn[plan.slot].push(one)
    group?.ids.push(id)
    queue.push(one)
    return { id, one, planned: plannedEvent }
  }
  /**
   * The T0 a started broadcast planned, once it has; a queued one's is
   * `t0`. Throws, naming why, when it ends or plans nothing in time.
   */
  const plannedT0 = async (
    one: Running,
    planned: Promise<BroadcastEvent>,
    t0: number
  ): Promise<number> => {
    if (one.child == null) return t0
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<'timeout'>(resolve => {
      timer = setTimeout(() => {
        resolve('timeout')
      }, deps.plannedMs ?? 60_000)
    })
    const first = await Promise.race([
      planned,
      one.ended.then(() => 'ended' as const),
      timeout
    ])
    clearTimeout(timer)
    if (first === 'ended' || first === 'timeout') {
      throw new RemuxError(
        502,
        `the broadcaster ${first === 'ended' ? `exited ${one.exit}` : 'planned nothing in time'}: ${one.stderr.join(' | ').slice(0, 2000)}`
      )
    }
    return Number(first.t0)
  }
  /** Ends `one`: started, killed; queued, taken off the queue. */
  const stop = (one: Running): void => {
    if (one.exit != null) return
    one.stopping = true
    if (one.child == null) {
      queue.splice(queue.indexOf(one), 1)
      one.end(143)
    } else {
      one.child.kill('SIGTERM')
    }
  }
  /** Ends `one` and forgets it. */
  const discard = async (id: string, one: Running): Promise<void> => {
    stop(one)
    running.delete(id)
  }

  return {
    broadcast: async body => {
      // Checked before the plan, so a body it refuses takes no slot.
      check(body)
      const planMargin = margin()
      const { t0, lead, ...plan } = planBroadcast(
        slotFree,
        now(),
        seconds(body.duration, 'duration'),
        askedLead(body),
        vcpus,
        planMargin
      )
      const { id, one, planned } = admit(body, t0, plan, planMargin)
      next()
      try {
        const started = await plannedT0(one, planned, t0)
        return { id, t0: started, lead, margin: planMargin, ...status(one) }
      } catch (error) {
        await discard(id, one)
        throw error
      }
    },

    'broadcast-group': async body => {
      const members = body.broadcasts
      if (
        !Array.isArray(members) ||
        members.length < 1 ||
        members.length > MAX_GROUP ||
        members.some(
          one => one == null || typeof one !== 'object' || Array.isArray(one)
        )
      ) {
        bad(`broadcasts is a list of 1 to ${MAX_GROUP} broadcasts`)
      }
      const bodies = members as Array<Record<string, unknown>>
      // Every member checked before any is planned.
      for (const one of bodies) check(one)
      const planMargin = margin()
      const {
        t0,
        lead,
        members: plans
      } = planGroup(
        slotFree,
        now(),
        bodies.map(one => ({
          duration: seconds(one.duration, 'duration'),
          askedLead: askedLead(one)
        })),
        vcpus,
        planMargin
      )
      // All on the queue before any starts, each with the group's T0.
      const group = { ids: [] as string[], t0 }
      const admitted = bodies.map((one, i) =>
        admit(one, t0, plans[i], planMargin, group)
      )
      next()
      try {
        const answers = []
        for (const { id, one, planned } of admitted) {
          const started = await plannedT0(one, planned, t0)
          answers.push({ id, t0: started, lead, ...status(one) })
        }
        return { t0, lead, margin: planMargin, broadcasts: answers }
      } catch (error) {
        // One member failed: the group is no group, so none of it goes on.
        for (const { id, one } of admitted) await discard(id, one)
        throw error
      }
    },

    'broadcast-status': async body => status(find(body)),

    'broadcast-stop': async body => {
      const one = find(body)
      stop(one)
      await one.ended
      return status(one)
    },

    'ingest-files': async body => {
      const videoId = body.videoId
      if (typeof videoId !== 'string' || !ID.test(videoId)) {
        bad('videoId is a video’s id')
      }
      const config = deps.config()
      if (config.mediaDir == null) {
        throw new RemuxError(501, 'the stack’s server config has no mediaDir')
      }
      const dir = liveVideoDir(config.mediaDir, videoId)
      const names = (await deps.readDir(dir).catch(() => [] as string[])).sort()
      const master = await deps
        .readText(join(dir, 'master.m3u8'))
        .catch(() => '')
      const sizes: Record<string, number> = {}
      for (const name of names) {
        // One the writer replaced or removed since the listing has none.
        const size = await deps.sizeOf(join(dir, name)).catch(() => null)
        if (size != null) sizes[name] = size
      }
      return { live: config.live ?? {}, names, sizes, master }
    }
  }
}

/** The actions a stack's fault server runs, on its own checkout and server config. */
export function stackBroadcasts(
  checkout: string,
  config: BroadcastDeps['config']
): ReturnType<typeof broadcastActions> {
  return broadcastActions({
    checkout,
    config,
    spawn: (file, args, options) =>
      spawn(file, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] }),
    readDir: async dir => await readdir(dir),
    readText: async file => await readFile(file, 'utf8'),
    sizeOf: async file => (await stat(file)).size,
    vcpus: () => cpus().length,
    log: line => {
      console.error(line)
    },
    makeId: () =>
      `bc${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  })
}
