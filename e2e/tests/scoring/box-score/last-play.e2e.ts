// The functions the page runs are transpiled by sucrase, which turns ?. and
// ?? into helpers the page does not have: they use neither.
/* eslint-disable @typescript-eslint/prefer-optional-chain */
import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type {
  BattingRow,
  BoxScore,
  GameDetail,
  PitchingRow
} from '../../../../src/common/api'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { watch, type Watched } from '../../../rigs/app-shell/pageWatch'
import { type EventWeb, openEventWeb, sql } from '../../../rigs/eventWeb'
import { unaskedReads } from '../../../rigs/scoring/boxReadsLogic'
import {
  clientAs,
  type Lineup,
  lineupWorld,
  type Person,
  scorerOf
} from '../../../rigs/scoring/coachPlanWorld'

/**
 * A live game's box score shows the last of a quick run of plays with
 * nothing after it, on the game's page (`game-page`) and on Coach Game
 * (`coach-page`). Strikeouts are posted through the API, as the
 * scorekeeper's session does, closer together than the stats builder builds
 * a live game (`BUILD_GAP_MS`, 3 s), so the last is built by the builder's
 * own timer. The page is then compared with the box the server answers the
 * same person, and its box reads with the builds it was told of.
 */

const PHONE = { width: 402, height: 874 }
/** A phone's width, and every table of the coach's box on the recording. */
const TALL = { width: 402, height: 1500 }

/** One batter struck out looking, and his at-bat closed. */
const STRIKEOUT = [
  ...Array.from({ length: 3 }, () => ({ type: 'pitch', call: 'C' })),
  { type: 'gameFlow', kind: 'closePlay' }
]

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

const until = async (at: number): Promise<void> => {
  await sleep(Math.max(0, at - Date.now()))
}

const battingFigures: Record<string, (row: BattingRow) => unknown> = {
  AB: row => row.ab,
  H: row => row.h,
  R: row => row.r,
  RBI: row => row.rbi,
  BB: row => row.bb,
  SO: row => row.k,
  HR: row => row.hr
}
const pitchingFigures: Record<string, (row: PitchingRow) => unknown> = {
  IP: row => row.ip,
  BF: row => row.bf,
  H: row => row.h,
  R: row => row.r,
  ER: row => row.er,
  BB: row => row.bb,
  SO: row => row.k,
  HR: row => row.hr
}

/** A box's figures, each under its table, its player and its column. */
function figuresOf(box: BoxScore, fixture: Lineup): Record<string, string> {
  const figures: Record<string, string> = {}
  const take = <T extends BattingRow | PitchingRow>(
    table: string,
    rows: readonly T[],
    columns: Record<string, (row: T) => unknown>
  ): void => {
    for (const row of rows) {
      const side = row.teamId === fixture.teams.home ? 'home' : 'away'
      for (const [label, value] of Object.entries(columns))
        figures[`${table}-${side} ${row.shortName}, ${label}`] = String(
          value(row)
        )
    }
  }
  take('box-batting', box.batting, battingFigures)
  take('box-pitching', box.pitching, pitchingFigures)
  return figures
}

/** The figures the page's tables show, keyed as `figuresOf` keys them. */
async function shownFigures(web: EventWeb): Promise<Record<string, string>> {
  return await web.page.evaluate(() => {
    const shown: Record<string, string> = {}
    for (const table of document.querySelectorAll(
      '[data-testid^="box-batting-"], [data-testid^="box-pitching-"], [data-testid="box-line-score"]'
    ))
      for (const figure of table.querySelectorAll('[aria-label]')) {
        const label = String(figure.getAttribute('aria-label'))
        const cut = label.lastIndexOf(', ')
        if (cut > 0)
          shown[
            `${String(table.getAttribute('data-testid'))} ${label.slice(0, cut)}`
          ] = label.slice(cut + 2)
      }
    return shown
  })
}

/** What the server has that the page does not show, as `key: shown/server`. */
function behind(
  server: Record<string, string>,
  shown: Record<string, string>
): string[] {
  return Object.entries(server)
    .filter(([key, value]) => shown[key] !== value)
    .map(([key, value]) => `${key}: ${shown[key] ?? 'none'}/${value}`)
}

/** One page followed through a run of plays, everything on this clock. */
interface Followed {
  web: EventWeb
  seen: Watched
  /** The page's reads of this game's box, on the browser's clock in s. */
  boxReads: (from: number) => number[]
  /** The builds this page was told of. */
  told: (from: number) => number
  /** Those of `boxReads` that the page had no reason for (`unaskedReads`). */
  unasked: (from: number) => number[]
  /** How many builds of the game have been seen, and when the last began. */
  builds: () => { count: number; lastAt: number }
  /** When the page last read its box, on this clock. */
  lastReadAt: () => number
  say: (line: string) => void
  stop: () => Promise<void>
}

/** Opens `path` as `who`, watching its reads, its frames and the builds. */
async function follow(
  ctx: HarnessContext,
  fixture: Lineup,
  who: Person,
  path: string,
  log: string,
  size = PHONE
): Promise<Followed> {
  const lines: string[] = []
  const began = Date.now()
  const say = (line: string): void => {
    const text = `${String(Date.now() - began).padStart(6)} ms ${line}`
    lines.push(text)
    console.log(text)
  }
  const web = await openEventWeb(ctx, fixture.accounts[who], size)
  web.page.setDefaultTimeout(30000)
  const boxPath = `/games/${fixture.gameId}/box-score`
  let lastReadAt = 0
  const isBox = (path: string): boolean => path.split('?')[0] === boxPath
  const seen = await watch(
    web.session,
    ctx.stack.origin,
    'page',
    line => {
      if (line.includes(` read ${boxPath}`)) lastReadAt = Date.now()
      if (
        line.includes(` read /games/${fixture.gameId}`) ||
        line.includes(' lost the answer ') ||
        line.includes(' heard change ')
      )
        say(line.trim())
    },
    isBox
  )
  const poll = { on: true }
  const builds = { count: 0, lastAt: 0 }
  let last = 0
  const polling = (async () => {
    while (poll.on) {
      const [row] = await sql(
        ctx,
        'select built_generation, requested_generation, status, extract(epoch from clock_timestamp() - built_at) * 1000 as age from game_stats_state where game_id = $1',
        [fixture.gameId]
      )
      const built = Number(row == null ? 0 : row.built_generation)
      if (built > last) {
        last = built
        builds.count++
        builds.lastAt = Date.now() - Number(row.age)
        say(
          `builder built generation ${built} of ${String(row.requested_generation)}, ${String(row.status)}, begun ${Math.round(Number(row.age))} ms before`
        )
      }
      await sleep(200)
    }
  })()
  const boxReads = (from: number): number[] =>
    seen.reads
      .slice(from)
      .filter(read => isBox(read.path))
      .map(({ at }) => at)
  const heard = (kind: string, from: number): number[] =>
    seen.frames
      .slice(from)
      .filter(
        ({ frame }) =>
          frame.type === 'change' &&
          frame.gameId === fixture.gameId &&
          frame.kind === kind
      )
      .map(({ at }) => at)
  await web.go(path)
  return {
    web,
    seen,
    boxReads,
    told: from => heard('boxScore', from).length,
    unasked: from => {
      const reads = seen.reads
        .filter(read => isBox(read.path))
        .map(read => {
          const end = seen.ends.get(read)
          if (end == null) return { at: read.at }
          const box: BoxScore | undefined =
            end.text == null ? undefined : JSON.parse(end.text)
          return { at: read.at, end: { at: end.at, box } }
        })
      const judged = boxReads(from)
      return unaskedReads(
        reads,
        heard('boxScore', 0),
        heard('playEdits', 0)
      ).filter(at => judged.includes(at))
    },
    builds: () => ({ ...builds }),
    lastReadAt: () => lastReadAt,
    say,
    stop: async () => {
      poll.on = false
      await polling
      writeFileSync(ctx.artifact(log), `${lines.join('\n')}\n`)
    }
  }
}

/** Waits until the page has read its box, then `ms` more with no post. */
async function opened(page: Followed, ms: number): Promise<void> {
  const deadline = Date.now() + 30000
  while (page.boxReads(0).length === 0) {
    if (Date.now() > deadline) throw new Error('the page never read its box')
    await sleep(100)
  }
  await sleep(ms)
}

/**
 * Posts `count` strikeouts `apartMs` from start to start, then nothing, and
 * waits up to `withinMs` for the page to show the box the server answers
 * `who` once its last post is built. Answers what it still lacks: nothing,
 * when it has caught up.
 */
async function quickRun(
  ctx: HarnessContext,
  fixture: Lineup,
  who: Person,
  page: Followed,
  run: {
    count: number
    apartMs: number
    withinMs: number
    /** The recording's name, `<name>.mp4` in the run directory. */
    video: string
    /** The page's picture `withinMs` after the last play. */
    shot: string
    score: (actions: unknown[]) => Promise<void>
    afterPlay?: (play: number) => Promise<void>
    /** Whether the page's line score is compared with the game's too. */
    lineScore?: boolean
  }
): Promise<string[]> {
  const client = await clientAs(ctx, fixture, who)
  let missing: string[] = ['the server had not built the last play']
  await recordScreen(page.web.m, ctx.runDir, run.video, async () => {
    const first = Date.now()
    for (let play = 0; play < run.count; play++) {
      await until(first + play * run.apartMs)
      await run.score(STRIKEOUT)
      page.say(`posted play ${play + 1} of ${run.count}`)
      if (run.afterPlay != null) await run.afterPlay(play)
    }
    const posted = Date.now()
    while (Date.now() < posted + run.withinMs) {
      const box: BoxScore = await client.boxScore(fixture.gameId)
      if (box.stats != null && box.stats.status === 'built') {
        const server = figuresOf(box, fixture)
        if (run.lineScore === true) {
          const game: GameDetail = await client.game(fixture.gameId)
          for (const side of ['away', 'home'] as const) {
            const name = side === 'away' ? game.awayTeamName : game.homeTeamName
            for (const label of ['r', 'h', 'e'] as const)
              server[`box-line-score ${name}, ${label.toUpperCase()}`] = String(
                game.linescore == null ? '–' : game.linescore[side][label]
              )
          }
        }
        missing = behind(server, await shownFigures(page.web))
        if (missing.length === 0) {
          page.say(
            `the page shows the last play, ${Date.now() - posted} ms after its post`
          )
          break
        }
      }
      await sleep(200)
    }
    await until(posted + run.withinMs)
    const { count, lastAt } = page.builds()
    page.say(
      `${run.withinMs} ms after the last post: ${count} builds, ` +
        (lastAt > page.lastReadAt()
          ? `the last begun ${Math.round(lastAt - page.lastReadAt())} ms after the page's last box read`
          : `the page's last box read ${Math.round(page.lastReadAt() - lastAt)} ms after the last began`)
    )
    page.say(
      missing.length === 0
        ? 'the page shows every figure the server has'
        : `the page is behind (shown/server): ${missing.join('; ')}`
    )
    await page.web.shot(run.shot)
  })
  return missing
}

/** Brings a part of the box into view, once it is there. */
async function bringIntoView(web: EventWeb, testId: string): Promise<void> {
  await web.page.waitForSelector(`[data-testid="${testId}"]`)
  await web.evaluate(
    `document.querySelector('[data-testid="${testId}"]').scrollIntoView({ block: 'center' }) == null`
  )
}

export default defineHarness({
  id: 'scoring/box-score/last-play',
  title:
    "A live game's box score shows the last of a quick run of plays with nothing after it, reading once a build",
  kind: 'e2e',
  covers: [
    'src/server/statsBuilder/builder.ts',
    'src/server/socket/gameChanges.ts',
    'src/server/socket/fanout.ts',
    'src/app/screens/boxNews.ts',
    'src/app/hooks/useSpacedRead.ts',
    'src/app/screens/BoxScore.tsx',
    'src/app/screens/GameScreen.tsx',
    'src/app/screens/useGameBox.ts',
    'src/app/screens/CoachGameScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['coach-plan'],
  exclusive: false,
  surfaces: {
    // The page is recorded, which needs FFmpeg: the Mac's browser, as a
    // browser droplet has none.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['video'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: ['socket-drop', 'api-500', 'wrong-data'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'game-page': async ctx => {
      const fixture = await lineupWorld(ctx)
      const score = await scorerOf(ctx, fixture)
      const page = await follow(
        ctx,
        fixture,
        'member',
        `/games/${fixture.gameId}?tab=boxScore`,
        'box-reads.log'
      )
      try {
        await opened(page, 3000)
        const reads = page.seen.reads.length
        const frames = page.seen.frames.length
        const missing = await quickRun(ctx, fixture, 'member', page, {
          count: 5,
          apartMs: 2500,
          withinMs: 10000,
          video: 'box-quick-run',
          shot: 'box-last-play.png',
          score,
          afterPlay: async play => {
            if (play === 0) await bringIntoView(page.web, 'box-line-score')
          }
        })
        const read = page.boxReads(reads).length
        const told = page.told(frames)
        const built = page.builds().count
        page.say(
          `the run: ${built} builds, ${told} boxScore frames, ${read} box reads`
        )
        expect(missing, 'figures the page lacks').deep.equals([])
        expect(
          page.unasked(reads),
          'box reads for neither a notice nor a late wait'
        ).deep.equals([])
        expect(told, 'a notice for each build at most').most(built)

        // Pitches that end no at-bat change no figure of the box.
        const readsBefore = page.seen.reads.length
        const framesBefore = page.seen.frames.length
        for (const call of ['B', 'C', 'B']) {
          await score([{ type: 'pitch', call }])
          page.say(`posted a pitch, ${call}`)
        }
        await sleep(8000)
        page.say(
          `the pitches: ${page.told(framesBefore)} boxScore frames, ${page.boxReads(readsBefore).length} box reads`
        )
        expect(page.told(framesBefore), 'builds told for pitches').equals(0)
        expect(
          page.boxReads(readsBefore).length,
          'box reads for pitches'
        ).equals(0)
      } finally {
        await page.stop()
      }
    },

    'coach-page': async ctx => {
      const fixture = await lineupWorld(ctx)
      const score = await scorerOf(ctx, fixture)
      // The game's page stays mounted beneath Coach Game and reads its own
      // box while its Box Score tab is chosen: from its Info tab, every box
      // read is the coach's page's.
      const page = await follow(
        ctx,
        fixture,
        'headCoach',
        `/games/${fixture.gameId}?tab=info`,
        'coach-box-reads.log',
        TALL
      )
      try {
        const { m, page: tab } = page.web
        const coach = '[aria-label="Coach"]'
        await tab.waitForSelector(coach, { timeout: 60000 })
        expect(page.boxReads(0), 'box reads of the Info tab').deep.equals([])
        await m.tapOn({ css: coach, timeout: 15000 })
        const css =
          '[data-scene-role="top"] [aria-label="Box Score"][role="tab"]'
        await tab.waitForSelector(css, { timeout: 60000 })
        await m.tapOn({ css, timeout: 15000 })
        await tab.waitForSelector(`${css}[aria-selected="true"]`)
        // Longer than the page's own 5 s, so its opening read's is over.
        await opened(page, 6500)
        const reads = page.seen.reads.length
        const frames = page.seen.frames.length
        const missing = await quickRun(ctx, fixture, 'headCoach', page, {
          count: 3,
          apartMs: 2000,
          withinMs: 15000,
          video: 'coach-box-quick-run',
          shot: 'coach-box-last-play.png',
          score,
          lineScore: true
        })
        const read = page.boxReads(reads)
        const told = page.told(frames)
        page.say(
          `the run: ${page.builds().count} builds, ${told} boxScore frames, ${read.length} box reads`
        )
        expect(missing, 'figures the page lacks').deep.equals([])
        for (const [i, at] of read.entries())
          if (i > 0)
            expect((at - read[i - 1]) * 1000, 'ms between box reads').least(
              4950
            )
        expect(
          page.unasked(reads),
          'box reads for neither a notice nor a late wait'
        ).deep.equals([])
      } finally {
        await page.stop()
      }
    }
  }
})
