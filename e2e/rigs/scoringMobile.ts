import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'

import { PHONE_BOARD_RATIO } from '../../src/app/field/cameraModel'
import { PARK } from '../../src/common/scoring/park'
import { signInTestAccount } from '../../src/test/passwordFixtures'
import type { FixtureManifest } from '../core/fixtures'
import { eventually, readJson } from '../core/readback'
import { BlockedError } from '../core/result'
import type { HarnessContext, StackControl } from '../core/spec'
import { screenshotText, stillFrames } from '../core/video'
import { boxOf, flatten, type Node } from './app/keyboardDock'
import { appLink, openInApp } from './app/pointAtStack'
import { labelOf } from './coach/coachApp'
import { APP_OF, openPhoneScorer } from './scoring/phoneScorer'
import { backFromRosters } from './scoring/rosterFooter'
import { apiPeer } from './scoringLayout'
import { freshReading, type Reading, type ViewportBox } from './scoringViewport'
import { signOutApp } from './streaming/soakSignIn'

/**
 * The scoring screen on the phone or iPad the run was handed, in the
 * develop app or the device's own browser, scored online, offline and
 * through a reconnect while a peer scores too. The app is read through its
 * accessibility tree; the browser through the stack's viewport probe page,
 * which reports the scoring page's geometry to the stack's request log.
 * Every step on the device is a maestro-d command, and the network is cut
 * and held at the stack's own gates (`network-gate`, `event-gate`).
 */

type Orientation = 'LANDSCAPE_LEFT' | 'PORTRAIT'
type Layout = { camera?: unknown; scoringMenu?: ViewportBox } & Pick<
  Reading,
  | 'documentId'
  | 'root'
  | 'holder'
  | 'deck'
  | 'face'
  | 'strip'
  | 'side'
  | 'boxScore'
  | 'log'
  | 'logBand'
  | 'notice'
  | 'noticeText'
  | 'logText'
  | 'undo'
  | 'collapsed'
  | 'landmarks'
  | 'menu'
  | 'buttons'
>

function fromHierarchy(tree: Node): Layout {
  const nodes = flatten(tree)
  const byId = (id: string): Node | undefined =>
    nodes.find(n => n.id?.split('/').at(-1) === id)
  const rect = (node: Node | undefined): ViewportBox | undefined => {
    const b = boxOf(node)
    return b == null
      ? undefined
      : {
          left: b.x,
          top: b.y,
          width: b.width,
          height: b.height,
          right: b.x + b.width,
          bottom: b.y + b.height
        }
  }
  const named = (id: string): ViewportBox | undefined => rect(byId(id))
  const logRows = flatten(byId('remote-scoring-update-lines'))
    .map(labelOf)
    .filter(value => value !== '' && !value.includes('scroll bar,'))
  const notice = byId('scoringNotice')
  const probe = byId('scoring-projection-reader')
  const holder = named('scoring-field-holder')
  let landmarks: Reading['landmarks']
  let camera: unknown
  if (probe != null && holder != null) {
    const data = JSON.parse(labelOf(probe)) as {
      size: { width: number; height: number }
      corners: Array<[number, number]>
      board: { top: number; width: number }
    }
    const scale = holder.width / data.size.width
    if (Math.abs(holder.height - data.size.height * scale) <= 1)
      landmarks = {
        corners: data.corners.map(([x, y]) => [
          holder.left + x * scale,
          holder.top + y * scale
        ]),
        board: {
          top: holder.top + data.board.top * scale,
          width: data.board.width * scale
        }
      }
    camera = data
  }
  return {
    documentId: 'native',
    landmarks,
    camera,
    root: named('baseball-screen'),
    holder: named('scoring-field-holder'),
    face: named('scoring-catcher-face'),
    deck: named('scoring-deck'),
    strip: named('scoring-notice-strip'),
    side: named('scoring-side'),
    boxScore: named('replay-box-score'),
    log: named('remote-scoring-updates'),
    logBand: named('scoring-log-band'),
    logText: logRows.join(' '),
    notice: rect(notice),
    noticeText: flatten(notice).map(labelOf).join(' '),
    menu: rect(nodes.find(n => labelOf(n) === 'Open scoring menu')),
    scoringMenu: named('scoring-menu'),
    undo: nodes.map(labelOf).find(s => s.startsWith('Undo ')),
    collapsed: nodes.some(n => labelOf(n) === 'Expand scoring updates')
  }
}

// The report text mounts before its 200 ms slide finishes.
function noticeHasArrived(layout: Layout): boolean {
  return (
    layout.notice != null &&
    layout.strip != null &&
    Math.abs(layout.notice.bottom - layout.strip.bottom) <= 1
  )
}

/**
 * The centre of the enabled button named `label`, as a tap point. Undo's
 * row repeats the last play's words as its own text ("Ball" after a peer's
 * Ball), and a text match can land on that row, taking the peer's pitch
 * back instead of scoring this one. Only the button itself is named so.
 */
export function buttonPoint(tree: Node, label: string): string | undefined {
  const button = boxOf(
    flatten(tree).find(
      node =>
        /button/i.test(node.type ?? '') &&
        labelOf(node) === label &&
        (node as { enabled?: boolean }).enabled !== false
    )
  )
  return button == null
    ? undefined
    : Math.round(button.x + button.width / 2) +
        ',' +
        Math.round(button.y + button.height / 2)
}

/**
 * Signs out the account a relaunched app still holds. Its header shows the
 * account button before the app takes taps, so a first tap can open no menu;
 * nothing has changed then, and the whole sign-out is tried once more.
 */
export async function signOutAfterLaunch(
  device: Parameters<typeof signOutApp>[0],
  signOut: typeof signOutApp = signOutApp,
  pauseMs = 2000
): Promise<void> {
  try {
    await signOut(device)
  } catch (error) {
    if (!String(error).includes('Notifications')) throw error
    await new Promise(resolve => setTimeout(resolve, pauseMs))
    await signOut(device)
  }
}

function verify(layout: Layout, androidPixels: boolean): void {
  const {
    root,
    holder,
    face,
    deck,
    strip,
    side,
    boxScore,
    log,
    menu,
    landmarks
  } = layout
  expect(root, 'scoring root').not.equals(undefined)
  expect(deck, 'scoring controls').not.equals(undefined)
  // iOS accessibility uses points and the browser uses CSS pixels. Only
  // Android reports physical pixels; iOS rounds each accessible edge separately.
  const scale = androidPixels ? deck!.height / 120 : 1
  expect(deck!.height / scale).closeTo(120, 1)
  const close = (a: number, b: number): void => {
    expect(a).closeTo(b, scale * 1.5)
  }
  const two = root!.width / scale >= 819.9 && root!.height / scale >= 639.9
  expect(side != null).equals(two)
  expect(boxScore != null).equals(two)
  close(holder!.left, root!.left)
  close(holder!.right, strip!.right)
  close(holder!.bottom, root!.bottom)
  close(strip!.bottom, root!.bottom)
  close(deck!.top - face!.bottom, 4 * scale)
  if (two) {
    close(side!.width, 360 * scale)
    close(side!.left, holder!.right)
    close(side!.right, root!.right)
    if (log != null) {
      expect(log.left).at.least(side!.left - scale)
      expect(log.bottom).at.most(boxScore!.top + scale)
    }
  } else if (log != null) close(log.top - deck!.bottom, 8 * scale)
  if (landmarks != null) {
    close(landmarks.board.top, menu!.bottom + 8 * scale)
    // A field column taller than wide is framed as a phone is: the board
    // spans it as an iPhone 15's does, unless the deck reaches the strip.
    if (two && holder!.width < root!.height) {
      const ratio = landmarks.board.width / holder!.width
      expect(ratio).at.most(PHONE_BOARD_RATIO * 1.02)
      if (Math.abs(deck!.bottom - strip!.top) > 1.5 * scale)
        expect(ratio).closeTo(PHONE_BOARD_RATIO, PHONE_BOARD_RATIO * 0.02)
    } else if (two)
      for (const [x, y] of landmarks.corners) {
        expect(x).within(holder!.left, holder!.right)
        expect(y).within(holder!.top, holder!.bottom)
      }
  }
  if (layout.notice != null) {
    close(layout.notice.left, holder!.left)
    close(layout.notice.right, holder!.right)
    close(layout.notice.bottom, strip!.bottom)
  }
}

/**
 * The viewport probe pages are in the web build of a stack brought up with
 * the `viewport-probe` service. On a stack whose build lacks them,
 * `/viewportProbe/*.html` is the app's own index.html (the single-page
 * fallback), and a phone opening it only lands on the app: the run is
 * blocked before a phone is asked to.
 */
async function requireProbe(origin: string): Promise<void> {
  const res = await fetch(new URL('/viewportProbe/scoring.html', origin), {
    cache: 'no-store'
  })
  const text = res.ok ? await res.text() : ''
  if (!text.includes('/viewportProbe/surface.js'))
    throw new BlockedError(
      "this stack's web build has no viewport probe pages, which a phone browser's layout is read through: bring the stack up with --services viewport-probe"
    )
}

/** Whether `selector` is on screen within `timeout`, without failing when it is not. */
async function shown(
  m: any,
  selector: Record<string, unknown>,
  timeout: number
): Promise<boolean> {
  return await m.assertVisible({ ...selector, timeout }).then(
    () => true,
    () => false
  )
}

async function openMobile(
  ctx: HarnessContext,
  world: FixtureManifest,
  control: StackControl
): Promise<{
  m: any
  appId: string | undefined
  read: () => Promise<Layout>
  tap: (label: string) => Promise<void>
}> {
  const web = ctx.surface.startsWith('web-')
  const origin = ctx.stack.origin
  if (web) await requireProbe(origin)
  // Signed in through the real password form: the app cleared, pointed at
  // the stack and launched fresh, or the phone's browser on the sign-in page.
  const { m } = await openPhoneScorer(ctx, 'scorekeeper', 'phone')
  const kind = APP_OF[ctx.surface]
  const appId = kind == null ? undefined : ctx.app(kind)
  await m.setOrientation({ orientation: 'PORTRAIT' })
  let read: () => Promise<Layout>
  if (web) {
    const run = randomUUID()
    const query = new URLSearchParams({
      run,
      game: world.ids.game,
      geometry: '1',
      radius: String(PARK.outfieldRadius),
      angle: String(PARK.outfieldHalfAngle)
    })
    await m.openLink({
      link: origin + '/viewportProbe/scoring.html?' + query.toString(),
      browser: true
    })
    // The probe's readings arrive in the stack's request log, which its
    // control routes read (`requests`).
    const fresh = freshReading(
      control as unknown as Parameters<typeof freshReading>[0],
      run
    )
    read = async () =>
      await fresh('scoring', r => r.landmarks != null && r.face != null)
  } else {
    await openInApp(m, appId!, appLink('games/' + world.ids.game))
    if (await shown(m, { text: '^Score$' }, 10000)) {
      await m.tapOn({ text: '^Score$' })
      // A game the scorekeeper may score either way asks which.
      if (await shown(m, { text: '^Full game scoring$' }, 5000))
        await m.tapOn({ text: '^Full game scoring$' })
    } else {
      await openInApp(m, appId!, appLink('games/' + world.ids.game + '/score'))
    }
    await m.assertVisible({ id: 'scoring-catcher-face', timeout: 60000 })
    read = async () => fromHierarchy((await m.hierarchy()) as Node)
  }
  async function tap(label: string): Promise<void> {
    if (
      (ctx.surface === 'web-safari-ios' || ctx.surface === 'ios-app') &&
      (label === 'Ball' || label === 'Called Strike')
    ) {
      // A side-column box score, and Undo's row after a peer's pitch, can
      // repeat the pitch label as static text. Tap the actual scoring button
      // after the preceding remote play settles.
      let point: string | undefined
      await eventually(async () => {
        if (web)
          expect(
            (await read()).buttons?.[label],
            'enabled ' + label
          ).not.equals(undefined)
        point = buttonPoint((await m.hierarchy()) as Node, label)
        expect(point, 'accessible ' + label + ' button').not.equals(undefined)
      }, 15000)
      await m.tapOn({ point: point! })
      return
    }
    try {
      await m.tapOn({ text: '^' + label + '$', timeout: web ? 2500 : 10000 })
    } catch (err) {
      if (!web) throw err
      const data = await read()
      const button = data.buttons?.[label]
      const nodes = flatten((await m.hierarchy()) as Node)
      let viewport = boxOf(
        nodes.find(
          n => /WebView/i.test(n.type ?? '') && (boxOf(n)?.width ?? 0) > 0
        )
      )
      if (viewport == null && ctx.surface === 'web-chrome-android') {
        // Some Android builds expose Chrome's frame but omit its web content
        // from the accessibility tree. Anchor the DOM rect below its toolbar.
        const chromeBox = (id: string): ReturnType<typeof boxOf> =>
          boxOf(nodes.find(node => node.id === 'com.android.chrome:id/' + id))
        const holder = chromeBox('compositor_view_holder')
        const toolbar = chromeBox('control_container')
        if (holder != null && toolbar != null)
          viewport = {
            ...holder,
            y: Math.max(holder.y, toolbar.y + toolbar.height)
          }
      }
      if (button == null || viewport == null || data.root == null) throw err
      const scale = viewport.width / data.root.width
      await m.tapOn({
        point:
          Math.round(viewport.x + (button.left + button.width / 2) * scale) +
          ',' +
          Math.round(viewport.y + (button.top + button.height / 2) * scale)
      })
    }
  }
  return { m, appId, read, tap }
}

/** What one orientation measured: with the peer's row, offline, and saving. */
export interface Measurement {
  orientation: Orientation
  layout: Layout
  offline: Layout
  saving: Layout
}

/**
 * Screenshots of `m`, one after another until `stop`, the latest `keep`
 * kept in memory: `stop` answers them in the order they were taken. A
 * failed screenshot (the app still relaunching) is skipped.
 */
export function savingPictures(
  m: { screenshot: () => Promise<Buffer> },
  keep = 20
): {
  stop: () => Promise<Buffer[]>
} {
  const taken: Buffer[] = []
  const state = { shooting: true }
  const loop = (async () => {
    while (state.shooting) {
      try {
        taken.push(await m.screenshot())
        if (taken.length > keep) taken.shift()
      } catch {
        await new Promise(resolve => setTimeout(resolve, 250))
      }
    }
  })()
  return {
    stop: async () => {
      state.shooting = false
      await loop
      return taken
    }
  }
}

/**
 * Keeps at `file` the first of `pictures` whose read text has a line that
 * `notice` matches, or fails with `message`, the last picture kept instead.
 */
export function pictureShowing(
  pictures: Buffer[],
  file: string,
  notice: RegExp,
  message: string,
  read: (
    paths: string[]
  ) => Array<{ file: string; lines: string[] }> = screenshotText
): void {
  const paths = pictures.map((picture, n) => {
    const path = file.replace(/\.png$/, '') + '-' + n + '.png'
    writeFileSync(path, picture)
    return path
  })
  try {
    const frames = paths.length === 0 ? [] : read(paths)
    const shown = frames.find(frame =>
      frame.lines.some(line => notice.test(line))
    )
    const kept = shown?.file ?? paths[paths.length - 1]
    if (kept != null) copyFileSync(kept, file)
    expect(shown != null, `${message} (${paths.length} pictures)`).equals(true)
  } finally {
    for (const path of paths) unlinkSync(path)
  }
}

/** What `stopRecording` says it wrote, or the name it was asked for. */
function recordingOf(result: unknown, name: string): string {
  const data = (result as { data?: unknown } | null)?.data
  return typeof data === 'string' && data !== ''
    ? data
    : `recordings/${name}.mp4`
}

/** A recording's frame, as a picture file, and the text read off it. */
export interface ReadFrame {
  file: string
  atSec: number
  lines: string[]
}

/**
 * Keeps at `file` the first frame of the recording `video` whose read text
 * has a line that `notice` matches, or fails with `message`. `read` cuts the
 * recording into pictures under `scratch`, 4 a second, and reads each with
 * macOS Vision; the pictures are removed after.
 */
export function recordingShowing(
  video: string,
  file: string,
  scratch: string,
  notice: RegExp,
  message: string,
  read: (video: string, dir: string) => ReadFrame[] = (recorded, dir) => {
    const stills = stillFrames(recorded, dir, 4)
    const texts = screenshotText(stills.map(still => still.file))
    return stills.map(still => ({
      ...still,
      lines: texts.find(text => text.file === still.file)?.lines ?? []
    }))
  }
): void {
  mkdirSync(scratch, { recursive: true })
  const dir = mkdtempSync(join(scratch, 'saving-'))
  try {
    const frames = read(video, dir)
    const shown = frames.find(frame =>
      frame.lines.some(line => notice.test(line))
    )
    if (shown != null) copyFileSync(shown.file, file)
    expect(
      shown != null,
      `${message} (${frames.length} frames of ${video.split('/').at(-1)})`
    ).equals(true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The Saving… window's pictures, and the check that one shows the notice. */
interface SavingCapture {
  stop: () => Promise<void>
  showing: (notice: RegExp, message: string) => void
}

/**
 * Records the iPhone's or iPad's screen through the Saving… window: every
 * frame, not the few screenshots WebDriverAgent fits between the tree reads
 * the window also needs (sweep 3's iPad took 3). A device that cannot record
 * falls back to `savingPictures`, the run marked degraded.
 */
async function savingCapture(
  ctx: HarnessContext,
  m: {
    screenshot: () => Promise<Buffer>
    startRecording: (options: { path: string }) => Promise<unknown>
    stopRecording: (options: { path: string }) => Promise<unknown>
    artifact: (file: string) => Promise<Uint8Array>
  },
  name: string
): Promise<SavingCapture> {
  const file = ctx.artifact(name + '.png')
  try {
    await m.startRecording({ path: name })
  } catch (error) {
    ctx.degrade(`no recording of ${name}, pictures instead: ${String(error)}`)
    const pictures = savingPictures(m)
    let taken: Buffer[] | undefined
    return {
      stop: async () => {
        taken ??= await pictures.stop()
      },
      showing: (notice, message) => {
        pictureShowing(taken ?? [], file, notice, message)
      }
    }
  }
  const video = ctx.artifact(name + '.mp4')
  let stopping: Promise<void> | undefined
  return {
    stop: async () => {
      stopping ??= (async () => {
        const stopped = await m.stopRecording({ path: name })
        writeFileSync(video, await m.artifact(recordingOf(stopped, name)))
      })()
      await stopping
    },
    showing: (notice, message) => {
      recordingShowing(
        video,
        file,
        join(ctx.runDir, 'scratch'),
        notice,
        message
      )
    }
  }
}

async function exercise(
  ctx: HarnessContext,
  orientations: Orientation[],
  ipad: boolean
): Promise<Measurement[]> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError(
      "this stack has no control routes for the game's network and event gates"
    )
  const world = await ctx.fixture('coach-game')
  const measurements: Measurement[] = []
  const network = 'network-gate/' + world.ids.game
  const eventGate = 'event-gate/' + world.ids.game
  const token = await signInTestAccount(
    ctx.stack.origin + '/api/v1',
    world.accounts.coach
  )
  const counts = async (): Promise<string[]> => {
    const events = await readJson(
      ctx.stack.origin,
      '/api/v1/games/' + world.ids.game + '/events',
      { headers: { authorization: 'Bearer ' + token } }
    )
    return Array.from(
      JSON.stringify(events).matchAll(/"call":\{"code":"([^"]+)"/g),
      m => m[1]
    )
  }
  const { m, appId, read, tap } = await openMobile(ctx, world, control)
  const first = await read()
  // The peer scores through the API: an app surface's run has no browser.
  const peer = await apiPeer(ctx, world)
  const wait = async (
    test: (l: Layout) => boolean,
    timeout = 60000
  ): Promise<Layout> => {
    let found: Layout
    await eventually(
      async () => {
        found = await read()
        expect(
          test(found),
          JSON.stringify({
            side: found.side != null,
            rows: found.logText,
            band: found.logBand?.height,
            notice: found.noticeText,
            undo: found.undo,
            root: found.root
          })
        ).equals(true)
      },
      timeout,
      350
    )
    return found!
  }
  const rotate = async (o: Orientation): Promise<Layout> => {
    await m.setOrientation({ orientation: o })
    return await wait(
      l =>
        l.root != null &&
        l.root.width > l.root.height === (o !== 'PORTRAIT') &&
        l.documentId === first.documentId &&
        l.face != null
    )
  }
  const stem = (o: Orientation): string =>
    (ipad ? 'side-' : 'matrix-') + ctx.surface + '-' + o.toLowerCase()
  const capture = async (name: string, notice?: RegExp): Promise<void> => {
    const file = ctx.artifact(name + '.png')
    await eventually(async () => {
      writeFileSync(file, await m.screenshot())
      // The notice is read off the iPhone's own picture, as it was off a
      // simulator's: shown, not only in the tree.
      if (ctx.surface === 'ios-app' && notice != null) {
        const [frame] = screenshotText([file])
        expect(
          frame?.lines.some(line => notice.test(line)),
          name + ' visible notice'
        ).equals(true)
      }
    }, 15000)
  }
  try {
    const ownPitch = async (): Promise<void> => {
      await control.call('PUT', network, { mode: 'watch' })
      const before = await counts()
      // A remote pitch's play holds the pitch buttons (dimmed) while it runs,
      // and a tap then does nothing. Tap again only while neither this screen
      // nor the server has the pitch, so it is never scored twice.
      for (let attempt = 1; ; attempt++) {
        await tap('Ball')
        try {
          await wait(l => l.undo === 'Undo Ball' && l.notice == null, 10000)
          break
        } catch (error) {
          if ((await read()).undo === 'Undo Ball') {
            await wait(l => l.undo === 'Undo Ball' && l.notice == null)
            break
          }
          if (attempt === 6 || (await counts()).length !== before.length)
            throw error
          console.log(`Ball tap ${attempt} did not register; tapping again`)
        }
      }
      await eventually(async () => {
        expect(await counts()).deep.equals([...before, 'B'])
      })
    }
    if (!ipad) await ownPitch()
    for (const [index, o] of orientations.entries()) {
      await rotate(o)
      const beforePeer = await counts()
      await peer.pitch()
      await eventually(async () => {
        expect(await counts()).deep.equals([...beforePeer, 'B'])
      })
      // A stacked web viewport needs the 44pt header, a 20pt row and
      // 8pt clearance above the strip. Some phones fit neither way around.
      const peerRowOrNoSpace = (l: Layout): boolean =>
        (l.logText ?? '').includes('Score P') ||
        (ctx.surface.startsWith('web-') &&
          l.log == null &&
          l.side == null &&
          l.logBand != null &&
          l.logBand.height < 72)
      const withPeer = await wait(peerRowOrNoSpace)
      verify(withPeer, ctx.surface === 'android-app')
      await capture(stem(o))
      if (ipad && index === 0) {
        // The confirmed remote row existed before this client posts its own
        // pitch. Rotations also let its on-field play animation finish.
        await ownPitch()
        const other = o === 'PORTRAIT' ? 'LANDSCAPE_LEFT' : 'PORTRAIT'
        await rotate(other)
        const saved = await wait(l => (l.logText ?? '').includes('Score P'))
        if (withPeer.log != null) expect(saved.logText).equals(withPeer.logText)
        // Landscape always has room for the control. A web portrait may
        // temporarily fit zero rows, but must preserve the collapsed state.
        await tap('Collapse scoring updates')
        await rotate(o)
        if (withPeer.log != null) await wait(l => l.collapsed === true)
        await rotate(other)
        await wait(l => l.collapsed === true)
        await tap('Expand scoring updates')
        await wait(l => l.logText === saved.logText)
        await tap('Dismiss scoring updates')
        await rotate(o)
        await rotate(other)
        await wait(l => l.log == null)
        await rotate(o)
      } else if (!ipad && withPeer.log == null && o === 'LANDSCAPE_LEFT') {
        await rotate('PORTRAIT')
        await wait(peerRowOrNoSpace)
        await rotate(o)
      }
      const stable = await read()
      const before = await counts()
      // Open the menu before cutting the network. WDA can resolve a control
      // while UIKit is still rotating the scene, so verify the menu opened.
      await tap('Open scoring menu')
      if (ctx.surface === 'web-chrome-android') {
        await wait(layout => layout.buttons?.['Set Team Rosters'] != null)
      } else {
        try {
          await m.assertVisible({ text: 'Set Team Rosters', timeout: 4500 })
        } catch {
          if (stable.menu == null) throw new Error('Scoring menu is missing')
          if (ctx.surface === 'ios-app')
            await m.tapOn({
              point:
                Math.round(stable.menu.left + stable.menu.width / 2) +
                ',' +
                Math.round(stable.menu.bottom - 9)
            })
          else await tap('Open scoring menu')
          await m.assertVisible({ text: 'Set Team Rosters', timeout: 12000 })
        }
      }
      if (ipad && ctx.surface === 'ios-app') {
        // The menu opens 8 below ☰, its right edge 4 inside ☰'s, in the
        // field column, never over the side column.
        const opened = await wait(l => l.scoringMenu != null && l.menu != null)
        const panel = opened.scoringMenu!
        const button = opened.menu!
        writeFileSync(
          ctx.artifact(stem(o) + '-menu.json'),
          JSON.stringify({ button, panel, holder: opened.holder }, null, 2)
        )
        expect(panel.top, 'menu top').closeTo(button.bottom + 8, 1.5)
        expect(panel.right, 'menu right').closeTo(button.right - 4, 1.5)
        expect(panel.left, 'menu left').at.least(opened.holder!.left - 1)
        expect(panel.right, 'menu in field').at.most(opened.holder!.right + 1)
        await capture(stem(o) + '-menu')
      }
      await control.call('PUT', network, { mode: 'offline' })
      // Opening the roster reads the current setup from this scoring client's API.
      await tap('Set Team Rosters')
      await eventually(async () => {
        expect(
          ((await control.call('GET', network)) as { failedReads: number })
            .failedReads
        ).greaterThan(0)
      }, 30000)
      if (ctx.surface === 'web-chrome-android') await tap('Back')
      else await backFromRosters(m)
      const disconnected = await wait(
        l => /Offline/i.test(l.noticeText ?? '') && noticeHasArrived(l)
      )
      verify(disconnected, ctx.surface === 'android-app')
      await tap('Called Strike')
      const offline = await wait(
        l =>
          l.undo === 'Undo Called Strike' && /Offline/i.test(l.noticeText ?? '')
      )
      verify(offline, ctx.surface === 'android-app')
      for (const key of [
        'root',
        'holder',
        'deck',
        'face',
        'strip',
        'side',
        'boxScore',
        'logBand'
      ] as const)
        expect(offline[key], key).deep.equals(stable[key])
      expect(await counts()).deep.equals(before)
      await eventually(async () => {
        expect(
          ((await control.call('GET', network)) as { failedWrites: number })
            .failedWrites
        ).greaterThan(0)
      }, 30000)
      const evidence = (await control.call('GET', network)) as {
        failedWrites: number
        failedReads: number
        closedSockets: number
      }
      expect(evidence.failedWrites).greaterThan(0)
      expect(evidence.closedSockets).greaterThan(0)
      await capture(stem(o) + '-offline', /Offline.*Edits will send/i)
      const native = ctx.surface === 'ios-app' || ctx.surface === 'android-app'
      // Resume the scoring app after the connection returns. Its foreground
      // reads establish reachability while the queued pitch is still held.
      if (ctx.surface === 'android-app') {
        // Android's Home tutorial can cover the accessibility tree after
        // returning to the game. Settings backgrounds the scorer directly.
        await m.launchApp({ appId: 'com.android.settings', stopApp: false })
      } else if (native) await m.pressKey({ key: 'home' })
      await control.call('PUT', eventGate, { mode: 'hold' })
      let savingLayout: Layout
      // On the iPhone and iPad the Saving… window is recorded while the tree
      // is still being read: it lasts only until the held write's 10-second
      // request deadline, which a physical device's tree reads use up.
      const pictures =
        ctx.surface === 'ios-app'
          ? await savingCapture(ctx, m, stem(o) + '-saving')
          : null
      try {
        await control.call('PUT', network, { mode: 'online' })
        if (native) await m.launchApp({ appId: appId!, stopApp: false })
        // Android can resume its activity in portrait after leaving Settings.
        // Keep the write held until the requested landscape layout is visible.
        if (ctx.surface === 'android-app' && o === 'LANDSCAPE_LEFT')
          await rotate(o)
        const [saving] = await Promise.all([
          wait(
            l => (l.noticeText ?? '').includes('Saving…') && noticeHasArrived(l)
          ),
          eventually(async () => {
            expect(
              ((await control.call('GET', eventGate)) as { arrivals: number })
                .arrivals
            ).greaterThan(0)
          }, 60000)
        ])
        // Pictured first: the held write misses the client's 10-second
        // request deadline, and the strip then says Offline again.
        if (pictures != null) {
          await pictures.stop()
          pictures.showing(
            /^Saving(?:…|\.{1,3})?$/i,
            stem(o) + '-saving visible notice'
          )
        } else await capture(stem(o) + '-saving', /^Saving(?:…|\.{1,3})?$/i)
        verify(saving, ctx.surface === 'android-app')
        expect(saving.root, 'viewport while saving').deep.equals(offline.root)
        savingLayout = saving
        expect(await counts()).deep.equals(before)
      } finally {
        await pictures?.stop()
        await control.call('DELETE', eventGate)
      }
      await eventually(async () => {
        expect(await counts()).deep.equals([...before, 'C'])
      }, 45000)
      await wait(l => l.notice == null)
      writeFileSync(
        ctx.artifact(stem(o) + '-measurements.json'),
        JSON.stringify(
          { layout: withPeer, offline, saving: savingLayout, evidence },
          null,
          2
        )
      )
      measurements.push({
        orientation: o,
        layout: withPeer,
        offline,
        saving: savingLayout
      })
    }
  } finally {
    try {
      await control.call('DELETE', network)
    } finally {
      try {
        await m.setOrientation({ orientation: 'PORTRAIT' })
      } finally {
        await peer.close()
      }
    }
  }
  return measurements
}

/**
 * The matrix on the device the run was handed, and what each orientation
 * measured. A phone scores upright; an iPad turns and keeps its live log.
 */
export async function mobileScoring(
  ctx: HarnessContext,
  ipad: boolean
): Promise<Measurement[]> {
  // Phones score upright: the apps hold them portrait and a phone browser
  // held sideways is covered (E2, E3). Only an iPad turns here.
  const orientations: Orientation[] = ipad
    ? ['PORTRAIT', 'LANDSCAPE_LEFT']
    : ['PORTRAIT']
  if (ipad) return await exercise(ctx, orientations, true)
  const measured: Measurement[] = []
  for (const o of orientations)
    measured.push(...(await exercise(ctx, [o], false)))
  return measured
}
