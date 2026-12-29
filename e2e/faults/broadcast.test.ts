import { EventEmitter } from 'node:events'
import { basename, join } from 'node:path'
import { PassThrough } from 'node:stream'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { liveVideoDir } from '../../src/server/live/controller'
import {
  broadcastActions,
  type BroadcastChild,
  type BroadcastDeps,
  broadcasterArgs,
  BROADCASTERS,
  defaultLead,
  encodeMargin,
  encodeSeconds,
  encodeSlots,
  lateMemberMessage,
  MARGIN_WINDOW,
  MAX_MARGIN,
  MIN_MARGIN,
  planBroadcast,
  planGroup,
  plannedEncodeMs,
  SLACK_MIN_MS,
  SLACK_SHARE,
  slackMs,
  slotFreeAt
} from './broadcast'
import { RemuxError } from './remux'

const URL = 'rtmp://e2e.example.test:1936/live/key-1.a'

/** The T0 the queue gives an encode planned at `now` to end at `end`: its slack after, on a whole second. */
const t0At = (now: number, end: number): number =>
  Math.ceil((end + slackMs(now, end)) / 1000) * 1000

class FakeChild extends EventEmitter implements BroadcastChild {
  stdout = new PassThrough()
  stderr = new PassThrough()
  killed: Array<string | undefined> = []
  kill(signal?: NodeJS.Signals): boolean {
    this.killed.push(signal)
    this.end(143)
    return true
  }

  print(event: Record<string, unknown>): void {
    this.stdout.write(`${JSON.stringify({ at: 1, ...event })}\n`)
  }

  end(code: number | null): void {
    setImmediate(() => this.emit('exit', code))
  }
}

function fake(
  options: { live?: Record<string, unknown>; mediaDir?: string } = {}
): {
  deps: BroadcastDeps
  children: FakeChild[]
  spawned: Array<[string, string[], { cwd: string }]>
  logged: string[]
} {
  const children: FakeChild[] = []
  const spawned: Array<[string, string[], { cwd: string }]> = []
  const logged: string[] = []
  let n = 0
  const deps: BroadcastDeps = {
    checkout: '/srv/e2e/app',
    config: () => ({
      ffmpegPath: '/opt/ffmpeg/bin/ffmpeg',
      ...(options.mediaDir === undefined
        ? { mediaDir: '/srv/e2e/media' }
        : options.mediaDir === ''
          ? {}
          : { mediaDir: options.mediaDir }),
      live: options.live ?? { enabled: true, port: 1936 }
    }),
    spawn: (file, args, spawnOptions) => {
      spawned.push([file, args, spawnOptions])
      const child = new FakeChild()
      children.push(child)
      return child
    },
    readDir: async dir => {
      if (dir.endsWith('/vid_empty')) throw new Error('ENOENT')
      return ['seg-2.m4s', '.writer-init.mp4', 'master.m3u8', 'seg-1.m4s']
    },
    readText: async file => {
      if (file.includes('vid_nomaster')) throw new Error('ENOENT')
      return `#EXTM3U\n# ${file}\n`
    },
    sizeOf: async file => {
      if (file.endsWith('seg-2.m4s')) throw new Error('ENOENT')
      return basename(file).length
    },
    log: line => {
      logged.push(line)
    },
    vcpus: () => 8,
    makeId: () => `bc${++n}`
  }
  return { deps, children, spawned, logged }
}

/**
 * Until what a broadcaster has just printed, or its end, has been taken in: a
 * `FakeChild` ends on the event loop's next turn, and this one's comes after
 * it. A timer could come first on a machine that stalls.
 */
async function takenIn(): Promise<void> {
  await new Promise(resolve => setImmediate(resolve))
}

async function refused(
  work: Promise<unknown>
): Promise<{ status: number; message: string }> {
  try {
    await work
  } catch (error) {
    expect(error).instanceOf(RemuxError)
    return {
      status: (error as RemuxError).status,
      message: (error as Error).message
    }
  }
  throw new Error('expected a refusal')
}

describe('the fake broadcasterâs command line', function () {
  it('publishes into the stackâs own ingest with the cameraâs app and key', function () {
    expect(
      broadcasterArgs(
        {
          url: URL,
          duration: 180,
          stamped: true,
          sound: true,
          outages: [{ at: 60, seconds: 20 }],
          stalls: [{ at: 70, seconds: 10 }],
          jumps: [{ at: 40, seconds: 34 }],
          lead: 0,
          size: '640x360',
          fps: 25
        },
        1936,
        'ffmpeg'
      )
    ).deep.equals([
      BROADCASTERS.scoreboard,
      '--url',
      'rtmp://127.0.0.1:1936/live/key-1.a',
      '--duration',
      '180',
      '--ffmpeg',
      'ffmpeg',
      '--outage',
      '60:20',
      '--stall',
      '70:10',
      '--jump',
      '40:34',
      '--lead',
      '0',
      '--size',
      '640x360',
      '--fps',
      '25',
      '--stamped',
      '--sound'
    ])
    expect(
      broadcasterArgs(
        { url: URL, script: 'outage', duration: 150, stamped: false },
        1936,
        'ffmpeg'
      ).slice(0, 5)
    ).deep.equals([
      BROADCASTERS.outage,
      '--url',
      'rtmp://127.0.0.1:1936/live/key-1.a',
      '--duration',
      '150'
    ])
  })

  it('refuses what the broadcaster cannot follow', function () {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ url: URL, duration: 1, script: 'other' }, 'script is'],
      [{ duration: 1 }, 'url is'],
      [{ url: 'http://x/live/k', duration: 1 }, 'url is'],
      [{ url: URL }, 'duration is'],
      [{ url: URL, duration: 4000 }, 'duration is'],
      [{ url: URL, duration: 9, outages: 'x' }, 'outages is a list'],
      [{ url: URL, duration: 9, outages: [{ at: 1 }] }, 'outages.seconds'],
      [{ url: URL, duration: 9, stalls: [null] }, 'stalls.at'],
      [{ url: URL, duration: 9, lead: -1 }, 'lead is'],
      [{ url: URL, duration: 9, size: '1280' }, 'size is'],
      [{ url: URL, duration: 9, fps: 1.5 }, 'fps is'],
      [{ url: URL, duration: 9, sound: 'yes' }, 'sound is'],
      [
        { url: URL, duration: 9, script: 'outage', stamped: true },
        'stamped is the scoreboard'
      ],
      [
        { url: URL, duration: 9, script: 'outage', jumps: [] },
        'jumps is the scoreboard'
      ]
    ]
    for (const [body, message] of cases) {
      expect(() => broadcasterArgs(body, 1936, 'ffmpeg')).throws(
        RemuxError,
        message
      )
    }
  })
})

describe('the encode queueâs plan', function () {
  it('sizes its slots and estimates from the machine', function () {
    expect(encodeSlots(8)).equals(2)
    expect(encodeSlots(2)).equals(1)
    expect(encodeSlots(16)).equals(4)
    // Two encodes at once on 8 vCPUs; the margin is the queue’s.
    expect(encodeSeconds(60, 8)).equals(Math.ceil(20 + 60 * 0.65))
    expect(encodeSeconds(60, 4)).greaterThan(encodeSeconds(60, 8))
    expect(encodeSeconds(60, 0)).equals(encodeSeconds(60, 1))
    expect(defaultLead(440)).equals(120)
  })

  it('gives each broadcast the slot that frees first, and its T0 its slack after its encode', function () {
    const slots = [0, 0]
    const now = 1_000_000
    const one = planBroadcast(slots, now, 60, 0, 8, 1.5)
    const encode = plannedEncodeMs(60, 8, 1.5)
    expect(one.t0).equals(t0At(now, now + encode))
    expect(one.lead).equals((one.t0 - now) / 1000)
    const two = planBroadcast(slots, now, 60, 0, 8, 1.5)
    expect(two.t0).equals(one.t0)
    // The third waits for the first slot to free.
    const three = planBroadcast(slots, now, 60, 0, 8, 1.5)
    expect(three.t0).equals(t0At(now, now + 2 * encode))
    // Queued behind one encode, it is given more slack.
    expect(three.t0 - (now + 2 * encode)).greaterThan(one.t0 - (now + encode))
    expect(slots).deep.equals([now + 2 * encode, now + encode])
    // A longer lead asked for is kept, on a whole second.
    expect(planBroadcast([0], now + 1, 10, 900, 8, 1.5).t0).equals(
      now + 901_000
    )
  })
})

describe('a groupâs plan', function () {
  it('gives every member of a four-angle game the latest memberâs T0 on two slots', function () {
    const slots = [0, 0]
    const now = 1_000_000
    const encode = plannedEncodeMs(300, 8, 1.5)
    const members = Array.from({ length: 4 }, () => ({
      duration: 300,
      askedLead: 0
    }))
    const group = planGroup(slots, now, members, 8, 1.5)
    // C and D encode once A and B have: the group starts when they are done.
    expect(group.t0).equals(t0At(now, now + 2 * encode))
    expect(group.lead).equals((group.t0 - now) / 1000)
    expect(slots).deep.equals([now + 2 * encode, now + 2 * encode])
    // A lead asked for is kept, the longest memberâs.
    expect(
      planGroup(
        [0, 0],
        now,
        [
          { duration: 10, askedLead: 0 },
          { duration: 10, askedLead: 900 }
        ],
        8,
        1.5
      ).t0
    ).equals(now + 900_000)
  })
})

describe('the broadcast queue', function () {
  it('starts two at once, queues the third, and starts it when a slot frees', async function () {
    const f = fake()
    let clock = 1_000_000
    f.deps.now = () => clock
    const actions = broadcastActions(f.deps)
    const first = actions.broadcast({ url: URL, duration: 60 })
    const second = actions.broadcast({ url: URL, duration: 60 })
    await new Promise(resolve => setImmediate(resolve))
    expect(f.children).has.length(2)
    const t0 = t0At(clock, clock + plannedEncodeMs(60, 8, MIN_MARGIN))
    for (const child of f.children) child.print({ event: 'planned', t0 })
    expect(((await first) as any).t0).equals(t0)
    expect(((await second) as any).queued).equals(false)
    const args = f.spawned[0][1]
    expect(args[args.indexOf('--t0') + 1]).equals(String(t0))
    expect(args).does.not.include('--lead')

    const third = (await actions.broadcast({ url: URL, duration: 60 })) as any
    expect(third.queued).equals(true)
    expect(third.t0).equals(
      t0At(clock, clock + 2 * plannedEncodeMs(60, 8, MIN_MARGIN))
    )
    expect(f.children).has.length(2)
    expect(
      ((await actions['broadcast-status']({ id: third.id })) as any).queued
    ).equals(true)

    // The first is encoded: its slot frees, and the third starts.
    clock += 30_000
    f.children[0].print({ event: 'encoded' })
    await new Promise(resolve => setImmediate(resolve))
    expect(f.children).has.length(3)
    const started = f.spawned[2][1]
    expect(started[started.indexOf('--t0') + 1]).equals(String(third.t0))
    expect(
      ((await actions['broadcast-status']({ id: third.id })) as any).queued
    ).equals(false)
  })

  it('takes a queued broadcast off the queue, and starts the next when one ends', async function () {
    const f = fake()
    const actions = broadcastActions(f.deps)
    const ids: string[] = []
    for (let i = 0; i < 2; i++) {
      const made = actions.broadcast({ url: URL, duration: 30 })
      await new Promise(resolve => setImmediate(resolve))
      f.children[i].print({ event: 'planned', t0: 1 })
      ids.push(((await made) as any).id)
    }
    const queued = (await actions.broadcast({ url: URL, duration: 30 })) as any
    const later = (await actions.broadcast({ url: URL, duration: 30 })) as any
    const stopped = (await actions['broadcast-stop']({ id: queued.id })) as any
    expect(stopped).include({ exit: 143, queued: false })
    expect(f.children).has.length(2)
    // An encode that fails frees its slot as well: the one after starts.
    f.children[1].end(1)
    await takenIn()
    expect(f.children).has.length(3)
    expect(
      ((await actions['broadcast-status']({ id: later.id })) as any).queued
    ).equals(false)
    expect(f.spawned.map(one => one[1][0])).deep.equals([
      BROADCASTERS.scoreboard,
      BROADCASTERS.scoreboard,
      BROADCASTERS.scoreboard
    ])
  })

  it('refuses a body it cannot follow before it plans a slot', async function () {
    const f = fake()
    const actions = broadcastActions(f.deps)
    const refusal = await refused(
      actions.broadcast({ url: 'http://x/live/k', duration: 30 })
    )
    expect(refusal.status).equals(400)
    expect(f.children).has.length(0)
    expect(() =>
      broadcasterArgs({ url: URL, duration: 9, t0: 1.5 }, 1936, 'ffmpeg')
    ).throws(RemuxError, 't0 is a wall time')
  })
})

describe('a broadcast group', function () {
  const flag = (args: string[], name: string): string =>
    args[args.indexOf(name) + 1]

  it('starts four angles on two slots, each with the groupâs one T0', async function () {
    const f = fake()
    let clock = 1_000_000
    f.deps.now = () => clock
    const actions = broadcastActions(f.deps)
    const t0 = t0At(clock, clock + 2 * plannedEncodeMs(300, 8, MIN_MARGIN))
    const made = actions['broadcast-group']({
      broadcasts: ['A', 'B', 'C', 'D'].map(() => ({
        url: URL,
        duration: 300,
        sound: true
      }))
    })
    await new Promise(resolve => setImmediate(resolve))
    // Two slots: A and B encode, C and D wait, all four planned already.
    expect(f.children).has.length(2)
    for (const child of f.children) child.print({ event: 'planned', t0 })
    const group = (await made) as any
    expect(group.t0).equals(t0)
    expect(group.lead).equals((t0 - clock) / 1000)
    expect(group.broadcasts.map((one: any) => one.id)).deep.equals([
      'bc1',
      'bc2',
      'bc3',
      'bc4'
    ])
    expect(group.broadcasts.map((one: any) => one.t0)).deep.equals([
      t0,
      t0,
      t0,
      t0
    ])
    expect(group.broadcasts.map((one: any) => one.queued)).deep.equals([
      false,
      false,
      true,
      true
    ])

    // A and B encoded: C and D start, with the same T0 as A and B.
    clock += 300_000
    f.children[0].print({ event: 'encoded' })
    f.children[1].print({ event: 'encoded' })
    await new Promise(resolve => setImmediate(resolve))
    expect(f.children).has.length(4)
    expect(f.spawned.map(one => flag(one[1], '--t0'))).deep.equals([
      String(t0),
      String(t0),
      String(t0),
      String(t0)
    ])
    for (const one of f.spawned) {
      expect(one[1]).includes('--sound')
      expect(one[1]).does.not.include('--lead')
    }
  })

  it('leaves a broadcast asked for alone its own T0, after the groupâs encodes', async function () {
    const f = fake()
    const clock = 1_000_000
    f.deps.now = () => clock
    const actions = broadcastActions(f.deps)
    const encode = plannedEncodeMs(60, 8, MIN_MARGIN)
    const made = actions['broadcast-group']({
      broadcasts: [
        { url: URL, duration: 60 },
        { url: URL, duration: 60 }
      ]
    })
    await new Promise(resolve => setImmediate(resolve))
    for (const child of f.children)
      child.print({ event: 'planned', t0: t0At(clock, clock + encode) })
    expect(((await made) as any).t0).equals(t0At(clock, clock + encode))
    // Alone, it waits for a slot as before and keeps its own, later T0.
    const alone = (await actions.broadcast({ url: URL, duration: 60 })) as any
    const own = t0At(clock, clock + 2 * encode)
    expect(alone).include({ queued: true, t0: own })
    expect(alone.lead).equals((own - clock) / 1000)
  })

  it('refuses a group with any member it cannot follow, before it plans a slot', async function () {
    const f = fake()
    const clock = 1_000_000
    f.deps.now = () => clock
    const actions = broadcastActions(f.deps)
    for (const broadcasts of [
      undefined,
      [],
      Array.from({ length: 17 }, () => ({ url: URL, duration: 9 })),
      [null],
      [
        { url: URL, duration: 9 },
        { url: 'http://x/live/k', duration: 9 }
      ]
    ]) {
      const refusal = await refused(actions['broadcast-group']({ broadcasts }))
      expect(refusal.status).equals(400)
    }
    expect(f.children).has.length(0)
    // No slot was taken: a broadcast now plans on an empty queue.
    const alone = actions.broadcast({ url: URL, duration: 60, lead: 0 })
    await new Promise(resolve => setImmediate(resolve))
    const t0 = t0At(clock, clock + plannedEncodeMs(60, 8, MIN_MARGIN))
    f.children[0].print({ event: 'planned', t0 })
    expect(((await alone) as any).t0).equals(t0)
    expect(flag(f.spawned[0][1], '--t0')).equals(String(t0))
  })

  it('ends every member when one fails to plan', async function () {
    const f = fake()
    const actions = broadcastActions(f.deps)
    const made = actions['broadcast-group']({
      broadcasts: [1, 2, 3].map(() => ({ url: URL, duration: 30 }))
    })
    await new Promise(resolve => setImmediate(resolve))
    f.children[0].print({ event: 'planned', t0: 1 })
    f.children[1].stderr.write('no ffmpeg\n')
    await new Promise(resolve => setImmediate(resolve))
    f.children[1].emit('exit', 1)
    const why = await refused(made)
    expect(why.status).equals(502)
    expect(why.message).contains('exited 1').and.contains('no ffmpeg')
    expect(f.children[0].killed).deep.equals(['SIGTERM'])
    await takenIn()
    // The second's slot went to the third, which is stopped with the rest,
    // and none of the three is kept.
    expect(f.children).has.length(3)
    expect(f.children[2].killed).deep.equals(['SIGTERM'])
    for (const id of ['bc1', 'bc2', 'bc3']) {
      expect(
        (await refused(actions['broadcast-status']({ id }))).status
      ).equals(404)
    }
  })
})

describe('the encode margin', function () {
  it('is the slowest of the latest encodes, from the floor to the cap', function () {
    expect(encodeMargin([])).equals(MIN_MARGIN)
    expect(MIN_MARGIN)
      .greaterThan(1)
      .and.lessThan(MAX_MARGIN - 1)
    // Faster than the estimate, or a little slower: never below the floor.
    expect(encodeMargin([0.4, 1.2])).equals(MIN_MARGIN)
    expect(encodeMargin([1, MIN_MARGIN + 0.5, MIN_MARGIN + 0.25])).equals(
      MIN_MARGIN + 0.5
    )
    // A stack slower than four times the estimate is planned at four.
    expect(encodeMargin([9])).equals(MAX_MARGIN)
    expect(MAX_MARGIN).equals(4)
    expect(encodeMargin([NaN, MIN_MARGIN + 0.5])).equals(MIN_MARGIN + 0.5)
    // Only the latest few count: a slow encode long ago is forgotten.
    expect(
      encodeMargin([
        MIN_MARGIN + 1,
        ...Array.from({ length: MARGIN_WINDOW }, () => 1)
      ])
    ).equals(MIN_MARGIN)
    expect(
      encodeMargin([
        MIN_MARGIN + 1,
        ...Array.from({ length: MARGIN_WINDOW - 1 }, () => 1)
      ])
    ).equals(MIN_MARGIN + 1)
  })

  it('plans an encode as its estimate times the margin, on a whole second', function () {
    expect(plannedEncodeMs(60, 8, 1.5)).equals(
      Math.ceil(encodeSeconds(60, 8) * 1.5) * 1000
    )
    expect(plannedEncodeMs(60, 8, 3)).equals(encodeSeconds(60, 8) * 3000)
  })

  it('works a slot’s end out again from what is still planned on it', function () {
    const now = 100_000
    expect(slotFreeAt(now, [])).equals(now)
    // One encoding 4 s into 10, one queued for 3: free in 6 + 3 s.
    expect(
      slotFreeAt(now, [
        { startedAt: now - 4000, lengthMs: 10_000 },
        { lengthMs: 3000 }
      ])
    ).equals(now + 9000)
    // One running past its plan has nothing left of it.
    expect(
      slotFreeAt(now, [{ startedAt: now - 20_000, lengthMs: 10_000 }])
    ).equals(now)
  })

  it('gives a group planned after a slow encode a T0 its queued members are encoded by', function () {
    const now = 1_000_000
    const estimate = encodeSeconds(300, 8) * 1000
    const members = Array.from({ length: 4 }, () => ({
      duration: 300,
      askedLead: 0
    }))
    // Encodes here take a whole estimate more than the floor's margin: C and D start once A and
    // B really end, and are encoded that many estimates after.
    const slow = MIN_MARGIN + 1
    const encodedBy = (plan: ReturnType<typeof planGroup>): number[] => {
      const ends = plan.members
        .slice(0, 2)
        .map(one => one.start + slow * estimate)
      return plan.members
        .slice(2)
        .map((one, i) => Math.max(one.start, ends[i]) + slow * estimate)
    }
    const before = planGroup([0, 0], now, members, 8, encodeMargin([]))
    for (const end of encodedBy(before)) expect(end).greaterThan(before.t0)
    const after = planGroup([0, 0], now, members, 8, encodeMargin([slow]))
    expect(after.t0).greaterThan(before.t0)
    for (const end of encodedBy(after)) expect(end).most(after.t0)
    expect(after.members.map(one => one.slot)).deep.equals([0, 1, 0, 1])
  })

  it('names the group, its T0, the start and the margin for a member too late for T0', function () {
    const t0 = Date.UTC(2026, 10, 26, 12, 0, 0)
    const plan = { slot: 1, start: t0 - 60_000, encoded: t0 - 1000 }
    const base = {
      id: 'bc3',
      group: { ids: ['bc1', 'bc2', 'bc3'], t0 },
      plan,
      margin: 1.5,
      estimateMs: 39_000
    }
    expect(lateMemberMessage({ ...base, at: t0 + 5000 })).equals(
      'broadcast group bc1, bc2, bc3 (T0 2026-11-26T12:00:00.000Z): member bc3 ' +
        'could not be encoded by T0: its slot freed at 2026-11-26T12:00:05.000Z, ' +
        '5 s after T0, so it was not started; it was planned to start at ' +
        '2026-11-26T11:59:00.000Z and encode in 39 s × margin 1.5 by ' +
        '2026-11-26T11:59:59.000Z'
    )
    expect(
      lateMemberMessage({ ...base, startedAt: t0 - 20_000, at: t0 + 1000 })
    ).contains(
      'it started encoding at 2026-11-26T11:59:40.000Z, 20 s before T0, and had not finished by T0'
    )
    expect(
      lateMemberMessage({
        ...base,
        startedAt: t0 - 20_000,
        encodedAt: t0 + 3000,
        at: t0 + 3000
      })
    ).contains('and finished 3 s after T0')
  })
})

describe('the slack before T0', function () {
  it('is at least its floor, and grows with the encoding planned on the slot', function () {
    const now = 1_000_000
    expect(SLACK_MIN_MS).equals(20_000)
    expect(SLACK_SHARE).equals(0.15)
    // One short encode on an idle slot: the floor.
    expect(slackMs(now, now + 60_000)).equals(SLACK_MIN_MS)
    expect(slackMs(now, now)).equals(SLACK_MIN_MS)
    // A long chain: its share.
    expect(slackMs(now, now + 316_000)).equals(47_400)
    // A broadcast with one encode queued ahead of it on its slot gets more.
    const slots = [0]
    const first = planBroadcast(slots, now, 300, 0, 8, MIN_MARGIN)
    const second = planBroadcast(slots, now, 300, 0, 8, MIN_MARGIN)
    expect(second.t0 - second.encoded).greaterThan(first.t0 - first.encoded)
    expect(first.t0 - first.encoded).least(SLACK_MIN_MS)
  })

  it('gives lane C’s four 90 s angles on two slots a T0 their late starts are encoded by', function () {
    // Lane C's counted pass: planned with the floor's margin at 12:19:17.081,
    // so its queued members' planned ends were 12:24:33.081 and, with no
    // slack, its T0 12:24:34.
    const day = '2026-11-26T'
    const now = Date.parse(`${day}12:19:17.081Z`)
    const fit = encodeSeconds(90, 8) * 1000
    expect(fit).equals(79_000)
    const members = Array.from({ length: 4 }, () => ({
      duration: 90,
      askedLead: 0
    }))
    const plan = planGroup([0, 0], now, members, 8, MIN_MARGIN)
    const [, , c, d] = plan.members
    expect(c.start).equals(Date.parse(`${day}12:21:55.081Z`))
    expect(c.encoded).equals(Date.parse(`${day}12:24:33.081Z`))
    const unslacked = Math.ceil(c.encoded / 1000) * 1000
    expect(unslacked).equals(Date.parse(`${day}12:24:34.000Z`))
    // C (gsqau) really started at 12:22:12.450 and D (a3pnk8) 27.3 s late,
    // when A and B really ended; every encode ran at 1.9 times the fit.
    const ratio = 1.9
    const starts = [now, now, c.start + 17_369, d.start + 27_300]
    const ends = starts.map(start => start + ratio * fit)
    // A and B ended when C and D started.
    expect(Math.max(ends[0], ends[1])).most(starts[3])
    // Without the slack, C and D finished after T0, as lane C saw.
    expect(ends[2]).greaterThan(unslacked)
    expect(ends[3]).greaterThan(unslacked)
    // With it, T0 moves 47 s on, and all four are encoded by it.
    expect(plan.t0).equals(Date.parse(`${day}12:25:21.000Z`))
    expect(plan.lead).equals(363.919)
    for (const end of [...starts.slice(2), ...ends]) {
      expect(end).lessThan(plan.t0)
    }
    expect((plan.t0 - Math.max(...ends)) / 1000).greaterThan(28)
  })
})

describe('the encode queue’s margin', function () {
  const flag = (args: string[], name: string): string =>
    args[args.indexOf(name) + 1]

  it('plans after a slow encode with its slowness, capped, and after fast ones from the floor', async function () {
    const f = fake()
    let clock = 1_000_000
    f.deps.now = () => clock
    const actions = broadcastActions(f.deps)
    const estimate = encodeSeconds(60, 8) * 1000
    const first = actions.broadcast({ url: URL, duration: 60, lead: 0 })
    await takenIn()
    f.children[0].print({ event: 'planned', t0: 1 })
    expect(((await first) as any).margin).equals(MIN_MARGIN)
    // It took a whole estimate more than the floor allows to encode.
    const slow = MIN_MARGIN + 1
    clock += slow * estimate
    f.children[0].print({ event: 'encoded' })
    await takenIn()
    // The fault log says how slow it was, and the margin it leaves.
    expect(f.logged).includes(
      `broadcast bc1: encoded in ${(slow * estimate) / 1000} s, ` +
        `${slow.toFixed(2)}× the ${estimate / 1000} s fit; margin now ${slow.toFixed(2)}`
    )
    const second = actions.broadcast({ url: URL, duration: 60, lead: 0 })
    await takenIn()
    f.children[1].print({ event: 'planned', t0: 1 })
    const answer = (await second) as any
    expect(answer.margin).equals(slow)
    expect(flag(f.spawned[1][1], '--t0')).equals(
      String(t0At(clock, clock + plannedEncodeMs(60, 8, slow)))
    )
    // Ten times: planned at four, no more.
    clock += 10 * estimate
    f.children[1].print({ event: 'encoded' })
    await takenIn()
    const third = actions.broadcast({ url: URL, duration: 60, lead: 0 })
    await takenIn()
    f.children[2].print({ event: 'planned', t0: 1 })
    expect(((await third) as any).margin).equals(MAX_MARGIN)
    // Once the slow ones are out of the window, fast encodes bring it
    // back to the floor and no lower.
    for (let i = 0; i < MARGIN_WINDOW; i++) {
      clock += estimate / 4
      f.children[f.children.length - 1].print({ event: 'encoded' })
      await takenIn()
      const made = actions.broadcast({ url: URL, duration: 60, lead: 0 })
      await takenIn()
      f.children[f.children.length - 1].print({ event: 'planned', t0: 1 })
      await made
    }
    const last = actions.broadcast({ url: URL, duration: 60, lead: 0 })
    await takenIn()
    f.children[f.children.length - 1].print({ event: 'planned', t0: 1 })
    expect(((await last) as any).margin).equals(MIN_MARGIN)
  })

  it('moves a slot’s plan on to when its encode really ended', async function () {
    const f = fake()
    let clock = 1_000_000
    f.deps.now = () => clock
    f.deps.vcpus = () => 4
    const actions = broadcastActions(f.deps)
    const length = plannedEncodeMs(60, 4, MIN_MARGIN)
    const first = actions.broadcast({ url: URL, duration: 60, lead: 0 })
    await takenIn()
    f.children[0].print({ event: 'planned', t0: 1 })
    await first
    const queued = (await actions.broadcast({
      url: URL,
      duration: 60,
      lead: 0
    })) as any
    expect(queued.t0).equals(t0At(clock, clock + 2 * length))
    // The first ends its encode a whole planned length late.
    clock += 2 * length
    f.children[0].print({ event: 'encoded' })
    await takenIn()
    expect(f.children).has.length(2)
    f.children[1].print({ event: 'planned', t0: 1 })
    // The next is planned after the queued one as it really started, with
    // the margin the slow encode taught.
    const ratio = (2 * length) / (encodeSeconds(60, 4) * 1000)
    const after = (await actions.broadcast({
      url: URL,
      duration: 60,
      lead: 0
    })) as any
    expect(after.margin).equals(Math.min(MAX_MARGIN, ratio))
    expect(after.t0).equals(
      t0At(clock, clock + length + plannedEncodeMs(60, 4, after.margin))
    )
    // Taken off the queue, it gives its time back.
    await actions['broadcast-stop']({ id: after.id })
    const again = (await actions.broadcast({
      url: URL,
      duration: 60,
      lead: 0
    })) as any
    expect(again.t0).equals(after.t0)
  })

  it('plans a group after a slow encode so its queued members start before T0', async function () {
    const f = fake()
    let clock = 1_000_000
    f.deps.now = () => clock
    const actions = broadcastActions(f.deps)
    const warm = actions.broadcast({ url: URL, duration: 300, lead: 0 })
    await takenIn()
    f.children[0].print({ event: 'planned', t0: 1 })
    await warm
    const estimate = encodeSeconds(300, 8) * 1000
    const slow = MIN_MARGIN + 0.5
    clock += slow * estimate
    f.children[0].print({ event: 'encoded' })
    f.children[0].end(0)
    await takenIn()
    const made = actions['broadcast-group']({
      broadcasts: [1, 2, 3, 4].map(() => ({ url: URL, duration: 300 }))
    })
    await takenIn()
    for (const child of f.children.slice(1))
      child.print({ event: 'planned', t0: 1 })
    const group = (await made) as any
    expect(group.margin).equals(slow)
    expect(group.t0).equals(
      t0At(clock, clock + 2 * plannedEncodeMs(300, 8, slow))
    )
    // A and B are as slow again: C and D start in time, the group's T0 theirs.
    clock += slow * estimate
    f.children[1].print({ event: 'encoded' })
    f.children[2].print({ event: 'encoded' })
    await takenIn()
    expect(f.children).has.length(5)
    expect(clock + slow * estimate).most(group.t0)
    for (const one of f.spawned.slice(1)) {
      expect(flag(one[1], '--t0')).equals(String(group.t0))
    }
  })

  it('fails a member whose slot frees after the group’s T0, naming the group', async function () {
    const f = fake()
    let clock = 1_000_000
    f.deps.now = () => clock
    f.deps.vcpus = () => 4
    const actions = broadcastActions(f.deps)
    const made = actions['broadcast-group']({
      broadcasts: [1, 2].map(() => ({ url: URL, duration: 60 }))
    })
    await takenIn()
    f.children[0].print({ event: 'planned', t0: 1 })
    const group = (await made) as any
    // The first's encode runs past T0: its broadcaster fails, the second
    // is never started.
    clock = group.t0 + 1000
    f.children[0].print({ event: 'encoded' })
    await takenIn()
    f.children[0].stderr.write('Error: the encode ran past T0\n')
    await takenIn()
    f.children[0].emit('exit', 1)
    await takenIn()
    expect(f.children).has.length(1)
    const second = (await actions['broadcast-status']({ id: 'bc2' })) as any
    expect(second).include({ exit: 1, queued: false })
    expect(second.stderr[0])
      .contains('broadcast group bc1, bc2')
      .and.contains(`T0 ${new Date(group.t0).toISOString()}`)
      .and.contains('member bc2')
      .and.contains('1 s after T0, so it was not started')
      .and.contains(`× margin ${MIN_MARGIN}`)
    const first = (await actions['broadcast-status']({ id: 'bc1' })) as any
    expect(first.stderr[0])
      .contains('member bc1')
      .and.contains('finished 1 s after T0')
    expect(first.stderr[1]).equals('Error: the encode ran past T0')
    expect(
      f.logged.some(line => line.startsWith('broadcast bc2: broadcast group'))
    ).equals(true)
  })

  it('says nothing of the group for a member stopped, or failing before T0', async function () {
    const f = fake()
    const actions = broadcastActions(f.deps)
    const made = actions['broadcast-group']({
      broadcasts: [1, 2].map(() => ({ url: URL, duration: 60 }))
    })
    await takenIn()
    for (const child of f.children) child.print({ event: 'planned', t0: 1 })
    await made
    await actions['broadcast-stop']({ id: 'bc1' })
    f.children[1].stderr.write('publish failed\n')
    await takenIn()
    f.children[1].emit('exit', 1)
    await takenIn()
    for (const id of ['bc1', 'bc2']) {
      const status = (await actions['broadcast-status']({ id })) as any
      expect(status.stderr.join('\n')).does.not.contain('broadcast group')
    }
  })
})

describe('the broadcast actions', function () {
  it('answers once planned, keeps every event, and its exit', async function () {
    const f = fake()
    const actions = broadcastActions(f.deps)
    const started = actions.broadcast({ url: URL, duration: 30 })
    await new Promise(resolve => setImmediate(resolve))
    const child = f.children[0]
    child.print({ event: 'planned', t0: 5000 })
    child.stdout.write('not json\n')
    const made = (await started) as Record<string, any>
    expect(made.id).equals('bc1')
    expect(made.t0).equals(5000)
    expect(made.exit).equals(null)
    expect(f.spawned[0][0]).equals(process.execPath)
    expect(f.spawned[0][1][0]).equals(BROADCASTERS.scoreboard)
    expect(f.spawned[0][1]).includes('/opt/ffmpeg/bin/ffmpeg')
    expect(f.spawned[0][2]).deep.equals({ cwd: '/srv/e2e/app' })

    child.print({ event: 'publish', fromSec: 0 })
    child.print({ event: 'done', failed: false })
    child.end(0)
    await takenIn()
    const status = (await actions['broadcast-status']({ id: 'bc1' })) as any
    expect(status.exit).equals(0)
    expect(status.events.map((one: any) => one.event)).deep.equals([
      'planned',
      'output',
      'publish',
      'done'
    ])
    expect(status.events[1].line).equals('not json')
    child.stderr.write('a warning\n')
    await new Promise(resolve => setImmediate(resolve))
    expect(
      ((await actions['broadcast-status']({ id: 'bc1' })) as any).stderr
    ).deep.equals(['a warning'])
    expect(f.logged).deep.equals(['broadcast bc1: a warning'])
    // A stop after the end changes nothing.
    expect(
      ((await actions['broadcast-stop']({ id: 'bc1' })) as any).exit
    ).equals(0)
    expect(child.killed).deep.equals([])
  })

  it('stops a broadcast that is still publishing', async function () {
    const f = fake()
    const actions = broadcastActions(f.deps)
    const started = actions.broadcast({ url: URL, duration: 30 })
    await new Promise(resolve => setImmediate(resolve))
    f.children[0].print({ event: 'planned', t0: 1 })
    await started
    const stopped = (await actions['broadcast-stop']({ id: 'bc1' })) as any
    expect(f.children[0].killed).deep.equals(['SIGTERM'])
    expect(stopped.exit).equals(143)
  })

  it('names a broadcaster that ends or plans nothing', async function () {
    const f = fake()
    const actions = broadcastActions(f.deps)
    const ended = actions.broadcast({ url: URL, duration: 30 })
    await new Promise(resolve => setImmediate(resolve))
    f.children[0].stderr.write('no ffmpeg\n')
    await new Promise(resolve => setImmediate(resolve))
    f.children[0].emit('exit', null)
    const why = await refused(ended)
    expect(why.status).equals(502)
    expect(why.message).contains('exited 1').and.contains('no ffmpeg')
    expect(
      (await refused(actions['broadcast-status']({ id: 'bc1' }))).status
    ).equals(404)

    // Only this one is given a short time to plan: any other would lose to it
    // on a machine that stalls.
    f.deps.plannedMs = 200
    const silent = actions.broadcast({ url: URL, duration: 30 })
    const late = await refused(silent)
    expect(late.message).contains('planned nothing in time')
    expect(f.children[1].killed).deep.equals(['SIGTERM'])
  })

  it('refuses an unknown id, and a stack with no live port', async function () {
    const actions = broadcastActions(fake().deps)
    expect((await refused(actions['broadcast-status']({}))).status).equals(400)
    expect(
      (await refused(actions['broadcast-stop']({ id: 'nope' }))).status
    ).equals(404)
    const none = broadcastActions(fake({ live: { enabled: true } }).deps)
    expect(
      (await refused(none.broadcast({ url: URL, duration: 9 }))).status
    ).equals(501)
  })

  it('lists the ingestâs own live directory, dotfiles included', async function () {
    const actions = broadcastActions(
      fake({ live: { port: 1936, localTailSec: 60 } }).deps
    )
    const files = (await actions['ingest-files']({ videoId: 'vid_1' })) as any
    expect(files.names).deep.equals([
      '.writer-init.mp4',
      'master.m3u8',
      'seg-1.m4s',
      'seg-2.m4s'
    ])
    // A piece gone since the listing has no size.
    expect(files.sizes).deep.equals({
      '.writer-init.mp4': 16,
      'master.m3u8': 11,
      'seg-1.m4s': 9
    })
    expect(files.master).contains(
      join(liveVideoDir('/srv/e2e/media', 'vid_1'), 'master.m3u8')
    )
    expect(files.live).deep.equals({ port: 1936, localTailSec: 60 })
    const empty = (await actions['ingest-files']({
      videoId: 'vid_empty'
    })) as any
    expect(empty.names).deep.equals([])
    const nomaster = (await actions['ingest-files']({
      videoId: 'vid_nomaster'
    })) as any
    expect(nomaster.master).equals('')
    expect(
      (await refused(actions['ingest-files']({ videoId: '../x' }))).status
    ).equals(400)
    const unset = broadcastActions(fake({ mediaDir: '' }).deps)
    expect(
      (await refused(unset['ingest-files']({ videoId: 'vid_1' }))).status
    ).equals(501)
  })
})
