import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { expression } from '../../../core/webReads'
import {
  answerNext,
  judged,
  motionPass,
  release,
  type ScriptedAnswer,
  scriptRequests
} from '../../../rigs/app-shell/stateMotion'
import {
  answer,
  type Api,
  apiAs,
  type CreationPage,
  openPage,
  until
} from '../../../rigs/people/creationWeb'

/**
 * A game's camera panel changes by itself, when a read that failed is made
 * again and answered: each change such an answer makes moves, with motion and
 * again with Reduce Motion. A script in the page refuses its reads of who may
 * film and of the cameras, and holds the one that is to answer until the
 * motion check runs. The people are the `streaming` world's.
 */

const WORLD = 'streaming'

const ACCESS = '/games/[^/]+/stream-access$'
const CAMERAS = '/games/[^/]+/live-streams$'
/** A failure the panel asks again after. */
const refused = (path: string): ScriptedAnswer => ({
  method: 'GET',
  path,
  status: 500
})
const held = (path: string, body?: unknown): ScriptedAnswer => ({
  method: 'GET',
  path,
  hold: true,
  ...(body === undefined ? {} : { status: 200, body })
})

const EMPTY = '[data-testid="stream-empty-state"]'
const RECORD = '[data-testid="record-video"]'
const LIMIT = '[data-testid="record-video-limit"]'
const REQUEST = '[data-testid="request-access"]'
const SHEET = '[data-testid="angle-name-prompt"]'

/** Waits until the page has made the request the script holds. */
async function asked({ web }: CreationPage): Promise<void> {
  await until(
    'the held read',
    async () => await expression<boolean>(web, 'window.__held.length > 0'),
    30_000
  )
}

/**
 * Has what the next notice causes fail, and holds the read that answers. A
 * change can be announced twice, moments apart: whichever of the notices and
 * the retry take the two refusals, the held read is the last.
 */
async function lateAnswer(
  { web }: CreationPage,
  last: ScriptedAnswer
): Promise<void> {
  for (const one of [refused(ACCESS), refused(ACCESS), last])
    await answerNext(web, one)
}

/** A camera of the coach's own on a game. */
async function camera(
  coach: Api,
  game: string,
  label: string
): Promise<string> {
  const { id } = await answer<{ id: string }>(
    await coach('POST', `/games/${game}/live-streams`, { label }),
    201,
    'A new camera'
  )
  return id
}

async function endCamera(coach: Api, game: string, id: string): Promise<void> {
  await answer(
    await coach('POST', `/games/${game}/live-streams/${id}/end`),
    200,
    'Ending a camera'
  )
}

/** Counts the frames in which "No videos" is not on the page, from now on. */
async function watchForBlank({ web }: CreationPage): Promise<void> {
  await expression(
    web,
    `(function () {
      window.__blank = 0
      window.__watched = 0
      var look = function () {
        window.__watched++
        if (document.querySelector(${JSON.stringify(EMPTY)}) === null) window.__blank++
        window.__watching = requestAnimationFrame(look)
      }
      look()
      return true
    })()`
  )
}

async function expectNeverBlank({ web }: CreationPage): Promise<void> {
  const [blank, watched] = await expression<[number, number]>(
    web,
    `(function () {
      cancelAnimationFrame(window.__watching)
      return [window.__blank, window.__watched]
    })()`
  )
  expect(watched, 'frames looked at').greaterThan(10)
  expect(blank, 'frames with no "No videos" before the cameras').equals(0)
}

/** A coach who may film: the cameras come, one ends, and the role goes. */
async function owner(ctx: HarnessContext): Promise<void> {
  for (const reduced of [false, true]) {
    const world = await ctx.fixture(WORLD)
    const { game, gameWithVideos, homeTeam } = world.ids
    const coach = await apiAs(ctx, world.accounts.coach)
    const [first, second] = [
      await camera(coach, game, 'Home Plate'),
      await camera(coach, game, 'First Base'),
      await camera(coach, game, 'Third Base'),
      await camera(coach, game, 'Outfield')
    ]
    const other = await camera(coach, gameWithVideos, 'Backstop')
    const roleGone = held(ACCESS, {
      canFilm: false,
      canRequest: false,
      requested: false,
      teamId: homeTeam
    })
    const page = await openPage(ctx, 'coach', { reducedMotion: reduced })
    const { web } = page
    const { moves, done } = motionPass(ctx, web, reduced)
    try {
      // On each game opened, the first access read fails, then the cameras'.
      await scriptRequests(web, [
        refused(ACCESS),
        refused(CAMERAS),
        held(CAMERAS)
      ])
      await page.go(`/games/${game}?tab=watch`)
      await page.present(EMPTY)
      await watchForBlank(page)
      await asked(page)
      await page.m.waitForAnimationToEnd()
      await expectNeverBlank(page)
      expect(
        await expression<boolean>(
          web,
          `document.querySelector(${JSON.stringify(RECORD)}) === null`
        ),
        'no Record Video until the cameras are read'
      ).equals(true)
      await moves('no-videos-to-cameras', async () => {
        await release(web)
      })
      await page.gone(EMPTY)
      await page.present(LIMIT)

      await lateAnswer(page, held(CAMERAS))
      await endCamera(coach, game, first)
      await asked(page)
      await moves('camera-ends', async () => {
        await release(web)
      })
      await until(
        'the ended camera to say so',
        async () =>
          await expression<boolean>(
            web,
            `document.querySelector('[data-testid="angle-state-${first}"]').textContent === 'Ended'`
          )
      )
      await page.gone(LIMIT)

      await lateAnswer(page, roleGone)
      await endCamera(coach, game, second)
      await asked(page)
      await moves('cameras-to-no-videos', async () => {
        await release(web)
      })
      await page.present(EMPTY)
      await page.gone(RECORD)

      await page.go(`/games/${gameWithVideos}?tab=watch`)
      await asked(page)
      await page.m.waitForAnimationToEnd()
      await moves('section-comes', async () => {
        await release(web)
      })
      await page.present(RECORD)
      await page.m.tapOn({ css: RECORD })
      await page.present(SHEET)
      await page.m.waitForAnimationToEnd()
      await lateAnswer(page, roleGone)
      await endCamera(coach, gameWithVideos, other)
      await asked(page)
      await moves('section-goes', async () => {
        await release(web)
      })
      await page.gone(SHEET)
      await page.gone(RECORD)
      done()
    } finally {
      await page.close()
    }
  }
}

/** A member who may ask to film: they ask, and a coach says yes. */
async function member(ctx: HarnessContext): Promise<void> {
  for (const reduced of [false, true]) {
    // One of its own for each pass: the last left them a videographer.
    const world = await ctx.fixture(WORLD)
    const coach = await apiAs(ctx, world.accounts.coach)
    const page = await openPage(ctx, 'viewer', { reducedMotion: reduced })
    const { web } = page
    const { moves, done } = motionPass(ctx, web, reduced)
    // With Reduce Motion on, the lines of "No videos" cross-fade in place: the
    // box around them, which draws nothing itself, has its new height at once.
    const box = reduced ? ['stream-empty-state'] : []
    try {
      await scriptRequests(web, [refused(ACCESS), held(ACCESS)])
      await page.go(`/games/${world.ids.game}?tab=watch`)
      await page.present(EMPTY)
      await asked(page)
      await page.m.waitForAnimationToEnd()
      await moves(
        'request-access',
        async () => {
          await release(web)
        },
        box
      )
      await page.present(REQUEST)

      await page.m.tapOn({ css: REQUEST })
      await page.text('Request sent')
      await page.m.waitForAnimationToEnd()
      const request = await until(
        'the request in the coach’s list',
        async () => {
          const { items } = await answer<{
            items: Array<{ requestId: string; canAct: boolean }>
          }>(await coach('GET', '/me/notifications'), 200, 'Notifications')
          return items.find(item => item.canAct)?.requestId
        }
      )
      await lateAnswer(page, held(CAMERAS))
      await answer(
        await coach('POST', `/relationship-requests/${request}/accept`, {}),
        200,
        'The approval'
      )
      await asked(page)
      await moves(
        'record-video',
        async () => {
          await release(web)
        },
        box
      )
      await page.gone(REQUEST)
      await page.present(RECORD)
      done()
    } finally {
      await page.close()
    }
  }
}

export default defineHarness({
  id: 'app-shell/lists/camera-panel-motion',
  title:
    'Every change a late answer makes to a game’s camera panel moves, and only fades with Reduce Motion on',
  kind: 'e2e',
  covers: [
    'src/app/components/EasedHolds.tsx',
    'src/app/components/InPlaceFade.tsx',
    'src/app/components/Reveal.tsx',
    'src/app/hooks/useReadUntilAnswered.ts',
    'src/app/readUntilAnswered.ts',
    'src/app/stream/CameraAnglesPanel.tsx',
    'src/app/stream/CameraPanelBody.tsx',
    'src/app/stream/ComingRows.tsx',
    'src/app/stream/MovedBelow.tsx',
    'src/app/stream/StreamEmptyState.tsx',
    'src/app/stream/cameraPanelView.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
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
    member: judged(member),
    owner: judged(owner)
  }
})
