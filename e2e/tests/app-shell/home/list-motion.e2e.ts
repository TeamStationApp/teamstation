import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { scoringPlay } from '../../../rigs/app-shell/homeLogic'
import {
  playsOf,
  postLive,
  scoringOf
} from '../../../rigs/app-shell/homeScoring'
import { stackSql } from '../../../rigs/coach/coachApp'
import {
  HOME_ROW,
  labelled,
  PHONE,
  type PracticeWeb,
  signedInWeb,
  tested,
  WIDE
} from '../../../rigs/scoring/practiceGame'
import { holdRequests } from '../../../rigs/scoring/scorerSheets'

/**
 * What comes and goes on Home moves the rows below it, frame by frame, on a
 * phone's width and a desktop's: More and Less on a list of seven teams, a
 * live game and a recent one that arrive on a notice and leave on another,
 * and Help Umpire, whose answer comes after Your teams shows.
 */

const PRACTICE = { name: 'home-practice-row', how: 'moves' } as const

/** Brings what `css` names to the window's middle, and waits for it to rest. */
async function inView(p: PracticeWeb, css: string): Promise<void> {
  await p.see(css)
  await p.web.evaluate(selector => {
    document.querySelector(selector)!.scrollIntoView({ block: 'center' })
  }, css)
}

const json = (body: unknown): Record<string, unknown> => ({
  status: 200,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body)
})

/** More and Less, then Help Umpire, for a member of seven teams. */
async function lists(
  ctx: HarnessContext,
  width: string,
  size: typeof PHONE
): Promise<void> {
  const world = await ctx.fixture('home-cards')
  const { ids, accounts } = world
  const p = await signedInWeb(ctx, 'reader', size)
  // The first of the two teams that More brings: the list's edge passes the
  // second in a frame or two on the way back.
  const sixth = { name: `Lantern Bats ${world.nonce}`, how: 'in' } as const
  const moved = async (): Promise<void> => {
    await p.see(labelled('More teams'))
    await inView(p, labelled('More teams'))
    await p.eases(
      `${width}-more`,
      async () => {
        await p.press(labelled('More teams'))
        await p.see(labelled('Less teams'))
      },
      [sixth, PRACTICE]
    )
    await p.shot(`${width}-more`)
    await p.eases(
      `${width}-less`,
      async () => {
        await p.press(labelled('Less teams'))
        await p.see(labelled('More teams'))
      },
      [{ ...sixth, how: 'out' }, PRACTICE]
    )

    // An umpire's leagues, answered after the page has drawn and just before
    // the app would give the read up, at ten seconds.
    await stackSql(
      ctx,
      'update leagues set umpire_management = true where id = $1',
      [ids.league]
    )
    await stackSql(
      ctx,
      'insert into league_umpires (league_id, user_id, granted_by) values ($1, $2, $2)',
      [ids.league, accounts.reader.userId]
    )
    await holdRequests(ctx, '/api/v1/me/umpire-leagues', 9400)
    try {
      await p.m.openLink({ link: `${ctx.stack.origin}/` })
      await p.see(tested('home-teams-rows'))
      await p.eases(
        `${width}-umpire`,
        async () => {
          await p.reads('Umpire Schedule')
        },
        [
          { name: 'Umpire Schedule', how: 'in' },
          { name: 'home-teams-rows', how: 'moves' },
          PRACTICE
        ]
      )
      await p.shot(`${width}-umpire`)
    } finally {
      await holdRequests(ctx, null)
    }
  }
  await recordScreen(p.m, ctx.runDir, `home-lists-${width}`, moved)
  await p.session.close()
}

/** A live game and a recent one, there with one play and gone with the next. */
async function games(
  ctx: HarnessContext,
  width: string,
  size: typeof PHONE
): Promise<void> {
  const world = await ctx.fixture('home-live-game')
  const scoring = await scoringOf(ctx, world)
  const p = await signedInWeb(ctx, 'reader', size)
  await p.see(HOME_ROW)
  const { index, away, home } = await playsOf(scoring)
  const score = async (play: number): Promise<void> => {
    await postLive(scoring, {
      plays: [scoringPlay(index + play, away + play + 1, home)]
    })
  }
  const answers = async (
    live: unknown[],
    recent?: unknown[]
  ): Promise<void> => {
    await p.m.clearNetworkMocks()
    await p.m.mockNetwork({
      url: '*/api/v1/live',
      method: 'GET',
      response: json(live)
    })
    if (recent != null)
      await p.m.mockNetwork({
        url: '*/api/v1/events*',
        method: 'GET',
        response: json(recent)
      })
  }
  const cards = ['Live now', 'Recent game']
  const moved = async (): Promise<void> => {
    // No camera is on the game: the live list alone is answered here.
    await answers([
      {
        videoId: 'video-practice-motion',
        gameId: world.ids.game,
        title: 'Primary',
        homeTeamName: 'Demo Hawks',
        awayTeamName: 'Demo Owls',
        startedAt: null,
        gameStartAt: new Date().toISOString()
      }
    ])
    await p.eases(
      `${width}-games-arrive`,
      async () => {
        await score(0)
        await p.see(tested('home-recent'))
        await p.web.waitFor(
          words =>
            words.every(text =>
              document.body.innerText.toLowerCase().includes(text)
            ),
          { timeout: 20000 },
          cards.map(words => words.toLowerCase())
        )
      },
      [{ name: /^Live now$/i, how: 'in' }, PRACTICE]
    )
    await p.shot(`${width}-games`)
    await answers([], [])
    await p.eases(
      `${width}-games-leave`,
      async () => {
        await score(1)
        await p.web.waitFor(
          words =>
            words.every(
              text => !document.body.innerText.toLowerCase().includes(text)
            ),
          { timeout: 20000 },
          cards.map(words => words.toLowerCase())
        )
      },
      [{ name: /^Live now$/i, how: 'out' }, PRACTICE]
    )
  }
  await recordScreen(p.m, ctx.runDir, `home-games-${width}`, moved)
  expect(await p.web.url()).equals(`${ctx.stack.origin}/`)
  await p.session.close()
}

/** The spec's id, joined from its parts as `app-shell/home/cards` joins its own. */
const SPEC_ID = ['app-shell', 'home', 'list-motion'].join('/')

export default defineHarness({
  id: SPEC_ID,
  title: 'Home’s lists and cards come, go and move without a snap',
  kind: 'e2e',
  covers: [
    'src/app/screens/HomeScreen.tsx',
    'src/app/components/Expanding.tsx',
    'src/app/components/MotionListCard.tsx'
  ],
  stack: 'isolated',
  fixtures: ['home-cards', 'home-live-game'],
  // It holds a route of its stack.
  exclusive: true,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'lists-and-cards': async ctx => {
      for (const [width, size] of [
        ['phone', PHONE],
        ['desktop', WIDE]
      ] as const) {
        await lists(ctx, width, size)
        await games(ctx, width, size)
      }
    }
  }
})
