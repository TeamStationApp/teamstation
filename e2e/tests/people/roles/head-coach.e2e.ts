import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { SchedulePreview } from '../../../../src/common/schedulePreviews'
import type { FixtureAccount, FixtureManifest } from '../../../core/fixtures'
import { checkMotion } from '../../../core/motion'
import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import type { HTTPResponse } from '../../../core/web'
import { exists, waitForCss } from '../../../core/webReads'
import { stackSql } from '../../../rigs/coach/coachApp'
import {
  apiAs,
  contains,
  openWeb,
  settled,
  tokenOf,
  type WebPage
} from '../../../rigs/people/pageSteps'

/**
 * Manager/Head Coach: assigning and replacing the designation on a team
 * member's profile, the label it puts on the player, team, public team and
 * attendance pages, and the Auto-Scheduler's constraint that keeps a head
 * coach out of two games at once, even one booked by another league after
 * the preview was built. Each scenario seeds its own `head-coach-division`
 * world and signs its league admin in; the legacy check ran these in one
 * pass, so a later scenario first makes Demo Hawks' head coach through the
 * API, as the earlier ones leave him.
 */

const WORLD = 'head-coach-division'
const SIZE = { width: 640, height: 980 }
const LABEL = 'Manager/Head Coach'
const TOGGLE = '[data-testid="role-team-headCoach-switch"]'
const COACH_SWITCH = '[data-testid="role-team-coach-switch"]'
const CONSTRAINT_LABEL = 'Avoid manager/head coach double bookings'
const CONSTRAINT = `[aria-label="${CONSTRAINT_LABEL}"]`
const STALE = 'Something changed since this preview was built. Build it again.'

type PreviewGame = SchedulePreview['options'][number]['games'][number]

interface Division {
  world: FixtureManifest
  ids: Record<string, string>
  web: WebPage
  /** The account's API, by its session token. */
  api: (
    account: FixtureAccount,
    method: string,
    path: string,
    body?: unknown
  ) => ReturnType<typeof apiAs>
  /** Demo Hawks' member whose designation the scenarios move. */
  first: string
  second: string
}

/**
<<<<<<< origin/develop
 * Seeds the world and signs its league admin in on a window of `size`.
 * `observeNetwork` is for the scenario that waits for the scheduler's saves
 * and reads the publication's answer, which an unobserved page never sees.
=======
 * Seeds the world and signs its league admin in on a window of `size`. The
 * page observes the network: the scheduler's checks read the publication's
 * answer (`waitForResponse`), which an unobserved page never sees.
>>>>>>> paul/schedulingImprovements
 */
async function division(
  ctx: HarnessContext,
  size = SIZE,
  observeNetwork = false
): Promise<Division> {
  const world = await ctx.fixture(WORLD)
  const web = await openWeb(ctx, size, 'admin', { observeNetwork })
  await contains(web, 'Your Home')
  const tokens = new Map<string, string>()
  return {
    world,
    ids: world.ids,
    web,
    api: async (account, method, path, body) => {
      let token = tokens.get(account.email)
      if (token == null) {
        token = await tokenOf(web.origin, account)
        tokens.set(account.email, token)
      }
      return await apiAs(web.origin, token, method, path, body)
    },
    first: world.accounts.headCoach.userId,
    second: world.accounts.replacement.userId
  }
}

/** The designation route for `user` on Demo Hawks. */
function rolePath(s: Division, user: string): string {
  return `/manage/team/${s.ids.teamA}/people/${user}/roles/headCoach`
}

/** Makes the first member Demo Hawks' head coach, as the admin's assign leaves him. */
async function designate(s: Division): Promise<void> {
  const reply = await s.api(
    s.world.accounts.admin,
    'PUT',
    rolePath(s, s.first),
    {}
  )
  expect(reply.status, reply.text).equals(200)
}

/** Taps the control a CSS selector names. */
async function press(web: WebPage, selector: string): Promise<void> {
  await web.m.tapOn({ css: selector, timeout: 15000 })
}

/** Taps the button named `name`. */
async function pressButton(web: WebPage, name: string): Promise<void> {
  await web.m.tapOn({ text: name, role: 'button', timeout: 15000 })
}

/**
 * States that `word` is on screen, scrolled to the middle once the sheet
 * and the role switch have finished arriving: the legacy check's shot.
 */
async function shot(
  ctx: HarnessContext,
  web: WebPage,
  name: string,
  word: string,
  /**
   * Which way to scroll: `UP` for a message at the top of a page the
   * person has scrolled to its foot (maestro-d's web driver scrolls down
   * unless told, ten wheel steps a call).
   */
  direction: 'UP' | 'DOWN' = 'DOWN'
): Promise<void> {
  await contains(web, word)
  // A long page can need more than one call's ten steps to reach the top.
  for (let attempt = 1; ; attempt++) {
    try {
      await web.m.scrollUntilVisible({
        element: { text: word },
        direction,
        centerElement: true,
        timeout: 15000
      })
      break
    } catch (error) {
      if (direction === 'DOWN' || attempt === 3) throw error
    }
  }
  await settled(web)
  await ctx.checkpoint(name, { expect: [{ text: word }] }, web.m)
}

function profile(s: Division, user: string): string {
  return `/teams/${s.ids.teamA}/people/${user}`
}

/** Assigns, cancels a replacement, replaces and takes back the designation, then the API's checks. */
async function assignReplace(ctx: HarnessContext): Promise<void> {
  const s = await division(ctx)
  const { web } = s
  await web.visit(profile(s, s.first))
  await press(web, TOGGLE)
  await waitForCss(web, TOGGLE + '[aria-checked="true"]')
  await shot(ctx, web, 'profile-after', LABEL)
  await web.visit(profile(s, s.second))
  await press(web, TOGGLE)
  await shot(ctx, web, 'replacement', 'Replace Manager/Head Coach?')
  await press(web, '[aria-label="Cancel confirmation"]')
  await waitForCss(web, TOGGLE + '[aria-checked="false"]')
  await press(web, TOGGLE)
  await press(web, '[aria-label="Confirm replacement"]')
  await waitForCss(web, TOGGLE + '[aria-checked="true"]')
  await web.visit(profile(s, s.first))
  await waitForCss(web, TOGGLE + '[aria-checked="false"]')
  // Replaced, he stays a coach.
  await waitForCss(web, COACH_SWITCH + '[aria-checked="true"]')
  await press(web, TOGGLE)
  await press(web, '[aria-label="Confirm replacement"]')
  await waitForCss(web, TOGGLE + '[aria-checked="true"]')

  // The route itself: another league's admin cannot see the team, the
  // admin must name the incumbent to replace him, then may, and may clear it.
  const { admin, outsideAdmin } = s.world.accounts
  const log: string[] = []
  for (const [method, actor, body, status] of [
    ['PUT', outsideAdmin, {}, 404],
    ['PUT', admin, {}, 409],
    ['PUT', admin, { expectedHeadCoach: s.first }, 200],
    ['DELETE', admin, undefined, 200]
  ] as const) {
    const path = rolePath(s, s.second)
    const reply = await s.api(actor, method, path, body)
    log.push(
      `${method} ${path} as ${actor.role} ${JSON.stringify(body) ?? ''}\n${reply.status} ${reply.text}`
    )
    expect(reply.status, `${method} as ${actor.role}`).equals(status)
  }
  writeFileSync(ctx.artifact('roles.log'), log.join('\n') + '\n')
}

/** The designation on the player and team pages, and on the public team page. */
async function pagesShowRole(ctx: HarnessContext): Promise<void> {
  const s = await division(ctx)
  await designate(s)
  const { web } = s
  await web.visit(`/players/${s.first}?tab=settings&onTeam=${s.ids.teamA}`)
  await shot(ctx, web, 'player-after', LABEL)
  await web.visit(`/teams/${s.ids.teamA}?tab=team`)
  await shot(ctx, web, 'team-after', LABEL)
  // Signed out, the team's public page names him too.
  const visitor = await openWeb(ctx, SIZE)
  await visitor.visit(`/teams/${s.ids.teamA}?tab=team`)
  await contains(visitor, LABEL)
  await ctx.checkpoint('people-after', { expect: [{ text: LABEL }] }, visitor.m)
}

/** G1's attendance marks the head coach among the Yes replies. */
async function attendance(ctx: HarnessContext): Promise<void> {
  const s = await division(ctx)
  await designate(s)
  const { web } = s
  await web.visit(`/games/${s.ids.g1}?tab=info`)
  const teamChoice = `[data-testid="event-attendance-teams"] [aria-label="${s.ids.teamAName}"]`
  // The team choice is there when both teams' replies are listed.
  await web.web.waitFor(
    (css: string, label: string) =>
      document.querySelector(css) !== null ||
      document.body.innerText.includes(label),
    { timeout: 30000 },
    teamChoice,
    LABEL
  )
  if (await exists(web, teamChoice)) await press(web, teamChoice)
  await shot(ctx, web, 'attendance-after', LABEL)
}

function schedulerPath(s: Division): string {
  return `/groups/league/${s.ids.leagueA}/scheduler`
}

async function constraintChecked(web: WebPage): Promise<boolean> {
<<<<<<< origin/develop
  return await web.web.evaluate((css: string) => {
    const box = document.querySelector<HTMLInputElement>(css)
    if (box === null) throw new Error(`No switch at ${css}`)
    return box.checked
  }, CONSTRAINT)
=======
  return await web.page.$eval(
    CONSTRAINT,
    el => el.getAttribute('aria-checked') === 'true'
  )
>>>>>>> paul/schedulingImprovements
}

/** The constraint's save is stored, and its row takes a press again. */
async function constraintSaved(s: Division, on: boolean): Promise<void> {
  await eventually(async () => {
    const setup = await s.api(
      s.world.accounts.admin,
      'GET',
      `/leagues/${s.ids.leagueA}/schedule-setup`
    )
    expect(setup.json().avoidHeadCoachConflicts).equals(on)
    expect(
      await s.web.page.$eval(CONSTRAINT, el => el.getAttribute('aria-disabled'))
    ).not.equals('true')
  }, 20000)
  expect(await constraintChecked(s.web)).equals(on)
}

/**
 * The scheduler's constraint: on, readable at phone width, flipped by a tap
 * on its words and by Space, and kept off once turned off.
 */
async function constraintToggle(ctx: HarnessContext): Promise<void> {
  const s = await division(ctx)
  const { web } = s
  await web.visit(schedulerPath(s))
  await waitForCss(web, CONSTRAINT)
  expect(await constraintChecked(web)).equals(true)
  await shot(ctx, web, 'scheduler-after', CONSTRAINT_LABEL)
  await web.session.resize({ width: 375, height: 812 })
  const readable = await web.web.evaluate((text: string) => {
    const label = [...document.querySelectorAll<HTMLElement>('div,span')].find(
      el =>
        el.firstChild !== null &&
        el.firstChild.nodeType === Node.TEXT_NODE &&
        el.textContent === text
    )
    return label != null && label.scrollWidth <= label.clientWidth
  }, CONSTRAINT_LABEL)
  expect(readable, 'The full constraint label fits at phone width').equals(true)
  // The words are the switch as much as the switch is: a tap on them moves
  // its thumb across. Nothing here waits for an idle network, which at phone
  // width this page never reaches in time: the stored setup says it saved.
  const tapped = await checkMotion(
    web.page,
    'constraint-tap',
    async () => {
      await web.m.tapOn({ text: CONSTRAINT_LABEL, timeout: 15000 })
    },
    { dir: ctx.artifact('motion'), stripAlways: true }
  )
  expect(tapped.flags.map(flag => flag.detail)).deep.equals([])
  expect(tapped.changed, 'the switch was seen to move').equals(true)
  await constraintSaved(s, false)
  await web.m.evalBrowserScript({
    script: `document.querySelector(${JSON.stringify(CONSTRAINT)}).focus()`
  })
  await web.m.pressKey({ key: 'Space' })
  await constraintSaved(s, true)
  await press(web, CONSTRAINT)
<<<<<<< origin/develop
  // The save has landed once the stored setup reads it off. (An idle network
  // is no sign here: at phone width this page's never settles in time.)
  await eventually(async () => {
    const setup = await s.api(
      s.world.accounts.admin,
      'GET',
      `/leagues/${s.ids.leagueA}/schedule-setup`
    )
    expect(setup.json().avoidHeadCoachConflicts).equals(false)
  }, 20000)
  await web.m.openLink({ link: await web.web.url() })
  await waitForCss(web, CONSTRAINT)
=======
  await constraintSaved(s, false)
  await web.m.openLink({ link: web.page.url() })
  await web.page.waitForSelector(CONSTRAINT)
>>>>>>> paul/schedulingImprovements
  await ctx.checkpoint('constraint-off', {
    expect: [{ text: CONSTRAINT_LABEL }],
    readBack: async () => {
      expect(await constraintChecked(web)).equals(false)
      const setup = await s.api(
        s.world.accounts.admin,
        'GET',
        `/leagues/${s.ids.leagueA}/schedule-setup`
      )
      expect(setup.json().avoidHeadCoachConflicts).equals(false)
    }
  })
}

/**
 * Builds the schedule from the setup page, working around the booked
 * games, and reads the preview it opened.
 */
async function generate(s: Division): Promise<SchedulePreview> {
  const { web } = s
  await pressButton(web, 'Build schedule')
  await pressButton(web, 'Work around them')
  await waitForCss(web, '[data-testid="preview-game"]', {
    timeout: 180000
  })
  const id = new URL(await web.web.url()).pathname.split('/').at(-1)!
  const reply = await s.api(
    s.world.accounts.admin,
    'GET',
    `/schedule-previews/${id}`
  )
  expect(reply.status).equals(200)
  return reply.json() as SchedulePreview
}

/**
 * The constraint keeps the head coach's Demo Hawks games away from a game
 * he coaches in the other league, and a preview whose game another league
 * books him for afterwards is refused at publication, with nothing written.
 */
async function avoidOutsideGames(ctx: HarnessContext): Promise<void> {
  const s = await division(ctx, { width: 1100, height: 1100 }, true)
  await designate(s)
  const { web } = s
  const { ids } = s
  // Off, as the constraint check leaves it.
  await web.visit(schedulerPath(s))
  await waitForCss(web, CONSTRAINT)
  await press(web, CONSTRAINT)
<<<<<<< origin/develop
  await web.session.page.waitForNetworkIdle()
  expect(await constraintChecked(web)).equals(false)
=======
  await constraintSaved(s, false)
>>>>>>> paul/schedulingImprovements

  const managed = (game: PreviewGame): boolean =>
    [game.homeTeamId, game.awayTeamId].includes(ids.teamA)
  let booked = 0
  // The other league's admin books Demo Eagles, whom he coaches, then.
  const outsideGame = async (game: PreviewGame): Promise<void> => {
    const reply = await s.api(
      s.world.accounts.outsideAdmin,
      'POST',
      '/game-requests',
      {
        sender: { kind: 'division', id: ids.divisionB },
        game: {
          homeTeamId: ids.teamB,
          awayTeamId: ids.rivals,
          divisionId: ids.divisionB,
          startAt: game.startAt,
          endAt: game.endAt,
          venue: null,
          outsideTournament: null,
          status: 'scheduled'
        },
        idempotencyKey: `outside-${s.world.nonce}-${++booked}`
      }
    )
    expect(reply.status, reply.text).equals(201)
    expect(reply.json().status, 'booked at once').equals('accepted')
  }

  const baseline = await generate(s)
  const firstGame = baseline.options[0].games.find(managed)!
  await outsideGame(firstGame)
  await web.visit(schedulerPath(s))
  const unchecked = await generate(s)
  expect(
    unchecked.options[0].games.some(
      game => managed(game) && game.startAt === firstGame.startAt
    ),
    'without the constraint, Demo Hawks still play then'
  ).equals(true)
  await web.visit(schedulerPath(s))
  await waitForCss(web, CONSTRAINT)
  await press(web, CONSTRAINT)
<<<<<<< origin/develop
  await web.session.page.waitForNetworkIdle()
  expect(await constraintChecked(web)).equals(true)
=======
  await constraintSaved(s, true)
>>>>>>> paul/schedulingImprovements
  const protectedPreview = await generate(s)
  for (const option of protectedPreview.options)
    for (const game of option.games.filter(managed))
      expect(
        game.startAt < firstGame.endAt && firstGame.startAt < game.endAt,
        `${game.key} overlaps the outside game`
      ).equals(false)

  // Edit the preview through the schedule screen before another league
  // books the head coach.
  await press(web, '[aria-label^="Reject "]')
  await pressButton(web, 'Reject')
  await contains(web, 'Game rejected.')
  const edited = (
    await s.api(
      s.world.accounts.admin,
      'GET',
      `/schedule-previews/${protectedPreview.id}`
    )
  ).json() as SchedulePreview
  const stale = edited.options[0].games.find(
    game => managed(game) && !edited.edits.rejectedGameKeys.includes(game.key)
  )!
  await outsideGame(stale)
  const publications = `/schedule-previews/${protectedPreview.id}/publications`
  const [refusal] = await Promise.all([
    web.session.page.waitForResponse((reply: HTTPResponse) =>
      reply.url().endsWith(publications)
    ),
    pressButton(web, 'Publish this option')
  ])
  expect(refusal.status()).equals(409)
  expect(await refusal.text()).includes(LABEL)
  // The refusal is the page's alert, at the top of the preview; the
  // Publish button that drew it is at its foot.
  await shot(ctx, web, 'scheduler-stale-publication', STALE, 'UP')
  await ctx.checkpoint('nothing-published', {
    expect: [{ text: STALE }],
    readBack: async () => {
      const { rows } = await stackSql(
        ctx,
        'SELECT id FROM games WHERE schedule_preview_id = $1',
        [protectedPreview.id]
      )
      expect(rows).deep.equals([])
    }
  })
}

export default defineHarness({
  id: 'people/roles/head-coach',
  title:
    'Manager/Head Coach is assigned and replaced on a profile, labelled on every page, and kept out of double bookings',
  kind: 'e2e',
  covers: [
    'src/server/teams/teamHeadCoach.ts',
    'src/server/teams/personProfile.ts',
    'src/server/teams/teamStaff.ts',
    'src/server/teams/teamRoster.ts',
    'src/server/events/eventInfo.ts',
    'src/server/scheduler/setup.ts',
    'src/server/autoScheduler/previews.ts',
    'src/server/autoScheduler/rules.ts',
    'src/server/autoScheduler/publish.ts',
    'src/app/screens/PersonProfileScreen.tsx',
    'src/app/screens/PlayerScreen.tsx',
    'src/app/screens/TeamScreen.tsx',
    'src/app/screens/PublicTeamContent.tsx',
    'src/app/screens/EventInfoTab.tsx',
    'src/app/screens/AutoSchedulerScreen.tsx',
    'src/app/screens/SchedulePreviewScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 12,
  guards: [],
  faults: [
    'api-500',
    'api-hang',
    'api-garbage',
    'wrong-data',
    'not-saved',
    'hidden-element',
    'blank-screen'
  ],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'assign-replace': assignReplace,
    'pages-show-role': pagesShowRole,
    attendance,
    'constraint-toggle': constraintToggle,
    'avoid-outside-games': avoidOutsideGames
  }
})
