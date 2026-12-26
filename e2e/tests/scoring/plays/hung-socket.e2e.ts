import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { FixtureAccount } from '../../../core/fixtures'
import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type StackControl,
  type WebSession
} from '../../../core/spec'
import { clearSignInLimits } from '../../../rigs/coach/coachApp'
import { api, tokenOf } from '../../../rigs/eventWeb'
import { gamesOf, PHONE } from '../../../rigs/plays/playsApp'

/**
 * A member loads a game in progress and the page's connection attempt gets no
 * answer: the fault server holds the socket's upgrade, as a network that lost
 * its replies would. The scorer pitches while the page is stuck on that first
 * attempt, after its only read of the plays. The page gives the attempt up,
 * connects again and catches up, so the pitch is drawn while the hold still
 * has time to run.
 *
 * The load is a reload of the open game: `openLink` answers only seconds after
 * its page is drawn, and holds up every read of the page until then, which
 * uses up the first attempt's time.
 *
 * What is checked is that order, never a time. A pitch stored too late, once
 * the page had left the attempt, would come over the new connection and prove
 * nothing, so the run fails and says so. The log's times are measurements
 * only, on the stack's clock, which stamps the fault server's recording.
 */

/**
 * Longer than the app waits for its first attempt, and shorter than the 30 s
 * after which Chrome gives one up by itself, so the browser's own limit never
 * passes for the app's.
 */
const HOLD_MS = 25000

/** What the spec reads of the fault server's recording. */
interface RuleEvent {
  event: number
  at: number
  ruleId: string
  by?: string
}

interface OpenSocket {
  connectionId: string
  status: number
  openedAt: number
}

/** The last at-bat line: its index in the game and the pitches it shows. */
interface LastLine {
  index: number
  pitches: number
}

/** The stream's last line, or null while none is drawn. A page function, so plain ES only. */
async function lastLine(web: WebSession): Promise<LastLine | null> {
  return await web.web.evaluate(() => {
    const lines = document.querySelectorAll('[data-testid^="plays-line-"]')
    if (lines.length === 0) return null
    const line = lines[lines.length - 1]
    return {
      index: Number(String(line.getAttribute('data-testid')).slice(11)),
      pitches: line.querySelectorAll('[data-testid="plays-pitch"]').length
    }
  })
}

/**
 * The stack's clock, as it reads here: its offset from the reply with the
 * shortest round trip of a few.
 */
async function stackClock(control: StackControl): Promise<() => number> {
  let best = { trip: Infinity, offset: 0 }
  for (let i = 0; i < 5; i++) {
    const sent = Date.now()
    const { rows } = await control.sql(
      'select extract(epoch from clock_timestamp()) * 1000 as ms'
    )
    const trip = Date.now() - sent
    if (trip < best.trip)
      best = { trip, offset: Number(rows[0].ms) - (sent + trip / 2) }
  }
  return () => Date.now() + best.offset
}

/** The at-bat in progress once it is drawn, with the one pitch the world has. */
async function eventuallyDrawn(web: WebSession): Promise<LastLine> {
  let line: LastLine | null = null
  await eventually(
    async () => {
      line = await lastLine(web)
      expect(line?.pitches, 'the pitches of the at-bat').equals(1)
    },
    30000,
    100
  )
  return line!
}

/** The run's log, in the order things happened, by the stack's clock. */
function runLog(
  path: string,
  now: () => number
): (line: string, at?: number) => void {
  const started = now()
  const notes: Array<{ at: number; line: string }> = []
  return (line, at = now()) => {
    notes.push({ at, line })
    notes.sort((a, b) => a.at - b.at)
    writeFileSync(
      path,
      [
        '$ npm run e2e -- run e2e/tests/scoring/plays/hung-socket.e2e.ts --scenario pitch-arrives --surface web-chromium',
        ...notes.map(
          one =>
            `${((one.at - started) / 1000).toFixed(1).padStart(6)}s  ${one.line}`
        ),
        ''
      ].join('\n')
    )
  }
}

/** The person's sockets open through the fault server now. */
async function openSockets(
  control: StackControl,
  person: string
): Promise<OpenSocket[]> {
  const { sockets } = (await control.call(
    'GET',
    `recording/sockets?person=${person}`
  )) as { sockets: OpenSocket[] }
  return sockets
}

/** How many pitches the API has stored for the at-bat in progress. */
async function storedPitches(
  ctx: HarnessContext,
  account: FixtureAccount,
  gameId: string
): Promise<number> {
  const { status, body } = await api(
    ctx,
    account,
    'GET',
    `/games/${gameId}/events`
  )
  expect(status, 'the scorer reads the plays').equals(200)
  const { currentPlay } = body as {
    currentPlay: { playEvents: Array<{ isPitch?: boolean }> } | null
  }
  if (currentPlay == null) throw new Error('no at-bat is in progress')
  return currentPlay.playEvents.filter(event => event.isPitch === true).length
}

/** Opens the game with its socket held, pitches, and reads which came first. */
async function pitchArrives(ctx: HarnessContext): Promise<void> {
  const control = ctx.stack.control
  if (control == null) throw new Error('this stack has no control routes')
  const { livePitch } = await import('../../../../src/server/dev/livePitch')
  const world = await ctx.fixture('plays-game')
  const gameId = gamesOf(world).inProgress
  const now = await stackClock(control)
  const note = runLog(ctx.artifact('hung-socket.log'), now)
  await clearSignInLimits(ctx)
  // Signed in before the hold starts, so the hold is spent on the pitch.
  const token = await tokenOf(ctx, world.accounts.scorer)

  const web = await ctx.browser(PHONE)
  await web.m.openLink({ link: `${ctx.stack.origin}/` })
  const { userId } = await ctx.signIn('member', web.m)
  const linkedAt = now()
  await web.m.openLink({
    link: `${ctx.stack.origin}/games/${gameId}?tab=plays`
  })
  await eventually(async () => {
    expect(
      (await openSockets(control, userId)).filter(
        socket => socket.openedAt > linkedAt
      ),
      "the game page's socket through the fault server"
    ).not.to.deep.equal([])
  }, 60000)
  const before = (await openSockets(control, userId)).map(
    socket => socket.connectionId
  )
  const newerSockets = async (): Promise<OpenSocket[]> =>
    (await openSockets(control, userId)).filter(
      socket => !before.includes(socket.connectionId)
    )
  note('member: signed in, the game open and its socket connected')

  const { rule } = (await control.call('PUT', 'rules', {
    class: 'socket',
    action: 'hold-then-release',
    person: userId,
    times: 1,
    holdMs: HOLD_MS
  })) as { rule: { id: string } }
  try {
    const { lastEvent } = (await control.call('GET', 'recording')) as {
      lastEvent: number
    }
    /** What the rule has done since the game was loaded again. */
    const ruleEvents = async (type: string): Promise<RuleEvent[]> => {
      const { events } = (await control.call(
        'GET',
        `recording?after=${lastEvent}&person=${userId}&type=${type}`
      )) as { events: RuleEvent[] }
      return events.filter(event => event.ruleId === rule.id)
    }
    await web.web.reload()
    // The page's one read of the plays has landed: the pitch is not in it.
    const { index, pitches } = await eventuallyDrawn(web)
    const drawnAt = now()
    // Throws unless the API took it.
    await livePitch({
      api: `${ctx.stack.origin}/api/v1`,
      gameId,
      token,
      print: () => undefined
    })
    const storedAt = now()
    const [matched, early, newer] = await Promise.all([
      ruleEvents('rule-matched'),
      ruleEvents('rule-settled'),
      newerSockets()
    ])
    for (const event of matched)
      note("member: the reloaded page's upgrade held", event.at)
    note(
      `member: Plays drawn, line ${index} in progress with ${pitches} pitch`,
      drawnAt
    )
    note('scorer: a pitch thrown and saved', storedAt)
    if (matched.length !== 1 || early.length > 0 || newer.length > 0)
      throw new Error(
        'this run proved nothing: once the pitch was saved, the page was not ' +
          `still stuck on its first connection attempt (${matched.length} upgrades held, ` +
          `${early.length} of them settled, ${newer.length} newer sockets open)`
      )
    note('the upgrade is still held, and the page has no newer socket')
    expect(
      await storedPitches(ctx, world.accounts.scorer, gameId),
      'the pitches stored for the at-bat'
    ).equals(pitches + 1)

    // The page is read before the recording, so a pitch counts as first only
    // when the hold had still not run out after it was seen.
    let first: 'pitch' | 'hold' | undefined
    await eventually(
      async () => {
        const line = await lastLine(web)
        const drawn = line?.index === index && line.pitches > pitches
        const settled = await ruleEvents('rule-settled')
        if (settled.some(event => event.by === 'hold')) first = 'hold'
        else if (drawn) first = 'pitch'
        if (first == null) throw new Error('neither the pitch nor the hold yet')
      },
      HOLD_MS * 2,
      250
    )
    note(
      first === 'pitch'
        ? 'member: the pitch is drawn, and the hold has not run out'
        : 'member: the saved pitch was still not drawn once the hold ran out'
    )
    const settled = await ruleEvents('rule-settled')
    for (const event of settled)
      note(`the held upgrade settled: ${String(event.by)}`, event.at)
    await web.m.takeScreenshot({ path: ctx.artifact('hung-socket.png') })
    expect(first, 'which came first, the pitch on the page or the hold').equals(
      'pitch'
    )

    // The page left the held attempt by itself and is on a newer connection.
    expect(settled.map(event => event.by)).to.deep.equal(['closed'])
    await eventually(async () => {
      const newer = await newerSockets()
      expect(
        newer.map(socket => socket.status),
        "the page's newer socket"
      ).to.deep.equal([101])
      note("member: the page's newer socket opened", newer[0].openedAt)
    })
  } finally {
    await control.call('DELETE', `rules/${rule.id}`)
  }
}

export default defineHarness({
  id: 'scoring/plays/hung-socket',
  title:
    "A pitch reaches a member's open game page whose first connection attempt gets no answer",
  kind: 'e2e',
  covers: ['src/common/gameSocket.ts', 'src/app/plays/usePlays.ts'],
  stack: 'isolated',
  fixtures: ['plays-game'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: ['socket-drop'],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'pitch-arrives': pitchArrives }
})
