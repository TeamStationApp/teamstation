import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
  turnWheel,
  wheelAt,
  type WheelNode,
  wheelValue
} from '../../../e2e/rigs/iosWheel'
import {
  log,
  maestro,
  navigationDaemonName
} from '../../../e2e/rigs/refinementsMaestro'
import {
  recordHubDevice,
  type RecordingDevice
} from '../../test/hubRecording.e2e'
import {
  LONG_LISTS_SHAPE,
  type LongListsSeed,
  longListsSupport
} from '../../test/longListsSeed'
import {
  navigationControl,
  signInWithFixturePassword
} from '../../test/navigationControl.e2e'
import { navTab } from '../../test/navTab.e2e'
import { dismissNotificationAskOn } from '../../test/notificationAsk'

/**
 * The long lists scenarios on a phone, through maestro-d's JavaScript library,
 * against `src/test/longListsFixture.e2e.ts`.
 *
 *   TS_LONG_LISTS_ARTIFACTS=… TS_LONG_LISTS_DEVICE=<id> \
 *   TS_LONG_LISTS_PLATFORM=ios|android TS_LONG_LISTS_CASES=E5,E6 \
 *   TS_MAESTRO_D_CLIENT=… MAESTRO_D_BIN=… \
 *     node -r sucrase/register src/app/screens/longListsNative.e2e.ts
 *
 * `TS_LONG_LISTS_DEVICE` is looked up when the run starts, never written here.
 * The manifest is the fixture's, and the app was built against its
 * `apiBaseUrl`.
 *
 * E5 starts from a fresh sign-in, so run it on an app with no session: a
 * simulator cannot lose its network, so the fixture stops answering it.
 */
interface Device extends RecordingDevice {
  hideKeyboard: () => Promise<unknown>
  launchApp: (options?: unknown) => Promise<unknown>
  stopApp: (options?: unknown) => Promise<unknown>
  openLink: (options: { link: string }) => Promise<unknown>
  tapOn: (selector: unknown) => Promise<unknown>
  assertVisible: (selector: unknown) => Promise<unknown>
  swipe: (options: unknown) => Promise<unknown>
  hierarchy: () => Promise<ViewNode>
  tapOnPoint: (options: { point: string }) => Promise<unknown>
  inputText: (options: { text: string }) => Promise<unknown>
  setOrientation: (options: { orientation: string }) => Promise<unknown>
  screenshot: () => Promise<Uint8Array>
  dragAndDrop: (options: {
    from: { point: string }
    to: { point: string }
    holdDuration: number
    duration: number
  }) => Promise<unknown>
  detach: () => Promise<unknown>
}

/** A node of `hierarchy()`. */
interface ViewNode {
  id?: string
  text?: string
  type?: string
  bounds?: { x: number; y: number; width: number; height: number }
  children?: ViewNode[]
}

/** A schedule row in a hierarchy. */
interface ScreenRow {
  y: number
  /** The game's own, for a row with replies, as a date may be two games'. */
  name: string | undefined
  /** What its counts say, in words. */
  replies: string
  ids: string[]
  words: string
}

interface Manifest extends LongListsSeed {
  origin: string
  apiBaseUrl: string
  controlOrigin: string
  email: string
  signInLinkRoute: string
  phoneNetworkRoute: string
}

const ENTITY_SCHEME = process.env.TS_LONG_LISTS_ENTITY_SCHEME ?? 'teamstation'
const APP_ID = process.env.TS_LONG_LISTS_APP_ID ?? 'app.teamstation.app'
/** The first page stored when the phone opens Schedule. */
const UPCOMING_PAGE = '/api/v1/events?paged=1&when=upcoming'
/** A row of the upcoming list, whichever day the run is. */
const ROW_TEXT = 'Demo Hawks'
/** How far the pills may stand from where they pinned, in points. */
const PINNED_SLACK = 2
/** Swipes that pass the end of a first page of 50 rows. */
const SWIPES_PAST_A_PAGE = 24
/** A drag that leaves no fling, and what a drag's start takes from it. */
const DRAG_POINTS = 350
const DRAG_SLACK = 24
/** More than a row or two settling: a page of rows. */
const ROWS_LANDED = 2000
const FLING_POINTS = 420
const FLING_MS = 90
/** A fling over a read goes this share of a plain one, or to the list's top. */
const MOMENTUM_KEPT = 0.7
/**
 * How many times its finger's travel a plain fling carries the page, so that
 * it is known to carry momentum before a fling over a read is held to it.
 */
const FLUNG = 2
/** The section title and its space, from the pills to the first row. */
const MOST_BELOW_PILLS = 110
/** The screen's width, and where a row is clear of the tab bar. */
const PHONE_WIDTH = 402
const LOWEST_ROW = 700
const ALL_CASES = 'E1,E2,E3,E4,E5,E6,E7,E8,E9,E10,E11,E12,E13,E14,E15'
/** The umpire schedule's second sort wheel under Date: Division and Certification. */
const THEN_BY = [
  'Division · A to Z',
  'Division · Z to A',
  'Division · league order',
  'Division · reverse order',
  'Certification · A to Z',
  'Certification · Z to A'
]

function required(name: string): string {
  const value = process.env[name]
  if (value == null || value === '') throw new Error(`Supply ${name}`)
  return value
}

/**
 * A session of the fixture's person (101) for the API, from a second
 * e-mailed link, as `signIn` signs the phone in: a case sends it as a bearer
 * header to read what the phone saved.
 */
async function apiSession(manifest: Manifest): Promise<string> {
  const asked = await fetch(`${manifest.apiBaseUrl}/auth/email-code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: manifest.email })
  })
  assert.equal(asked.status, 202)
  const answer = await navigationControl(
    `${manifest.origin}${manifest.signInLinkRoute}?email=${encodeURIComponent(manifest.email)}`
  )
  assert.ok(answer.ok, 'apiSession: no sign-in mail')
  const { link } = (await answer.json()) as { link?: string }
  const token = link?.split('/signin/')[1]
  assert.ok(token != null && token !== '', 'apiSession: no sign-in link')
  const verified = await fetch(`${manifest.apiBaseUrl}/auth/link/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token })
  })
  assert.equal(verified.status, 200, 'apiSession: the link signs in')
  return ((await verified.json()) as { token: string }).token
}

async function main(): Promise<void> {
  const artifacts = required('TS_LONG_LISTS_ARTIFACTS')
  const device = required('TS_LONG_LISTS_DEVICE')
  const platform = required('TS_LONG_LISTS_PLATFORM')
  assert.ok(platform === 'ios' || platform === 'android', platform)
  const support = longListsSupport()
  await mkdir(artifacts, { recursive: true })
  const manifest = JSON.parse(
    await readFile(join(support, 'native-manifest.json'), 'utf8')
  ) as Manifest
  const chosen = (process.env.TS_LONG_LISTS_CASES ?? ALL_CASES)
    .split(',')
    .map(name => name.trim())
  const daemon = await maestro(
    process.env.MAESTRO_D ?? navigationDaemonName(`longListsNative-${platform}`)
  )
  const teamId = process.env.MAESTRO_D_TEAM_ID
  const m = (await daemon.attach({
    device,
    platform,
    appId: APP_ID,
    artifacts: 'on-failure',
    ...(teamId != null && teamId !== '' ? { teamId } : {})
  })) as unknown as Device
  // A remote adapter can supply the two Android operations absent from the
  // hub protocol: physical display density and the precisely timed gesture.
  const geometry = device.includes('@')
    ? process.env.TS_LONG_LISTS_ANDROID_GEOMETRY
    : undefined
  let scale = 1
  const phone = platform === 'android'
  const note = async (line: string): Promise<void> => {
    await log(support, `longLists-${platform}.log`, line)
  }
  const visible = async (text: string, timeout = 15000): Promise<void> => {
    await m.assertVisible({ text, timeout })
  }
  const shown = async (text: string, timeout = 3000): Promise<boolean> =>
    await m
      .assertVisible({ text, timeout })
      .then(() => true)
      .catch(() => false)
  const tap = async (text: string): Promise<void> => {
    await m.tapOn({ text, timeout: 15000 })
    await new Promise(resolve => setTimeout(resolve, 700))
  }
  const scrollDown = async (times: number): Promise<void> => {
    for (let swipe = 0; swipe < times; swipe++)
      await m.swipe({ start: '50%, 75%', end: '50%, 25%', duration: 300 })
  }
  const pause = async (ms: number): Promise<void> => {
    await new Promise(resolve => setTimeout(resolve, ms))
  }
  const recorded = async (
    name: string,
    run: () => Promise<void>
  ): Promise<void> => {
    if (device.includes('@')) {
      await recordHubDevice(m, join(artifacts, name), run)
      return
    }
    // maestro-d's iOS driver does not record, and a simulator can itself.
    if (platform === 'ios') {
      const video = spawn('xcrun', [
        'simctl',
        'io',
        device,
        'recordVideo',
        '--codec=h264',
        '--force',
        join(artifacts, name)
      ])
      await pause(1000)
      try {
        await run()
      } finally {
        const stopped = new Promise(resolve => video.once('exit', resolve))
        video.kill('SIGINT')
        await stopped
      }
      return
    }
    const shell = (...command: string[]): string[] => [
      '-s',
      device,
      'shell',
      ...command
    ]
    const onPhone = '/sdcard/longLists.mp4'
    const video = spawn('adb', shell('screenrecord', onPhone))
    await pause(1000)
    try {
      await run()
    } finally {
      const stopped = new Promise(resolve => video.once('exit', resolve))
      execFileSync('adb', shell('pkill', '-INT', 'screenrecord'))
      await stopped
      await pause(1000)
      execFileSync('adb', [
        '-s',
        device,
        'pull',
        onPhone,
        join(artifacts, name)
      ])
    }
  }
  const shot = async (name: string): Promise<void> => {
    await writeFile(join(artifacts, name), await m.screenshot())
  }
  /** A proving artifact, under its own name in TS_UMPIRE_PROOF when set. */
  const proof = async (name: string): Promise<void> => {
    const dir = process.env.TS_UMPIRE_PROOF ?? artifacts
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, name), await m.screenshot())
  }
  const signIn = async (): Promise<void> => {
    await m.launchApp({ appId: APP_ID, stopApp: true })
    if (!(await shown('Sign in to TeamStation', 15000))) return
    const credentials = process.env.TS_NAV_SIGN_IN_FILE
    if (platform === 'android' && credentials != null) {
      await signInWithFixturePassword(m, manifest.email, credentials)
      await visible('Your Home', 30000)
      return
    }
    const asked = await fetch(`${manifest.apiBaseUrl}/auth/email-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: manifest.email })
    })
    assert.equal(asked.status, 202)
    const answer = await navigationControl(
      `${manifest.origin}${manifest.signInLinkRoute}?email=${encodeURIComponent(manifest.email)}`
    )
    assert.ok(answer.ok, 'No sign-in mail')
    const { link } = (await answer.json()) as { link?: string }
    const token = link?.split('/signin/')[1]
    assert.ok(token != null && token !== '', 'No sign-in link')
    await m.openLink({ link: `teamstation://signin/${token}` })
    await visible('Your Home', 30000)
  }
  const onSchedule = async (): Promise<void> => {
    await navTab(m, 'schedule')
    await visible('Upcoming')
  }
  /** Tells the fixture how the phone stands, and hears what it has read. */
  const phoneNetwork = async (offline?: boolean): Promise<string[]> => {
    const asked = offline == null ? '' : `?offline=${offline ? 1 : 0}`
    const answer = await navigationControl(
      `${manifest.controlOrigin}${manifest.phoneNetworkRoute}${asked}`
    )
    return ((await answer.json()) as { seen: string[] }).seen
  }
  const withPhoneOffline = async (run: () => Promise<void>): Promise<void> => {
    await phoneNetwork(true)
    try {
      await run()
    } finally {
      await phoneNetwork(false)
    }
  }
  /** The top of the pills on the screen. */
  const pillsTop = async (): Promise<number> => {
    const find = (node: ViewNode): ViewNode | undefined =>
      node.text === 'Past' && node.bounds != null
        ? node
        : (node.children ?? []).map(find).find(found => found != null)
    const past = find(await m.hierarchy())
    assert.ok(past?.bounds != null, 'No Past pill on the screen')
    return past.bounds.y
  }

  const all = async (): Promise<ViewNode[]> => {
    const flat: ViewNode[] = []
    const walk = (node: ViewNode): void => {
      flat.push(node)
      for (const child of node.children ?? []) walk(child)
    }
    // A busy phone can miss the daemon's deadline for reading the tree.
    let tree: ViewNode | undefined
    for (let read = 0; tree == null; read++) {
      tree = await m.hierarchy().catch((error: unknown) => {
        if (read === 7) throw error
        return undefined
      })
    }
    walk(tree)
    return flat
  }
  /** Reads until two agree half a second apart: a fling has stopped. */
  const settled = async (): Promise<ViewNode[]> => {
    let last = JSON.stringify(await all())
    for (let read = 0; read < 16; read++) {
      await pause(500)
      const now = await all()
      if (JSON.stringify(now) === last) return now
      last = JSON.stringify(now)
    }
    throw new Error('The screen never settled')
  }
  /** The team's or the division's section pills, by the strip's Stats pill. */
  const statsPill = (nodes: ViewNode[]): ViewNode => {
    const stats = nodes.find(
      node => node.text === 'Stats' && node.type !== 'StaticText'
    )
    const found =
      stats ?? nodes.find(node => node.text === 'Stats' && node.bounds != null)
    assert.ok(found?.bounds != null, 'No section pills on the screen')
    return found
  }
  const pillsBottom = (nodes: ViewNode[]): number => {
    const { y, height } = statsPill(nodes).bounds!
    return y + height
  }
  const tapPill = async (name: string): Promise<void> => {
    const nodes = await all()
    const strip = statsPill(nodes).bounds!
    const pill = nodes
      .filter(node => node.text === name && node.bounds != null)
      .sort(
        (a, b) =>
          Math.abs(a.bounds!.y - strip.y) - Math.abs(b.bounds!.y - strip.y)
      )[0]
    assert.ok(pill?.bounds != null, `No ${name} pill`)
    const { x, y, width, height } = pill.bounds
    await m.tapOnPoint({
      point: `${Math.round(x + width / 2)},${Math.round(y + height / 2)}`
    })
    await pause(700)
  }
  /** Each schedule row drawn: its top, and what lies within it. */
  const rowsOf = (nodes: ViewNode[]): ScreenRow[] =>
    nodes
      .filter(node => node.id === 'scheduleGame' && node.bounds != null)
      .map(({ bounds }) => {
        const { x, y, width, height } = bounds!
        const inside = nodes.filter(({ bounds: at }) => {
          return (
            at != null &&
            at.x >= x - 1 &&
            at.y >= y - 1 &&
            at.x + at.width <= x + width + 1 &&
            at.y + at.height <= y + height + 1
          )
        })
        return {
          y,
          name: inside.find(
            node => node.id?.startsWith('schedule-rsvps-') === true
          )?.id,
          replies: inside
            .filter(node => node.id?.startsWith('player-rsvp-count-') === true)
            .map(node => node.text)
            .join(', '),
          ids: inside.flatMap(node => (node.id == null ? [] : [node.id])),
          // In no order: the same row can be read in another.
          words: [
            ...new Set(
              inside.flatMap(node =>
                (phone || node.type === 'StaticText') && node.text != null
                  ? [node.text]
                  : []
              )
            )
          ]
            .sort()
            .join(' ')
        }
      })
      .sort((a, b) => a.y - b.y)
  const contentOf = (nodes: ViewNode[]): ViewNode['bounds'] & object => {
    const content = nodes.find(node => node.id === 'teamTabContent')
    assert.ok(content?.bounds != null, 'No tab content')
    return content.bounds
  }
  /** The first game drawn, by its place in the seed. */
  const gameAt = (nodes: ViewNode[]): number => {
    const places = rowsOf(nodes).map(({ name }) =>
      Number(/gam_long_(\d+)/.exec(name ?? '')?.[1])
    )
    return places.find(place => !Number.isNaN(place)) ?? Number.NaN
  }
  /**
   * How far down the list the second reading stands from the first, in
   * points. Measured at the list's foot, which rows landing above it leave
   * where the reader's rows are. An Android tree stops at the screen, so
   * there it is in games passed.
   */
  const travel = (from: ViewNode[], to: ViewNode[]): number => {
    if (phone) return Math.abs(gameAt(from) - gameAt(to))
    const a = contentOf(from)
    const b = contentOf(to)
    return Math.abs(a.y + a.height - (b.y + b.height))
  }
  /**
   * `travel` in points. An Android tree's rows are counted in games, so they
   * are measured by the screen's: its rows' spread over the games they span.
   */
  const travelPoints = (from: ViewNode[], to: ViewNode[]): number => {
    if (!phone) return travel(from, to)
    const placed = rowsOf(from).flatMap(({ y, name }) => {
      const place = Number(/gam_long_(\d+)/.exec(name ?? '')?.[1])
      return Number.isNaN(place) ? [] : [{ y, place }]
    })
    const first = placed[0]
    const last = placed.at(-1)
    assert.ok(
      first != null && last != null && last.place !== first.place,
      'Two games on the screen to measure a game by'
    )
    const perGame = Math.abs((last.y - first.y) / (last.place - first.place))
    return Math.round((travel(from, to) * perGame) / scale)
  }
  const olderReads = (seen: string[]): number =>
    seen.filter(
      path =>
        path.startsWith(`/api/v1/teams/${manifest.teamId}/games?`) &&
        path.includes('cursor=')
    ).length
  /**
   * A finger on the page through this daemon's WebDriverAgent: `dy` points
   * in `ms`, then held for `hold`. With no hold it flings, which maestro-d's
   * `swipe` never does.
   */
  const gesture = async (
    dy: number,
    ms: number,
    hold: number
  ): Promise<void> => {
    const x = 200
    const from = dy > 0 ? 300 : 700
    if (geometry != null) {
      execFileSync(geometry, [
        device,
        'gesture',
        ...[x, from, dy, ms, hold, scale].map(String)
      ])
      return
    }
    if (platform === 'android') {
      const place = (points: number): string =>
        String(Math.round(points * scale))
      if (hold > 0) {
        // `input swipe` has no last move: its time-sliced samples stop where
        // the clock did, so a busy phone drags the page short of the finger.
        // These reach the end of the drag however long they take. A scroll
        // view takes the page on the first move past its slop and spends that
        // move doing so, so that one is on top of the drag.
        const slop = Math.sign(dy) * 10
        const steps = Array.from({ length: 16 }, (_, step) => (step + 1) / 16)
        const touch = (action: string, y: number): string =>
          `input motionevent ${action} ${place(x)} ${place(y)}`
        execFileSync('adb', [
          '-s',
          device,
          'shell',
          [
            touch('DOWN', from),
            touch('MOVE', from + slop),
            ...steps.flatMap(part => [
              touch('MOVE', from + slop + dy * part),
              'sleep 0.03'
            ]),
            `sleep ${hold / 1000}`,
            // Still, as the phone's measure of a finger's speed hears it.
            touch('MOVE', from + slop + dy),
            'sleep 0.05',
            touch('MOVE', from + slop + dy),
            'sleep 0.05',
            touch('MOVE', from + slop + dy),
            touch('UP', from + slop + dy)
          ].join(' && ')
        ])
        return
      }
      execFileSync('adb', [
        '-s',
        device,
        'shell',
        'input',
        'swipe',
        place(x),
        place(from),
        place(x),
        place(from + dy),
        String(ms + hold)
      ])
      return
    }
    const move = (y: number, duration: number): unknown => ({
      type: 'pointerMove',
      duration,
      x,
      y,
      origin: 'viewport'
    })
    const { url, session } = await webDriver()
    const body = JSON.stringify({
      actions: [
        {
          type: 'pointer',
          id: 'finger',
          parameters: { pointerType: 'touch' },
          actions: [
            move(from, 0),
            { type: 'pointerDown', button: 0 },
            move(from + dy, ms),
            ...(hold > 0 ? [{ type: 'pause', duration: hold }] : []),
            { type: 'pointerUp', button: 0 }
          ]
        }
      ]
    })
    const answer = await fetch(`${url}/session/${session}/actions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body
    })
    assert.equal(answer.status, 200, await answer.text())
  }
  let driver: { url: string; session: string } | undefined
  const webDriver = async (): Promise<{ url: string; session: string }> => {
    if (driver != null) return driver
    const { info } = daemon as unknown as { info: { runDir: string } }
    const log = await readFile(join(info.runDir, 'daemon.log'), 'utf8')
    const port = log
      .split('\n')
      .filter(line => line.includes(`Starting WDA on device ${device} (port:`))
      .at(-1)
      ?.match(/\(port: (\d+)\)/)?.[1]
    assert.ok(port != null, 'This daemon started WebDriverAgent')
    const url = `http://127.0.0.1:${port}`
    const status = (await (await fetch(`${url}/status`)).json()) as {
      sessionId: string
    }
    driver = { url, session: status.sessionId }
    return driver
  }

  const webOnly = (name: string) => async () => {
    await note(
      `${name}: a browser scenario, in the harness's app-shell/lists list-screens`
    )
  }
  const cases: Record<string, () => Promise<void>> = {
    E1: webOnly('E1'),
    E2: webOnly('E2'),
    E3: webOnly('E3'),
    E4: webOnly('E4'),
    E5: async () => {
      // A phone caches Schedule when first opened. Its background offline
      // scoring set only prepares the three eligible games.
      await onSchedule()
      await visible(ROW_TEXT, 30000)
      assert.ok(
        (await phoneNetwork()).some(path => path.startsWith(UPCOMING_PAGE)),
        'Schedule read its first page'
      )
      await navTab(m, 'home')
      await visible('Your Home')
      const stored = (await phoneNetwork()).length
      await pause(2000)
      await withPhoneOffline(async () => {
        await onSchedule()
        await visible(ROW_TEXT)
        await note('E5: Schedule painted offline from its stored first page')
      })
      assert.ok((await phoneNetwork()).length >= stored)

      await recorded(`${platform}-schedule-pills.mp4`, async () => {
        await tap('Past')
        await visible('Demo Owls')
        const atRest = await pillsTop()
        await scrollDown(1)
        const pinned = await pillsTop()
        assert.ok(pinned < atRest, 'E5: the pills went up with the page')
        await scrollDown(5)
        assert.ok(
          Math.abs((await pillsTop()) - pinned) <= PINNED_SLACK,
          'E5: the pills stay pinned at depth'
        )
        await visible(ROW_TEXT)
        for (const pill of ['All', 'Past', 'All', 'Upcoming', 'Past']) {
          await tap(pill)
          await pause(500)
          assert.ok(
            Math.abs((await pillsTop()) - pinned) <= PINNED_SLACK,
            `E5: ${pill} holds the pills`
          )
          await visible(ROW_TEXT)
          await visible('games')
        }
        // The page dragged back, and the head comes down with it.
        await m.swipe({ start: '50%, 30%', end: '50%, 80%', duration: 300 })
        await m.swipe({ start: '50%, 30%', end: '50%, 80%', duration: 300 })
        await pause(800)
        assert.ok(
          Math.abs((await pillsTop()) - atRest) <= PINNED_SLACK,
          'E5: the pills come back down at the top'
        )
      })

      await withPhoneOffline(async () => {
        await m.stopApp({ appId: APP_ID })
        await m.launchApp({ appId: APP_ID, stopApp: true })
        await visible('Your Home', 30000)
        // The offline banner moves the tab bar when the cached Home opens.
        await m.assertVisible({ id: 'offlineBannerText', timeout: 30000 })
        await settled()
        await onSchedule()
        await visible(ROW_TEXT, 30000)
        await pause(1500)
        await shot(`${platform}-offline-paint.png`)
        await note('E5: relaunched offline, the stored first page painted')
        await scrollDown(SWIPES_PAST_A_PAGE)
        await visible('Could not load more', 30000)
        await visible('Retry')
        await shot(`${platform}-offline-retry.png`)
      })
      await tap('Retry')
      await pause(2000)
      assert.ok(
        !(await shown('Could not load more', 1000)),
        'E5: Retry reads the next page'
      )
    },
    E6: async () => {
      const openTeam = async (): Promise<void> => {
        await m.openLink({
          link: `${ENTITY_SCHEME}://teams/${manifest.teamId}?tab=schedule`
        })
        await visible('Stats')
        await pause(2500)
      }
      const nextControl = `schedule-rsvp-control-${manifest.nextGameId}`
      const drawn = (nodes: ViewNode[]): boolean =>
        rowsOf(nodes).some(({ ids }) => ids.includes(nextControl))
      /**
       * The next item's row starts right under the pills. That is the next
       * game, or the week's practice when one falls just before it.
       */
      const onNextGame = async (step: string): Promise<void> => {
        // Rows may yet be on their way, on a machine with much else to do.
        let nodes = await settled()
        for (let wait = 0; wait < 30 && !drawn(nodes); wait++) {
          await pause(1000)
          nodes = await settled()
        }
        assert.ok(drawn(nodes), `E6: ${step}: the next game's row is drawn`)
        const rows = rowsOf(nodes)
        const game = rows.findIndex(({ ids }) => ids.includes(nextControl))
        // The list opens on the first thing not over: a practice under way,
        // and a game played this morning after it, are no longer asking.
        const standing = (row: ScreenRow): number => row.y - pillsBottom(nodes)
        const opensOn = (at: number): boolean =>
          at > 0 &&
          standing(rows[at - 1]) >= -PINNED_SLACK * scale &&
          (rows[at - 1].words.includes('Practice') ||
            !rows[at - 1].ids.some(id =>
              id.startsWith('schedule-rsvp-control-')
            ))
        let top = game
        while (game - top < 2 && opensOn(top)) top--
        const row = rows[top]
        const under = standing(row)
        assert.ok(
          under >= -PINNED_SLACK * scale && under <= MOST_BELOW_PILLS * scale,
          `E6: ${step}: the row stands ${under} under the pills`
        )
        await note(`E6: ${step}: the row stands ${under} under the pills`)
      }
      await openTeam()
      await onNextGame('opens at the next game')
      await tapPill('Videos')
      await pause(800)
      await tapPill('Schedule')
      await pause(800)
      await onNextGame('anchors again from Videos')

      await recorded(`${platform}-team-older-rows.mp4`, async () => {
        // Drags that leave no fling, so that where a row should be is known:
        // up the page until older rows have landed above it.
        let landed = 0
        const readsAtFirst = olderReads(await phoneNetwork())
        // An Android tree holds only what is on the screen, so that a row can
        // be followed only over a shorter drag.
        const dragPoints = phone ? DRAG_POINTS / 2 : DRAG_POINTS
        for (let drag = 0; drag < 40 && landed === 0; drag++) {
          const start = await settled()
          const row = rowsOf(start).find(
            ({ y, name }) => y >= pillsBottom(start) && name != null
          )
          assert.ok(row != null, 'E6: a row under the pills')
          await gesture(dragPoints, 1200, 400)
          const end = await settled()
          const after = rowsOf(end).find(({ name }) => name === row.name)
          // An emulator now and then flings an injected drag, which says
          // nothing of a row that no read could have moved.
          const reading = olderReads(await phoneNetwork()) > readsAtFirst
          const past = dragPoints * scale + DRAG_SLACK * scale
          if (phone && !reading && (after == null || after.y - row.y > past)) {
            await note(`E6: drag ${drag}: flung, not counted`)
            continue
          }
          assert.ok(after != null, `E6: ${row.name} is still drawn`)
          const moved = after.y - row.y
          assert.ok(
            Math.abs(moved - dragPoints * scale) <= DRAG_SLACK * scale,
            `E6: ${row.name} moved ${moved} on a drag of ${dragPoints * scale}`
          )
          if (phone) landed = olderReads(await phoneNetwork()) - readsAtFirst
          else
            landed =
              contentOf(end).height - contentOf(start).height > ROWS_LANDED
                ? contentOf(end).height - contentOf(start).height
                : 0
          await note(
            `E6: drag ${drag}: the row moved ${moved}, ${landed} landed above`
          )
        }
        assert.ok(landed > 0, 'E6: older rows arrived above the reader')

        // A fling over rows already there, then one up through the place
        // where the next older page is read.
        const before = await settled()
        await gesture(-FLING_POINTS, FLING_MS, 0)
        const flung = await settled()
        const plain = travel(before, flung)
        const plainPoints = travelPoints(before, flung)
        await note(
          `E6: a plain fling went ${plain}${phone ? ' games' : ' pt'}, ${plainPoints} pt for a finger's ${FLING_POINTS}`
        )
        assert.ok(
          plainPoints >= FLUNG * FLING_POINTS,
          `E6: a plain fling carries momentum: ${plainPoints} pt for a finger's ${FLING_POINTS}`
        )
        const reads = olderReads(await phoneNetwork())
        for (let fling = 0; fling < 12; fling++) {
          const from = await settled()
          const room = phone ? Infinity : pillsBottom(from) - contentOf(from).y
          const read = olderReads(await phoneNetwork())
          await gesture(FLING_POINTS, FLING_MS, 0)
          const to = await settled()
          const went = travel(to, from)
          const during = olderReads(await phoneNetwork()) - read
          await note(
            `E6: fling ${fling}: went ${went}${phone ? ' games' : ' pt'} of ${Math.round(room)} to the list's top, ${during} older reads`
          )
          if (during > 0) {
            assert.ok(
              went >= MOMENTUM_KEPT * Math.min(plain, room),
              `E6: a fling kept its momentum over a read: ${went} of ${plain}`
            )
            break
          }
          assert.ok(fling < 11, 'E6: no read came during a fling')
        }
        assert.ok(olderReads(await phoneNetwork()) > reads)
      })

      await recorded(`${platform}-rsvp-row-state.mp4`, async () => {
        await m.stopApp({ appId: APP_ID })
        await m.launchApp({ appId: APP_ID, stopApp: true })
        await visible('Your Home', 30000)
        await openTeam()
        // Past the rows kept drawn around the next game, so that it can leave.
        await gesture(-FLING_POINTS, FLING_MS, 0)
        const nodes = await settled()
        const control = nodes.find(
          node =>
            node.id?.startsWith('schedule-rsvp-control-') === true &&
            node.bounds != null &&
            node.bounds.y > pillsBottom(nodes) + 40 * scale &&
            node.bounds.y < 600 * scale
        )
        assert.ok(control?.bounds != null, 'E6: an RSVP on the screen')
        const { x, y, width, height } = control.bounds
        await m.tapOnPoint({
          point: `${x + Math.round(width / 2)},${y + Math.round(height / 2)}`
        })
        await pause(1200)
        await m.tapOn({ text: 'Yes for .*', index: 0, timeout: 10000 })
        await pause(800)
        await m.tapOn({ text: 'Done', timeout: 10000 })
        // An RSVP asks about notifications once per person per device.
        await dismissNotificationAskOn(m)
        await pause(800)
        const rowId = control.id!
        const answer = rowsOf(await settled()).find(({ ids }) =>
          ids.includes(rowId)
        )
        assert.ok(
          answer?.ids.includes('schedule-rsvp-avatars') === true,
          'E6: the answer shows on the row'
        )
        await note(`E6: answered: ${answer.replies}`)
        await gesture(-FLING_POINTS, FLING_MS, 0)
        await gesture(-FLING_POINTS, FLING_MS, 0)
        assert.ok(
          !(await settled()).some(node => node.id === rowId),
          'E6: the answered row has left the list'
        )
        let back: ScreenRow | undefined
        // An Android fling goes further than the rows `back` looks at, so that
        // it can pass the row between one look and the next.
        for (let fling = 0; fling < 40 && back == null; fling++) {
          if (phone) await gesture(DRAG_POINTS, 1200, 400)
          else await gesture(FLING_POINTS / 2, FLING_MS, 0)
          const shown = await settled()
          back = rowsOf(shown).find(
            ({ ids, y }) => ids.includes(rowId) && y > 0 && y < 700 * scale
          )
        }
        assert.ok(back != null, 'E6: the answered row came back')
        await pause(1500)
        const again = rowsOf(await settled()).find(({ ids }) =>
          ids.includes(rowId)
        )
        assert.ok(
          again?.ids.includes('schedule-rsvp-avatars') === true,
          'E6: the answer stays'
        )
        assert.equal(again.replies, answer.replies, 'E6: the counts stay')
        await note(`E6: back again: ${again.replies}`)
      })
    },
    E7: async () => {
      await m.openLink({
        link: `${ENTITY_SCHEME}://divisions/${manifest.divisionId}`
      })
      await visible('Stats')
      await pause(1500)
      /** What the hero says, whatever is on the screen. */
      const hero = async (): Promise<string> => {
        const nodes = await all()
        const figure = (label: string): string | undefined => {
          const name = nodes.find(
            node => node.text?.toUpperCase() === label && node.bounds != null
          )?.bounds
          if (name == null) return undefined
          // The figure stands under its name, in the same column.
          return nodes.find(
            ({ text, bounds }) =>
              /^\d+$/.test(text ?? '') &&
              bounds != null &&
              bounds.y > name.y &&
              bounds.y - name.y < 60 &&
              Math.abs(bounds.x - name.x) < 60
          )?.text
        }
        return `${figure('GAMES')} games, ${figure('VIDEOS')} videos`
      }
      const counts = await hero()
      await note(`E7: the hero says ${counts}`)
      await tapPill('Schedule')
      await tap('Past')
      await pause(1000)
      for (let fling = 0; fling < 3; fling++)
        await gesture(-FLING_POINTS, FLING_MS, 0)
      await settled()
      assert.equal(await hero(), counts, 'E7: at depth')
      const rowsOnScreen = async (): Promise<number> =>
        (await all()).filter(
          node =>
            node.id === 'schedule-date' &&
            node.bounds != null &&
            node.bounds.y > 0 &&
            node.bounds.y < 800 &&
            node.bounds.x >= 0 &&
            node.bounds.x < 402
        ).length
      // The pills are in the page's flow, and scroll away with it.
      const toPills = async (): Promise<void> => {
        for (let fling = 0; fling < 12; fling++) {
          const nodes = await settled()
          const pill = nodes.find(node => node.text === 'Upcoming')?.bounds
          if (pill != null && pill.y > 120 && pill.y < 700) return
          await gesture(FLING_POINTS, FLING_MS, 0)
        }
        throw new Error('E7: the pills never came back')
      }
      await toPills()
      for (const [pill, kept] of [
        ['Upcoming', false],
        ['Past', true],
        ['All', false],
        ['Past', true],
        ['Upcoming', true]
      ] as const) {
        await toPills()
        await tap(pill)
        await pause(kept ? 100 : 1500)
        const rows = await rowsOnScreen()
        await note(`E7: ${pill}: ${rows} rows on the screen as it lands`)
        if (kept) assert.ok(rows > 0, `E7: ${pill} comes back with rows`)
        await settled()
        assert.equal(await hero(), counts, `E7: on ${pill}`)
      }
      await tapPill('Videos')
      await pause(1500)
      assert.equal(await hero(), counts, 'E7: on Videos')
      await tapPill('Schedule')
      await pause(600)
      assert.ok((await rowsOnScreen()) > 0, 'E7: Schedule comes back with rows')
      await shot(`${platform}-division-kept.png`)
    },
    E8: webOnly('E8'),
    E9: async () => {
      const ROW = 'notification-row-'
      const rowsOnShow = async (): Promise<string[]> =>
        (await all())
          .map(node => node.id ?? '')
          .filter(id => id.startsWith(ROW))
      /** Up until the mode pills stand on the screen, not just in the tree. */
      const toPills = async (): Promise<void> => {
        for (let swipe = 0; swipe < 80; swipe++) {
          const pill = (await all()).find(
            node => node.text === 'Pending' && node.bounds != null
          )?.bounds
          if (pill != null && pill.y > 90 && pill.y < 700) return
          await m.swipe({ start: '50%, 25%', end: '50%, 85%', duration: 200 })
        }
        throw new Error('E9: the mode pills never came back')
      }
      /** Down the list to its end, from the top. */
      const readDown = async (): Promise<Set<string>> => {
        await toPills()
        await pause(800)
        const seen = new Set<string>()
        for (let still = 0; still < 3;) {
          const before = seen.size
          for (const row of await rowsOnShow()) seen.add(row)
          assert.ok(!(await shown('Load more', 300)), 'E9: no Load more')
          await m.swipe({ start: '50%, 70%', end: '50%, 30%', duration: 800 })
          await pause(800)
          still = seen.size === before ? still + 1 : 0
        }
        return seen
      }
      const pagesRead = async (mode: string): Promise<number> =>
        new Set(
          (await phoneNetwork()).filter(
            url =>
              url.includes('/me/notifications?') &&
              url.includes(mode) &&
              url.includes('cursor=')
          )
        ).size

      await m.openLink({ link: `${ENTITY_SCHEME}://notifications` })
      await visible('Pending')
      const firstReminder = `${ROW}nev_long_reminder_1`
      await m.assertVisible({ id: firstReminder, timeout: 30000 })
      const { pendingNotices, sentNotices, reminders } = LONG_LISTS_SHAPE
      const opening = await rowsOnShow()
      assert.equal(
        opening[0],
        firstReminder,
        `E9: reminders come first, in ${opening.join(' ')}`
      )
      await tap('Dismiss')
      await pause(1200)
      assert.ok(
        !(await rowsOnShow()).includes(opening[0]),
        'E9: the dismissed row leaves'
      )
      await shot(`${platform}-notifications.png`)
      const pending = await readDown()
      assert.equal(pending.size, pendingNotices + reminders - 1, 'E9: Pending')
      assert.ok(!pending.has(opening[0]), 'E9: it stays gone')
      assert.ok((await pagesRead('')) >= 1, 'E9: Pending reads its next page')
      await note(`E9: Pending showed ${pending.size} rows by page`)

      await toPills()
      await tap('Sent')
      await pause(1200)
      const sent = await readDown()
      assert.equal(sent.size, sentNotices, 'E9: Sent')
      await note(`E9: Sent showed ${sent.size} rows`)

      await toPills()
      await tap('History')
      await pause(1200)
      const history = await readDown()
      assert.ok(history.has(opening[0]), 'E9: dismissed, it is in History')
      assert.ok(
        (await pagesRead('history=1')) >= 1,
        'E9: History reads its next page'
      )
      await shot(`${platform}-notifications-history.png`)
      await note(`E9: History showed ${history.size} rows by page`)
    },
    E10: async () => {
      const ROW = 'player-highlight-'
      await m.openLink({
        link: `${ENTITY_SCHEME}://players/${manifest.playerId}`
      })
      await visible('Player sections')
      await pause(1500)
      const seen = new Set<string>()
      for (let still = 0; still < 3;) {
        const before = seen.size
        for (const node of await settled())
          if (node.id?.startsWith(ROW) === true) seen.add(node.id)
        assert.ok(!(await shown('Show more', 300)), 'E10: no Show more')
        await m.swipe({ start: '50%, 70%', end: '50%, 30%', duration: 800 })
        await pause(800)
        still = seen.size === before ? still + 1 : 0
      }
      assert.equal(seen.size, manifest.playerHighlights, 'E10: the last one')
      const pages = new Set(
        (await phoneNetwork()).filter(
          url =>
            url.includes(`/players/${manifest.playerId}/highlights`) &&
            url.includes('before=')
        )
      )
      assert.ok(pages.size > 0, 'E10: pages read with no button')
      await shot(`${platform}-player-videos.png`)
      await note(`E10: ${seen.size} highlights over ${pages.size + 1} pages`)
    },
    E11: async () => {
      const ROW = 'game-highlight-'
      const picture = (nodes: ViewNode[]): number => {
        const found = nodes.find(node => node.id === 'event-pegged-video')
        assert.ok(found?.bounds != null, 'E11: no picture on the screen')
        return found.bounds.y
      }
      /** To the list's end from `from`, holding the picture where it pins. */
      const readDown = async (
        layout: string,
        from: string,
        to: string
      ): Promise<void> => {
        await m.swipe({ start: from, end: to, duration: 800 })
        await pause(800)
        const pinned = picture(await settled())
        const seen = new Set<string>()
        let most = 0
        for (let still = 0; still < 3;) {
          const before = seen.size
          const nodes = await settled()
          const rows = nodes.filter(node => node.id?.startsWith(ROW) === true)
          most = Math.max(most, rows.length)
          for (const row of rows) seen.add(row.id!)
          assert.ok(
            Math.abs(picture(nodes) - pinned) <= PINNED_SLACK,
            `E11: ${layout}: the picture moved from ${pinned}`
          )
          await m.swipe({ start: from, end: to, duration: 800 })
          await pause(600)
          still = seen.size === before ? still + 1 : 0
        }
        assert.equal(seen.size, LONG_LISTS_SHAPE.highlights, `E11: ${layout}`)
        await note(`E11: ${layout}: ${seen.size} rows, ${most} at once`)
      }
      /** A tap opens the full-screen player; closing it leaves the row marked. */
      const playRow = async (layout: string): Promise<void> => {
        const nodes = await settled()
        // On the screen and clear of the picture, the first in the tree being
        // any row the list holds.
        const frame = nodes.find(
          node => node.id === 'event-pegged-video'
        )!.bounds!
        const row = nodes.find(
          ({ id, bounds }) =>
            id?.startsWith(ROW) === true &&
            bounds != null &&
            bounds.y > 60 &&
            bounds.y + bounds.height < nodes[0].bounds!.height - 60 &&
            (bounds.y >= frame.y + frame.height ||
              bounds.x >= frame.x + frame.width)
        )
        assert.ok(row?.bounds != null, `E11: ${layout}: no row to tap`)
        const place = picture(nodes)
        const { x, y, width, height } = row.bounds
        await m.tapOnPoint({
          point: `${Math.round(x + width / 2)},${Math.round(y + height / 2)}`
        })
        await visible('Close')
        // The ✕ fades with the controls three seconds after they come up, and
        // a press where it was only brings them back, which a press found by
        // its name, a read of the screen behind it, usually is. So each press
        // goes at once after one on a top-centre square, which only shows the
        // controls and never closes.
        const open = (seen: ViewNode[]): boolean =>
          seen.some(
            ({ id, text }) =>
              id === 'sheet-grabber' ||
              text === 'Close' ||
              text?.endsWith(' angle') === true
          )
        let exit: ViewNode['bounds']
        for (let press = 0; ; press++) {
          const seen = await all()
          if (!open(seen)) break
          assert.ok(press < 5, `E11: ${layout}: the player will not close`)
          exit =
            seen.find(({ text, bounds }) => text === 'Close' && bounds != null)
              ?.bounds ?? exit
          const screen = seen[0].bounds!
          const across = exit == null ? undefined : exit.y + exit.height / 2
          await m.tapOnPoint({
            point: `${Math.round(screen.width / 2)},${Math.round(across ?? screen.height * 0.12)}`
          })
          if (exit != null)
            await m.tapOnPoint({
              point: `${Math.round(exit.x + exit.width / 2)},${Math.round(across!)}`
            })
          await pause(800)
        }
        assert.ok(
          Math.abs(picture(await settled()) - place) <= PINNED_SLACK,
          `E11: ${layout}: the picture stays`
        )
        await shot(`${platform}-game-highlight-${layout}.png`)
      }
      await m.openLink({
        link: `${ENTITY_SCHEME}://games/${manifest.highlightsGameId}`
      })
      await visible('Game sections')
      // The section pill, in Box score's row, not the tab bar's Videos.
      const sections = await all()
      const row = sections.find(node => node.text === 'Box score')?.bounds?.y
      const pill = sections.find(
        ({ text, bounds }) =>
          text === 'Videos' &&
          bounds != null &&
          row != null &&
          Math.abs(bounds.y - row) < 20
      )
      assert.ok(pill?.bounds != null, 'E11: no Videos pill')
      await m.tapOnPoint({
        point: `${Math.round(pill.bounds.x + pill.bounds.width / 2)},${Math.round(pill.bounds.y + pill.bounds.height / 2)}`
      })
      await pause(1500)
      await readDown('page', '50%, 75%', '50%, 45%')
      await playRow('page')
      // An iPhone stands upright on every screen but the camera and the
      // full-screen sheet, so side by side is an iPad's or an Android phone's.
      if (platform === 'ios' && (await all())[0].bounds!.width < 700) {
        await note('E11: an iPhone stays upright, with no side by side')
        return
      }
      await m.setOrientation({ orientation: 'LANDSCAPE_LEFT' })
      await pause(1500)
      await readDown('beside', '85%, 75%', '85%, 25%')
      await playRow('beside')
      await m.setOrientation({ orientation: 'PORTRAIT' })
      await pause(1000)
    },
    E12: async () => {
      const ROW = 'umpire-game-'
      const STACK = 'umpire-sticky-stack'
      const gameId = manifest.umpireSignupGameId
      const noteId = `umpire-note-${gameId}-unt_long_uniform`
      const leftOf = (nodes: ViewNode[], text: string): number => {
        const heading = nodes.find(node => node.text === text)
        assert.ok(heading?.bounds != null, `E12: no heading ${text}`)
        return heading.bounds.x
      }
      const byId = (nodes: ViewNode[], id: string): ViewNode | undefined =>
        nodes.find(node => node.id === id && node.bounds != null)
      const stackBottom = (nodes: ViewNode[]): number => {
        const { y, height } = byId(nodes, STACK)!.bounds!
        return y + height
      }
      /** A pill by its name, above the tab bar's item of the same name. */
      const tapHighest = async (text: string): Promise<void> => {
        const found = (await all())
          .filter(node => node.text === text && node.bounds != null)
          .sort((one, other) => one.bounds!.y - other.bounds!.y)[0]?.bounds
        assert.ok(found != null, `E12: no ${text}`)
        await m.tapOnPoint({
          point: `${Math.round(found.x + found.width / 2)},${Math.round(found.y + found.height / 2)}`
        })
        await pause(700)
      }
      /** Whether a cell's middle lies within the game's row. */
      const onRow = (nodes: ViewNode[], node: ViewNode): boolean => {
        const row = byId(nodes, `${ROW}${gameId}`)?.bounds
        const cell = node.bounds
        if (row == null || cell == null) return false
        const middle = cell.y + cell.height / 2
        return middle > row.y && middle < row.y + row.height
      }
      /** All of a cell in the phone's width, the table scrolling sideways. */
      const onScreen = ({ x, width }: { x: number; width: number }): boolean =>
        x >= 0 && x + width <= PHONE_WIDTH
      /** The first row at or below the sticky header. */
      const readerRow = (nodes: ViewNode[]): ViewNode => {
        const bottom = stackBottom(nodes)
        const row = nodes
          .filter(node => node.id?.startsWith(ROW) === true)
          .filter(node => node.bounds != null && node.bounds.y >= bottom)
          .sort((a, b) => a.bounds!.y - b.bounds!.y)[0]
        assert.ok(row != null, 'E12: no row under the sticky header')
        return row
      }
      /** Up or down until `id` is on the screen, under the sticky header. */
      const scrollTo = async (id: string, up = false): Promise<ViewNode[]> => {
        for (let swipe = 0; swipe < SWIPES_PAST_A_PAGE * 3; swipe++) {
          const nodes = await settled()
          const found = byId(nodes, id)
          if (
            found != null &&
            found.bounds!.y >= stackBottom(nodes) &&
            found.bounds!.y < LOWEST_ROW
          )
            return nodes
          await m.swipe(
            up
              ? { start: '50%, 40%', end: '50%, 75%', duration: 600 }
              : { start: '50%, 75%', end: '50%, 40%', duration: 600 }
          )
        }
        throw new Error(`E12: never reached ${id}`)
      }
      const pagesRead = async (): Promise<string[]> =>
        (await phoneNetwork()).filter(
          url => url.includes('/umpire-schedule?') && url.includes('cursor=')
        )

      await m.openLink({
        link: `${ENTITY_SCHEME}://umpires/${manifest.leagueId}`
      })
      await visible('Umpire')
      await pause(1500)
      const opened = await settled()
      const anchor = byId(opened, `${ROW}${manifest.nextGameId}`)
      assert.ok(anchor != null, "E12: opens on the rule's game")
      assert.ok(
        Math.abs(anchor.bounds!.y - stackBottom(opened)) <= PINNED_SLACK,
        `E12: the row is at ${anchor.bounds!.y}, the header ends at ${stackBottom(opened)}`
      )
      const older = (await pagesRead()).length
      await shot(`${platform}-umpire-table.png`)

      // Up past the rows the first page holds; the reader's rows stay put.
      for (let swipe = 0; swipe < SWIPES_PAST_A_PAGE; swipe++) {
        if ((await pagesRead()).length > older) break
        await m.swipe({ start: '50%, 40%', end: '50%, 75%', duration: 600 })
      }
      assert.ok((await pagesRead()).length > older, 'E12: older rows are read')
      const moving = await settled()
      const reader = readerRow(moving)
      await pause(1500)
      const landed = byId(await settled(), reader.id!)
      assert.ok(landed != null, 'E12: the reader kept their row')
      assert.ok(
        Math.abs(landed.bounds!.y - reader.bounds!.y) <= PINNED_SLACK,
        `E12: the reader's row moved from ${reader.bounds!.y} to ${landed.bounds!.y}`
      )

      // Down past the first page's end, then sideways, header and all.
      const atSignup = await scrollTo(`${ROW}${gameId}`)
      const headed = leftOf(atSignup, 'Away team')
      await m.swipe({ start: '80%, 60%', end: '30%, 60%', duration: 600 })
      const across = await settled()
      assert.ok(
        leftOf(across, 'Away team') < headed,
        'E12: the header goes with the table'
      )
      await shot(`${platform}-umpire-sideways.png`)

      // Typed, and dragged away from: the drag takes the keyboard, which saves.
      for (let swipe = 0; swipe < 6; swipe++) {
        const cell = byId(await settled(), noteId)?.bounds
        if (cell != null && onScreen(cell)) break
        await m.swipe({ start: '80%, 60%', end: '30%, 60%', duration: 600 })
      }
      await m.tapOn({ id: noteId, timeout: 15000 })
      await m.inputText({ text: 'Demo stripes' })
      await pause(600)
      // Above the keyboard: a drag that starts on it does not reach the page.
      for (let swipe = 0; swipe < 4; swipe++)
        await m.swipe({ start: '50%, 55%', end: '50%, 30%', duration: 300 })
      await settled()
      assert.ok(
        byId(await all(), `umpire-note-input-${gameId}-unt_long_uniform`) ==
          null,
        'E12: the drag took the keyboard and closed the editor'
      )
      // The open editor's field has its own id, so go by the row.
      await scrollTo(`${ROW}${gameId}`, true)
      // A saved cell's words are not in the tree, so the read of them is ours
      // and the words are in the shot.
      assert.ok(
        (await phoneNetwork()).some(path =>
          path.endsWith(`/games/${gameId}/umpire-notes/unt_long_uniform`)
        ),
        'E12: the drag saved the note'
      )
      await shot(`${platform}-umpire-note-saved.png`)
      await note('E12: the typed note saved')

      // A sign-up on that row, which leaves the page where it is.
      for (let swipe = 0; swipe < 12; swipe++) {
        const nodes = await settled()
        const button = nodes.find(
          node =>
            node.text === 'Sign Up' &&
            node.bounds != null &&
            onRow(nodes, node) &&
            onScreen(node.bounds)
        )
        if (button != null) {
          const before = byId(nodes, `${ROW}${gameId}`)!.bounds!.y
          const { x, y, width, height } = button.bounds!
          await m.tapOnPoint({
            point: `${Math.round(x + width / 2)},${Math.round(y + height / 2)}`
          })
          await tap('Confirm')
          await pause(1000)
          const after = byId(await settled(), `${ROW}${gameId}`)
          assert.ok(
            after != null && Math.abs(after.bounds!.y - before) <= PINNED_SLACK,
            'E12: the page stays where it is'
          )
          break
        }
        await m.swipe({ start: '30%, 60%', end: '80%, 60%', duration: 600 })
        assert.notEqual(swipe, 11, 'E12: no Sign Up on the row')
      }
      await tapHighest('Leaderboard')
      await visible('SCHEDULED AND COMPLETED GAMES')
      await shot(`${platform}-umpire-leaderboard.png`)
      await tapHighest('Schedule')
      await scrollTo(`${ROW}${gameId}`)
      await note('E12: signed up, and the Leaderboard followed')

      // And taken off again, the same way.
      const signedUp = async (): Promise<ViewNode | undefined> => {
        const nodes = await settled()
        return nodes.find(
          node =>
            node.text?.includes(', uty_') === true &&
            node.text.startsWith('Babe R') &&
            onRow(nodes, node)
        )
      }
      let named = await signedUp()
      for (
        let swipe = 0;
        swipe < 12 && named?.bounds != null && !onScreen(named.bounds);
        swipe++
      ) {
        await m.swipe(
          named.bounds.x > 0
            ? { start: '80%, 60%', end: '45%, 60%', duration: 600 }
            : { start: '45%, 60%', end: '80%, 60%', duration: 600 }
        )
        named = await signedUp()
      }
      assert.ok(named?.bounds != null, 'E12: the sign-up shows on its row')
      assert.ok(onScreen(named.bounds), 'E12: the sign-up is on the screen')
      const { x, y, width, height } = named.bounds
      await m.tapOnPoint({
        point: `${Math.round(x + width / 2)},${Math.round(y + height / 2)}`
      })
      await tap('Remove assignment')
      await pause(1000)
      const removed = await settled()
      assert.ok(
        byId(removed, `${ROW}${gameId}`) != null,
        'E12: the page stays where it is'
      )
      assert.ok(
        removed.some(node => node.text === 'Sign Up' && onRow(removed, node)),
        'E12: Sign Up is back'
      )
      await note('E12: removed')
    },
    E13: async () => {
      const byId = (nodes: ViewNode[], id: string): ViewNode | undefined =>
        nodes.find(node => node.id === id && node.bounds != null)
      const middle = (node: ViewNode): number =>
        node.bounds!.y + node.bounds!.height / 2
      /**
       * Up to the filter row above the table, which opens on its next game
       * far down: a tap on the status bar scrolls the page to its top, and a
       * drag down after it if the rows read above moved it.
       */
      const toRow = async (): Promise<ViewNode[]> => {
        for (let turn = 0; turn < 12; turn++) {
          const nodes = await settled()
          const row = byId(nodes, 'umpire-sort-1')
          if (row != null && row.bounds!.y >= 0 && row.bounds!.y < LOWEST_ROW)
            return nodes
          if (turn % 3 === 0) await m.tapOnPoint({ point: '50%, 1%' })
          else
            await m.swipe({ start: '50%, 30%', end: '50%, 85%', duration: 200 })
          await pause(1200)
        }
        throw new Error('E13: never reached the filter row')
      }
      /** Taps a node of the tree by its test id, at its middle. */
      const tapId = async (id: string): Promise<void> => {
        if (/^umpire-sort-(1|2|add)$/.test(id)) await toRow()
        let found: ViewNode | undefined
        for (let read = 0; read < 10 && found == null; read++) {
          found = byId(await all(), id)
          if (found == null) await pause(500)
        }
        assert.ok(found?.bounds != null, `E13: no ${id}`)
        const { x, y, width, height } = found.bounds
        await m.tapOnPoint({
          point: `${Math.round(x + width / 2)},${Math.round(y + height / 2)}`
        })
        await pause(900)
      }
      const scheduleReads = async (): Promise<string[]> =>
        (await phoneNetwork())
          .filter(path => path.includes('/umpire-schedule?'))
          .map(path => decodeURIComponent(path))

      // 1. Filters, then the Date and Division sorts, on one line; Division
      //    after Date in the sticky header.
      await m.openLink({
        link: `${ENTITY_SCHEME}://umpires/${manifest.leagueId}`
      })
      await visible('Umpire')
      await pause(1500)
      const opened = await toRow()
      const first = byId(opened, 'umpire-sort-1')
      const second = byId(opened, 'umpire-sort-2')
      assert.ok(first != null && second != null, 'E13: both sort pills')
      assert.equal(byId(opened, 'umpire-sort-add'), undefined)
      // A labelled control reads as its label in the tree.
      const filter = opened.find(
        node =>
          (node.text === 'Schedule filters' ||
            node.text?.startsWith('Filter') === true) &&
          node.bounds != null
      )
      assert.ok(filter != null, 'E13: the filter button')
      for (const pill of [first, second])
        assert.ok(
          Math.abs(middle(pill) - middle(filter)) <= PINNED_SLACK,
          `E13: ${pill.id} at ${middle(pill)}, the filter at ${middle(filter)}`
        )
      assert.ok(first.bounds!.x > filter.bounds!.x, 'E13: sorts after Filters')
      assert.ok(second.bounds!.x > first.bounds!.x, 'E13: Division after Date')
      const division = opened.find(
        node => node.text === 'Division' && node.bounds != null
      )
      assert.ok(division != null, 'E13: a Division heading')
      // The heading, not the Date sort pill: the Date nearest Division's line.
      const dates = opened.filter(
        node => node.text === 'Date' && node.bounds != null
      )
      const date = dates.sort(
        (a, b) =>
          Math.abs(middle(a) - middle(division)) -
          Math.abs(middle(b) - middle(division))
      )[0]
      assert.ok(date != null, 'E13: a Date heading')
      assert.ok(
        division.bounds!.x > date.bounds!.x &&
          Math.abs(middle(division) - middle(date)) <= PINNED_SLACK,
        `E13: Division follows Date in the header: ${JSON.stringify([...dates.map(d => d.bounds), division.bounds])}`
      )
      await shot(`${platform}-umpire-sort-row.png`)
      await note(
        'E13: Filters, Date and Division on one line; Division after Date'
      )

      // 2. The second pill slides up "Then by", a wheel, Done, Remove sort
      //    and Cancel.
      await tapId('umpire-sort-2')
      await visible('Then by')
      const sheet = await settled()
      for (const id of [
        'umpire-sort-done',
        'umpire-sort-remove',
        'umpire-sort-cancel'
      ])
        assert.ok(byId(sheet, id) != null, `E13: ${id} on the sheet`)
      const wheel = await wheelAt(m as unknown as Parameters<typeof wheelAt>[0])
      assert.ok(
        (wheel.text ?? '').startsWith(THEN_BY[0]),
        `E13: the wheel reads ${wheel.text}`
      )
      await proof('schedule-sort-sheet-ios.png')
      await note(
        'E13: the sort sheet: Then by, the wheel, Done, Remove sort, Cancel'
      )

      // 3. Turned a row at a time to Certification A→Z, and Done.
      const before = (await scheduleReads()).length
      await turnWheel(
        m as unknown as Parameters<typeof turnWheel>[0],
        async (): Promise<WheelNode> =>
          await wheelAt(m as unknown as Parameters<typeof wheelAt>[0]),
        'Certification · A to Z',
        THEN_BY
      )
      await tapId('umpire-sort-done')
      const chosen = await settled()
      assert.equal(byId(chosen, 'umpire-sort-done'), undefined, 'E13: closed')
      const readsCertification = (nodes: ViewNode[]): boolean =>
        nodes.some(
          node =>
            (node.text === 'Certification' ||
              node.text === 'Then by Certification, A to Z') &&
            node.bounds != null
        )
      assert.ok(
        readsCertification(chosen),
        'E13: the second pill reads Certification'
      )
      let reads: string[] = []
      for (let wait = 0; wait < 20; wait++) {
        reads = (await scheduleReads()).slice(before)
        if (reads.some(path => path.includes('sort=date,certification'))) break
        await pause(500)
      }
      assert.ok(
        reads.some(path => path.includes('sort=date,certification')),
        `E13: a read with sort=date,certification, not ${reads.join(' ')}`
      )
      await shot(`${platform}-umpire-sort-chosen.png`)
      await note(`E13: Certification A→Z chosen; read ${reads.at(-1)}`)

      // 4. Cancel changes nothing; Remove sort brings back + Sort.
      await tapId('umpire-sort-2')
      await visible('Then by')
      await tapId('umpire-sort-cancel')
      const kept = await settled()
      assert.equal(byId(kept, 'umpire-sort-cancel'), undefined)
      assert.ok(readsCertification(kept), 'E13: Cancel keeps Certification')
      await tapId('umpire-sort-2')
      await visible('Then by')
      await tapId('umpire-sort-remove')
      const removed = await settled()
      assert.ok(byId(removed, 'umpire-sort-add') != null, 'E13: + Sort is back')
      assert.equal(byId(removed, 'umpire-sort-2'), undefined)
      await shot(`${platform}-umpire-sort-removed.png`)
      await note('E13: Cancel kept the sort; Remove sort brought back + Sort')
    },
    E14: async () => {
      const league = manifest.leagueId
      const requirementsLink = `${ENTITY_SCHEME}://groups/league/${league}/umpire-requirements`
      const byId = (nodes: ViewNode[], id: string): ViewNode | undefined =>
        nodes.find(node => node.id === id && node.bounds != null)
      const named = (nodes: ViewNode[], text: string): ViewNode | undefined =>
        nodes
          .filter(node => node.text === text && node.bounds != null)
          .sort((a, b) => a.bounds!.y - b.bounds!.y)[0]
      const centre = (node: ViewNode): string =>
        `${Math.round(node.bounds!.x + node.bounds!.width / 2)},${Math.round(node.bounds!.y + node.bounds!.height / 2)}`
      /** The two divisions, top to bottom, as the screen shows them. */
      const order = async (): Promise<string[]> => {
        const nodes = await settled()
        const regular = named(nodes, 'Demo Regular')
        const playoffs = named(nodes, 'Demo Playoffs')
        assert.ok(regular != null && playoffs != null, 'E14: both divisions')
        return regular.bounds!.y < playoffs.bounds!.y
          ? ['Demo Regular', 'Demo Playoffs']
          : ['Demo Playoffs', 'Demo Regular']
      }
      const tapId = async (id: string): Promise<void> => {
        let found: ViewNode | undefined
        for (let read = 0; read < 10 && found == null; read++) {
          found = byId(await all(), id)
          if (found == null) await pause(500)
        }
        assert.ok(found != null, `E14: no ${id}`)
        await m.tapOnPoint({ point: centre(found) })
        await pause(900)
      }
      /** The grips' labels: a text node can show twice in the tree. */
      const grips = (nodes: ViewNode[]): string[] => [
        ...new Set(
          nodes
            .filter(
              node =>
                node.text?.startsWith('Drag Demo ') === true &&
                node.bounds != null
            )
            .map(node => node.text!)
        )
      ]
      /** Into reorder mode: Sort, then a grip by each division. */
      const reorder = async (): Promise<ViewNode[]> => {
        await tapId('division-priority-sort')
        for (let read = 0; read < 10; read++) {
          const nodes = await settled()
          if (grips(nodes).length === 2) return nodes
          await pause(500)
        }
        throw new Error('E14: no grips after Sort')
      }
      /** Demo Regular, by its grip, onto the top edge of the first row. */
      const dragRegularUp = async (): Promise<void> => {
        const nodes = await settled()
        const grip = nodes.find(
          node => node.text === 'Drag Demo Regular' && node.bounds != null
        )
        const rows = nodes
          .filter(
            node =>
              node.id?.startsWith('division-priority-row-') === true &&
              node.bounds != null
          )
          .sort((a, b) => a.bounds!.y - b.bounds!.y)
        assert.ok(grip != null && rows.length === 2, 'E14: a grip and rows')
        const top = rows[0].bounds!
        await m.dragAndDrop({
          from: { point: centre(grip) },
          to: {
            point: `${Math.round(top.x + top.width / 2)},${Math.round(top.y + 4)}`
          },
          holdDuration: 1000,
          duration: 1500
        })
        await pause(1200)
      }
      const session = await apiSession(manifest)
      const apiLog: string[] = []
      /** The division of the schedule's top row under Division 1→9. */
      const topDivision = async (): Promise<string> => {
        const path = `/leagues/${league}/umpire-schedule?sort=divisionPriority&paged=1&limit=1`
        const answer = await fetch(`${manifest.apiBaseUrl}${path}`, {
          headers: { Authorization: `Bearer ${session}` }
        })
        const text = await answer.text()
        apiLog.push(`$ GET /api/v1${path}`, `${answer.status}`, text, '')
        assert.equal(answer.status, 200, text)
        // A paged answer holds its rows in `items`.
        const body = JSON.parse(text) as {
          items: Array<{ id: string; divisionName: string }>
        }
        assert.ok(body.items.length > 0, 'E14: a top row')
        return body.items[0].divisionName
      }
      const writeApiLog = async (): Promise<void> => {
        await writeFile(
          join(artifacts, 'requirements-priority-ios.log'),
          apiLog.join('\n')
        )
      }

      // 1. Sort at the list's upper right; reorder mode shows grips, a red
      //    Cancel and Save, and no checkbox. The list reads by name.
      await m.openLink({ link: requirementsLink })
      await visible('Set Umpire Requirements')
      await visible('Demo Regular')
      const read = await order()
      assert.deepEqual(read, ['Demo Playoffs', 'Demo Regular'])
      const before = await topDivision()
      assert.equal(before, 'Demo Playoffs', 'E14: Division 1→9 reads by name')
      const opened = await settled()
      const sort = byId(opened, 'division-priority-sort')
      const list = byId(opened, 'division-priority-list')
      assert.ok(sort != null && list != null, 'E14: Sort and the list')
      assert.ok(
        sort.bounds!.y + sort.bounds!.height <= list.bounds!.y + 1,
        'E14: Sort above the list'
      )
      assert.ok(
        Math.abs(
          sort.bounds!.x +
            sort.bounds!.width -
            (list.bounds!.x + list.bounds!.width)
        ) <= 4,
        'E14: Sort at the right'
      )
      const reordering = await reorder()
      assert.equal(
        byId(reordering, 'division-priority-sort')?.text,
        'Cancel sorting divisions',
        'E14: Sort reads Cancel'
      )
      assert.ok(byId(reordering, 'division-priority-save') != null, 'E14: Save')
      assert.equal(
        reordering.some(node => node.text?.startsWith('Select Demo') === true),
        false,
        'E14: no checkbox in reorder mode'
      )
      await proof('requirements-reorder-ios.png')
      await note('E14: Sort shows the grips, Cancel and Save')

      // 2. A touch drag of Demo Regular above Demo Playoffs, then Cancel.
      await dragRegularUp()
      assert.deepEqual(
        await order(),
        ['Demo Regular', 'Demo Playoffs'],
        'E14: the drag moved Demo Regular up'
      )
      await tapId('division-priority-sort')
      assert.equal(grips(await settled()).length, 0, 'E14: Cancel left')
      assert.deepEqual(await order(), read, 'E14: Cancel restored the order')
      await proof('requirements-cancel-ios.png')
      await note('E14: a drag and Cancel restored the order read')

      // 3. The drag again, and Save.
      await reorder()
      await dragRegularUp()
      assert.deepEqual(await order(), ['Demo Regular', 'Demo Playoffs'])
      await tapId('division-priority-save')
      for (let wait = 0; wait < 20; wait++) {
        if (grips(await all()).length === 0) break
        await pause(500)
      }
      const saved = await order()
      assert.deepEqual(saved, ['Demo Regular', 'Demo Playoffs'])
      assert.notDeepEqual(saved, read, 'E14: the saved order is not the read')
      await proof('requirements-reordered-ios.png')
      await m.openLink({ link: requirementsLink })
      await visible('Demo Regular')
      await pause(1500)
      assert.deepEqual(
        await order(),
        ['Demo Regular', 'Demo Playoffs'],
        'E14: the server keeps the order'
      )
      await note('E14: a drag and Save stored Demo Regular first')

      // 4. Division 1→9 follows it.
      const after = await topDivision()
      await writeApiLog()
      assert.equal(after, 'Demo Regular', 'E14: Division 1→9 follows the order')
      assert.notEqual(after, before)
      await m.openLink({
        link: `${ENTITY_SCHEME}://umpires/${league}?sort=divisionPriority`
      })
      await visible('Division', 30000)
      await note(`E14: the schedule's top row went from ${before} to ${after}`)
    },
    E15: async () => {
      const league = manifest.leagueId
      const byId = (nodes: ViewNode[], id: string): ViewNode | undefined =>
        nodes.find(node => node.id === id && node.bounds != null)
      const centre = (node: ViewNode): string =>
        `${Math.round(node.bounds!.x + node.bounds!.width / 2)},${Math.round(node.bounds!.y + node.bounds!.height / 2)}`
      const session = await apiSession(manifest)
      const apiLog: string[] = []
      /** 101's own Umpire Management Notifications for League A. */
      const saved = async (): Promise<{
        missingSlots: boolean
        daysBefore: number
      }> => {
        const path = `/leagues/${league}/umpire-notifications`
        const answer = await fetch(`${manifest.apiBaseUrl}${path}`, {
          headers: { Authorization: `Bearer ${session}` }
        })
        const text = await answer.text()
        apiLog.push(`$ GET /api/v1${path}`, `${answer.status}`, text, '')
        assert.equal(answer.status, 200, text)
        return JSON.parse(text) as { missingSlots: boolean; daysBefore: number }
      }
      const until = async <T>(
        what: string,
        read: () => Promise<T | undefined>
      ): Promise<T> => {
        for (let wait = 0; wait < 30; wait++) {
          const found = await read()
          if (found !== undefined) return found
          await pause(500)
        }
        throw new Error(`E15: never ${what}`)
      }
      /** A node by its test id, scrolled up until it is above the tab bar. */
      const reach = async (id: string): Promise<ViewNode> => {
        for (let turn = 0; turn < 12; turn++) {
          const found = byId(await settled(), id)
          // Its middle, where it is tapped, clear of the tab bar: the
          // card's last row may sit lower at the page's end.
          if (
            found != null &&
            found.bounds!.y > 0 &&
            found.bounds!.y + found.bounds!.height / 2 < LOWEST_ROW
          )
            return found
          await m.swipe({ start: '50%, 70%', end: '50%, 40%', duration: 400 })
          await pause(900)
        }
        throw new Error(`E15: never reached ${id}`)
      }

      // 1. The Umpire Management card's last row opens the screen.
      await m.openLink({
        link: `${ENTITY_SCHEME}://groups/league/${league}/settings`
      })
      // The settings open at their top; the umpire card is further down, under
      // whatever sections precede it (SafeSport among them), and reach scrolls
      // to its last row.
      await visible('League Management', 30000)
      const send = await reach('umpire-send-me-notifications')
      const credits = (await settled()).find(
        node => node.text === 'Enable Team Credits' && node.bounds != null
      )
      assert.ok(
        credits == null || credits.bounds!.y < send.bounds!.y,
        'E15: Send me notifications is under Enable Team Credits'
      )
      await m.tapOnPoint({ point: centre(send) })
      await visible('Umpire Management Notifications', 30000)
      await note('E15: Send me notifications opened its screen')

      // 2. Missing slots on: the ask, Continue, and the system's Allow.
      const missing = await reach('umpire-notifications-missingSlots')
      const { x, y, width, height } = missing.bounds!
      // Its switch is at the row's right edge.
      await m.tapOnPoint({
        point: `${Math.round(x + width - 40)},${Math.round(y + height / 2)}`
      })
      await m.assertVisible({ id: 'notification-ask-continue', timeout: 15000 })
      const sheet = (await all()).map(node => node.text ?? '').join('\n')
      assert.ok(
        sheet.includes(
          "TeamStation would like to send you notifications for events you've RSVP'd to and for direct messages from other users"
        ),
        'E15: the ask with its existing words'
      )
      await shot(`${platform}-umpire-notifications-ask.png`)
      await m.tapOn({ id: 'notification-ask-continue', timeout: 10000 })
      await m.tapOn({ text: 'Allow', timeout: 15000 })
      await pause(1500)
      const on = await until('saved missing slots on', async () => {
        const now = await saved()
        return now.missingSlots ? now : undefined
      })
      assert.equal(on.daysBefore, 7)
      await note('E15: missing slots on, after the ask and the system’s Allow')

      // 3. Days opens a wheel at 7, turned to 3, and Done saves it.
      const days = await reach('umpire-notifications-days')
      await m.tapOnPoint({ point: centre(days) })
      await visible('Done', 15000)
      const options = Array.from({ length: 30 }, (unused, i) => String(i + 1))
      const wheel = await wheelAt(m as unknown as Parameters<typeof wheelAt>[0])
      assert.equal(wheelValue(wheel, options), '7', `E15: ${wheel.text}`)
      await proof('umpire-notifications-wheel-ios.png')
      await turnWheel(
        m as unknown as Parameters<typeof turnWheel>[0],
        async (): Promise<WheelNode> =>
          await wheelAt(m as unknown as Parameters<typeof wheelAt>[0]),
        '3',
        options
      )
      await m.tapOn({ text: 'Done', timeout: 10000 })
      await pause(1200)
      const three = await until('the row reading 3', async () =>
        byId(await settled(), 'umpire-notifications-days')?.text ===
        'Number of days prior: 3'
          ? true
          : undefined
      )
      assert.ok(three)
      const after = await until('saved 3 days', async () => {
        const now = await saved()
        return now.daysBefore === 3 ? now : undefined
      })
      assert.equal(after.missingSlots, true)
      await writeFile(
        join(artifacts, 'umpire-notifications-ios.log'),
        apiLog.join('\n')
      )
      await shot(`${platform}-umpire-notifications-days.png`)
      await note('E15: Days turned to 3 on the wheel and saved')
    }
  }

  try {
    if (platform === 'android' && device.includes('@') && geometry == null)
      throw new Error(
        'Supply a leased-device geometry reader for Android long lists'
      )
    const density =
      platform !== 'android'
        ? ''
        : geometry == null
          ? execFileSync('adb', ['-s', device, 'shell', 'wm', 'density'], {
              encoding: 'utf8'
            })
          : execFileSync(geometry, [device, 'density'], { encoding: 'utf8' })
    scale =
      platform === 'android' ? Number(/(\d+)\s*$/.exec(density)?.[1]) / 160 : 1
    assert.ok(scale > 0, 'Expected the active display density')
    await note(
      `$ TS_LONG_LISTS_PLATFORM=${platform} TS_LONG_LISTS_CASES=${chosen.join(',')} node -r sucrase/register src/app/screens/longListsNative.e2e.ts`
    )
    await signIn()
    for (const name of chosen) {
      const run = cases[name]
      if (run == null) throw new Error(`No case ${name}`)
      await note(`${name}: start`)
      await run()
      await note(`${name}: done`)
    }
  } finally {
    await m.detach().catch(() => undefined)
    await daemon.shutdown()
  }
}

main().catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})
