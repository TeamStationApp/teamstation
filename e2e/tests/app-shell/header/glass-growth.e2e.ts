import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import type { Web } from '../../../core/webReads'
import {
  carriedIn,
  expectFrame,
  GLASS_IDS,
  type GlassFrame,
  type GlassKind,
  grownOf,
  pinAtOf,
  pinned,
  placedIn,
  SLACK
} from '../../../rigs/app/glassGrowth'
import { prove } from '../../../rigs/app/keyboardDock'
import { PLAYER_NAME, TEAM_NAME } from '../../../rigs/people/pinnedHeadLogic'

/**
 * The header's glass grows down over a pinned pill band with the scroll, in
 * Chromium: on the team page of the `team-schedule` world, the pane from the
 * top of the screen keeps its lower edge at the header's until the band is a
 * band-height from it, then follows the scroll 1:1 to the band's lower edge
 * at the pin, and back. While it has grown the shell's header draws no
 * material and no lower line of its own; a screen pushed over the pinned band
 * has the normal header, and Back gives the glass to the band again. On a
 * wide window the header keeps its glass and line over the sidebar, beside
 * the scene's pane. A sticky section (`StickySectionLayout`: the division page
 * and the umpire schedule of the `long-lists` world) grows the same glass
 * over its whole sticky stack.
 *
 * Each scenario seeds its world and signs its person in through the password
 * form. Mason sets the page's scroll, and `web` only reads where things are.
 * The phones' scenarios are `app-shell/header/glass-growth-phone` (the
 * sticky sections) and `app-shell/header/glass-growth-ios` (the pinned band,
 * recorded).
 */

const PHONE = { width: 393, height: 852 }
const DESKTOP = { width: 1440, height: 900 }
/** The browser's scroll step, in CSS pixels. */
const STEP = 4

/**
 * A window of `size` on the stack, `role` of `world` signed in through the
 * password form, at `path`, once its band (or sticky section) is drawn.
 */
async function openWeb(
  ctx: HarnessContext,
  size: { width: number; height: number },
  role: string,
  path: string,
  kind: GlassKind = 'band'
): Promise<WebSession> {
  const session = await ctx.browser(
    size,
    size === PHONE ? { touch: size } : undefined
  )
  const { m } = session
  await m.openLink({ link: `${ctx.stack.origin}/` })
  await ctx.signIn(role, m)
  await m.openLink({ link: `${ctx.stack.origin}${path}` })
  await until(
    kind === 'sticky' ? 'the sticky section' : 'the team’s pills',
    async () => ((await webFrame(session, kind)) == null ? undefined : true)
  )
  return session
}

/** Polls `read` until it answers, for at most 30 s. */
async function until<T>(
  what: string,
  read: () => Promise<T | undefined>
): Promise<T> {
  const end = Date.now() + 30000
  for (;;) {
    const value = await read()
    if (value != null) return value
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}

const teamPath = (world: FixtureManifest, query = ''): string =>
  `/teams/${world.ids.normalTeam}${query}`

/** A web frame, and what the header draws in it. */
interface WebFrame extends GlassFrame {
  /** The header's backdrop filter, `none` while it is bare. */
  headerFilter: string
  /** The header's lower border, in pixels. */
  headerLine: number
  /** Whether the pane holds the glass and its line. */
  paneGlass: boolean
  /** The pane's line: its lower edge. */
  lineBottom: number | null
  /** The pane's left and right as the scene clips it, and the header's. */
  paneLeft: number
  paneRight: number
  headerRight: number
  /** The header's glass over the sidebar, while it is bare: its box and line. */
  sidebar: {
    left: number
    right: number
    bottom: number
    lineBottom: number
    filter: string
  } | null
  /** The umpire schedule's stack: tabs, Chat and the column headers. */
  umpire: {
    tabsTop: number
    chatTop: number
    columnsBottom: number
  } | null
}

/**
 * Plain JavaScript inside the page: the spec is compiled by sucrase, which
 * would turn `??` and `?.` into helpers the page does not have.
 */
async function webFrame(
  web: Web,
  kind: GlassKind = 'band'
): Promise<WebFrame | undefined> {
  const ids = GLASS_IDS[kind]
  const read = await web.web.evaluate(function (ids: {
    bands: string[]
    pane: string
  }) {
    const header = document.querySelector('[data-testid="app-header"]')
    if (header === null) return null
    // The band on show: a covered scene's is hidden.
    const bands = Array.from(
      document.querySelectorAll(
        ids.bands
          .map(function (id) {
            return '[data-testid="' + id + '"]'
          })
          .join(', ')
      )
    ).filter(function (band) {
      const rect = band.getBoundingClientRect()
      let node: Element | null = band
      while (node !== null) {
        const style = getComputedStyle(node)
        if (style.visibility === 'hidden' || style.display === 'none')
          return false
        node = node.parentElement
      }
      return rect.height > 0 && rect.bottom > 0
    })
    if (bands.length === 0) return null
    const band = bands[0]
    const pane = band.querySelector('[data-testid="' + ids.pane + '"]')
    if (pane === null) return null
    const h = header.getBoundingClientRect()
    const b = band.getBoundingClientRect()
    const p = pane.getBoundingClientRect()
    // The pane reaches past the band, and the scene's scroller clips it:
    // what shows is the two's overlap.
    let scroller: Element | null = band
    while (
      scroller !== null &&
      !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)
    )
      scroller = scroller.parentElement
    const clip =
      scroller === null
        ? { left: -Infinity, right: Infinity }
        : scroller.getBoundingClientRect()
    const hs = getComputedStyle(header)
    // Layers a handback fades are kept once drawn and hidden by their
    // opacity: shown is opaque, at rest.
    const shown = function (node: Element | null): boolean {
      return node !== null && parseFloat(getComputedStyle(node).opacity) > 0.99
    }
    const paneGlass = pane.children.length > 1 && shown(pane)
    const line = paneGlass ? pane.children[1].getBoundingClientRect() : null
    const headerLine = header.querySelector('[data-testid="app-header-line"]')
    const strip = header.querySelector(
      '[data-testid="app-header-sidebar-glass"]'
    )
    let sidebar = null
    if (strip !== null && shown(strip.parentElement)) {
      const s = strip.getBoundingClientRect()
      const stripLine = strip.firstElementChild
      sidebar = {
        left: s.left,
        right: s.right,
        bottom: s.bottom,
        lineBottom:
          stripLine === null ? -1 : stripLine.getBoundingClientRect().bottom,
        filter: getComputedStyle(strip).backdropFilter
      }
    }
    const stack = band.querySelector('[data-testid="umpire-sticky-stack"]')
    let umpire = null
    if (stack !== null) {
      const tabs = stack.querySelector('[aria-label="Umpire pages"]')
      const chat = stack.querySelector('[data-testid="umpire-chat"]')
      const columns = stack.querySelector('[data-testid="umpire-table-header"]')
      umpire = {
        tabsTop: tabs === null ? -1 : tabs.getBoundingClientRect().top,
        chatTop: chat === null ? -1 : chat.getBoundingClientRect().top,
        columnsBottom:
          columns === null ? -1 : columns.getBoundingClientRect().bottom
      }
    }
    return {
      headerBottom: h.bottom,
      headerRight: h.right,
      paneTop: p.top,
      paneBottom: p.bottom,
      paneLeft: Math.max(p.left, clip.left),
      paneRight: Math.min(p.right, clip.right),
      bandTop: b.top,
      bandBottom: b.bottom,
      headerFilter: hs.backdropFilter,
      headerLine:
        shown(headerLine) && headerLine !== null
          ? headerLine.getBoundingClientRect().height
          : 0,
      paneGlass,
      lineBottom: line === null ? null : line.bottom,
      sidebar,
      umpire
    }
  }, ids)
  return read ?? undefined
}

/**
 * Scrolls the page that holds the band to `y`, then waits out its last
 * scroll event: react-native-web passes on at most one every 16ms, and the
 * last of a run 100ms after it.
 */
async function scrollTo(
  session: WebSession,
  y: number,
  kind: GlassKind = 'band'
): Promise<void> {
  await session.m.evalBrowserScript({
    script: `(function () {
      var band = document.querySelector('[data-testid="${GLASS_IDS[kind].bands[0]}"]')
      var node = band
      while (node && !/(auto|scroll)/.test(getComputedStyle(node).overflowY))
        node = node.parentElement
      if (node) node.scrollTop = ${y}
    })()`
  })
  await session.web.evaluate(async () => {
    await new Promise<void>(resolve => {
      setTimeout(() => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            resolve()
          })
        })
      }, 150)
    })
  })
}

/**
 * Samples, every frame for two seconds, the strongest opacity of any pill
 * band's pane that holds glass, and the header's line's opacity: a handback
 * started meanwhile is seen fading, or swapping in one frame.
 */
async function sampleHandback(web: Web): Promise<void> {
  await web.web.evaluate(function () {
    const samples: { pane: number[]; line: number[] } = { pane: [], line: [] }
    ;(window as unknown as { handback: typeof samples }).handback = samples
    const end = performance.now() + 2000
    const step = function (): void {
      let pane = 0
      document
        .querySelectorAll('[data-testid="pill-band-glass"]')
        .forEach(function (node) {
          if (node.children.length > 1)
            pane = Math.max(pane, parseFloat(getComputedStyle(node).opacity))
        })
      const line = document.querySelector('[data-testid="app-header-line"]')
      samples.pane.push(Math.round(pane * 100) / 100)
      samples.line.push(
        line === null
          ? -1
          : Math.round(parseFloat(getComputedStyle(line).opacity) * 100) / 100
      )
      if (performance.now() < end) requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  })
}

/** What `sampleHandback` saw, once its two seconds are up. */
async function handbackSamples(
  web: Web
): Promise<{ pane: number[]; line: number[] }> {
  await new Promise(resolve => setTimeout(resolve, 2100))
  return await web.web.evaluate(function () {
    return (
      window as unknown as { handback: { pane: number[]; line: number[] } }
    ).handback
  })
}

/**
 * Who holds the header's glass in `frame`: the band from a band-height before
 * its pane grows, the header further out, and either within a unit of where
 * the band takes it. Further out than three travels the pane is hidden and
 * held still wherever it is (`placedIn`), so its box below the header there
 * is not growth.
 */
function glassHolder(
  frame: WebFrame,
  pinAt: number
): 'band' | 'header' | 'either' {
  const grown =
    placedIn(frame, pinAt) && frame.paneBottom > frame.headerBottom + 0.5
  const carried = carriedIn(frame, pinAt)
  if (grown || carried) return 'band'
  const near = carriedIn(
    { ...frame, bandTop: frame.bandTop - 2 * SLACK },
    pinAt
  )
  return near ? 'either' : 'header'
}

/**
 * One web frame's header: bare with no line while the band carries the
 * glass (from a band-height before the pane grows), its own glass and line
 * otherwise, and exactly one line either way. Within a unit of where the
 * band takes it, either.
 */
function expectHandover(frame: WebFrame, what: string, pinAt: number): void {
  const holder = glassHolder(frame, pinAt)
  if (holder === 'either') return
  if (holder === 'band') {
    expect(frame.paneGlass, `${what}: the pane holds the glass`).equals(true)
    expect(frame.headerFilter, `${what}: the header draws no glass`).equals(
      'none'
    )
    expect(frame.headerLine, `${what}: the header draws no line`).equals(0)
    expect(
      Math.abs((frame.lineBottom ?? -1) - frame.paneBottom),
      `${what}: the pane’s line is at its lower edge`
    ).lte(0.5)
  } else {
    expect(frame.paneGlass, `${what}: the pane is empty`).equals(false)
    expect(frame.headerFilter, `${what}: the header’s own glass`).not.equals(
      'none'
    )
    expect(frame.headerLine, `${what}: the header’s own line`).equals(1)
  }
}

/** Steps from the top to past the pin and back, checking every frame. */
async function stepThrough(
  ctx: HarnessContext,
  session: WebSession,
  shots: boolean,
  kind: GlassKind = 'band'
): Promise<{ pinAt: number; frames: number; top: WebFrame }> {
  await scrollTo(session, 0, kind)
  const rest = (await webFrame(session, kind))!
  const pinAt = pinAtOf(rest)
  expect(pinAt, 'the band starts below the header').greaterThan(0)
  const band = rest.bandBottom - rest.bandTop
  let frames = 0
  let half = false
  const check = async (y: number): Promise<WebFrame> => {
    await scrollTo(session, y, kind)
    const frame = (await webFrame(session, kind))!
    expectFrame(frame, pinAt, `scroll ${y}`)
    expectHandover(frame, `scroll ${y}`, pinAt)
    frames++
    return frame
  }
  if (shots) await prove(ctx, session.m, 'web-team-glass-grow-0.png')
  const end = pinAt + 3 * STEP
  for (let y = 0; y <= end; y += STEP) {
    const frame = await check(y)
    if (shots && !half && grownOf(frame) >= 0.5) {
      // Halfway: the step that first reaches it, to the step's accuracy.
      expect(grownOf(frame)).lte(0.5 + STEP / band + 0.01)
      await prove(ctx, session.m, 'web-team-glass-grow-50.png')
      half = true
    }
  }
  const top = (await webFrame(session, kind))!
  expect(pinned(top), 'pinned at the end of the steps').equals(true)
  expect(grownOf(top), 'grown to the band’s lower edge').closeTo(1, 0.02)
  if (shots) await prove(ctx, session.m, 'web-team-glass-grow-100.png')
  for (let y = end; y >= 0; y -= STEP) await check(y)
  return { pinAt, frames, top }
}

/**
 * Brings the `long-lists` league's umpire chat to its person, as the
 * server's reconciler does when it hears a league mark: the umpire
 * schedule's stack shows its Chat pill only for a chat the reader is in,
 * and chat takes in only a person who has given their age, which the
 * world's person has not.
 */
async function bringUmpireChat(
  ctx: HarnessContext,
  league: string,
  person: string
): Promise<void> {
  const control = ctx.stack.control
  if (control == null) throw new Error('this stack has no control routes')
  await control.sql(
    `update users set birth_year = 1985, birth_month = 6, age_source = 'self',
       age_set_at = now() where id = $1`,
    [person]
  )
  const has = async (): Promise<boolean> => {
    const { rows } = await control.sql(
      `select 1 from chat_conversations c join chat_members m
         on m.conversation_id = c.id and m.left_at is null
       where c.kind = 'leagueUmpires' and c.scope_type = 'league'
         and c.scope_id = $1 limit 1`,
      [league]
    )
    return rows.length > 0
  }
  if (await has()) return
  await control.sql(
    `insert into chat_dirty (scope_type, scope_id) values ('league', $1)`,
    [league]
  )
  await control.sql(`select pg_notify('chat_dirty', '')`)
  for (let i = 0; i < 60; i++) {
    await new Promise(resolve => setTimeout(resolve, 500))
    if (await has()) return
  }
  throw new Error(`league ${league}: its umpire chat never came`)
}

export default defineHarness({
  id: 'app-shell/header/glass-growth',
  title:
    'The header’s glass grows down over a pinned pill band with the scroll, and hands its line over',
  kind: 'e2e',
  covers: [
    'src/app/App.tsx',
    'src/app/components/AppHeader.tsx',
    'src/app/components/GlassView.tsx',
    'src/app/components/PinnedBands.tsx',
    'src/app/components/pinnedGlass.ts',
    'src/app/components/pinnedHead.ts',
    'src/app/components/sceneTop.ts',
    'src/app/components/StickySectionLayout.tsx',
    'src/app/components/usePinnedHead.ts',
    'src/app/navigation/sceneSlot.tsx'
  ],
  stack: 'isolated',
  fixtures: ['team-schedule', 'long-lists'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: ['layout-shift', 'hidden-element', 'blank-screen'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'pinned-band-phone': async ctx => {
      const world = await ctx.fixture('team-schedule')
      const session = await openWeb(ctx, PHONE, 'member', teamPath(world))
      const { frames } = await stepThrough(ctx, session, true)
      await scrollTo(session, 400)
      await ctx.checkpoint('pinned', {
        expect: [{ text: TEAM_NAME }, { id: 'pill-band-glass' }]
      })
      expect(frames).greaterThan(20)
    },

    'push-while-pinned-phone': async ctx => {
      const world = await ctx.fixture('team-schedule')
      const session = await openWeb(
        ctx,
        PHONE,
        'member',
        teamPath(world, '?tab=team')
      )
      const { m } = session
      await scrollTo(session, 0)
      const pinAt = pinAtOf((await webFrame(session))!)
      await scrollTo(session, pinAt + 40)
      const pinnedFrame = (await webFrame(session))!
      expect(pinned(pinnedFrame), 'the team’s pills pinned').equals(true)
      expectHandover(pinnedFrame, 'pinned on the team', pinAt)
      expect(pinnedFrame.paneGlass).equals(true)
      // A player pushed over the pinned band: the header is the normal one.
      await m.tapOn({ text: `${PLAYER_NAME}.*` })
      await until('the player’s page', async () =>
        new URL(await session.web.url()).pathname ===
        `/players/${world.ids.player}`
          ? true
          : undefined
      )
      const player = await until('the player’s band', async () => {
        const frame = await webFrame(session)
        // Once the handback's fade has settled.
        return frame != null &&
          frame.bandTop > frame.headerBottom + 8 &&
          frame.headerLine === 1
          ? frame
          : undefined
      })
      expect(
        player.headerFilter,
        'over the player: the header’s glass'
      ).not.equals('none')
      expect(player.headerLine, 'over the player: the header’s line').equals(1)
      expect(player.paneGlass, 'the player’s band at rest').equals(false)
      await prove(ctx, m, 'web-push-while-pinned-player.png')
      await ctx.checkpoint('player-header', { expect: [{ text: 'Back' }] })
      // Back to the team, still pinned: the band carries the glass again,
      // fading in as the header's line fades out, never in one frame.
      await sampleHandback(session)
      await m.tapOn({ text: 'Back' })
      // The header's filter eases to `none` over the handback (HANDBACK_MS),
      // after the pane already holds the glass: read the frame once it has.
      const back = await until('the team again, bare header', async () => {
        const frame = await webFrame(session)
        return new URL(await session.web.url()).pathname === teamPath(world) &&
          frame != null &&
          pinned(frame) &&
          frame.paneGlass &&
          frame.headerFilter === 'none'
          ? frame
          : undefined
      })
      expectHandover(back, 'back on the pinned team', pinAt)
      expect(back.headerFilter).equals('none')
      const faded = await handbackSamples(session)
      expect(
        faded.pane.some(value => value > 0.05 && value < 0.95),
        `the pane’s glass fades in: ${faded.pane.join(' ')}`
      ).equals(true)
      expect(
        faded.line.some(value => value > 0.05 && value < 0.95),
        `the header’s line fades out: ${faded.line.join(' ')}`
      ).equals(true)
      await prove(ctx, m, 'web-push-while-pinned-back.png')
    },

    'pinned-band-desktop': async ctx => {
      const world = await ctx.fixture('team-schedule')
      const session = await openWeb(ctx, DESKTOP, 'member', teamPath(world))
      await scrollTo(session, 0)
      const rest = (await webFrame(session))!
      const pinAt = pinAtOf(rest)
      expect(rest.sidebar, 'the header’s own glass at rest').equals(null)
      // The scene starts right of the sidebar: so does the pane.
      expect(rest.paneLeft, 'the sidebar beside the scene').greaterThan(100)
      expect(Math.abs(rest.paneRight - rest.headerRight)).lte(0.5)
      let handover: WebFrame | undefined
      for (let y = 0; y <= pinAt + 3 * STEP; y += STEP) {
        await scrollTo(session, y)
        const frame = (await webFrame(session))!
        expectFrame(frame, pinAt, `desktop scroll ${y}`)
        // The strip shows while the band carries the glass, which starts
        // a band-height before the pane grows.
        const holder = glassHolder(frame, pinAt)
        if (holder === 'either') continue
        if (holder === 'header') {
          expect(frame.sidebar, `desktop ${y}: no strip yet`).equals(null)
          continue
        }
        handover ??= frame
        const strip = frame.sidebar
        expect(strip, `desktop ${y}: the sidebar keeps its glass`).not.equals(
          null
        )
        expect(strip!.left).lte(0.5)
        expect(
          Math.abs(strip!.right - frame.paneLeft),
          'the strip meets the pane'
        ).lte(0.5)
        expect(Math.abs(strip!.bottom - frame.headerBottom)).lte(0.5)
        expect(
          Math.abs(strip!.lineBottom - frame.headerBottom),
          'the line over the sidebar at the header’s lower edge'
        ).lte(0.5)
        expect(strip!.filter, 'the strip is glass').not.equals('none')
        expect(frame.headerFilter, 'bare right of it').equals('none')
        expect(frame.headerLine).equals(0)
      }
      expect(handover, 'the glass was handed over').not.equals(undefined)
      // At the handover the two lines are one: the pane's is where the
      // header's was, beside the strip's.
      expect(
        Math.abs((handover!.lineBottom ?? -1) - handover!.sidebar!.lineBottom),
        'one line across the window as the pane takes it'
      ).lte(STEP + 0.5)
      const top = (await webFrame(session))!
      expect(pinned(top)).equals(true)
      await prove(ctx, session.m, 'web-team-pinned-desktop.png')
      await ctx.checkpoint('desktop-pinned', {
        expect: [{ id: 'app-header-sidebar-glass' }]
      })
    },

    'sticky-sections-phone': async ctx => {
      const world = await ctx.fixture('long-lists')
      const session = await openWeb(
        ctx,
        PHONE,
        'person',
        `/divisions/${world.ids.division}?tab=schedule`,
        'sticky'
      )
      const { frames, top, pinAt } = await stepThrough(
        ctx,
        session,
        false,
        'sticky'
      )
      expect(frames).greaterThan(20)
      await scrollTo(session, pinAt + 3 * STEP, 'sticky')
      // Pinned: one pane from the top of the screen to the sections' lower
      // edge, the section clear over it.
      expect(top.paneGlass).equals(true)
      expect(Math.abs((top.lineBottom ?? -1) - top.bandBottom)).lte(0.5)
      await prove(ctx, session.m, 'web-division-sticky-pinned.png')
      await ctx.checkpoint('division-pinned', {
        expect: [{ id: 'sticky-section-glass' }]
      })
    },

    'umpire-stack-phone': async ctx => {
      const world = await ctx.fixture('long-lists')
      await bringUmpireChat(ctx, world.ids.league, world.accounts.person.userId)
      const session = await openWeb(
        ctx,
        PHONE,
        'person',
        `/umpires/${world.ids.league}`,
        'sticky'
      )
      const { frames, top, pinAt } = await stepThrough(
        ctx,
        session,
        false,
        'sticky'
      )
      expect(frames).greaterThan(5)
      await scrollTo(session, pinAt + 3 * STEP, 'sticky')
      // The glass covers the whole stack: the tabs, the Chat pill and the
      // column headers, down to the headers' lower edge.
      const stack = top.umpire
      expect(stack, 'the umpire stack').not.equals(null)
      expect(stack!.tabsTop).gte(top.headerBottom - 0.5)
      expect(stack!.chatTop).gte(top.headerBottom - 0.5)
      expect(Math.abs(top.paneBottom - top.bandBottom)).lte(0.5)
      expect(stack!.columnsBottom).lte(top.paneBottom + 0.5)
      expect(top.paneBottom - stack!.columnsBottom).lte(2)
      expect(top.headerFilter).equals('none')
      await prove(ctx, session.m, 'web-umpire-stack-pinned.png')
      await ctx.checkpoint('umpire-pinned', {
        expect: [{ id: 'umpire-sticky-stack' }]
      })
    }
  }
})
