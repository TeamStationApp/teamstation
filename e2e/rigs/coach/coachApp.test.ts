import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { FixtureAccount } from '../../core/fixtures'
import { BlockedError } from '../../core/result'
import type { E2eContext, HarnessContext } from '../../core/spec'
import {
  clearSignInLimits,
  type CoachApp,
  defineCoachSpec,
  ERROR_PLAN,
  type Found,
  literal,
  openCoachApp,
  type Rect,
  savePlan,
  screenWindow,
  scrollTo,
  serverKeptOnHubPhone,
  signedInName,
  signedOutUnlessAs,
  stackSql,
  teamPath,
  windowOf
} from './coachApp'

/** A context whose stack has these control routes, or none. */
function onStack(control?: Record<string, unknown>): E2eContext {
  return {
    stack: {
      origin: 'https://stack.example.test',
      ...(control == null ? {} : { control })
    }
  } as unknown as E2eContext
}

/** An app whose sheet moves up `step` points for each swipe it is given. */
function sheetApp(options: { web?: boolean; shareAt: number; step: number }): {
  app: CoachApp
  calls: Array<[string, unknown]>
} {
  const calls: Array<[string, unknown]> = []
  // Only whether there is a session matters to scrollTo, never what it holds.
  const session: unknown = {}
  let scrolled = 0
  const found = (id: string, x: number, y: number, width: number): Found => ({
    id,
    bounds: { x, y: y - scrolled, width, height: 44 },
    label: id
  })
  const screen = (): Found[] => [
    found('Plan scroll', 16, 209 + scrolled, 370),
    found('Plan cell 1-5', 316, 297, 28),
    found('Plan add inning', 344, 265, 28),
    found('Plan share', 82, options.shareAt, 117)
  ]
  const m = {
    swipe: async (swipe: unknown) => {
      calls.push(['swipe', swipe])
      scrolled += options.step
    },
    scrollUntilVisible: async (scroll: unknown) => {
      calls.push(['scrollUntilVisible', scroll])
    },
    waitForAnimationToEnd: async () => {}
  }
  return {
    calls,
    app: {
      m,
      web: options.web === true ? (session as CoachApp['web']) : undefined,
      nodes: async () => [],
      findAll: async pattern => screen().filter(each => pattern.test(each.id)),
      heroActions: async () => [],
      window: async () => ({ x: 0, y: 0, width: 402, height: 874 }),
      openGame: async () => {},
      openCoach: async () => {},
      openTeam: async () => {}
    }
  }
}

/**
 * A screen signed in as `name` (none: the sign-in form) whose account page's
 * Sign out takes it to the form, unless `stuck`; it records what is done.
 */
function accountScreen(
  name: string | undefined,
  options: {
    stuck?: boolean
    menu?: boolean
    confirm?: boolean
    // Moved past the top of the screen by the swipe clear of the bar.
    offTop?: boolean
  } = {}
): { m: any; steps: string[] } {
  const steps: string[] = []
  let signedIn = name
  const labels = (): string[] =>
    signedIn == null
      ? ['Sign in to TeamStation', 'Use a password instead']
      : [`Account, ${signedIn}, notifications waiting`, 'Home']
  const m = {
    hierarchy: async () => ({
      children: labels().map(text => ({ accessibilityText: text }))
    }),
    assertVisible: async ({ text }: { text: string }) => {
      if (text === '^Account$' && options.menu === true) return
      if (text === '^Sign out$' && signedIn != null && options.offTop !== true)
        return
      if (text === '^Sign Out\\?$' && options.confirm === true) return
      throw new Error(`not visible: ${text}`)
    },
    tapOn: async ({ text }: { text: string }) => {
      steps.push(`tap ${text}`)
      if (text === (options.confirm === true ? '^Sign Out$' : '^Sign out$'))
        if (options.stuck !== true) signedIn = undefined
    },
    scrollUntilVisible: async ({ direction }: { direction: string }) => {
      steps.push(`scroll ${direction}`)
    },
    swipe: async ({ start, end }: { start: string; end: string }) => {
      steps.push(`swipe ${start} ${end}`)
    }
  }
  return { m, steps }
}

const QUICK = { lookMs: 5, signOutMs: 5, pollMs: 1 }

describe('the game plan rig', function () {
  it('reads who the screen has signed in from its account button', async function () {
    expect(await signedInName(accountScreen('Dave Roberts').m, 5, 1)).equals(
      'Dave Roberts'
    )
    expect(await signedInName(accountScreen(undefined).m, 5, 1)).equals(
      undefined
    )
    // A button whose name the hierarchy leaves out: someone, unnamed.
    const unnamed = {
      hierarchy: async () => ({ children: [] }),
      assertVisible: async () => undefined
    }
    expect(await signedInName(unnamed, 5, 1)).equals('')
  })

  it('signs out another account before the sign-in, and keeps the one wanted', async function () {
    // The wanted account already in: nothing to do, and no form to fill.
    const same = accountScreen('Dave Roberts')
    expect(await signedOutUnlessAs(same.m, 'Dave Roberts', QUICK)).equals(true)
    expect(same.steps).deep.equals([])
    // Nobody in: straight to the form.
    const none = accountScreen(undefined)
    expect(await signedOutUnlessAs(none.m, 'Dave Roberts', QUICK)).equals(false)
    expect(none.steps).deep.equals([])
    // Someone else, through the phone header's menu and the app's own ask.
    const other = accountScreen('Someone Else', { menu: true, confirm: true })
    expect(await signedOutUnlessAs(other.m, 'Dave Roberts', QUICK)).equals(
      false
    )
    expect(other.steps).deep.equals([
      'tap ^Account, (.+?)(, notifications waiting)?$',
      'tap ^Account$',
      'scroll DOWN',
      // Clear of the tab bar, Safari's bar and the offline banner first.
      'swipe 50%,60% 50%,35%',
      'tap ^Sign out$',
      'tap ^Sign Out$'
    ])
    // A swipe that took Sign out past the top scrolls back to it.
    const past = accountScreen('Someone Else', { offTop: true })
    expect(await signedOutUnlessAs(past.m, 'Dave Roberts', QUICK)).equals(false)
    expect(past.steps.slice(-3)).deep.equals([
      'swipe 50%,60% 50%,35%',
      'scroll UP',
      'tap ^Sign out$'
    ])
    // A role with no name: whoever is in goes.
    const anyone = accountScreen('Dave Roberts')
    expect(await signedOutUnlessAs(anyone.m, undefined, QUICK)).equals(false)
    expect(anyone.steps).includes('tap ^Sign out$')
    // A Sign out that never takes is said so.
    const stuck = accountScreen('Someone Else', { stuck: true })
    let failure: Error | undefined
    try {
      await signedOutUnlessAs(stuck.m, 'Dave Roberts', QUICK)
    } catch (error) {
      failure = error as Error
    }
    expect(failure?.message).equals(
      'Still signed in as Someone Else after Sign out'
    )
  })

  it("points a hub phone at the stack the runner's way: the server link, the settle, a fresh launch, and no wait on a screen", async function () {
    const steps: string[] = []
    const m = {
      stopApp: async (o: { appId: string }) => steps.push(`stop ${o.appId}`),
      killApp: async (o: { appId: string }) => steps.push(`kill ${o.appId}`),
      openLink: async (o: { link: string }) => steps.push(`link ${o.link}`),
      tapOn: async (o: { text: string }) => steps.push(`tap ${o.text}`),
      assertVisible: async (o: { text: string }) =>
        steps.push(`assert ${o.text}`),
      launchApp: async (o: { appId: string; stopApp?: boolean }) =>
        steps.push(`launch ${o.appId} stop=${String(o.stopApp)}`),
      extendedWaitUntil: async (o: { visible: { text: string } }) =>
        steps.push(`wait ${o.visible.text}`)
    }
    const started = Date.now()
    await serverKeptOnHubPhone(
      m,
      'app.example.develop',
      'https://stack.example.test',
      20
    )
    expect(Date.now() - started).greaterThanOrEqual(15)
    expect(steps).deep.equals([
      'stop app.example.develop',
      'link teamstation-develop://server?origin=https%3A%2F%2Fstack.example.test',
      'assert ^Open$',
      'tap ^Open$',
      'kill app.example.develop',
      'launch app.example.develop stop=undefined'
    ])
  })

  it("opens a team at its own page's address", function () {
    expect(teamPath('tem_home')).equals('/teams/tem_home')
    expect(teamPath('a b')).equals('/teams/a%20b')
  })

  it("takes the root's bounds as the window, else the application's or the largest", function () {
    const box = (width: number, height: number): Rect => ({
      x: 0,
      y: 0,
      width,
      height
    })
    expect(
      windowOf({ bounds: box(402, 874), children: [{ bounds: box(900, 900) }] })
    ).deep.equals(box(402, 874))
    // A Device Farm iPhone's root has no bounds; its status bar may come first.
    expect(
      windowOf({
        children: [
          { type: 'StatusBar', bounds: box(402, 54) },
          {
            type: 'Application',
            bounds: box(402, 874),
            children: [{ bounds: box(40, 40) }]
          }
        ]
      })
    ).deep.equals(box(402, 874))
    // A list's content runs far past the screen.
    expect(
      windowOf({
        children: [
          {
            type: 'Application',
            bounds: box(393, 852),
            children: [{ bounds: box(361, 3406) }]
          }
        ]
      })
    ).deep.equals(box(393, 852))
    expect(windowOf({ children: [{ text: 'no bounds' }] })).equals(undefined)
    expect(screenWindow({ bounds: box(402, 874) })).deep.equals(box(402, 874))
    expect(() => screenWindow({ children: [{ text: 'no bounds' }] })).throws(
      'The screen has no bounds'
    )
  })

  it("opens the phone's app as the account it holds, and reads its window where the root has none", async function () {
    // The app is given its three seconds to keep the server's address.
    this.timeout(10000)
    const { m: screen, steps } = accountScreen('Dave Roberts')
    const { children: signedIn } = await screen.hierarchy()
    const m = {
      ...screen,
      hierarchy: async () => ({
        children: [
          ...signedIn,
          {
            type: 'Application',
            bounds: { x: 0, y: 0, width: 393, height: 852 }
          }
        ]
      }),
      stopApp: async () => undefined,
      killApp: async () => undefined,
      launchApp: async () => undefined,
      openLink: async ({ link }: { link: string }) => steps.push(`link ${link}`)
    }
    const cleared: unknown[] = []
    const ctx = {
      ...onStack({
        rateLimits: async (asked: unknown) => cleared.push(asked)
      }),
      surface: 'ios-app',
      app: () => 'app.example.develop',
      attached: () => m,
      signIn: async () => steps.push('sign in')
    } as unknown as HarnessContext
    const app = await openCoachApp(ctx, {
      role: 'coach',
      displayName: 'Dave Roberts'
    } as unknown as FixtureAccount)
    expect(cleared).has.length(1)
    expect(steps).deep.equals([
      'link teamstation-develop://server?origin=https%3A%2F%2Fstack.example.test'
    ])
    expect(await app.window()).deep.equals({
      x: 0,
      y: 0,
      width: 393,
      height: 852
    })
  })

  it('matches a line literally, whatever it holds', function () {
    expect(literal('Inning 1 is missing: 3B, LF (and RF).')).equals(
      'Inning 1 is missing: 3B, LF \\(and RF\\)\\.'
    )
    expect(new RegExp(`^${literal('a+b*c?')}$`).test('a+b*c?')).equals(true)
  })

  it('swipes an app’s sheet up beside its last inning, as a share of the window, until the element is whole', async function () {
    const { app, calls } = sheetApp({ shareAt: 885, step: 140 })
    const share = await scrollTo(app, 'Plan share')
    expect(share.bounds.y).equals(745)
    expect(calls).to.have.length(1)
    // Between the add-inning column's right edge (372) and the scroll
    // view's (386): never on a cell, whose drag moves a player.
    const swipe = calls[0][1] as { start: string; end: string }
    expect(swipe.start).equals('94.3%, 70%')
    expect(swipe.end).equals('94.3%, 40%')
  })

  it('leaves an element already whole where it is', async function () {
    const { app, calls } = sheetApp({ shareAt: 600, step: 140 })
    expect((await scrollTo(app, 'Plan share')).bounds.y).equals(600)
    expect(calls).deep.equals([])
  })

  it('lets maestro-d scroll the web, and gives up on an element that never comes whole', async function () {
    const web = sheetApp({ web: true, shareAt: 600, step: 0 })
    await scrollTo(web.app, 'Plan share')
    expect(web.calls.map(([name]) => name)).deep.equals(['scrollUntilVisible'])
    const stuck = sheetApp({ shareAt: 900, step: 0 })
    let failure: unknown
    await scrollTo(stuck.app, 'Plan share').catch((error: unknown) => {
      failure = error
    })
    expect(String(failure)).includes('Plan share never came wholly into view')
    expect(stuck.calls).to.have.length(8)
  })

  it('runs setup SQL through the stack, and blocks a stack that cannot', async function () {
    let error: unknown
    try {
      await stackSql(onStack(), 'select 1')
    } catch (caught) {
      error = caught
    }
    expect(error).instanceOf(BlockedError)
    const asked: unknown[] = []
    const reply = await stackSql(
      onStack({
        sql: async (text: string, values: unknown[]) => {
          asked.push([text, values])
          return { rows: [{ one: 1 }], rowCount: 1 }
        }
      }),
      'select $1',
      [1]
    )
    expect(reply.rows).deep.equals([{ one: 1 }])
    expect(asked).deep.equals([['select $1', [1]]])
  })

  it('clears the password limits through the rateLimits control', async function () {
    let error: unknown
    try {
      await clearSignInLimits(onStack())
    } catch (caught) {
      error = caught
    }
    expect(error).instanceOf(BlockedError)
    const bodies: unknown[] = []
    await clearSignInLimits(
      onStack({
        rateLimits: async (body: unknown) => {
          bodies.push(body)
          return {}
        }
      })
    )
    expect(bodies).deep.equals([
      { clear: ['password', 'passwordParameters', 'emailCode'] }
    ])
  })

  it("saves a world's plan as one row on the stack's database", async function () {
    const calls: unknown[][] = []
    const world = {
      nonce: 'n',
      ids: {
        game: 'gam_1',
        homeTeam: 'tem_1',
        ...Object.fromEntries(
          ERROR_PLAN.map((_, at) => [`homePlayer${at + 1}`, String(100 + at)])
        )
      },
      accounts: { coach: { userId: 'usr_c' } }
    } as any
    const sql = async (
      text: string,
      values: unknown[]
    ): Promise<{ rows: never[]; rowCount: number }> => {
      calls.push([text, values])
      return { rows: [], rowCount: calls.length === 1 ? 1 : 0 }
    }
    await savePlan(onStack({ sql }), world, ERROR_PLAN)
    const [text, values] = calls[0] as [string, unknown[]]
    expect(text).includes('insert into game_plans')
    expect(values.slice(0, 4)).deep.equals(['gam_1', 'tem_1', true, 5])
    expect(JSON.parse(values[4] as string)[0].player).deep.include({
      gumboId: 100,
      jersey: '1'
    })
    expect(values[5]).equals('usr_c')
    let error: unknown
    try {
      await savePlan(onStack({ sql }), world, ERROR_PLAN)
    } catch (caught) {
      error = caught
    }
    expect(String(error)).includes('the plan was not saved')
  })

  it('declares a coach spec on a GPU, a physical iPhone and the coach-game world', function () {
    const spec = defineCoachSpec({
      id: 'scoring/game-plan/x',
      title: 't',
      covers: ['src/app/scoring/plan/PlanTab.tsx'],
      minutes: 1,
      faults: [],
      scenarios: { a: async () => undefined }
    })
    expect(spec).to.include({ stack: 'isolated' })
    expect(spec.services).deep.equals([])
    expect(spec.fixtures).deep.equals(['coach-game'])
    expect(spec.surfaces['ios-app']?.devices).deep.equals([
      { role: 'device', needs: ['ios-phone', 'gpu'], simulator: 'never' }
    ])
    expect(spec.surfaces['web-chromium']?.browser?.needs).deep.equals(['gpu'])
  })
})
