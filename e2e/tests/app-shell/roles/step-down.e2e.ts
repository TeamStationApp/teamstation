/* eslint-disable @typescript-eslint/strict-boolean-expressions, @typescript-eslint/prefer-nullish-coalescing -- Serialized browser callbacks cannot capture Sucrase's generated helper functions. */
import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type StackControl,
  type WebSession
} from '../../../core/spec'
import { exists, waitForCss } from '../../../core/webReads'
import { clearSignInLimits } from '../../../rigs/coach/coachApp'
import { scriptLiteral } from '../../../rigs/pageScript'

/**
 * Stepping down from one's own roles, on a stack's own web build at the
 * legacy check's 1280 by 900: the profile's Step Down rows and their sheet
 * (cancel and confirm), a scorekeeper's implied songkeeper, a team role
 * against its membership, a division and a league role, a coach's switch,
 * and a player's Settings tab. Each scenario seeds the `step-down` world
 * (`src/server/dev/fixtures/stepDown.ts`) and starts from the state the
 * legacy check's single run had reached by then, set up with the person's
 * own API calls (or the league administrator's, where the legacy check
 * granted a role again). What the server stored is read back from the
 * stack's own database, as the legacy check read it.
 */

const WINDOW = { width: 1280, height: 900 }
const CONFIRM = '[aria-label="Confirm change"] [aria-label="Step Down"]'
const TAPPED = '[data-e2e-tap="step-down"]'

type Level = 'league' | 'division' | 'team'
type Api = (method: string, path: string, body?: unknown) => Promise<Response>

/** One person's page, signed in. */
interface PersonPage {
  m: any
  /** The page's window, for a spec's own reads. */
  session: WebSession
  /** Opens `path` on the stack's web app. */
  visit: (path: string) => Promise<void>
  /** Waits until the page is at `path`. */
  atPath: (path: string) => Promise<void>
  /**
   * Taps the page's button or tab whose text holds `fragment`: never the
   * navigation sidebar's account row, which reads the signed-in person's
   * name (develop a0db231a9), nor anything hidden.
   */
  tapNamed: (fragment: string) => Promise<void>
  /** Taps the element labelled `label`. */
  tapLabel: (label: string) => Promise<void>
  /** The text of the element with test id `testId`, once it is there. */
  rowText: (testId: string) => Promise<string>
  /** Waits for `word` on the page and brings it to the middle of its scroller. */
  show: (word: string) => Promise<void>
  /** Confirms the open step-down sheet, and checks the API took it. */
  confirmStepDown: () => Promise<void>
  /** Waits for row `testId` to offer no Step Down. */
  rowSettled: (testId: string) => Promise<void>
}

interface StepDown {
  world: FixtureManifest
  ids: Record<string, string>
  log: (line: string) => void
  /** The roles `role` holds at `level` `key`, as stored, sorted. */
  roles: (role: string, level: Level, key: string) => Promise<string[]>
  teamMember: (role: string) => Promise<boolean>
  divisionMember: (role: string) => Promise<boolean>
  /** The stack's API as `role`, signed in with the world's password. */
  api: (role: string) => Promise<Api>
  /** A browser signed in as `role`. */
  as: (role: string) => Promise<PersonPage>
}

/** The legacy check's `shot` scroll: the row, then every scroller round it. */
function showScript(word: string): string {
  return `
    const w = ${scriptLiteral(word)}
    const role = w === 'Scorekeeper'
      ? document.querySelector('[data-testid="role-team-scorekeeper"]')
      : null
    const labeled = w === 'Step Down'
      ? document.querySelector('[aria-label="Step down as Scorekeeper"]')
      : null
    const el = role || labeled ||
      [...document.querySelectorAll('div,span,button')].find(node =>
        (node.textContent || '').includes(w))
    if (el == null) return false
    let parent = el.parentElement
    while (parent != null) {
      const style = getComputedStyle(parent)
      const scrolls =
        (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
        parent.scrollHeight > parent.clientHeight
      if (scrolls) {
        const rowBox = el.getBoundingClientRect()
        const box = parent.getBoundingClientRect()
        parent.scrollTop += rowBox.top - box.top - box.height / 2 + rowBox.height / 2
      }
      parent = parent.parentElement
    }
    el.scrollIntoView({ block: 'center' })
    return true`
}

/** Marks the first control `tapNamed` means, for maestro-d to tap. */
function markNamed(fragment: string): string {
  return `
    const word = ${scriptLiteral(fragment)}
    const el = [...document.querySelectorAll('[role="button"],[role="tab"]')].find(node =>
      !(node.getAttribute('aria-label') || '').startsWith('Account, ') &&
      node.closest('[aria-hidden="true"]') == null &&
      (node.textContent || '').includes(word))
    if (el != null) el.setAttribute('data-e2e-tap', 'step-down')
    return el != null`
}

const UNMARK = `
  for (const n of document.querySelectorAll('[data-e2e-tap]')) n.removeAttribute('data-e2e-tap')
  return true`

function personPage(session: WebSession, origin: string): PersonPage {
  const { m, web } = session
  const tapCss = async (css: string): Promise<void> => {
    await waitForCss(session, css, { timeout: 30000 })
    await m.evalBrowserScript({
      script: `const target = document.querySelector(${scriptLiteral(css)})
        if (target != null) target.scrollIntoView({ block: 'center' })
        return true`
    })
    await m.tapOn({ css, timeout: 15000 })
  }
  const rowText = async (testId: string): Promise<string> => {
    const css = `[data-testid="${testId}"]`
    await waitForCss(session, css, { timeout: 30000 })
    return await web.evaluate(
      (selector: string) => document.querySelector(selector)!.textContent || '',
      css
    )
  }
  return {
    m,
    session,
    visit: async path => {
      await m.openLink({ link: origin + path })
    },
    atPath: async path => {
      await web.waitFor(
        (wanted: string) => location.pathname === wanted,
        { timeout: 30000 },
        path
      )
    },
    tapNamed: async fragment => {
      await web.waitFor(
        (word: string) =>
          [...document.querySelectorAll('[role="button"],[role="tab"]')].some(
            el =>
              !(el.getAttribute('aria-label') || '').startsWith('Account, ') &&
              el.closest('[aria-hidden="true"]') == null &&
              (el.textContent || '').includes(word)
          ),
        { timeout: 30000 },
        fragment
      )
      await m.evalBrowserScript({ script: markNamed(fragment) })
      try {
        await m.tapOn({ css: TAPPED, timeout: 15000 })
      } finally {
        await m.evalBrowserScript({ script: UNMARK })
      }
    },
    tapLabel: async label => {
      await tapCss(`[aria-label="${label}"]`)
    },
    rowText,
    show: async word => {
      await web.waitFor(
        (w: string) => document.body.innerText.includes(w),
        { timeout: 30000 },
        word
      )
      await m.evalBrowserScript({ script: showScript(word) })
    },
    confirmStepDown: async () => {
      await waitForCss(session, CONFIRM, { timeout: 30000 })
      await m.waitForAnimationToEnd()
      const sent = session.page.waitForResponse(
        response =>
          response.url().includes('/me/groups/') &&
          response.request().method() === 'DELETE',
        { timeout: 30000 }
      )
      await m.tapOn({ css: CONFIRM, timeout: 15000 })
      const response = await sent
      expect(
        response.status(),
        `${response.request().method()} ${response.url()} ${response.status()} ${await response.text()}`
      ).lessThan(400)
    },
    rowSettled: async testId => {
      await web.waitFor(
        (id: string) => {
          const row = document.querySelector(`[data-testid="${id}"]`)
          return row != null && !(row.textContent || '').includes('Step Down')
        },
        { timeout: 30000 },
        testId
      )
    }
  }
}

/**
 * Seeds `step-down` for this scenario, runs `check` on it, then closes every
 * page it opened and writes what it did to `step-down.log`.
 */
async function withStepDown(
  ctx: HarnessContext,
  check: (sd: StepDown) => Promise<void>
): Promise<void> {
  const control: StackControl | undefined = ctx.stack.control
  if (control == null)
    throw new BlockedError(
      'this stack has no control routes to seed the world and read the roles back with'
    )
  const world = await ctx.fixture('step-down')
  const { ids } = world
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  const lines = [`# ${ctx.scenarioId} on ${world.world} ${world.nonce}`]
  const sessions: WebSession[] = []
  const userOf = (role: string): string => world.accounts[role].userId
  const rows = async (text: string, values: unknown[]): Promise<number> =>
    (await control.sql(text, values)).rows.length
  const sd: StepDown = {
    world,
    ids,
    log: line => {
      lines.push(line)
      console.log(line)
    },
    roles: async (role, level, key) =>
      (
        await control.sql(
          'SELECT role FROM scope_roles WHERE user_id = $1 AND scope_type = $2 AND scope_id = $3 ORDER BY role',
          [userOf(role), level, ids[key]]
        )
      ).rows.map(row => String(row.role)),
    teamMember: async role =>
      (await rows(
        'SELECT user_id FROM memberships WHERE user_id = $1 AND team_id = $2',
        [userOf(role), ids.teamA]
      )) > 0,
    divisionMember: async role =>
      (await rows(
        'SELECT id FROM division_members WHERE user_id = $1 AND division_id = $2',
        [userOf(role), ids.divisionA]
      )) > 0,
    api: async role => {
      const { signInTestAccount } =
        await import('../../../../src/test/passwordFixtures')
      const base = `${origin}/api/v1`
      const token = await signInTestAccount(base, world.accounts[role])
      return async (method, path, body) =>
        await fetch(`${base}${path}`, {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            ...(body === undefined
              ? {}
              : { 'content-type': 'application/json' })
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) })
        })
    },
    as: async role => {
      await clearSignInLimits(ctx)
      // Response events reach puppeteer only from a window that observes
      // the network; `confirmStepDown` and the coach's switch wait on them.
      const session = await ctx.browser(WINDOW, { observeNetwork: true })
      sessions.push(session)
      await session.m.openLink({ link: `${origin}/sign-in` })
      await ctx.signIn(role, session.m)
      return personPage(session, origin)
    }
  }
  try {
    await check(sd)
  } finally {
    for (const session of sessions) await session.close().catch(() => undefined)
    writeFileSync(ctx.artifact('step-down.log'), lines.join('\n') + '\n')
  }
}

/** `role` gives something of their own up through the API (`DELETE path`), as the legacy run had by then. */
async function stepDownByApi(
  sd: StepDown,
  role: string,
  path: string
): Promise<void> {
  const api = await sd.api(role)
  const response = await api('DELETE', path)
  sd.log(`DELETE ${path} as ${role} ${response.status}`)
  expect(response.status, await response.text()).equals(200)
}

/** Demo League A's administrator gives `role` one Demo Hawks role, as the legacy run did. */
async function grantOnTeam(
  sd: StepDown,
  role: string,
  grant: string
): Promise<void> {
  const admin = await sd.api('leagueAdmin')
  const path = `/manage/team/${sd.ids.teamA}/people/${sd.world.accounts[role].userId}/roles/${grant}`
  const response = await admin('PUT', path, {})
  sd.log(`PUT ${path} ${response.status}`)
  expect(response.status, await response.text()).equals(200)
}

/** Scenarios 1 and 4: the sheet's Cancel keeps the role; Step Down takes it and its implied songkeeper. */
async function scorekeeperCancelAndStepDown(
  ctx: HarnessContext
): Promise<void> {
  await withStepDown(ctx, async sd => {
    const { ids } = sd
    const me = sd.world.accounts.scorekeeper
    const web = await sd.as('scorekeeper')
    const { session } = web
    await web.visit(`/teams/${ids.teamA}?tab=team`)
    await session.web.waitFor(
      () =>
        [...document.querySelectorAll('[data-testid="teamTabContent"]')].some(
          node =>
            node.closest('[aria-hidden="true"]') == null &&
            (node.textContent || '').includes('Ichiro')
        ),
      { timeout: 30000 }
    )
    await web.show('Ichiro')
    await ctx.checkpoint('roster-own-row', {
      expect: [{ text: 'Ichiro.*' }]
    })
    await web.tapNamed('Ichiro')
    await web.atPath(`/teams/${ids.teamA}/people/${me.userId}`)
    expect(await web.rowText('role-team-admin')).not.includes('Step Down')
    expect(await web.rowText('role-team-assistant')).not.includes('Step Down')
    expect(await web.rowText('role-team-songkeeper')).includes(
      'With Scorekeeper'
    )
    expect(await web.rowText('role-team-songkeeper')).not.includes('Step Down')
    await web.show('Step Down')
    await ctx.checkpoint('profile-scorekeeper', {
      expect: [{ id: 'role-team-scorekeeper' }, { id: 'role-team-songkeeper' }]
    })
    await web.tapLabel('Step down as Scorekeeper')
    await waitForCss(session, '[aria-label="Confirm change"]', {
      timeout: 30000
    })
    await new Promise(resolve => setTimeout(resolve, 400))
    const box = await session.web.evaluate(() => {
      const el = document.querySelector('[aria-label="Confirm change"]')
      if (el == null) return null
      const rect = el.getBoundingClientRect()
      return {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        text: el.textContent || ''
      }
    })
    if (box == null) throw new Error('The step-down sheet did not open')
    sd.log(`sheet ${JSON.stringify(box)}`)
    await ctx.checkpoint('step-down-modal', {
      expect: [{ text: 'Step down as Scorekeeper\\?' }]
    })
    await web.tapLabel('Cancel confirmation')
    expect(await sd.roles('scorekeeper', 'team', 'teamA')).includes(
      'scorekeeper'
    )
    sd.log('scenario 1 cancel leaves scorekeeper')
    await web.tapLabel('Step down as Scorekeeper')
    await web.confirmStepDown()
    await session.web.waitFor(
      () => {
        const row = document.querySelector(
          '[data-testid="role-team-scorekeeper"]'
        )
        return (
          row != null &&
          !(row.textContent || '').includes('Step Down') &&
          (row.textContent || '').includes('—')
        )
      },
      { timeout: 30000 }
    )
    await web.show('Scorekeeper')
    await ctx.checkpoint('profile-scorekeeper-gone', {
      expect: [{ id: 'role-team-scorekeeper' }],
      readBack: async () => {
        expect(await sd.roles('scorekeeper', 'team', 'teamA')).not.includes(
          'scorekeeper'
        )
        expect(await sd.roles('scorekeeper', 'team', 'teamA')).not.includes(
          'songkeeper'
        )
        expect(await sd.teamMember('scorekeeper')).equals(true)
      }
    })
    sd.log(
      'PASS scenario 1 and 4: scorekeeper stepped down, implied songkeeper gone, membership remains'
    )
  })
}

/** Scenario 2: a videographer and a songkeeper step down; their memberships stay. */
async function videographerSongkeeper(ctx: HarnessContext): Promise<void> {
  await withStepDown(ctx, async sd => {
    const { ids } = sd
    const { videographer, songkeeper } = sd.world.accounts
    const video = await sd.as('videographer')
    await video.visit(`/teams/${ids.teamA}/people/${videographer.userId}`)
    await video.tapLabel('Step down as Videographer')
    await video.confirmStepDown()
    await video.rowSettled('role-team-videographer')
    await ctx.checkpoint('videographer-stepped-down', {
      expect: [{ id: 'role-team-videographer' }],
      readBack: async () => {
        expect(await sd.roles('videographer', 'team', 'teamA')).not.includes(
          'videographer'
        )
        expect(await sd.teamMember('videographer')).equals(true)
      }
    })
    const song = await sd.as('songkeeper')
    await song.visit(`/teams/${ids.teamA}/people/${songkeeper.userId}`)
    await song.tapLabel('Step down as Songkeeper')
    await song.confirmStepDown()
    await song.rowSettled('role-team-songkeeper')
    await ctx.checkpoint('songkeeper-stepped-down', {
      expect: [{ id: 'role-team-songkeeper' }],
      readBack: async () => {
        expect(await sd.roles('songkeeper', 'team', 'teamA')).not.includes(
          'songkeeper'
        )
        expect(await sd.teamMember('songkeeper')).equals(true)
        expect(await sd.divisionMember('songkeeper')).equals(true)
      }
    })
    sd.log(
      'PASS scenario 2: videographer and songkeeper stepped down and the memberships remain'
    )
  })
}

/** Scenario 3: stepping down as a team's Member leaves the team and keeps the division role. */
async function leaveTeamKeepDivision(ctx: HarnessContext): Promise<void> {
  await withStepDown(ctx, async sd => {
    const { ids } = sd
    const { songkeeper } = sd.world.accounts
    // Scenario 2 had taken the songkeeper's own team role by then.
    await stepDownByApi(
      sd,
      'songkeeper',
      `/me/groups/team/${ids.teamA}/roles/songkeeper`
    )
    expect(await sd.roles('songkeeper', 'team', 'teamA')).not.includes(
      'songkeeper'
    )
    const song = await sd.as('songkeeper')
    await song.visit(`/teams/${ids.teamA}/people/${songkeeper.userId}`)
    await song.tapLabel('Step down as Member')
    await song.confirmStepDown()
    await song.rowSettled('role-team-member')
    await ctx.checkpoint('team-left', {
      expect: [{ id: 'role-team-member' }],
      readBack: async () => {
        expect(await sd.teamMember('songkeeper')).equals(false)
        expect(await sd.roles('songkeeper', 'division', 'divisionA')).includes(
          'videographer'
        )
      }
    })
    sd.log(
      'PASS scenario 3: team membership is gone and the division role remains'
    )
  })
}

/** Scenario 5 (division): a player's own row opens the division profile, and leaving the division keeps the team. */
async function divisionProfile(ctx: HarnessContext): Promise<void> {
  await withStepDown(ctx, async sd => {
    const { ids } = sd
    const me = sd.world.accounts.playerScorekeeper
    // By then the legacy run's person had stepped down as scorekeeper, and
    // was a player (which the world seeds).
    await stepDownByApi(
      sd,
      'playerScorekeeper',
      `/me/groups/team/${ids.teamA}/roles/scorekeeper`
    )
    const web = await sd.as('playerScorekeeper')
    await web.visit(`/divisions/${ids.divisionA}?tab=people`)
    await web.tapNamed('Kirby')
    await web.atPath(`/divisions/${ids.divisionA}/people/${me.userId}`)
    expect(await web.session.web.url()).not.includes('/players/')
    await web.tapLabel('Step down as Member')
    await web.session.web.waitFor(
      (text: string) => document.body.innerText.includes(text),
      { timeout: 30000 },
      `Leave ${ids.divisionAName}?`
    )
    await ctx.checkpoint('leave-division-sheet', {
      expect: [{ text: `Leave ${ids.divisionAName}\\?` }]
    })
    await web.confirmStepDown()
    expect(await sd.divisionMember('playerScorekeeper')).equals(false)
    expect(await sd.teamMember('playerScorekeeper')).equals(true)
    sd.log(
      'PASS scenario 5 division: own player row opened the division profile and the team membership remains'
    )
  })
}

/** Scenario 5 (league): a league videographer steps down there, and no team role moves. */
async function leagueVideographer(ctx: HarnessContext): Promise<void> {
  await withStepDown(ctx, async sd => {
    const { ids } = sd
    const me = sd.world.accounts.videographer
    // Scenario 2 had taken the videographer's team role by then.
    await stepDownByApi(
      sd,
      'videographer',
      `/me/groups/team/${ids.teamA}/roles/videographer`
    )
    const beforeLeague = await sd.roles('scorekeeper', 'team', 'teamA')
    const web = await sd.as('videographer')
    await web.visit(`/leagues/${ids.leagueA}`)
    await web.tapNamed('People')
    await web.tapNamed('Tim')
    await web.atPath(`/leagues/${ids.leagueA}/people/${me.userId}`)
    await web.tapLabel('Step down as Videographer')
    await web.confirmStepDown()
    await web.rowSettled('role-league-videographer')
    await ctx.checkpoint('league-videographer-stepped-down', {
      expect: [{ id: 'role-league-videographer' }],
      readBack: async () => {
        expect(
          await sd.roles('videographer', 'league', 'leagueA')
        ).not.includes('videographer')
        expect(await sd.teamMember('videographer')).equals(true)
        expect(await sd.roles('scorekeeper', 'team', 'teamA')).deep.equals(
          beforeLeague
        )
      }
    })
    sd.log(
      'PASS scenario 5 league: league videographer stepped down and the team is unchanged'
    )
  })
}

/** Scenario 6: a coach sees a switch, not Step Down, and turning it off removes Coach. */
async function coachSwitch(ctx: HarnessContext): Promise<void> {
  await withStepDown(ctx, async sd => {
    const { ids } = sd
    const me = sd.world.accounts.coach
    await grantOnTeam(sd, 'coach', 'coach')
    const web = await sd.as('coach')
    const { session } = web
    await web.visit(`/teams/${ids.teamA}/people/${me.userId}`)
    await waitForCss(session, '[data-testid="role-team-coach-switch"]', {
      timeout: 30000
    })
    expect(await exists(session, '[aria-label^="Step down"]')).equals(false)
    await ctx.checkpoint('coach-switch', {
      expect: [{ id: 'role-team-coach-switch' }]
    })
    await web.m.tapOn({
      css: '[data-testid="role-team-coach-switch"]',
      timeout: 15000
    })
    await waitForCss(session, '[aria-label="Confirm removal"]', {
      timeout: 30000
    })
    await web.m.waitForAnimationToEnd()
    const removed = session.page.waitForResponse(
      response =>
        response.url().includes('/roles/coach') &&
        response.request().method() === 'DELETE',
      { timeout: 30000 }
    )
    await web.m.tapOn({ css: '[aria-label="Confirm removal"]', timeout: 15000 })
    const removal = await removed
    const removalBody = await removal.text()
    sd.log(`DELETE coach ${removal.status()} ${removalBody}`)
    expect(removal.status()).equals(200)
    await session.web.waitFor(
      () =>
        document.querySelector('[data-testid="role-team-coach-switch"]') ==
        null,
      { timeout: 30000 }
    )
    expect(await web.rowText('role-team-coach')).not.includes('Step Down')
    await ctx.checkpoint('coach-removed', {
      expect: [
        { id: 'role-team-coach' },
        { id: 'role-team-coach-switch', absent: true }
      ],
      readBack: async () => {
        expect(await sd.roles('coach', 'team', 'teamA')).not.includes('coach')
      }
    })
    sd.log(
      'PASS scenario 6: a coach sees the switch and turning it off removes Coach'
    )
  })
}

/** Scenario 7: a player steps down as scorekeeper from Settings, and stays a Player. */
async function playerSettings(ctx: HarnessContext): Promise<void> {
  await withStepDown(ctx, async sd => {
    const { ids } = sd
    const me = sd.world.accounts.playerScorekeeper
    // By then the legacy run's person had stepped down as scorekeeper and
    // left the division, and was given Scorekeeper again by the administrator.
    await stepDownByApi(
      sd,
      'playerScorekeeper',
      `/me/groups/team/${ids.teamA}/roles/scorekeeper`
    )
    await stepDownByApi(
      sd,
      'playerScorekeeper',
      `/me/groups/division/${ids.divisionA}`
    )
    await grantOnTeam(sd, 'playerScorekeeper', 'scorekeeper')
    const web = await sd.as('playerScorekeeper')
    await web.visit(`/players/${me.userId}?tab=settings&onTeam=${ids.teamA}`)
    await waitForCss(web.session, '[aria-label="Step down as Scorekeeper"]', {
      timeout: 30000
    })
    expect(await web.rowText('role-team-member')).includes('Player')
    expect(await web.rowText('role-team-member')).not.includes('Step Down')
    await web.show('Scorekeeper')
    await ctx.checkpoint('player-settings', {
      expect: [{ id: 'role-team-scorekeeper' }, { id: 'role-team-member' }]
    })
    await web.tapLabel('Step down as Scorekeeper')
    await web.confirmStepDown()
    await web.rowSettled('role-team-scorekeeper')
    expect(await sd.roles('playerScorekeeper', 'team', 'teamA')).not.includes(
      'scorekeeper'
    )
    expect(await sd.teamMember('playerScorekeeper')).equals(true)
    await web.visit(`/teams/${ids.teamA}/people/${me.userId}`)
    expect(await web.rowText('role-team-member')).includes('Player')
    expect(await web.rowText('role-team-member')).not.includes('Step Down')
    await ctx.checkpoint('team-profile-player', {
      expect: [{ id: 'role-team-member' }],
      readBack: async () => {
        expect(await sd.teamMember('playerScorekeeper')).equals(true)
      }
    })
    sd.log(
      'PASS scenario 7: player Settings stepped down from scorekeeper and Member stayed Player'
    )
  })
}

export default defineHarness({
  id: 'app-shell/roles/step-down',
  title: 'People step down from their own roles and keep the rest',
  kind: 'e2e',
  covers: [
    'src/app/components/RoleRows.tsx',
    'src/app/components/useConfirmedAction.tsx',
    'src/app/screens/PersonProfileScreen.tsx',
    'src/app/screens/PlayerTeamRoles.tsx',
    'src/server/routes/people.ts',
    'src/server/invites/people.ts'
  ],
  stack: 'isolated',
  fixtures: ['step-down'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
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
    'scorekeeper-cancel-and-step-down': scorekeeperCancelAndStepDown,
    'videographer-songkeeper': videographerSongkeeper,
    'leave-team-keep-division': leaveTeamKeepDivision,
    'division-profile': divisionProfile,
    'league-videographer': leagueVideographer,
    'coach-switch': coachSwitch,
    'player-settings': playerSettings
  }
})
