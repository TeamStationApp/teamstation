import { writeFileSync } from 'node:fs'

import { launchAppFresh } from '../../../core/cloudPhone'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  lumaDiffs,
  streamScreen,
  videoSize,
  whileStreaming
} from '../../../core/video'
import {
  openSearch,
  PLACEHOLDER,
  typeKeys
} from '../../../rigs/app/keyboardDock'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'
import {
  repeatedFrames,
  screenOf,
  seedResultLines,
  TERM
} from '../../../rigs/search/resultLines'

/** How long each fling runs, and how many flings a scenario makes. */
const FLING_MS = 10_000
const FLINGS = 3
/** The rate the screen is streamed at. */
const FPS = 60

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

type Phone = Awaited<ReturnType<HarnessContext['attach']>>

/**
 * Flings the list on screen up and down for `FLING_MS`, `FLINGS` times,
 * each streamed at 60 fps, and writes `<log>`: the leased phone's id, then
 * each fling's frames while the list moved and the repeated ones among
 * them. The first fling's video is kept as `firstVideo`.
 */
async function flings(
  ctx: HarnessContext,
  m: Phone,
  log: string,
  firstVideo: string
): Promise<void> {
  const device = ctx.device('phone')
  const screen = await screenOf(m)
  const x = Math.round(screen.x + screen.width / 2)
  const low = Math.round(screen.y + screen.height * 0.8)
  const high = Math.round(screen.y + screen.height * 0.35)
  const lines = [device]
  for (let fling = 1; fling <= FLINGS; fling++) {
    const file = ctx.artifact(
      fling === 1 ? firstVideo : `${log.replace(/\.log$/, '')}-${fling}.mp4`
    )
    const stream = streamScreen(device, file, { fps: FPS })
    let swipes = 0
    await whileStreaming(stream, async () => {
      await sleep(800)
      const end = Date.now() + FLING_MS
      while (Date.now() < end) {
        stream.alive()
        const up = swipes % 2 === 0
        await m.swipe({
          start: `${x}, ${up ? low : high}`,
          end: `${x}, ${up ? high : low}`,
          duration: 200
        })
        swipes++
      }
      await sleep(800)
    })
    // The list's band, in the recording's pixels.
    const size = videoSize(file)
    const scale = size.width / screen.width
    const diffs = lumaDiffs(
      { video: file },
      {
        x: 0,
        y: screen.height * 0.25 * scale,
        w: size.width,
        h: screen.height * 0.6 * scale
      }
    )
    const { frames, repeated } = repeatedFrames(diffs)
    lines.push(
      `fling ${fling}: frames ${frames}, repeated ${repeated}, swipes ${swipes}, recorded ${diffs.length + 1}`
    )
  }
  writeFileSync(ctx.artifact(log), lines.join('\n') + '\n')
}

/** Ada, signed in on the phone app on the run's stack. */
async function signedIn(ctx: HarnessContext): Promise<Phone> {
  const appId = ctx.app('teamstation-android')
  const m = await ctx.attach('phone', { platform: 'android', appId })
  await launchAppFresh(m, { appId })
  await pointAtStack(m, ctx.stack.origin, appId)
  await ctx.signIn('ada', m)
  return m
}

async function flingTickers(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await seedResultLines(ctx, world, { crowd: 46, members: 0 })
  const m = await signedIn(ctx)
  await openSearch(ctx, m)
  await m.tapOn({ text: PLACEHOLDER })
  await typeKeys(m, false, TERM)
  await m.assertVisible({ text: '.*Quorra Shortline.*', timeout: 30000 })
  await m.hideKeyboard()
  await sleep(1500)
  await flings(ctx, m, 'fling-search-samples.log', 'search-tickers-android.mp4')
}

async function flingTeamPeople(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const lines = await seedResultLines(ctx, world, { crowd: 0, members: 100 })
  const m = await signedIn(ctx)
  await openInApp(m, ctx.app('teamstation-android'), appLink(lines.hundredPath))
  await m.assertVisible({ text: '.*Hundred Member 001.*', timeout: 30000 })
  await sleep(1500)
  await flings(ctx, m, 'fling-team-samples.log', 'team-people-android.mp4')
}

/**
 * The phone's frame rate under panning associations lines (E9): a Search
 * answering 50 rows with long lines, and a team's 100 people with long
 * lines, each flung up and down for ten seconds three times, streamed at
 * 60 fps; the repeated frames while the list moves are counted. Nothing is
 * asserted about the lines, so the same spec runs on a build without them,
 * and the two are compared on one phone.
 */
export default defineHarness({
  id: 'app-shell/search/result-lines-phone',
  title:
    'Search’s 50 rows and a team’s 100 people, each with a long panning associations line, flung on a phone and their repeated frames counted',
  kind: 'e2e',
  covers: [
    'src/app/scoring/UndoTicker.tsx',
    'src/app/components/PersonAffiliationLine.tsx',
    'src/app/components/SearchResultRow.tsx',
    'src/app/components/PeopleList.tsx'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
    'android-app': {
      devices: [
        {
          role: 'phone',
          needs: ['android-phone', 'gpu'],
          simulator: 'never'
        }
      ]
    }
  },
  services: [],
  apps: ['teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'fling-tickers': flingTickers,
    'fling-team-people': flingTeamPeople
  }
})
