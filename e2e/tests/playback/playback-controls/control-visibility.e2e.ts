import { expect } from 'chai'

import {
  defineHarness,
  type HarnessContext,
  type HarnessScenario
} from '../../../core/spec'
import { recordPage } from '../../../core/video'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  type Box,
  GRID_VIDEOS,
  gridPath,
  liveGame,
  open,
  pause,
  type PlayerWeb,
  playerWeb,
  playerWorld,
  recordedGames,
  rectOf,
  shot,
  tapIn
} from '../player-layouts/games'

/**
 * Issue 239 through the real Videos route and the 1–4 angle full-screen
 * layouts: the controls show for a tap and hide after a while, a tap or a
 * drag on hidden controls only shows them, and a live video alone offers
 * Jump to present. Every tap, drag and key is maestro-d's; the page is only
 * read. The pointer reads as a finger's (`playerBeforeLoad`'s
 * `touchPointer`), so placing a tap does not first hover-reveal the
 * controls; down, up and drags still travel through the real UI.
 */

interface State {
  time: number
  muted: boolean
  paused: boolean
  icons: boolean
  line: boolean
  seeks: number
}

const videos = (full: boolean): string =>
  full ? GRID_VIDEOS : "[...document.querySelectorAll('#root video')]"
const find = (selector: string, full: boolean): string =>
  `[...document.querySelectorAll(${scriptLiteral(selector)})].find(n => (n.closest('#root') == null) === ${full})`

async function rect(
  s: PlayerWeb,
  selector: string,
  full: boolean
): Promise<Box> {
  return await rectOf(s.page, selector, { full })
}

/**
 * The player and its controls, read in one go. The card's controls fade: the
 * page itself waits until they are wholly there or gone, as a question at a
 * time would use up the two seconds they stay.
 */
async function state(s: PlayerWeb, full: boolean): Promise<State> {
  return (await s.page.evaluate(`(async () => {
    const icon = () => ${find('[data-testid="zoneIcon-replay_10"]', full)}.parentElement;
    const line = () => ${find(full ? '[aria-label="Position in the game"]' : '[data-testid="gameVideoScrubLine"]', full)};
    const opacity = node => getComputedStyle(node).opacity;
    if (${!full}) {
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      const until = performance.now() + 10000;
      await wait(200);
      while (![icon(), line()].every(node => ['0', '1'].includes(opacity(node)))) {
        if (performance.now() > until) throw new Error('the controls never finished fading');
        await wait(20);
      }
    }
    const v = ${videos(full)}[0];
    return {time:v.currentTime,muted:v.muted,paused:v.paused,seeks:(window.__seeks.get(v)||[]).length,
      icons:opacity(icon())==='1',
      line:${full ? "line().closest('[aria-hidden]').getAttribute('aria-hidden')==='false'" : "opacity(line())==='1'"}};
  })()`)) as State
}

async function hold(s: PlayerWeb, b: Box): Promise<void> {
  const point = `${Math.round(b.x + b.w / 2)},${Math.round(b.y + b.h / 2)}`
  await s.m.dragAndDrop({
    from: { point },
    to: { point },
    holdDuration: 2300,
    duration: 1
  })
}

async function drag(s: PlayerWeb, b: Box): Promise<void> {
  await s.m.dragAndDrop({
    from: {
      point: `${Math.round(b.x + b.w * 0.8)},${Math.round(b.y + b.h * 0.5)}`
    },
    to: {
      point: `${Math.round(b.x + b.w * 0.3)},${Math.round(b.y + b.h * 0.5)}`
    },
    holdDuration: 1,
    duration: 300
  })
}

/**
 * `first` on hidden controls, which only shows them, and `second` on the
 * shown ones. The app hides them two seconds after `first`, and each command
 * takes its time to reach the browser, so the page notes when both landed: a
 * pair further apart tested nothing (its `second` only showed the controls
 * again), and is made once more, after they have hidden.
 */
async function hiddenThenShown(
  s: PlayerWeb,
  full: boolean,
  first: () => Promise<void>,
  second: () => Promise<void> = first
): Promise<{ hidden: State; shown: State }> {
  const gaps: number[] = []
  for (let tries = 0; tries < 3; tries++) {
    await pause(2300)
    const hidden = await state(s, full)
    await s.page.evaluate(`(() => {
      if (window.__presses == null)
        for (const type of ['pointerdown', 'keydown'])
          addEventListener(type, () => window.__presses.push(performance.now()), true)
      window.__presses = []
    })()`)
    await first()
    const shown = await state(s, full)
    await second()
    const presses = (await s.page.evaluate('window.__presses')) as number[]
    expect(presses.length, 'presses the page saw').equals(2)
    gaps.push(Math.round(presses[1] - presses[0]))
    if (presses[1] - presses[0] < 2000) return { hidden, shown }
  }
  throw new Error(
    `no second press came while the controls still showed: ${gaps.join(', ')} ms after the first`
  )
}

async function ready(
  s: PlayerWeb,
  full: boolean,
  count: number
): Promise<void> {
  await s.page.waitForFunction(
    `(() => {const v=${videos(full)}; return v.length===${count} && v.every(n=>n.readyState>=2)})()`,
    { timeout: 60000 }
  )
}

async function session(
  ctx: HarnessContext,
  width: number,
  height: number
): Promise<{ s: PlayerWeb; pw: Awaited<ReturnType<typeof playerWorld>> }> {
  const pw = await playerWorld(ctx)
  return { pw, s: await playerWeb(pw, width, height, { touchPointer: true }) }
}

/** Runs `act` while the page is recorded to the run's `file`. */
async function recorded(
  ctx: HarnessContext,
  s: PlayerWeb,
  file: string,
  act: () => Promise<void>
): Promise<void> {
  const recording = await recordPage(s, ctx.artifact(file))
  try {
    await act()
  } catch (error) {
    await recording.stopAfterFailure()
    throw error
  }
  await recording.stop()
}

async function videosAutoplay(ctx: HarnessContext): Promise<void> {
  const { pw, s } = await session(ctx, 402, 874)
  const { games } = await recordedGames(pw, ['S'], { quick: true })
  const live = await liveGame(pw)
  try {
    const S = games.S!
    const select = async (label: string): Promise<void> => {
      const selector = `[aria-label="Game sections"] [aria-label="${label}"]`
      await s.page.waitForSelector(selector)
      await tapIn(s, await rect(s, selector, false))
    }
    const advancing = async (): Promise<number> => {
      await ready(s, false, 1)
      const time = (await state(s, false)).time
      await s.page.waitForFunction(
        `(() => {const v=document.querySelector('#root video');return !v.paused && v.currentTime>${time + 0.5}})()`,
        { timeout: 30000 }
      )
      return (await state(s, false)).time
    }
    await recorded(ctx, s, 'videos-autoplay.mp4', async () => {
      await open(s, `/games/${S.id}?tab=boxScore`)
      await pause(1000)
      await select('Videos')
      await advancing()
      await pause(1000)
      await shot(s, 'videos-autoplay-after.png')
      for (const tab of ['Info', 'Box score']) {
        const middle = await rect(s, '[data-testid="zoneIcon-pause"]', false)
        await tapIn(s, middle)
        const paused = await state(s, false)
        expect(paused.paused, 'viewer pauses before leaving').equals(true)
        await select(tab)
        await select('Videos')
        const resumed = await advancing()
        expect(resumed, 'tab entry retains the saved position').at.least(
          paused.time - 0.5
        )
      }
      await open(s, `/games/${live.id}?tab=boxScore`)
      await select('Videos')
      await advancing()
    })
  } finally {
    await live.stop()
  }
}

function controls(count: number, width: number, height: number) {
  return async (ctx: HarnessContext): Promise<void> => {
    const { pw, s } = await session(ctx, width, height)
    const { games } = await recordedGames(pw, ['S'], { quick: true })
    const S = games.S!
    const full = count !== 0
    const path = full ? gridPath(S, count, 35) : `/games/${S.id}?tab=watch&t=35`
    await open(s, path)
    await ready(s, full, Math.max(1, count))
    const middle = await rect(
      s,
      '[data-testid="zoneIcon-play_arrow"], [data-testid="zoneIcon-pause"]',
      full
    )
    const reveal = await rect(
      s,
      '[data-testid="zoneIcon-volume_off"], [data-testid="zoneIcon-volume_up"]',
      full
    )
    if (!(await state(s, full)).paused) await tapIn(s, middle)
    await pause(250)
    const scrub = await rect(
      s,
      full
        ? '[aria-label="Position in the game"]'
        : '[data-testid="gameVideoScrubLine"]',
      full
    )
    // At the actual icon, so its placement around the board is covered.
    await tapIn(s, reveal)
    // One read, before the picture: the app hides both two seconds after the
    // tap, and each command takes its time to reach the browser.
    const shown = await state(s, full)
    if (width === 402)
      await s.shot(`${count === 0 ? 'videos' : `fullscreen${count}`}-after.png`)
    expect(shown.icons, 'a tap shows the icons').equals(true)
    expect(shown.line, 'a tap shows the line').equals(true)
    const scrubTap = async (): Promise<void> => {
      await tapIn(s, scrub, 0.7)
    }
    const tapped = await hiddenThenShown(s, full, scrubTap)
    expect(tapped.hidden.icons, 'the icons hide again').equals(false)
    expect(tapped.hidden.line, 'the line hides again').equals(false)
    expect(tapped.shown.seeks, 'hidden scrub tap').equals(tapped.hidden.seeks)
    expect(tapped.shown.time, 'hidden scrub position').closeTo(
      tapped.hidden.time,
      0.15
    )
    expect(tapped.shown.icons && tapped.shown.line, 'both revealed').equals(
      true
    )
    await pause(300)
    expect((await state(s, full)).seeks, 'visible scrub tap').greaterThan(
      tapped.hidden.seeks
    )
    const dragged = await hiddenThenShown(s, full, async () => {
      await drag(s, scrub)
    })
    expect(dragged.shown.seeks, 'hidden scrub drag').equals(
      dragged.hidden.seeks
    )
    await pause(300)
    expect((await state(s, full)).seeks, 'visible scrub drag').greaterThan(
      dragged.hidden.seeks
    )
    const muted = await hiddenThenShown(s, full, async () => {
      await tapIn(s, reveal)
    })
    expect(muted.shown.muted, 'hidden audio').equals(muted.hidden.muted)
    expect((await state(s, full)).muted, 'visible audio').equals(
      !muted.hidden.muted
    )
    // A mouse hover refreshes both controls; it does not remove the line.
    // The pointer reads as a mouse's while it hovers, as it is one.
    await s.m.evalBrowserScript({ script: 'window.__touchControls = false' })
    await s.m.hoverOn({
      point: `${Math.round(middle.x + middle.w / 2)},${Math.round(middle.y + middle.h / 2)}`
    })
    const hovered = await state(s, full)
    expect(
      hovered.icons && hovered.line,
      'a hover refreshes both controls'
    ).equals(true)
    await s.m.evalBrowserScript({ script: 'window.__touchControls = true' })
    const corner = await rect(
      s,
      full ? '[aria-label="Close"]' : '[data-testid="gameVideoOpen"]',
      full
    )
    // A visible button held beyond the hide deadline still activates.
    await hiddenThenShown(
      s,
      full,
      async () => {
        await tapIn(s, corner)
        expect(
          await s.page.evaluate(`${GRID_VIDEOS}.length`),
          'hidden corner'
        ).equals(count)
      },
      async () => {
        await hold(s, corner)
      }
    )
    await s.page.waitForFunction(
      `${GRID_VIDEOS}.length ${full ? '===' : '>'} 0`,
      { timeout: 10000 }
    )
  }
}

async function liveJump(ctx: HarnessContext): Promise<void> {
  const { pw, s } = await session(ctx, 874, 402)
  const { games } = await recordedGames(pw, ['S'], { quick: true })
  const S = games.S!
  const V = await liveGame(pw)
  try {
    await open(s, `/games/${S.id}?tab=watch&t=10`)
    await ready(s, false, 1)
    expect(
      await s.page.evaluate(
        `document.querySelector('[data-testid="jumpToPresent"]') != null`
      )
    ).equals(false)
    await recorded(ctx, s, 'playback-controls.mp4', async () => {
      for (const full of [false, true]) {
        await open(
          s,
          full
            ? gridPath(V, V.videos.length, 10)
            : `/games/${V.id}?tab=watch&t=10`
        )
        await ready(s, full, full ? V.videos.length : 1)
        await s.page.waitForFunction(
          `${find('[data-testid="jumpToPresent"]', full)} != null`,
          { timeout: 60000 }
        )
        const jump = await rect(s, '[data-testid="jumpToPresent"]', full)
        const middle = await rect(
          s,
          '[data-testid="zoneIcon-play_arrow"], [data-testid="zoneIcon-pause"]',
          full
        )
        // V goes live for this scenario, so its window starts seconds deep:
        // wait until it holds more than the minute rewound below, or rewind
        // and the jump back both stay at its start.
        await s.page.waitForFunction(
          `(() => { const v=${videos(full)}[0];const r=v.seekable;return r.length>0 && r.end(r.length-1)-r.start(0)>=70 })()`,
          { timeout: 180000 }
        )
        if (!(await state(s, full)).paused) await tapIn(s, middle)
        // Live links open near live; deliberately rewind before testing return.
        const back = await rect(s, '[data-testid="zoneIcon-replay_10"]', full)
        for (let step = 0; step < 6; step++) {
          await tapIn(s, back)
          await pause(100)
        }
        const { hidden, shown } = await hiddenThenShown(
          s,
          full,
          async () => {
            await tapIn(s, jump)
          },
          async () => {
            await hold(s, jump)
          }
        )
        expect(shown.seeks, 'hidden live jump').equals(hidden.seeks)
        await pause(500)
        const next = await state(s, full)
        expect(next.time, 'jump advances toward present').greaterThan(
          hidden.time + 5
        )
        await s.page.waitForFunction(
          `(() => { const v=${videos(full)}[0];return !v.seeking && v.readyState>=2 })()`,
          { timeout: 30000 }
        )
        // The held jump left the controls up: the picture with them.
        await shot(
          s,
          full ? 'live-fullscreen-after.png' : 'live-videos-after.png'
        )
      }
    })
  } finally {
    await V.stop()
  }
}

function keyboard(key: 'enter' | 'space') {
  return async (ctx: HarnessContext): Promise<void> => {
    const { pw, s } = await session(ctx, 874, 402)
    const { games } = await recordedGames(pw, ['S'], { quick: true })
    await open(s, `/games/${games.S!.id}?tab=watch&t=35`)
    await ready(s, false, 1)
    await pause(2300)
    const focused = async (): Promise<boolean> =>
      (await s.page.evaluate(
        `document.activeElement?.getAttribute('data-testid') === 'gameVideoOpen'`
      )) === true
    for (let tabs = 0; tabs < 40 && !(await focused()); tabs++)
      await s.m.pressKey({ key: 'tab' })
    expect(
      await focused(),
      'hidden fullscreen remains in the tab order'
    ).equals(true)
    const { hidden, shown } = await hiddenThenShown(
      s,
      false,
      async () => {
        await s.m.pressKey({ key })
        expect(await s.page.evaluate(`${GRID_VIDEOS}.length`)).equals(0)
      },
      async () => {
        await s.m.pressKey({ key })
      }
    )
    expect(hidden.icons, 'hidden while it has the focus').equals(false)
    expect(shown.icons, 'a key on the hidden button shows it').equals(true)
    await s.page.waitForFunction(`${GRID_VIDEOS}.length > 0`, {
      timeout: 10000
    })
  }
}

const sizeScenarios: Record<string, HarnessScenario> = {}
for (const [width, height] of [
  [402, 874],
  [874, 402]
] as const)
  for (const count of [0, 1, 2, 3, 4])
    sizeScenarios[
      `${count === 0 ? 'videos' : `angles-${count}`}-${width}x${height}`
    ] = controls(count, width, height)

export default defineHarness({
  id: 'playback/playback-controls/control-visibility',
  title:
    'Playback controls show for a tap, hide again, ignore a tap or drag while hidden, and offer Jump to present only live',
  kind: 'e2e',
  covers: [
    'src/app/player/ZoneIcons.tsx',
    'src/app/player/zones.ts',
    'src/app/player/controlGeometry.ts',
    'src/app/player/cardScrub.ts',
    'src/app/player/stillLive.ts',
    'src/app/player/multiCam/barParts.tsx'
  ],
  stack: 'isolated',
  fixtures: ['player-layouts'],
  exclusive: false,
  surfaces: {
    // The stack's recordings and live angles are HEVC: Chrome for Testing on the Mac.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['video'], codecs: ['hevc'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 90,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'videos-autoplay': videosAutoplay,
    ...sizeScenarios,
    'live-jump': liveJump,
    'keyboard-enter': keyboard('enter'),
    'keyboard-space': keyboard('space')
  }
})
