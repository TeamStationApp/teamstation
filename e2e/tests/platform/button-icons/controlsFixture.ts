import type { HarnessContext } from '../../../core/spec'
import { expression } from '../../../core/webReads'
import { serveFixturePage } from '../../../rigs/platform/fixturePage'
import { type Box, centredArtwork } from '../../../rigs/platform/geometry'

/**
 * The button-icon controls fixture (`src/test/buttonIcons.fixture.tsx`): real
 * controls on local state, each reporting what it did as `Action: <name>`.
 * Its navigation, shared by the web page's spec (`platform/button-icons/actions`,
 * at a phone's and a desktop's size, with reduced motion) and the principal
 * fixture app's (`platform/button-icons/actions-app`).
 */

/** The fixture app kinds, by surface. */
export const FIXTURE_APPS = {
  'ios-app': 'button-icons-fixture-ios',
  'android-app': 'button-icons-fixture-android'
} as const

/** The web windows every web scenario runs at. */
const WINDOWS = [
  { label: 'phone', width: 390, height: 844 },
  { label: 'desktop', width: 1280, height: 900 }
] as const

/** The screen regions of `src/test/buttonIconScreens.fixture.tsx`. */
export const SCREENS = ['chat', 'tess', 'stream', 'player', 'search', 'walkup']

/** Whether the page has its fonts and has drawn the fixture; runs in the page. */
const READY = (): boolean =>
  document.fonts.status === 'loaded' &&
  String(document.body.textContent).includes('Action: ready')

/** One place the fixture is open: its device, a name for checkpoints, and the page on the web. */
export interface FixtureView {
  m: any
  label: string
  /** Reads `source`, a script expression, in the page; the web only. */
  read?: <T>(source: string) => Promise<T>
  /** Opens `?screen=<name>`; the web only. */
  screen?: (name: string) => Promise<void>
}

/**
 * Runs `body` on each place the fixture opens on this surface: the web page at
 * each window size, or the fixture app launched fresh. `serve` puts the web
 * page on the stack and answers its address; a unit test passes its own, as
 * the real one bundles the fixture with esbuild, a child process.
 */
export async function eachView(
  ctx: HarnessContext,
  body: (view: FixtureView) => Promise<void>,
  serve: (ctx: HarnessContext) => Promise<string> = async run =>
    await serveFixturePage(run, 'button-icons')
): Promise<void> {
  if (ctx.surface === 'web-chromium') {
    const url = await serve(ctx)
    for (const { label, width, height } of WINDOWS) {
      const web = await ctx.browser({ width, height }, { reducedMotion: true })
      try {
        const open = async (link: string): Promise<void> => {
          await web.m.openLink({ link })
          await web.web.waitFor(READY, { timeout: 30000 })
        }
        await open(url)
        await body({
          m: web.m,
          label,
          read: async <T>(source: string) => await expression<T>(web, source),
          screen: async name => {
            await open(`${url}?screen=${encodeURIComponent(name)}`)
          }
        })
      } finally {
        await web.close()
      }
    }
    return
  }
  const kind = FIXTURE_APPS[ctx.surface as keyof typeof FIXTURE_APPS]
  const appId = ctx.app(kind)
  const m = await ctx.attach('phone', { appId })
  await m.launchApp({ appId, stopApp: true })
  await m.assertVisible({ text: 'Action: ready', timeout: 30000 })
  await body({ m, label: 'app' })
}

/** Taps `text` and expects the fixture to report `result`. */
export async function act(
  view: FixtureView,
  text: string,
  result: string
): Promise<void> {
  await view.m.tapOn({ text, timeout: 10000 })
  await view.m.assertVisible({ text: `Action: ${result}`, timeout: 10000 })
}

/**
 * The controls the fixture shows on this view, each with the action it
 * reports. The game plan's drawn pills are the web page's alone.
 */
export function controlsOn(view: FixtureView): Array<[string, string]> {
  return view.read == null
    ? [
        ['Team settings', 'settings'],
        ['Share', 'share'],
        ['Videos', 'videos']
      ]
    : [
        ['Team settings', 'settings'],
        ['Share', 'share'],
        ['Share plan', 'shareOut'],
        ['Print plan', 'print'],
        ['Videos', 'videos']
      ]
}

/** What the controls' screen shows before anything is tapped. */
export const CONTROLS_SHOWN = [
  { text: 'Action: ready' },
  { text: 'Team settings' },
  { text: 'Show scoring' }
]

/** What the scoring controls show once Show scoring is tapped. */
export const SCORING_SHOWN = [
  { text: 'Open scoring menu' },
  { text: 'Mute game sounds' },
  { text: 'Show scoring', absent: true }
]

/** Each drawn plan icon's pill and artwork, as the page lays them out. */
const PLAN_ICON_BOXES = `JSON.stringify(['shareOut', 'print'].map(function (name) {
  var pill = document.querySelector('[data-testid="icon-' + name + '"]')
  if (pill === null || pill.firstElementChild === null) return null
  var box = function (r) { return { left: r.left, top: r.top, width: r.width, height: r.height } }
  return { name: name, pill: box(pill.getBoundingClientRect()), art: box(pill.firstElementChild.getBoundingClientRect()) }
}))`

/**
 * What is wrong with the game plan's drawn icons in their pills: each pill
 * found with its artwork, the artwork drawn, inside the pill and vertically
 * centred within a pixel. Empty when they are right.
 */
export async function planIconProblems(view: FixtureView): Promise<string[]> {
  const read = view.read
  if (read == null) throw new Error('the plan icons are read from the page')
  const boxes = JSON.parse(await read<string>(PLAN_ICON_BOXES)) as Array<{
    name: string
    pill: Box
    art: Box
  } | null>
  return boxes.flatMap((found, index) => {
    if (found == null) return [`plan pill ${index} has no artwork`]
    const problem = centredArtwork(found.pill, found.art, {
      label: `the ${found.name} icon`
    })
    return problem == null ? [] : [problem]
  })
}

/** How wide the page lays out against the window it is drawn in. */
const PAGE_WIDTHS =
  'JSON.stringify({ page: document.documentElement.scrollWidth, window: document.documentElement.clientWidth })'

/**
 * Whether the page lays out wider than its window, which scrolls it sideways
 * and makes the capture wider than the window: undefined when it fits, or
 * on the app, which has no page.
 */
export async function overflowProblem(
  view: FixtureView
): Promise<string | undefined> {
  if (view.read == null) return undefined
  const { page: laidOut, window: drawn } = JSON.parse(
    await view.read<string>(PAGE_WIDTHS)
  ) as { page: number; window: number }
  return laidOut > drawn
    ? `the page is ${laidOut}px wide in a ${drawn}px window`
    : undefined
}

/** What both specs prove. */
export const ACTION_COVERS = [
  'src/app/components/Button.tsx',
  'src/app/components/ButtonIcon.tsx',
  'src/app/components/SettingsGear.tsx',
  'src/app/components/AppNav.tsx',
  'src/app/stream/overlay/OverlayButton.tsx'
]
