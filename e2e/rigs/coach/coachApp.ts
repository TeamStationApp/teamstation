import type { Emulation } from '../../core/browserCdp'
import type { FixtureAccount, FixtureManifest } from '../../core/fixtures'
import { BlockedError } from '../../core/result'
import {
  defineHarness,
  type E2eContext,
  type HarnessContext,
  type HarnessSpec,
  type HarnessStackHandle,
  type StackControl,
  type WebSession
} from '../../core/spec'
import {
  appLink,
  pointAtStack,
  SERVER_LINK_SETTLE_MS
} from '../app/pointAtStack'

/**
 * The game plan's tests on any surface: the develop app on the iPhone or
 * iPad the run was handed, or the web in the runner's own browser.
 * Everything that acts goes through maestro-d; the browser's page is only
 * read. The app's id is the one the caller passed (`ctx.app`).
 */

/** The app kind every coach spec installs. */
export const COACH_APP = 'teamstation-ios'

/** An iPhone 17 Pro's window, in points: the narrowest the plan is drawn for. */
export const PHONE_WINDOW = { width: 402, height: 874 }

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
  bounds?: Rect
  children?: Node[]
}

export function flatten(node: Node): Node[] {
  return [node, ...(node.children ?? []).flatMap(flatten)]
}

export function labelOf(node: Node): string {
  return node.accessibilityText ?? node.text ?? ''
}

/** An element on screen: where it is, and what it reads. */
export interface Found {
  id: string
  bounds: Rect
  label: string
}

export interface CoachApp {
  m: any
  /** The browser's session on the web; undefined in the app. */
  web: WebSession | undefined
  /** Every node on screen, flattened, in maestro-d's normalized hierarchy. */
  nodes: () => Promise<Node[]>
  /** Every element whose test id matches `pattern`, in screen order. */
  findAll: (pattern: RegExp) => Promise<Found[]>
  /** The game page's hero actions, as their buttons read, left to right. */
  heroActions: () => Promise<string[]>
  /** The window, in the hierarchy's units. */
  window: () => Promise<Rect>
  /** The game's own page, from its address. */
  openGame: (gameId: string) => Promise<void>
  /** Coach Game for `teamId`, from its address. */
  openCoach: (gameId: string, teamId: string) => Promise<void>
  /** The team's own page, from its address. */
  openTeam: (teamId: string) => Promise<void>
}

/** Enter from the game so scoring inherits the fixture team's active scope. */
export async function openFullGameScoring(
  app: CoachApp,
  gameId: string
): Promise<void> {
  await app.openGame(gameId)
  const score = await app.m
    .assertVisible({ text: '^Score$', timeout: 12000 })
    .then(
      () => true,
      () => false
    )
  if (score === true) {
    await app.m.tapOn({ text: '^Score$' })
    await app.m.tapOn({
      text: '^Full game scoring$',
      optional: true,
      timeout: 5000
    })
  } else {
    await app.m.openLink({ link: appLink(`games/${gameId}/score`) })
  }
  await app.m.assertVisible({
    text: '^Ball$|Retry loading scoring',
    timeout: 30000
  })
  if (
    (await app.nodes()).some(node => labelOf(node) === 'Retry loading scoring')
  )
    await app.m.tapOn({ text: 'Retry loading scoring' })
  await app.m.assertVisible({ id: 'Ball', timeout: 30000 })
}

/** A team page's address, as the app and the web route it. */
export function teamPath(teamId: string): string {
  return `/teams/${encodeURIComponent(teamId)}`
}

/**
 * Waits for the game's hero, then closes the RSVP sheet a member who has
 * not replied is shown over the game, if it rises within a few seconds.
 */
async function closeRsvp(m: any, shown: () => Promise<boolean>): Promise<void> {
  await m.assertVisible({ id: 'event-hero', timeout: 60000 })
  for (let i = 0; i < 6; i++) {
    if (await shown()) {
      await m.tapOn({ id: 'settings-pill-button', text: 'Done' })
      await m.waitForAnimationToEnd()
      return
    }
    await new Promise(resolve => setTimeout(resolve, 500))
  }
}

/** Whether `inner`'s centre is inside `outer`. */
function within(inner: Rect, outer: Rect): boolean {
  const x = inner.x + inner.width / 2
  const y = inner.y + inner.height / 2
  return (
    x >= outer.x &&
    x <= outer.x + outer.width &&
    y >= outer.y &&
    y <= outer.y + outer.height
  )
}

/** The element whose test id is `id`, or undefined when none is drawn. */
export async function find(
  app: CoachApp,
  id: string
): Promise<Found | undefined> {
  const exact = new RegExp(`^${literal(id)}$`)
  return (await app.findAll(exact))[0]
}

/**
 * Reads the page's test ids, which the web's accessibility tree does not
 * carry. No `??` or `?.` inside: the page has no sucrase helpers.
 */
async function pageFindAll(web: WebSession, pattern: RegExp): Promise<Found[]> {
  return await web.page.evaluate(
    (source: string, flags: string) => {
      const match = new RegExp(source, flags)
      return Array.from(document.querySelectorAll('[data-testid]'))
        .filter(node => match.test(String(node.getAttribute('data-testid'))))
        .map(node => {
          const r = node.getBoundingClientRect()
          const aria = node.getAttribute('aria-label')
          return {
            id: String(node.getAttribute('data-testid')),
            bounds: { x: r.x, y: r.y, width: r.width, height: r.height },
            // No `??` in the page: it has no sucrase helpers.
            // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
            label: aria == null ? String(node.textContent) : aria
          }
        })
    },
    pattern.source,
    pattern.flags
  )
}

/** A stack's control routes that can run the scenario's own setup SQL. */
export type SqlControl = StackControl & {
  sql?: (
    text: string,
    values?: unknown[]
  ) => Promise<{ rows: Array<Record<string, unknown>>; rowCount: number }>
}

/**
 * Runs setup SQL on the stack's own database through its control routes,
 * never through the API a fault may be breaking. A stack whose control
 * cannot blocks the run, naming why.
 */
export async function stackSql(
  ctx: E2eContext,
  text: string,
  values: unknown[] = []
): Promise<{ rows: Array<Record<string, unknown>>; rowCount: number }> {
  const control = (ctx.stack as HarnessStackHandle).control
  if (typeof control?.sql !== 'function') {
    throw new BlockedError(
      "this stack's control routes run no setup SQL, which this scenario changes the database with"
    )
  }
  return await control.sql(text, values)
}

/**
 * Clears the stack's password and e-mail code sign-in limits, which are production's: every
 * sign-in from the bench counts against one address's fifty an hour, and
 * the game plan's scenarios sign in through the form on every run.
 */
export async function clearSignInLimits(ctx: E2eContext): Promise<void> {
  const control = (ctx.stack as HarnessStackHandle).control
  if (control == null) {
    throw new BlockedError('this stack has no rateLimits control')
  }
  // E-mail codes too: a busy stack spends its address and client budgets,
  // which sends a phone browser to the typed password instead.
  await control.rateLimits({
    clear: ['password', 'passwordParameters', 'emailCode']
  })
}

/**
 * Points a hub phone's develop app at `origin` and launches it fresh, the
 * runner's own way (`pointAtStack`): the server link, the runner's settle,
 * then a fresh launch. Nothing waits on a screen in between: on Android the
 * app's "Server set… Restart" alert covers the sign-in page, and on iOS
 * WebDriverAgent shows neither that alert nor the address in its About. The
 * sign-in that follows, with an account only the stack holds, is what proves
 * the server.
 */
export async function serverKeptOnHubPhone(
  m: any,
  appId: string,
  origin: string,
  settleMs = SERVER_LINK_SETTLE_MS
): Promise<void> {
  await pointAtStack(m, origin, appId, settleMs)
}

/** The account button every signed-in layout shows: "Account, <name>". */
const ACCOUNT_BUTTON = /^Account, (.+?)(, notifications waiting)?$/
/** What only the sign-in screen shows. */
const SIGN_IN_FORM: readonly string[] = [
  'Sign in to TeamStation',
  'Use a password instead',
  'Use a sign-in code'
]

/** How long `signedOutUnlessAs` looks at a screen, and between its looks. */
export interface AccountLook {
  /** For the sign-in form or the account button to show. */
  lookMs?: number
  /** For the sign-in form once Sign out was tapped. */
  signOutMs?: number
  pollMs?: number
}

async function shows(m: any, text: string, timeout: number): Promise<boolean> {
  return await m.assertVisible({ text, timeout }).then(
    () => true,
    () => false
  )
}

/**
 * Who the screen has signed in: the name the account button reads,
 * `undefined` on the sign-in form or a screen that shows neither, or `''`
 * when an account button is there and its name cannot be read.
 */
export async function signedInName(
  m: any,
  timeout: number,
  pollMs = 500
): Promise<string | undefined> {
  const until = Date.now() + timeout
  for (;;) {
    const labels = flatten((await m.hierarchy()) as Node).map(labelOf)
    if (labels.some(label => SIGN_IN_FORM.includes(label))) return undefined
    for (const label of labels) {
      const name = ACCOUNT_BUTTON.exec(label)?.[1]
      if (name != null) return name
    }
    if (Date.now() >= until) break
    await new Promise(resolve => setTimeout(resolve, pollMs))
  }
  // A browser's hierarchy can leave the button's name out: maestro-d's own match.
  return await m
    .assertVisible({ text: ACCOUNT_BUTTON.source, timeout: 1000 })
    .then(
      () => '',
      () => undefined
    )
}

/**
 * Leaves the screen on the sign-in form unless `displayName` is the one
 * signed in. A browser or app can keep an earlier run's session (coach-game
 * run 49 went on as another account): whoever else the account button
 * names is signed out through the app's own Sign out, from the account page.
 * Answers whether `displayName` is already signed in, so the form is not
 * looked for; with no `displayName`, anyone signed in is signed out.
 */
export async function signedOutUnlessAs(
  m: any,
  displayName: string | undefined,
  look: AccountLook = {}
): Promise<boolean> {
  const { lookMs = 10000, signOutMs = 20000, pollMs = 500 } = look
  const name = await signedInName(m, lookMs, pollMs)
  if (name == null) return false
  if (displayName != null && name === displayName) return true
  await m.tapOn({ text: ACCOUNT_BUTTON.source })
  // The phone header's button opens a menu, whose Account row opens the page.
  if (await shows(m, '^Account$', 3000)) await m.tapOn({ text: '^Account$' })
  // At the foot of a long page, past every team the account holds.
  await m.scrollUntilVisible({
    element: { text: '^Sign out$' },
    direction: 'DOWN',
    timeout: 60000
  })
  await m.tapOn({ text: '^Sign out$' })
  // The app asks first when edits this device has not sent would go too.
  if (await shows(m, '^Sign Out\\?$', 2000))
    await m.tapOn({ text: '^Sign Out$' })
  if ((await signedInName(m, signOutMs, pollMs)) != null)
    throw new Error(
      `Still signed in as ${name === '' ? 'another account' : name} after Sign out`
    )
  return false
}

/**
 * Opens the surface on the stack's origin and signs `role` in through the
 * real password form (a fixture account signs in as its role), once any
 * other account the screen still holds is signed out (`signedOutUnlessAs`). The runner installed the app; it is cleared, pointed
 * at the stack and launched fresh.
 */
export async function openCoachApp(
  ctx: HarnessContext,
  accountOrRole: string | FixtureAccount,
  web: { size?: { width: number; height: number }; emulation?: Emulation } = {}
): Promise<CoachApp> {
  const role =
    typeof accountOrRole === 'string' ? accountOrRole : accountOrRole.role
  const displayName =
    typeof accountOrRole === 'string' ? undefined : accountOrRole.displayName
  const origin = ctx.stack.origin
  const size = web.size ?? PHONE_WINDOW
  await clearSignInLimits(ctx)
  if (ctx.surface === 'web-chromium') {
    const session = await ctx.browser(size, web.emulation)
    const { m } = session
    await m.openLink({ link: `${origin}/` })
    if (!(await signedOutUnlessAs(m, displayName))) await ctx.signIn(role, m)
    const nodes = async (): Promise<Node[]> => flatten(await m.hierarchy())
    const go = async (path: string): Promise<void> => {
      await m.openLink({ link: `${origin}${path}` })
    }
    return {
      m,
      web: session,
      nodes,
      findAll: async pattern => await pageFindAll(session, pattern),
      heroActions: async () =>
        await session.page.evaluate(() =>
          Array.from(
            document.querySelectorAll(
              '[data-testid="game-hero-actions"] [role="button"]'
            )
          )
            // As drawn: a button hidden by its style is not offered.
            .filter(node => getComputedStyle(node).visibility === 'visible')
            .map(node => String(node.getAttribute('aria-label')))
        ),
      window: async () => ({ x: 0, y: 0, ...size }),
      openGame: async gameId => {
        await go(`/games/${gameId}`)
        await closeRsvp(
          m,
          async () =>
            (await session.page.$('[data-testid="event-rsvp-modal"]')) != null
        )
      },
      openCoach: async (gameId, teamId) => {
        await go(`/games/${gameId}/coach/${teamId}`)
      },
      openTeam: async teamId => {
        await go(teamPath(teamId))
      }
    }
  }
  const appId = ctx.app(COACH_APP)
  const m = ctx.attached('device')
  await m.launchApp({ appId, clearState: true })
  // A clear forgets the server: the link points the app back at the stack.
  await serverKeptOnHubPhone(m, appId, origin)
  if (!(await signedOutUnlessAs(m, displayName))) await ctx.signIn(role, m)
  const nodes = async (): Promise<Node[]> => flatten(await m.hierarchy())
  const link = async (path: string): Promise<void> => {
    await m.openLink({ link: appLink(path) })
    // The system asks once before a link opens the app it names.
    if ((await nodes()).some(node => labelOf(node) === 'Open'))
      await m.tapOn({ text: 'Open' })
  }
  const findAll = async (pattern: RegExp): Promise<Found[]> =>
    (await nodes())
      .filter(node => node.bounds != null && pattern.test(node.id ?? ''))
      .map(node => ({
        id: node.id ?? '',
        bounds: node.bounds!,
        label: labelOf(node)
      }))
  return {
    m,
    web: undefined,
    nodes,
    findAll,
    heroActions: async () => {
      // The app's hierarchy is flat: the hero's buttons are those inside it.
      const all = await nodes()
      const hero = all.find(node => node.id === 'game-hero-actions')?.bounds
      if (hero == null) return []
      return all
        .filter(
          node =>
            node.type === 'Button' &&
            node.bounds != null &&
            within(node.bounds, hero)
        )
        .sort((a, b) => a.bounds!.x - b.bounds!.x)
        .map(labelOf)
    },
    window: async () => {
      const root = (await m.hierarchy()) as Node
      if (root.bounds == null) throw new Error('The screen has no bounds')
      return root.bounds
    },
    openGame: async gameId => {
      await link(`/games/${gameId}`)
      await closeRsvp(m, async () =>
        (await nodes()).some(node => node.id === 'event-rsvp-modal')
      )
    },
    openCoach: async (gameId, teamId) => {
      await link(`/games/${gameId}/coach/${teamId}`)
    },
    openTeam: async teamId => {
      await link(teamPath(teamId))
    }
  }
}

/**
 * An x inside the plan's scroll view and right of its cells, where a drag
 * scrolls the sheet.
 */
async function besideTheGrid(app: CoachApp): Promise<number> {
  const scroll = await find(app, 'Plan scroll')
  if (scroll == null) throw new Error('No plan is drawn to scroll')
  const right = scroll.bounds.x + scroll.bounds.width
  const cells = (await app.findAll(/^Plan (cell \d+-\d+|add inning)$/)).map(
    cell => cell.bounds.x + cell.bounds.width
  )
  const last = Math.max(...cells, scroll.bounds.x)
  return Math.round(last < right - 4 ? (last + right) / 2 : right - 2)
}

/** Scrolls the open screen down until `id` is wholly on it, and returns it. */
export async function scrollTo(app: CoachApp, id: string): Promise<Found> {
  if (app.web != null) {
    await app.m.scrollUntilVisible({
      element: { id },
      direction: 'DOWN',
      timeout: 20000
    })
    await app.m.waitForAnimationToEnd()
  }
  const window = await app.window()
  for (let i = 0; i < 8; i++) {
    const found = await find(app, id)
    if (
      found != null &&
      found.bounds.y >= 0 &&
      found.bounds.y + found.bounds.height <= window.height
    )
      return found
    if (app.web != null) break
    // Up the sheet beside its last inning: a drag that starts on a cell
    // moves a player, not the sheet.
    // As a share of the window: maestro-d reads bare numbers as pixels.
    const x = ((await besideTheGrid(app)) / window.width) * 100
    await app.m.swipe({
      start: `${x.toFixed(1)}%, 70%`,
      end: `${x.toFixed(1)}%, 40%`,
      duration: 400
    })
    await app.m.waitForAnimationToEnd()
  }
  throw new Error(`${id} never came wholly into view`)
}

/** The Plan tab of the open Coach Game, its sheet drawn. */
export async function openPlanTab(app: CoachApp): Promise<void> {
  await app.m.assertVisible({ text: 'Save Rosters', timeout: 60000 })
  await app.m.tapOn({ text: 'Plan', timeout: 15000 })
  await app.m.assertVisible({ id: 'Plan cell 1-1', timeout: 15000 })
  await app.m.waitForAnimationToEnd()
}

export type PlanCell = string

/**
 * Saves `cells` as the home team's plan, as its head coach saves it, on the
 * stack's database as a fixture is seeded: an API fault proved by the run
 * breaks what the app reads, not the scenario's setup. Row i is the home
 * lineup's player i + 1, who wears i + 1.
 */
export async function savePlan(
  ctx: E2eContext,
  world: FixtureManifest,
  cells: PlanCell[][]
): Promise<void> {
  // Loaded here: a spec's import has no side effects.
  const { LINEUP_NAMES } = await import('../../../src/server/dev/lineupFixture')
  const { asGamePlan, planHasPositions } =
    await import('../../../src/common/gamePlan')
  // Cleaned as the API cleans a saved plan, so what is seeded could be saved.
  const plan = asGamePlan({
    enabled: true,
    innings: cells[0].length,
    rows: cells.map((row, at) => ({
      player: {
        gumboId: Number(world.ids[`homePlayer${at + 1}`]),
        fullName: LINEUP_NAMES.home[at],
        jersey: String(at + 1)
      },
      cells: row
    }))
  })
  // The scenario has not opened the game yet, so no inning is live to
  // announce: the row is the whole save.
  const saved = await stackSql(
    ctx,
    `insert into game_plans (game_id, team_id, enabled, innings, rows, updated_at, updated_by)
     values ($1, $2, $3, $4, $5::jsonb, now(), $6)
     on conflict (game_id, team_id) do update set enabled = excluded.enabled,
       innings = excluded.innings, rows = excluded.rows,
       updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    [
      world.ids.game,
      world.ids.homeTeam,
      planHasPositions(plan),
      plan.innings,
      JSON.stringify(plan.rows),
      world.accounts.coach.userId
    ]
  )
  if (saved.rowCount !== 1) throw new Error('the plan was not saved')
}

/**
 * Two innings with every position errors can show, and three with none:
 * inning 1 lacks 3B, LF, CF and RF and doubles SS; inning 2 is two DHs and
 * nothing else; inning 3 is whole; inning 4 lacks CF and RF beside two EHs,
 * which are never doubled; inning 5 is empty, which is no error.
 */
export const ERROR_PLAN: PlanCell[][] = [
  ['P', 'DH', 'P', 'EH', ''],
  ['C', 'DH', 'C', 'EH', ''],
  ['1B', '', '1B', 'P', ''],
  ['2B', '', '2B', 'C', ''],
  ['SS', '', '3B', '1B', ''],
  ['SS', '', 'SS', '2B', ''],
  ['', '', 'LF', '3B', ''],
  ['', '', 'CF', 'SS', ''],
  ['', '', 'RF', 'LF', '']
]

export const ERROR_LINES = [
  'Inning 1 is missing players for positions: 3B, LF, CF, and RF',
  'Inning 1 has multiple players assigned to SS',
  'Inning 2 is missing players for positions: P, C, 1B, 2B, 3B, SS, LF, CF, and RF',
  'Inning 2 has multiple players assigned to DH',
  'Inning 4 is missing players for positions: CF and RF'
]

/** Every position in each of five innings, nobody twice. */
export const WHOLE_PLAN: PlanCell[][] = [
  ['P', 'C', '1B', '2B', 'SS'],
  ['C', '1B', '2B', 'SS', '3B'],
  ['1B', '2B', 'SS', '3B', 'LF'],
  ['2B', 'SS', '3B', 'LF', 'CF'],
  ['SS', '3B', 'LF', 'CF', 'RF'],
  ['3B', 'LF', 'CF', 'RF', 'P'],
  ['LF', 'CF', 'RF', 'P', 'C'],
  ['CF', 'RF', 'P', 'C', '1B'],
  ['RF', 'P', 'C', '1B', '2B']
]

/** `text` as a maestro-d pattern that matches it literally. */
export function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * A game plan spec: the web in the runner's browser, and the develop app on
 * a physical iPhone, on an isolated stack seeded with the `coach-game`
 * world. The plan is drawn by the scoring screens, which only a GPU draws,
 * so both need one and no simulator stands in.
 */
export function defineCoachSpec(options: {
  id: string
  title: string
  covers: string[]
  minutes: number
  faults: string[]
  scenarios: HarnessSpec['scenarios']
}): HarnessSpec {
  return defineHarness({
    ...options,
    kind: 'e2e',
    stack: 'isolated',
    fixtures: ['coach-game'],
    exclusive: false,
    surfaces: {
      'web-chromium': {
        devices: [],
        browser: { role: 'browser', needs: ['gpu'] }
      },
      'ios-app': {
        devices: [
          { role: 'device', needs: ['ios-phone', 'gpu'], simulator: 'never' }
        ]
      }
    },
    services: [],
    apps: [COACH_APP],
    secrets: [],
    costUsd: 0,
    guards: [],
    manual: false
  })
}
