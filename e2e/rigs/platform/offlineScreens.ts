import { PNG } from 'pngjs'

import { launchAppFresh } from '../../core/cloudPhone'
import type { FixtureAccount } from '../../core/fixtures'
import type { HarnessContext } from '../../core/spec'
import { STILL_MS } from '../../core/typeInto'
import type { GoldenOptions } from '../../core/visual'
import { navTab } from '../app/navTab'
import { appLink, pointAtStack } from '../app/pointAtStack'
import type { Scorer } from '../scoring/scorerSheets'
import { tapPoint } from '../tapPoint'
import { STATUS_BAR_VARIES } from './existingPlayerNative'
import { seedGolden } from './seedMasks'

/**
 * The offline specs' phone: the caller's TeamStation build on the leased
 * iPhone or Android phone, cleared, pointed at the stack and signed in, and
 * the navigation the legacy scenario drove by the hierarchy: tab roots,
 * Home's rows (lifted clear of the floating tab bar), the Schedule, an
 * event, scoring and its sheets. Every step is a maestro-d command.
 */

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface Node {
  type?: string
  id?: string
  text?: string
  accessibilityText?: string
  enabled?: boolean
  bounds?: Rect
  children?: Node[]
}

/** The app kind a phone surface launches. */
export function appKindOf(ctx: HarnessContext): string {
  return ctx.surface === 'ios-app' ? 'teamstation-ios' : 'teamstation-android'
}

const flat = (node: Node): Node[] => [
  node,
  ...(node.children ?? []).flatMap(flat)
]

/** What a node reads, whitespace folded. */
export function label(node: Node): string {
  return (node.accessibilityText ?? node.text ?? '').replace(/\s+/g, ' ').trim()
}

const isButton = (n: Node): boolean => (n.type ?? '').includes('Button')

/**
 * Whether one read of the screen shows the keyboard wholly on a screen
 * `screenHeight` tall and `node` wholly above it. A read soon after the
 * keyboard opens can still give a sheet's frames from before the keyboard
 * lifted it, with the keyboard still sliding in below, and a press there
 * lands on a key (#539).
 */
export function clearOfKeyboard(
  nodes: Node[],
  node: Node,
  screenHeight: number
): boolean {
  const keyboard = nodes.find(n => n.type === 'Keyboard')?.bounds
  const b = node.bounds
  return (
    keyboard != null &&
    b != null &&
    keyboard.y + keyboard.height <= screenHeight &&
    b.y + b.height <= keyboard.y
  )
}

/** Where a read places `node` and the keyboard, to compare reads by. */
const keyboardFrames = (nodes: Node[], node: Node): string =>
  JSON.stringify([node.bounds, nodes.find(n => n.type === 'Keyboard')?.bounds])

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** The fixture's game as Schedule and Home list it. */
export const GAME_TEXT = 'Offline Owls @ Offline Falcons'
export const GAME_ROW = new RegExp(GAME_TEXT)

export class OfflinePhone {
  screen = { width: 0, height: 0 }

  constructor(
    readonly ctx: HarnessContext,
    readonly m: any,
    readonly appId: string,
    readonly platform: 'ios' | 'android',
    readonly account: FixtureAccount
  ) {}

  /** Every node on screen, flattened; notes the screen's size once. */
  async nodes(): Promise<Node[]> {
    const root = (await this.m.hierarchy()) as Node
    const all = flat(root)
    if (this.screen.width === 0) {
      const edge = (pick: (b: Rect) => number): number =>
        all.reduce(
          (most, n) => Math.max(most, n.bounds == null ? 0 : pick(n.bounds)),
          0
        )
      this.screen = {
        width: root.bounds?.width ?? edge(b => b.x + b.width),
        height: root.bounds?.height ?? edge(b => b.y + b.height)
      }
    }
    return all
  }

  onScreen(n: Node): boolean {
    const b = n.bounds
    return (
      b != null &&
      b.width > 0 &&
      b.y + b.height > 0 &&
      b.y < this.screen.height &&
      b.x < this.screen.width &&
      b.x + b.width > 0
    )
  }

  /** Below 82% of the screen: in the floating tab bar. */
  inTabBar = (n: Node): boolean =>
    (n.bounds?.y ?? 0) > this.screen.height * 0.82

  aboveTabBar = (n: Node): boolean =>
    (n.bounds?.y ?? 0) < this.screen.height * 0.82

  /** A row whose middle, where it is tapped, is clear of the tab bar. */
  clearOfTabBar = (n: Node): boolean =>
    (n.bounds?.y ?? 0) + (n.bounds?.height ?? 0) / 2 < this.screen.height * 0.82

  upper =
    (share: number) =>
    (n: Node): boolean =>
      (n.bounds?.y ?? 0) < this.screen.height * share

  async find(
    re: RegExp,
    where: (n: Node) => boolean = () => true
  ): Promise<Node | undefined> {
    return (await this.nodes()).find(
      n =>
        (re.test(label(n)) || re.test(n.id ?? '')) &&
        this.onScreen(n) &&
        where(n)
    )
  }

  async waitFor(
    re: RegExp,
    timeout = 15000,
    where: (n: Node) => boolean = () => true
  ): Promise<Node | undefined> {
    const end = Date.now() + timeout
    do {
      const found = await this.find(re, where).catch(() => undefined)
      if (found != null) return found
      await pause(400)
    } while (Date.now() < end)
    return undefined
  }

  /**
   * A match that has settled above the keyboard: a read shows the keyboard
   * wholly on screen and the match wholly above it (clearOfKeyboard), with
   * both frames as a read at least `stillMs` before gave them. A sheet the
   * keyboard lifts can lag it, so one read of each is not enough (#539).
   * Undefined if none settles in time.
   */
  async waitAboveKeyboard(
    re: RegExp,
    timeout = 30000,
    stillMs = STILL_MS
  ): Promise<Node | undefined> {
    const end = Date.now() + timeout
    // The first read that gave the frames the latest read gives.
    let since: { frames: string; at: number } | undefined
    do {
      const at = Date.now()
      const nodes = await this.nodes().catch(() => [] as Node[])
      const found = nodes.find(
        n =>
          (re.test(label(n)) || re.test(n.id ?? '')) &&
          this.onScreen(n) &&
          clearOfKeyboard(nodes, n, this.screen.height)
      )
      const frames = found == null ? undefined : keyboardFrames(nodes, found)
      if (frames == null) since = undefined
      else if (since?.frames !== frames) since = { frames, at }
      else if (found != null && at - since.at >= stillMs) return found
      await pause(400)
    } while (Date.now() < end)
    return undefined
  }

  /**
   * How long after `since` a hierarchy first no longer held a match: the
   * time that hierarchy was asked for. Undefined when it is still there.
   */
  async gone(
    re: RegExp,
    timeout: number,
    where: (n: Node) => boolean = () => true,
    since = Date.now()
  ): Promise<number | undefined> {
    do {
      const asked = Date.now()
      if ((await this.find(re, where).catch(() => undefined)) == null)
        return asked - since
      await pause(100)
    } while (Date.now() - since < timeout)
    return undefined
  }

  /**
   * Presses the topmost button `name` labels: the last one on screen, as a
   * sheet comes after what it covers. A row behind a sheet can share a
   * button's label (Set Team Rosters' Create Player).
   */
  async tapTopButton(name: RegExp, timeout = 15000): Promise<void> {
    const end = Date.now() + timeout
    for (;;) {
      const button = (await this.nodes())
        .filter(
          n =>
            n.type === 'Button' &&
            (name.test(label(n)) || name.test(n.id ?? '')) &&
            this.onScreen(n)
        )
        .at(-1)
      if (button != null) {
        await this.tapNode(button)
        return
      }
      if (Date.now() > end) throw new Error(`No button ${String(name)}`)
      await pause(500)
    }
  }

  async tapNode(n: Node, duration?: number): Promise<void> {
    const b = n.bounds
    if (b == null) throw new Error(`"${label(n)}" has no bounds to tap`)
    await this.m.tapOnPoint({
      ...tapPoint({ x: b.x + b.width / 2, y: b.y + b.height / 2 }),
      ...(duration == null ? {} : { duration })
    })
  }

  async tap(
    re: RegExp,
    timeout = 15000,
    where?: (n: Node) => boolean
  ): Promise<void> {
    const n = await this.waitFor(re, timeout, where)
    if (n == null) throw new Error(`Nothing on screen matches ${re}`)
    await this.tapNode(n)
    await pause(700)
  }

  async tryTap(
    re: RegExp,
    timeout = 5000,
    where?: (n: Node) => boolean
  ): Promise<boolean> {
    const n = await this.waitFor(re, timeout, where)
    if (n == null) return false
    await this.tapNode(n)
    await pause(700)
    return true
  }

  /** Types `text`; iOS drops characters typed at speed, so one at a time. */
  async type(text: string): Promise<void> {
    if (this.platform === 'android') {
      await this.m.inputText({ text })
      return
    }
    for (const c of text) await this.m.inputText({ text: c })
  }

  /** A tab at its root: a second tap pops its stack. */
  async openTabRoot(id: 'home' | 'videos' | 'schedule'): Promise<void> {
    await navTab(this.m, id)
    if ((await this.find(/^Back$/)) != null) await navTab(this.m, id)
  }

  /** Opens a page of the app by the develop build's own link. */
  async openLink(path: string): Promise<void> {
    await this.m.openLink({ link: appLink(path) })
    // The system asks once before a link opens the app it names.
    if ((await this.find(/^Open$/)) != null) await this.tap(/^Open$/)
    await pause(1500)
  }

  /** Lifts a row hidden under the floating tab bar into reach. */
  async lift(name: RegExp): Promise<void> {
    for (let i = 0; i < 3; i++) {
      if ((await this.find(name, this.clearOfTabBar)) != null) return
      if ((await this.find(name)) == null) return
      await this.swipeUp(0.7, 0.45)
    }
  }

  async swipeUp(from: number, to: number): Promise<void> {
    const x = Math.round(this.screen.width / 2)
    await this.m.swipe({
      startX: x,
      startY: Math.round(this.screen.height * from),
      endX: x,
      endY: Math.round(this.screen.height * to),
      duration: 500
    })
    await pause(800)
  }

  /**
   * Opens a row of Home (a team, the division, the league), or its page by
   * its link when Home does not list it, then the page's `section` pill.
   */
  async openFromHome(
    name: RegExp,
    link: string,
    section?: string,
    timeout = 15000
  ): Promise<void> {
    await this.openTabRoot('home')
    if ((await this.waitFor(name, timeout, this.aboveTabBar)) == null)
      await this.m
        .scrollUntilVisible({
          element: { text: name.source },
          direction: 'DOWN',
          timeout: 10000
        })
        .catch(() => undefined)
    await this.lift(name)
    if (!(await this.tryTap(name, 3000, this.clearOfTabBar)))
      await this.openLink(link)
    if (section != null) {
      const pill = await this.waitFor(
        new RegExp(`^${section}$`),
        timeout,
        n => this.aboveTabBar(n) && this.upper(0.6)(n)
      )
      if (pill != null) {
        await this.tapNode(pill)
        await pause(1500)
      }
    }
  }

  /** The schedule's `pill` (Upcoming, Past, All) on the Schedule tab. */
  async schedulePill(pill: 'Upcoming' | 'Past' | 'All'): Promise<boolean> {
    return await this.tryTap(new RegExp(`^${pill}$`), 10000, this.upper(0.4))
  }

  /** The game rows the open list shows, as buttons above the tab bar. */
  async gameRows(): Promise<Node[]> {
    return (await this.nodes()).filter(
      n =>
        label(n).includes(GAME_TEXT) &&
        this.aboveTabBar(n) &&
        this.onScreen(n) &&
        isButton(n)
    )
  }

  /** Schedule, Upcoming, the fixture's game: its event screen. */
  async openUpcomingEvent(timeout = 15000): Promise<boolean> {
    await this.openTabRoot('schedule')
    await this.schedulePill('Upcoming')
    const row = await this.waitFor(GAME_ROW, timeout, this.aboveTabBar)
    if (row == null) return false
    await this.tapNode(row)
    return (await this.waitFor(/^Score$/, timeout)) != null
  }

  /** Score on the open event, Full game scoring: the scorer. */
  async openScoring(timeout = 30000): Promise<boolean> {
    if (!(await this.tryTap(/^Score$/, timeout))) return false
    const choice = await this.waitFor(
      /^Full game scoring$|^Open scoring menu$/,
      timeout
    )
    if (choice != null && label(choice) === 'Full game scoring')
      await this.tapNode(choice)
    return (
      (await this.waitFor(/^Open scoring menu$/, Math.max(timeout, 45000))) !=
      null
    )
  }

  async undoLabel(): Promise<string> {
    const undo = (await this.nodes()).find(
      n => /^Undo |^Nothing to undo$/.test(label(n)) && isButton(n)
    )
    return undo == null ? '(no Undo control)' : label(undo)
  }

  /** Ball; answers what the Undo control reads after it. */
  async pitch(): Promise<string> {
    await this.tap(
      /^Ball$/,
      15000,
      n => isButton(n) || this.platform === 'android'
    )
    await pause(800)
    return await this.undoLabel()
  }

  /** The scoring menu's Swap Home and Away; the sheet's own line. */
  async swapSheetText(): Promise<Node | undefined> {
    await this.tap(/^Open scoring menu$/)
    await this.tap(/^Swap Home and Away/)
    return await this.waitFor(/will bat first/, 10000)
  }

  /** The fielders' nameplates on the scorer ("Buster P"). */
  fielderNodes(all: Node[]): Node[] {
    return all.filter(
      n =>
        /^[A-Z][a-z]+ [A-Z]$/.test(label(n)) &&
        this.onScreen(n) &&
        (n.bounds?.y ?? 0) > this.screen.height * 0.2 &&
        (n.bounds?.y ?? 0) < this.screen.height * 0.75
    )
  }

  fielders(all: Node[]): string[] {
    return [...new Set(this.fielderNodes(all).map(label))].sort()
  }

  /** The scorer is drawn: its menu, and no "Loading game" in its place. */
  scorerPainted(all: Node[]): boolean {
    return (
      all.some(n => label(n) === 'Open scoring menu') &&
      !all.some(n => label(n).startsWith('Loading game'))
    )
  }

  /** The side batting first, as the swap sheet says (the sheet is cancelled). */
  async battingFirst(names: {
    opened: string
    opponent: string
  }): Promise<string | undefined> {
    const text = await this.swapSheetText()
    await this.tryTap(/^Cancel$/, 5000)
    await pause(500)
    // The sheet names who bats first after a swap: the other side bats first now.
    const next = /^(.+?) will bat first/.exec(
      text == null ? '' : label(text)
    )?.[1]
    if (next == null) return undefined
    return next === names.opened ? names.opponent : names.opened
  }

  /** Set Team Rosters on `team`'s side, whichever bats first. */
  async rosterSide(team: string): Promise<void> {
    const side = await this.waitFor(
      new RegExp(`^${team}$`),
      10000,
      this.upper(0.3)
    )
    if (side != null) {
      await this.tapNode(side)
      await pause(800)
    }
  }

  /** Scrolls the roster sheet until Add Existing Player is clear of its footer. */
  async revealAddExisting(): Promise<Node | undefined> {
    return await this.revealAboveFooter('Add Existing Player')
  }

  /**
   * Scrolls the roster sheet until the row `name` labels has its centre, where
   * a tap goes, clear of the footer. Undefined when it never does.
   * Android's tree holds only what is on screen, so a row it lacks is swiped
   * for (Create Player under a full roster, Galaxy S23 and Pixel 10).
   */
  async revealAboveFooter(name: string): Promise<Node | undefined> {
    for (let i = 0; i < 8; i++) {
      const all = await this.nodes()
      const row = all.find(n => label(n) === name && n.bounds != null)
      const footer = all.find(
        n => label(n) === 'Save Rosters' && n.bounds != null
      )
      const footerTop = footer?.bounds?.y ?? this.screen.height * 0.85
      if (
        row?.bounds != null &&
        row.bounds.y + row.bounds.height / 2 < footerTop - 10 &&
        row.bounds.y > this.screen.height * 0.25
      )
        return row
      await this.swipeUp(0.65, 0.4)
    }
    return undefined
  }

  /** Leaves scoring as a scorekeeper does: the menu's Exit Current Game. */
  async exitScoring(): Promise<boolean> {
    await this.tryTap(/^Open scoring menu$/, 5000)
    return await this.tryTap(/^Exit Current Game$/, 5000)
  }

  /** Stops the app and launches it, as a person who closed it does. */
  async relaunch(settleMs = 8000): Promise<void> {
    await this.m.stopApp({ appId: this.appId })
    await pause(1500)
    await this.m.launchApp({ appId: this.appId })
    await pause(settleMs)
  }

  /** A screenshot of the phone, as PNG bytes. */
  async png(): Promise<Buffer> {
    return Buffer.from(await this.m.screenshot())
  }
}

/**
 * The caller's build on the scenario's phone with nothing cached from an
 * earlier run: its state cleared, pointed back at the stack (a clear
 * forgets it) and the world's `role` signed in through the password form.
 */
export async function openOfflinePhone(
  ctx: HarnessContext,
  role: string
): Promise<OfflinePhone> {
  const appId = ctx.app(appKindOf(ctx))
  const m = await ctx.attach('phone', { appId })
  await launchAppFresh(m, { appId })
  await pointAtStack(m, ctx.stack.origin, appId)
  const account = await ctx.signIn(role, m)
  const phone = new OfflinePhone(
    ctx,
    m,
    appId,
    ctx.surface === 'ios-app' ? 'ios' : 'android',
    account
  )
  await phone.waitFor(/^Your Home$/, 30000)
  return phone
}

// ------------------------------------------------------------- the screens

/** The offline banner's colour, `#6B3E00`. */
export const BANNER_RGB = [0x6b, 0x3e, 0x00]

/** The scoring screen's own line, which the app's banner is not drawn over. */
export const OFFLINE_LINE = "Offline. Edits will send when you're back online."

/** What a screenshot shows inside a rectangle of the screen. */
export interface Colours {
  /** The commonest colour, each channel rounded to 8. */
  dominant: number[]
  /** The share of pixels near white. */
  white: number
  /** The share that are bright or coloured: a picture, not a black box. */
  lit: number
}

/** Reads `rect` (in screen points) of a screenshot. */
export function coloursIn(
  png: Buffer,
  screenWidth: number,
  rect: Rect
): Colours {
  const image = PNG.sync.read(png)
  const scale = image.width / screenWidth
  const counts = new Map<string, number>()
  let white = 0
  let lit = 0
  let total = 0
  const top = Math.max(0, Math.floor(rect.y * scale))
  const bottom = Math.min(image.height, (rect.y + rect.height) * scale)
  const left = Math.max(0, Math.floor(rect.x * scale))
  const right = Math.min(image.width, (rect.x + rect.width) * scale)
  for (let y = top; y < bottom; y += 2)
    for (let x = left; x < right; x += 2) {
      const i = (y * image.width + x) * 4
      const rgb = [image.data[i], image.data[i + 1], image.data[i + 2]]
      total++
      if (rgb.every(v => v > 225)) white++
      const max = Math.max(...rgb)
      const min = Math.min(...rgb)
      if (max - min > 60 || min > 200) lit++
      const key = rgb.map(v => Math.round(v / 8) * 8).join(',')
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  const top1 = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ''
  return {
    dominant: top1 === '' ? [] : top1.split(',').map(Number),
    white: total === 0 ? 0 : white / total,
    lit: total === 0 ? 0 : lit / total
  }
}

/** Whether a colour is within 20 a channel of `#6B3E00`. */
export function isBannerColour(rgb: number[]): boolean {
  return (
    rgb.length === 3 && rgb.every((v, i) => Math.abs(v - BANNER_RGB[i]) <= 20)
  )
}

export interface BannerRead {
  banner?: Node
  tabBarBottom: number
  colours?: Colours
}

/** The offline banner on Home or Schedule: where it is, and its colours. */
export async function readBanner(phone: OfflinePhone): Promise<BannerRead> {
  const all = await phone.nodes()
  const banner = all.find(
    n =>
      n.id === 'offlineBanner' ||
      n.id === 'offlineBannerText' ||
      label(n).startsWith('Offline. Edits will send')
  )
  const tabs = all.filter(
    n =>
      /^(Home|Videos|Schedule|Search|Chat)$/.test(label(n)) &&
      phone.inTabBar(n) &&
      n.bounds != null
  )
  // The app's own bar by its test id where the tree has it: Android's
  // three-button bar, below the banner, has a Home of its own.
  const capsule = all.filter(
    n => n.id?.endsWith('tab-bar-capsule') === true && n.bounds != null
  )
  const tabBarBottom = Math.max(
    ...(capsule.length > 0 ? capsule : tabs).map(
      n => n.bounds!.y + n.bounds!.height
    ),
    -1
  )
  if (banner?.bounds == null) return { tabBarBottom }
  return {
    banner,
    tabBarBottom,
    colours: coloursIn(await phone.png(), phone.screen.width, banner.bounds)
  }
}

/**
 * Opens the past game (the one with a video) from Past and its Videos
 * section; answers the share of the area under the pills that is lit: the
 * video's poster is colour bars, a black box with a spinner is near none.
 */
export async function pastGameVideos(
  phone: OfflinePhone,
  timeout = 15000
): Promise<number> {
  await phone.openTabRoot('schedule')
  await phone.schedulePill('Past')
  const row = await phone.waitFor(GAME_ROW, timeout, phone.aboveTabBar)
  if (row == null) return 0
  await phone.tapNode(row)
  const pill = await phone.waitFor(
    /^Videos$/,
    timeout,
    n =>
      phone.aboveTabBar(n) &&
      phone.upper(0.7)(n) &&
      (n.bounds?.y ?? 0) > phone.screen.height * 0.25
  )
  if (pill?.bounds == null) return 0
  await phone.tapNode(pill)
  const under = {
    x: phone.screen.width * 0.05,
    y: pill.bounds.y + pill.bounds.height + 8,
    width: phone.screen.width * 0.9,
    height: phone.screen.height * 0.25
  }
  let lit = 0
  for (let i = 0; i < 8 && lit <= 0.2; i++) {
    await pause(i === 0 ? 2000 : 2500)
    lit = coloursIn(await phone.png(), phone.screen.width, under).lit
  }
  return lit
}

/**
 * The share of the band where scoring draws its offline line that the line
 * lights: a light pill near the bottom of the dark scorer.
 */
export function offlineLineLit(png: Buffer): number {
  const image = PNG.sync.read(png)
  const top = Math.floor(image.height * 0.95)
  const bottom = Math.floor(image.height * 0.975)
  let lit = 0
  let total = 0
  for (let y = top; y < bottom; y += 2)
    for (
      let x = Math.floor(image.width * 0.08);
      x < image.width * 0.92;
      x += 2
    ) {
      const i = (y * image.width + x) * 4
      total++
      if (
        image.data[i] > 215 &&
        image.data[i + 1] > 185 &&
        image.data[i + 2] < 125
      )
        lit++
    }
  return total === 0 ? 0 : lit / total
}

/**
 * Types a new player's names into the player sheet through the sheet rig's
 * `input`, which finds each field by its label, presses it where it is
 * drawn, waits for it to hold still, types, reads back and retypes a miss:
 * raw typing drops keys on iOS 27 while the keyboard settles.
 */
export async function enterPlayerName(
  sheet: Pick<Scorer, 'input'>,
  name: { first: string; last: string }
): Promise<void> {
  await sheet.input('First Name', name.first)
  await sheet.input('Last Name', name.last)
}

/**
 * What a golden of an offline screen leaves out: the status bar's clock
 * and the game's day and time, which move with the run.
 */
export const OFFLINE_MASK: Array<Record<string, unknown>> = [
  { text: '^\\d{1,2}:\\d{2}.*' },
  { text: '.*\\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\\b.*' },
  { text: '.*\\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\\b.*' }
]

/** The texts of an online screen that follow the run's clock: times, days, months. */
export const CLOCK_TEXTS = [
  /\d{1,2}:\d{2}.*/,
  // Only the names and their abbreviations: "Marlins" or "Sunset" is no date.
  /.*\b(Mon(day)?|Tue(s|sday)?|Wed(nesday)?|Thu(rs|rsday)?|Fri(day)?|Sat(urday)?|Sun(day)?)\b.*/,
  /.*\b(Jan(uary)?|Feb(ruary)?|Mar(ch)?|Apr(il)?|May|June?|July?|Aug(ust)?|Sept?(ember)?|Oct(ober)?|Nov(ember)?|Dec(ember)?)\b.*/
]

/**
 * An offline screen's golden, read off the phone just before the
 * checkpoint: a mask for each node it draws that names the world's
 * `nonce`, each emblem (tinted from its person's id) and each text that
 * follows the run's clock, and none for what it does not draw; `moving`, the
 * ids of what is never still there; and the phone's own status bar, which no
 * selector reaches, left out on an iPhone, whose Dynamic Island alone can
 * fill more than the allowance, and inside the allowance elsewhere.
 */
export async function offlineGolden(
  phone: Pick<OfflinePhone, 'm'>,
  nonce: string,
  moving: string[] = []
): Promise<GoldenOptions> {
  return {
    ...(await seedGolden(phone.m, {
      nonce,
      ids: ['emblem', ...moving],
      patterns: CLOCK_TEXTS
    })),
    excludeIosStatusBar: true,
    ...STATUS_BAR_VARIES
  }
}

/** The Roster tab's list, by its test id. */
const ROSTER_LIST = 'Edit roster players'
/** The list's last row. */
const LIST_END = 'Add Existing Player'

/** How `pinRosterEnd` paces itself; the tests shorten the waits. */
export interface PinTiming {
  /** After a swipe, for the list to come to rest before it is read. */
  settleMs?: number
  /** Once at its end, for the list to hold still before the checkpoint. */
  stillMs?: number
  /** Between reads of a list still loading. */
  loadMs?: number
  /** Reads of a list still loading before it gives up. */
  loads?: number
}

/** The most swipes `pinRosterEnd` makes. */
export const PIN_SWIPES = 4

/**
 * Settles Set Team Rosters' Roster list at its end, so a checkpoint of it
 * frames the same rows on every run: slow drags up inside the list (one
 * second each, so a drag hardly flings) until the last row's top edge
 * reads the same on two reads one drag apart, at most four drags, then a
 * wait for it to hold still. A list clamped at its end rests at the same
 * offset each time; one that does not scroll (a tall phone) is left where
 * it is after the one drag that shows it. Android's tree holds only what
 * is on screen, so a list drawn without its last row has it below the
 * viewport, and the drag that brings it up counts among the four. A list
 * not drawn yet (still loading) is read again a few times, then left.
 */
export async function pinRosterEnd(
  phone: OfflinePhone,
  timing: PinTiming = {}
): Promise<void> {
  const {
    settleMs = 800,
    stillMs = STILL_MS,
    loadMs = 1500,
    loads = 5
  } = timing
  let swipes = 0
  let waits = 0
  let lastTop: number | undefined
  for (;;) {
    const all = await phone.nodes().catch(() => [] as Node[])
    const list = all.find(
      n => n.id === ROSTER_LIST && n.bounds != null && phone.onScreen(n)
    )?.bounds
    if (list == null) {
      if (++waits >= loads) return
      await pause(loadMs)
      continue
    }
    const end = all.find(
      n => label(n) === LIST_END && n.bounds != null && n.bounds.width > 0
    )?.bounds
    const top = end?.y
    if (top != null && lastTop != null && Math.abs(top - lastTop) < 1) break
    if (swipes >= PIN_SWIPES) break
    lastTop = top
    // Inside the list's bounds, as much of them as is on screen.
    const upper = Math.max(list.y, 0)
    const lower = Math.min(list.y + list.height, phone.screen.height)
    const x = Math.round(list.x + list.width / 2)
    await phone.m.swipe({
      startX: x,
      startY: Math.round(upper + (lower - upper) * 0.75),
      endX: x,
      endY: Math.round(upper + (lower - upper) * 0.25),
      duration: 1000
    })
    swipes++
    await pause(settleMs)
  }
  await pause(stillMs)
}

export const pauseMs = pause
