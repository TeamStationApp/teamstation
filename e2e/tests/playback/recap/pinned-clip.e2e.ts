import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type SurfaceNeeds
} from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { checkChange } from '../../../rigs/plays/changeMotion'
import {
  openGame,
  openPlaysApp,
  type PlaysApp
} from '../../../rigs/plays/playsApp'
import {
  type ClipGame,
  clipGame,
  type LinkedSentence
} from '../../../rigs/recap/clipGame'
import {
  articleShown,
  type ClipPhone,
  nodesOf,
  openedBy,
  openRecapPhone,
  paragraph,
  pictureUnder,
  pillsOf,
  rested,
  scrollPage,
  secondOnScreen,
  tapParagraph
} from '../../../rigs/recap/clipPhone'
import {
  burnedSecond,
  type ClipView,
  clipView,
  controls,
  copiesSeen,
  inPicture,
  linksInView,
  playsFrom,
  tapSentence,
  turnPage,
  watchCopies
} from '../../../rigs/recap/clipWeb'
import {
  BOXES,
  GAME_CARD,
  setVideoHidden,
  setVideoStatus
} from '../../../rigs/recap/recapApp'

/**
 * A recap's sentence plays its play in a video pinned under the pills while
 * the article scrolls beneath it. The browser plays the stack's H.264
 * recording, whose frame number is burned into its picture; the phones and
 * Safari the HEVC test pattern, whose counter a screenshot shows.
 */

const PHONE = { width: 402, height: 874 }
/** A window too short for a player above the text. */
const SHORT = { width: 874, height: 402 }
/** The player's and the text's motions, with frames to spare. */
const SETTLE_MS = 900
/** How far a place read twice may differ, in points. */
const NEAR = 1.5

/** Boxes that draw nothing, spinners, and the clock's text as it counts. */
const QUIET = [
  BOXES,
  // The press grid draws nothing.
  /^gameVideo(Zones|Open)$/,
  // Nor does the player's place in the band; what stands in it is checked.
  /^clip-player-slot$/,
  // Under a pinned band's glass, a part of a point high as the band grows.
  /^pill-band-floor$/,
  /progressbar/i,
  // The player's spinner, by its label; what holds it is checked.
  /^Loading video$/,
  /^svg$|^circle$/i,
  /^\d+:\d\d(:\d\d)?$/,
  ...GAME_CARD
]

/**
 * With Reduce Motion the band is as tall as it will be at once, its glass
 * over the text's old place, while the text fades across to its new one
 * inside a box that moves at once: these are the band and that box.
 */
const AT_ONCE = [/^pill-band(-floor|-glass)?$/, /^eventTabContent$/]

/**
 * The pills, which change order as the videos turn ready. With Reduce Motion
 * they fade out and in for a few frames alone, which three pages drawn at
 * once can drop; `scoring/recap/final-game` checks them by themselves.
 */
const STRIP = [/^glass-tab-/, /^(Recap|Videos|Plays|Box score|Info)$/]

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

const only = (ctx: HarnessContext, ...surfaces: string[]): void => {
  if (!surfaces.includes(ctx.surface))
    throw new BlockedError(`this scenario is for ${surfaces.join(' and ')}`)
}

/** The member on the recap in a browser, its first clips ready. */
async function openRecap(
  ctx: HarnessContext,
  game: ClipGame,
  size = PHONE,
  emulation: { reducedMotion?: boolean } = {}
): Promise<PlaysApp> {
  const app = await openPlaysApp(ctx, 'member', size, {
    h264: true,
    ...emulation
  })
  await openGame(app, game.id, '?tab=recap')
  await app.until('the article', async () =>
    (await clipView(app)).tops[game.links[0].text] !== undefined
      ? true
      : undefined
  )
  return app
}

/** Scrolls until the pills are pinned and a linked sentence is in view. */
async function pinned(
  app: PlaysApp,
  game: ClipGame
): Promise<{ view: ClipView; link: LinkedSentence }> {
  for (let turn = 0; turn < 12; turn++) {
    await turnPage(app, 'down')
    const view = await clipView(app)
    const [link] = await linksInView(app, game.links)
    if (Math.abs(view.glassBottom - view.bandBottom) < NEAR && link != null)
      return { view, link }
  }
  return expect.fail('the pills never pinned over a linked sentence')
}

const near = (what: string, got: number, wanted: number, by = NEAR): void => {
  expect(Math.abs(got - wanted), `${what}: ${got}, not ${wanted}`).lessThan(by)
}

/**
 * The sentences that turn into links and back. The new paragraph stands solid
 * under the old one, which fades off it: covered, it is no pop, though the
 * check of the whole page calls it one. `watchCopies` checks that fade.
 */
const sentencesOf = (game: ClipGame): RegExp[] =>
  game.links.map(({ text }) => new RegExp(`^${text}$`))

/** Opens a sentence's clip from the pinned page, and checks what moved. */
async function opens(
  ctx: HarnessContext,
  app: PlaysApp,
  link: LinkedSentence,
  reduced: boolean
): Promise<ClipView> {
  const before = await clipView(app)
  // Behind the pills already, where the glass goes on covering them.
  const behind = Object.keys(before.tops)
    .filter(text => before.tops[text] < before.bandBottom)
    .map(text => new RegExp(`^${text}$`))
  await checkChange(
    ctx,
    `opens play ${link.play}`,
    [{ app, reduced, ignore: reduced ? [...AT_ONCE, ...behind] : [] }],
    async () => {
      await tapSentence(app, link.text)
    },
    async () => {
      await app.until('the player', async () =>
        (await clipView(app)).player == null ? undefined : true
      )
      await pause(SETTLE_MS)
    },
    { ignore: QUIET, maxMs: 4000 }
  )
  const after = await playsFrom(app, link)
  const grew = after.bandBottom - before.bandBottom
  expect(grew, 'the band grew by a player').greaterThan(100)
  near(
    'the text moved with it',
    after.tops[link.text],
    before.tops[link.text] + grew
  )
  near("the page's scroll", after.scroll, before.scroll)
  near('the glass covers pills and player', after.glassBottom, after.bandBottom)
  near(
    'the player is under the pills',
    after.player!.y - after.pillsBottom,
    8,
    12
  )
  return after
}

/** Hides the clip's video under an open player, and checks what moved back. */
async function closesAsItsVideoGoes(
  ctx: HarnessContext,
  app: PlaysApp,
  game: ClipGame,
  reduced: boolean
): Promise<void> {
  const before = await clipView(app)
  await checkChange(
    ctx,
    'its video goes',
    [{ app, reduced, ignore: reduced ? AT_ONCE : [] }],
    async () => {
      await setVideoHidden(ctx, game.videoId, true)
    },
    async () => {
      await app.until('no player and no link', async () => {
        const view = await clipView(app)
        return view.player == null && view.links.length === 0 ? true : undefined
      })
      await pause(SETTLE_MS)
    },
    { ignore: [...QUIET, ...sentencesOf(game)], maxMs: 4000 }
  )
  const after = await clipView(app)
  const shrank = before.bandBottom - after.bandBottom
  expect(shrank, 'the band gave the player its room back').greaterThan(100)
  near("the page's scroll", after.scroll, before.scroll)
  for (const { text } of game.links)
    near(
      `"${text}" moved back up`,
      after.tops[text],
      before.tops[text] - shrank
    )
  near('the glass covers the pills alone', after.glassBottom, after.bandBottom)
}

async function plays(app: PlaysApp, wanted: boolean): Promise<void> {
  await app.until(wanted ? 'playing' : 'paused', async () =>
    (await clipView(app)).video?.paused === !wanted ? true : undefined
  )
}

/**
 * The top middle, the one place a press runs nothing: a mouse's own move
 * shows the controls, so its press anywhere else is a press of one.
 */
const REVEALS = [0.5, 0.12] as const

/** The controls, brought up by a tap that does nothing else. */
async function showControls(app: PlaysApp): Promise<void> {
  // Fading, they still take a tap: one there would move the video.
  await app.until('no controls', async () =>
    (await controls(app)) === 'hidden' ? true : undefined
  )
  await app.m.tapOn({ point: await inPicture(app, ...REVEALS) })
  await app.until('the controls', async () =>
    (await controls(app)) === 'shown' ? true : undefined
  )
}

async function tapPlaysClip(ctx: HarnessContext): Promise<void> {
  if (ctx.surface !== 'web-chromium') {
    await tapPlaysClipOnPhone(ctx)
    return
  }
  const world = await ctx.fixture('recap-game')
  const game = await clipGame(ctx, world, { media: 'recording' })
  const app = await openRecap(ctx, game)
  const still = await openRecap(ctx, game, PHONE, { reducedMotion: true })
  const first = await clipView(app)
  for (const text of game.plain) expect(first.links).not.includes(text)
  expect(first.links).members(game.links.map(({ text }) => text))

  const { link } = await pinned(app, game)
  let open: ClipView | undefined
  await recordScreen(app.m, ctx.runDir, 'clip-web', async () => {
    open = await opens(ctx, app, link, false)
    // The clock in the picture, and the element's own.
    const shows = await app.until("the picture's clock", async () => {
      return await burnedSecond(app)
    })
    expect(shows, 'the clip shows its start').within(
      link.start - 1,
      link.end + 1
    )
    near(
      'the picture and the player agree',
      (await clipView(app)).video!.at,
      shows,
      4
    )
    await app.screenshot('recap-clip-open.png')

    // The text goes on under a player that stays.
    await turnPage(app, 'down')
    const scrolled = await clipView(app)
    expect(scrolled.scroll).greaterThan(open.scroll)
    near('the player stays', scrolled.player!.y, open.player!.y)
    expect(scrolled.tops[link.text]).lessThan(open.tops[link.text])

    // The controls ease in on a tap, and out by themselves.
    await app.until('no controls', async () =>
      (await controls(app)) === 'hidden' ? true : undefined
    )
    await checkChange(
      ctx,
      'the controls come and go',
      [{ app, reduced: false }],
      async () => {
        await app.m.tapOn({ point: await inPicture(app, ...REVEALS) })
      },
      async () => {
        await app.until('the controls gone again', async () =>
          (await controls(app)) === 'hidden' ? true : undefined
        )
      },
      { ignore: QUIET, maxMs: 8000 }
    )
    await showControls(app)
    await app.m.tapOn({ point: await inPicture(app, 0.5, 0.5) })
    await plays(app, false)
    await showControls(app)
    await app.m.tapOn({ point: await inPicture(app, 0.5, 0.5) })
    await plays(app, true)
    const { muted } = (await clipView(app)).video!
    for (const wanted of [!muted, muted]) {
      await showControls(app)
      await app.m.tapOn({ point: await inPicture(app, 0.09, 0.14) })
      await app.until('the sound turned', async () =>
        (await clipView(app)).video?.muted === wanted ? true : undefined
      )
    }
    // A hold on the right is slow motion, while it lasts.
    const at = await inPicture(app, 0.88, 0.7)
    let slowest = 1
    const held = app.m.dragAndDrop({
      from: { point: at },
      to: { point: at },
      holdDuration: 2300,
      duration: 1
    })
    for (let turn = 0; turn < 20; turn++) {
      await pause(120)
      slowest = Math.min(slowest, (await clipView(app)).video?.rate ?? 1)
    }
    await held
    expect(slowest, 'slow motion').lessThan(1)
    await app.until('its own pace again', async () =>
      (await clipView(app)).video?.rate === 1 ? true : undefined
    )

    // It stops at its end, and a press of play starts it again.
    await app.until(
      "the clip's end",
      async () => {
        const { video } = await clipView(app)
        return video?.paused === true && video.at >= link.end - 0.5
          ? true
          : undefined
      },
      120_000
    )
    expect((await clipView(app)).video!.at).lessThan(link.end + 2)
    await showControls(app)
    await app.m.tapOn({ point: await inPicture(app, 0.5, 0.5) })
    await playsFrom(app, { start: link.start, end: link.start + 8 })

    // Another sentence takes the player over.
    const other = (await linksInView(app, game.links)).find(
      ({ text }) => text !== link.text
    )
    if (other == null) expect.fail('no other linked sentence is in view')
    await tapSentence(app, other.text)
    await playsFrom(app, other)
    await pause(SETTLE_MS)
  })

  await recordScreen(app.m, ctx.runDir, 'clip-closes', async () => {
    await closesAsItsVideoGoes(ctx, app, game, false)
    await setVideoHidden(ctx, game.videoId, false)
    await app.until('the links back', async () =>
      (await clipView(app)).links.length === game.links.length
        ? true
        : undefined
    )
    // At the page's end, closing does not pull the page up.
    for (let turn = 0; turn < 20; turn++) {
      const { scroll, scrollEnd } = await clipView(app)
      if (scrollEnd - scroll < 1) break
      await turnPage(app, 'down')
      await turnPage(app, 'down')
    }
    const last = (await linksInView(app, game.links)).at(-1)
    if (last == null) expect.fail('no linked sentence at the end of the page')
    await opens(ctx, app, last, false)
    await closesAsItsVideoGoes(ctx, app, game, false)

    // Another section takes the article away, and its player with it.
    await setVideoHidden(ctx, game.videoId, false)
    await app.until('the links again', async () =>
      (await clipView(app)).links.length === game.links.length
        ? true
        : undefined
    )
    await tapSentence(app, last.text)
    await playsFrom(app, last)
    await app.choose('Videos')
    await app.until('the player gone', async () =>
      (await clipView(app)).player == null ? true : undefined
    )
    await pause(SETTLE_MS)
  })

  // With Reduce Motion the same comes and goes with nothing sliding.
  await still.until('the links', async () =>
    (await clipView(still)).links.length > 0 ? true : undefined
  )
  const quiet = await pinned(still, game)
  await opens(ctx, still, quiet.link, true)
  await closesAsItsVideoGoes(ctx, still, game, true)
  await ctx.checkpoint('closed', { expect: [{ text: 'Box score' }] }, still.m)
}

/**
 * Scrolls until the pills are pinned and a linked sentence is well in view:
 * the first there, clear of a player that is `open`, or, from the page's end,
 * the article's last.
 */
async function pinnedOnPhone(
  phone: ClipPhone,
  game: ClipGame,
  { fromEnd = false, open = false } = {}
): Promise<LinkedSentence> {
  const under = 40 * phone.scale + (open ? openedBy(phone) : 0)
  const last = game.links[game.links.length - 1]
  let lastAt: number | undefined
  for (let turn = 0; turn < 10; turn++) {
    await scrollPage(phone, fromEnd ? 0.45 : 0.3)
    const nodes = await rested(phone)
    const pills = pillsOf(nodes)
    if (fromEnd) {
      // The page has come to its end when a swipe moves it no further.
      const at = paragraph(nodes, last.text)?.y
      if (at != null && at === lastAt) return last
      lastAt = at
      continue
    }
    const link = game.links.find(({ text }) => {
      const at = paragraph(nodes, text)
      return (
        at != null &&
        at.y > pills.y + pills.height + under &&
        at.y < phone.height * 0.78
      )
    })
    // Pinned, they stand right under the header.
    if (link != null && pills.y < phone.height * 0.2) return link
  }
  return expect.fail('no linked sentence came into view under pinned pills')
}

/** The clip on screen, read off its picture, near where it starts. */
async function clockShows(
  phone: ClipPhone,
  link: { start: number; end: number },
  name: string,
  box = async () => pictureUnder(phone, pillsOf(await nodesOf(phone)))
): Promise<number> {
  const deadline = Date.now() + 45_000
  let read: number | undefined
  for (let turn = 0; Date.now() < deadline; turn++) {
    read = await secondOnScreen(phone, await box(), `${name}-${turn}`)
    if (read != null && read >= link.start - 1 && read <= link.end + 1)
      return read
    await pause(500)
  }
  return expect.fail(
    `the picture's clock never showed ${link.start} s; last read ${read}`
  )
}

async function tapPlaysClipOnPhone(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('recap-game')
  const game = await clipGame(ctx, world, { media: 'test-pattern' })
  const phone = await openRecapPhone(ctx, world, game.id)
  await articleShown(phone, game.document.headline)
  const name =
    ctx.surface === 'ios-app'
      ? 'clip-ios'
      : ctx.surface === 'android-app'
        ? 'clip-android'
        : 'clip-safari'
  const placeOf = async (text: string): Promise<number> => {
    const at = paragraph(await rested(phone), text)
    if (at == null) expect.fail(`"${text}" left the screen`)
    return at.y
  }
  const near = (what: string, got: number, wanted: number): void => {
    expect(
      Math.abs(got - wanted) / phone.scale,
      `${what}: ${got}, not ${wanted}`
    ).lessThan(6)
  }
  await recordScreen(phone.m, ctx.runDir, name, async () => {
    const link = await pinnedOnPhone(phone, game)
    const before = await placeOf(link.text)
    await tapParagraph(phone, link.text)
    await clockShows(phone, link, `${name}-start`)
    const opened = await placeOf(link.text)
    near('the text moved by the player', opened, before + openedBy(phone))

    // The text scrolls under a player that stays: its clock still reads there.
    await scrollPage(phone, 0.15)
    expect(await placeOf(link.text)).lessThan(opened)
    await clockShows(phone, link, `${name}-scrolled`)

    // At the clip's end the picture stands still.
    await pause((link.end - link.start + 3) * 1000)
    const ended = await clockShows(phone, link, `${name}-end`)
    await pause(2000)
    const later = await clockShows(phone, link, `${name}-ended`)
    expect(Math.abs(later - ended), 'it stopped at its end').lessThan(0.1)
    expect(ended).within(link.end - 1, link.end + 1.5)

    // Its video goes: the player closes over an article that stays.
    const open = await placeOf(link.text)
    await setVideoHidden(ctx, game.videoId, true)
    await pause(2500)
    near(
      'the text moved back up',
      await placeOf(link.text),
      open - openedBy(phone)
    )

    // And again with the page at its end, which is not pulled up.
    await setVideoHidden(ctx, game.videoId, false)
    await pause(2500)
    for (let turn = 0; turn < 6; turn++) await scrollPage(phone, 0.5)
    const last = await pinnedOnPhone(phone, game, { fromEnd: true })
    const resting = await placeOf(last.text)
    await tapParagraph(phone, last.text)
    await clockShows(phone, last, `${name}-last`)
    await setVideoHidden(ctx, game.videoId, true)
    await pause(2500)
    near('the page stays at its end', await placeOf(last.text), resting)
  })
  await ctx.checkpoint('closed', { expect: [{ text: 'Box score' }] }, phone.m)
}

/**
 * The player beside the text of a phone on its side, then under the pills. In
 * a browser: the apps hold a phone's own screens upright.
 */
async function sideways(ctx: HarnessContext): Promise<void> {
  only(ctx, 'web-chromium')
  const world = await ctx.fixture('recap-game')
  const game = await clipGame(ctx, world, { media: 'recording' })
  const app = await openRecap(ctx, game, SHORT)
  await recordScreen(app.m, ctx.runDir, 'clip-sideways', async () => {
    const link = await scrolledInShort(app, game)
    const before = await clipView(app)
    await checkChange(
      ctx,
      'a clip sideways',
      [{ app, reduced: false }],
      async () => {
        await tapSentence(app, link.text)
      },
      async () => {
        await playsFrom(app, link)
      },
      { ignore: QUIET, maxMs: 4000 }
    )
    const beside = await clipView(app)
    const { player } = beside
    if (player == null) expect.fail('no player beside the text')
    expect(player.h, 'tall enough to watch').greaterThanOrEqual(149)
    expect(
      player.x + player.w,
      'left of the text, where Videos has it'
    ).lessThan(await leftOf(app, link.text))
    near('no text moves', beside.tops[link.text], before.tops[link.text])
    await turnPage(app, 'down')
    const scrolled = await clipView(app)
    expect(scrolled.scroll, 'the text scrolled').greaterThan(beside.scroll)
    near('the player stays', scrolled.player!.y, player.y)

    // Upright again, it is under the pills, at the same moment.
    const left = (await clipView(app)).video!.at
    await app.web.resize(PHONE)
    const upright = await playsFrom(app, { start: left, end: link.end })
    await pause(SETTLE_MS)
    const under = await clipView(app)
    expect(upright.video!.at, 'the same moment').within(left - 0.5, link.end)
    near(
      'the player is under the pills',
      under.player!.y - under.pillsBottom,
      8,
      12
    )
    near('as wide as the column', under.player!.w, under.player!.h * (16 / 9))
  })
  await ctx.checkpoint('upright', { expect: [{ text: 'Recap' }] }, app.m)
}

/** Where a sentence starts, from the window's left. */
async function leftOf(app: PlaysApp, text: string): Promise<number> {
  return await app.web.page.evaluate((wanted: string) => {
    const link = Array.from(
      document.querySelectorAll('[data-testid="recap-article"] [role="link"]')
    ).find(node => node.textContent === wanted)
    return link == null ? -1 : link.getBoundingClientRect().left
  }, text)
}

/** Another sentence takes the player over; leaving the section stops it. */
async function switchClip(ctx: HarnessContext): Promise<void> {
  only(ctx, 'web-chromium')
  const world = await ctx.fixture('recap-game')
  const game = await clipGame(ctx, world, { media: 'recording' })
  const app = await openRecap(ctx, game)
  await pinned(app, game)
  const [one, two] = await linksInView(app, game.links)
  if (two == null) expect.fail('two linked sentences are not in view')
  await tapSentence(app, one.text)
  await playsFrom(app, one)
  await pause(SETTLE_MS)
  const open = await clipView(app)
  await checkChange(
    ctx,
    'another clip',
    [{ app, reduced: false }],
    async () => {
      await tapSentence(app, two.text)
    },
    async () => {
      await playsFrom(app, two)
    },
    { ignore: QUIET, maxMs: 4000 }
  )
  const next = await clipView(app)
  near('the player keeps its height', next.player!.h, open.player!.h)
  near('and its place', next.player!.y, open.player!.y)
  near('the text stays', next.tops[two.text], open.tops[two.text])
  const shows = await app.until(
    "the second clip's clock",
    async () => await burnedSecond(app)
  )
  expect(shows).within(two.start - 1, two.end + 1)

  /** Notes, in the page, the last film to leave and whether it was playing. */
  const watchFilm = async (): Promise<void> => {
    await app.web.page.evaluate(() => {
      const film = document.querySelector('[data-testid="recap-player"] video')
      ;(window as unknown as { film: Element | null }).film = film
    })
  }
  const filmStopped = async (): Promise<boolean> =>
    await app.web.page.evaluate(() => {
      const { film } = window as unknown as { film: HTMLVideoElement | null }
      return film == null ? false : film.paused
    })
  for (const section of ['Box score', 'Videos']) {
    await watchFilm()
    await app.choose(section)
    await app.until(`the clip stopped for ${section}`, async () =>
      (await filmStopped()) ? true : undefined
    )
    await app.until('the player gone', async () =>
      (await clipView(app)).player == null ? true : undefined
    )
    if (section === 'Videos') break
    await app.choose('Recap')
    await pinned(app, game)
    const [again] = await linksInView(app, game.links)
    await tapSentence(app, again.text)
    await playsFrom(app, again)
  }
  await ctx.checkpoint('left', { expect: [{ text: 'Videos' }] }, app.m)
}

/**
 * The media is held by the stack's fault server after the clip's first
 * segment: it plays that and stops, as on a cut line, and plays on by itself
 * once the media comes again.
 */
async function recovers(ctx: HarnessContext): Promise<void> {
  only(ctx, 'web-chromium', 'web-safari-ios')
  const { setFault } = ctx.stack
  if (setFault == null)
    throw new BlockedError('needs a stack whose fault server can be set')
  const world = await ctx.fixture('recap-game')
  const safari = ctx.surface === 'web-safari-ios'
  const game = await clipGame(ctx, world, {
    media: safari ? 'test-pattern' : 'recording'
  })
  // Long enough to be cut and to go on.
  const long = [...game.links]
    .sort((a, b) => b.end - b.start - (a.end - a.start))
    .slice(0, 3)
  if (safari) {
    await recoversInSafari(ctx, world, game, setFault)
    return
  }
  const app = await openRecap(ctx, game)
  const stalled = async (): Promise<number> => {
    let last = -1
    let since = Date.now()
    return await app.until(
      'the picture to stand still',
      async () => {
        const at = (await clipView(app)).video?.at ?? -1
        if (at !== last) {
          last = at
          since = Date.now()
        }
        return at > 0 && Date.now() - since > 1500 ? at : undefined
      },
      60_000
    )
  }
  const goesOn = async (from: number): Promise<void> => {
    await app.until(
      `playing on from ${from.toFixed(1)} s`,
      async () => {
        const { video, message } = await clipView(app)
        return message == null && video != null && video.at > from + 0.5
          ? true
          : undefined
      },
      60_000
    )
    expect((await clipView(app)).video!.at, 'the same moment').lessThan(
      from + 12
    )
  }
  await recordScreen(app.m, ctx.runDir, 'clip-recovers', async () => {
    try {
      for (const [index, cut] of [2_000, 20_000].entries()) {
        await setFault('frozen-video')
        await openLinked(app, long[index])
        const at = await stalled()
        await pause(cut)
        await setFault(null)
        await goesOn(at)
        await pause(1500)
        expect((await clipView(app)).message).equals(null)
      }
      // Paused by the viewer in a cut, it stays paused after it.
      await setFault('frozen-video')
      await openLinked(app, long[2])
      await stalled()
      await showControls(app)
      await app.m.tapOn({ point: await inPicture(app, 0.5, 0.5) })
      const before = (await clipView(app)).video!
      await pause(5000)
      await setFault(null)
      await pause(8000)
      const after = await clipView(app)
      expect(after.video?.paused, 'still paused').equals(true)
      near('at the same moment', after.video!.at, before.at, 0.5)
      expect(after.message).equals(null)
    } finally {
      await setFault(null)
    }
  })
  await ctx.checkpoint('recovered', { expect: [{ text: 'Box score' }] }, app.m)
}

/** Brings a sentence into view from wherever the page is, and taps it. */
async function openLinked(app: PlaysApp, link: LinkedSentence): Promise<void> {
  for (const direction of ['up', 'down'] as const)
    for (let turn = 0; turn < 15; turn++) {
      const seen = await linksInView(app, [link])
      if (seen.length > 0) {
        await tapSentence(app, link.text)
        await app.until('the player', async () =>
          (await clipView(app)).player == null ? undefined : true
        )
        return
      }
      await turnPage(app, direction)
    }
  expect.fail(`"${link.text}" never came into view`)
}

async function recoversInSafari(
  ctx: HarnessContext,
  world: FixtureManifest,
  game: ClipGame,
  setFault: (fault: string | null) => Promise<void>
): Promise<void> {
  const phone = await openRecapPhone(ctx, world, game.id)
  await articleShown(phone, game.document.headline)
  const box = async (): Promise<ReturnType<typeof pictureUnder>> =>
    pictureUnder(phone, pillsOf(await nodesOf(phone)))
  try {
    let opened = false
    for (const cut of [2_000, 20_000]) {
      await setFault('frozen-video')
      const link = await pinnedOnPhone(phone, game, { open: opened })
      opened = true
      await tapParagraph(phone, link.text)
      const at = await clockShows(phone, link, `cut-${cut}`, box)
      await pause(6000 + cut)
      await setFault(null)
      await pause(6000)
      const on = await clockShows(
        phone,
        { start: at, end: link.end },
        `restored-${cut}`,
        box
      )
      expect(on, 'it played on').greaterThan(at)
      await phone.m.assertNotVisible({ text: 'This video is not available.*' })
    }
    // Paused in a cut, it stays paused after it.
    await setFault('frozen-video')
    const link = await pinnedOnPhone(phone, game, { open: true })
    await tapParagraph(phone, link.text)
    await clockShows(phone, link, 'cut-paused', box)
    const centre = await box()
    const middle = `${Math.round(centre.x + centre.width / 2)},${Math.round(centre.y + centre.height / 2)}`
    // The middle pauses at once, its controls showing or not.
    await phone.m.tapOn({ point: middle })
    await pause(5000)
    await setFault(null)
    await pause(6000)
    const held = await clockShows(phone, link, 'paused-restored', box)
    await pause(3000)
    const later = await clockShows(phone, link, 'paused-still', box)
    expect(Math.abs(later - held), 'still paused').lessThan(0.1)
  } finally {
    await setFault(null)
  }
}

/** The camera's recording is ready under a reader: its sentences turn into links. */
async function videoTurnsReady(ctx: HarnessContext): Promise<void> {
  only(ctx, 'web-chromium')
  const world = await ctx.fixture('recap-game')
  const game = await clipGame(ctx, world, {
    game: 'filming',
    media: 'recording',
    live: true
  })
  const app = await openRecap(ctx, game)
  const still = await openRecap(ctx, game, PHONE, { reducedMotion: true })
  const short = await openRecap(ctx, game, SHORT)
  const pages = [
    { app, reduced: false },
    { app: still, reduced: true, ignore: STRIP },
    { app: short, reduced: false }
  ]
  const before = new Map<PlaysApp, ClipView>()
  for (const page of [app, still, short]) {
    const view = await clipView(page)
    expect(view.links, 'plain sentences').deep.equals([])
    before.set(page, view)
    await page.web.page.evaluate(() => {
      ;(window as unknown as { kept: boolean }).kept = true
    })
  }
  const [first] = game.links
  for (const page of [app, still]) await watchCopies(page, first.text)
  const linked = async (page: PlaysApp): Promise<void> => {
    await page.until('the links', async () =>
      (await clipView(page)).links.length === game.links.length
        ? true
        : undefined
    )
    await pause(SETTLE_MS)
  }
  await recordScreen(app.m, ctx.runDir, 'recap-links-arrive', async () => {
    await checkChange(
      ctx,
      'the sentences turn into links',
      pages,
      async () => {
        await setVideoStatus(ctx, game.videoId, 'ready')
      },
      linked,
      { ignore: [...QUIET, ...sentencesOf(game)], maxMs: 4000 }
    )
    for (const page of [app, still]) {
      const crossing = (await copiesSeen(page)).filter(
        copies => copies.length === 2
      )
      const fading = crossing.map(copies => Math.min(...copies))
      expect(
        fading.filter(opacity => opacity > 0.03 && opacity < 0.97).length,
        'frames of the plain sentence fading'
      ).greaterThan(0)
      expect(
        fading.every((opacity, at) => at === 0 || opacity <= fading[at - 1]),
        `it only fades: ${fading.join(', ')}`
      ).equals(true)
      expect(
        crossing.filter(copies => Math.max(...copies) < 0.99),
        'frames with no solid copy'
      ).deep.equals([])
      const view = await clipView(page)
      for (const { text } of game.links)
        near(`"${text}" stays`, view.tops[text], before.get(page)!.tops[text])
    }
    // The short window's article is in the column beside the player's place.
    expect(await short.testIds(/^recap-columns$/)).deep.equals([
      'recap-columns'
    ])
    for (const page of [app, still, short])
      expect(
        await page.web.page.evaluate(
          () => (window as unknown as { kept?: boolean }).kept === true
        ),
        'never reloaded'
      ).equals(true)

    const { link } = await pinned(app, game)
    await opens(ctx, app, link, false)
    await closesAsItsVideoGoes(ctx, app, game, false)
  })
  await setVideoHidden(ctx, game.videoId, false)
  await linked(short)
  // Beside the text, the player only fades: no text moves.
  const link = await scrolledInShort(short, game)
  const column = await clipView(short)
  await checkChange(
    ctx,
    'a clip beside the text',
    [{ app: short, reduced: false }],
    async () => {
      await tapSentence(short, link.text)
    },
    async () => {
      await playsFrom(short, link)
    },
    { ignore: QUIET, maxMs: 4000 }
  )
  const beside = await clipView(short)
  expect(beside.player!.h, 'tall enough to watch').greaterThanOrEqual(149)
  near('no text moves', beside.tops[link.text], column.tops[link.text])
  near('the page stays', beside.scroll, column.scroll)
  await short.screenshot('recap-clip-short.png')
  await ctx.checkpoint('beside', { expect: [{ text: 'Recap' }] }, short.m)
}

/** Scrolls a short window until a linked sentence is in the middle of it. */
async function scrolledInShort(
  app: PlaysApp,
  game: ClipGame
): Promise<LinkedSentence> {
  for (let turn = 0; turn < 15; turn++) {
    await turnPage(app, 'down')
    const { tops, links } = await clipView(app)
    const link = game.links.find(
      ({ text }) =>
        links.includes(text) &&
        tops[text] > 160 &&
        tops[text] < SHORT.height - 90
    )
    if (link != null) return link
  }
  return expect.fail('no linked sentence in the short window')
}

const phone = (needs: string): SurfaceNeeds => ({
  devices: [{ role: 'phone', needs: [needs], simulator: 'never' }]
})

export default defineHarness({
  id: 'playback/recap/pinned-clip',
  title:
    "A recap's sentence plays its play in a video under the pills while the text scrolls",
  kind: 'e2e',
  covers: [
    'src/app/screens/RecapPlayer.tsx',
    'src/app/screens/RecapPeg.tsx',
    'src/app/screens/RecapPeg.native.tsx',
    'src/app/screens/recapPegProps.ts',
    'src/app/screens/GameRecapSection.tsx',
    'src/app/screens/useGameRecap.ts',
    'src/app/screens/GameScreen.tsx',
    'src/app/player/PictureState.tsx',
    'src/app/player/PlayerSurface.tsx',
    'src/app/player/ZoneIcons.tsx',
    'src/app/components/PinnedBands.tsx',
    'src/app/components/usePinnedHead.ts',
    'src/app/components/usePinnedHead.native.ts',
    'src/app/components/scrollAnchoring.ts',
    'src/server/recap/clips.ts'
  ],
  stack: 'isolated',
  fixtures: ['recap-game'],
  // It cuts the stack's media, and holds the one model stand-in.
  exclusive: true,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['video'], codecs: ['h264'] }
    },
    // A phone's own decoder plays the HEVC pattern: never a simulator.
    'web-safari-ios': phone('ios-phone'),
    'ios-app': phone('ios-phone'),
    'android-app': phone('android-phone')
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 15,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'tap-plays-clip': tapPlaysClip,
    sideways,
    'switch-clip': switchClip,
    recovers,
    'video-turns-ready': videoTurnsReady
  }
})
