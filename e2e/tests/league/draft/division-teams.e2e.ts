import { randomUUID } from 'node:crypto'

import { expect } from 'chai'

import { launchAppFresh } from '../../../core/cloudPhone'
import type { FixtureManifest } from '../../../core/fixtures'
import { checkMotion } from '../../../core/motion'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { motionPage } from '../../../rigs/app/motionPage'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'
import { proof } from '../../../rigs/league/assessmentPeople'
import { shownOrder } from '../../../rigs/league/draftTeamSetup'
import {
  type Phone,
  shownNodes,
  tapRow,
  turnOnPhone
} from '../../../rigs/league/draftTurn'
import { SEASON_WORLD } from '../../../rigs/league/seasonPrograms'
import { label } from '../../../rigs/people/pinnedHeadLogic'
import { insert, newId, stackSql } from '../../../rigs/umpires/seed'
import { NARROW, signedIn, WIDE } from '../../../rigs/umpires/session'
import { element, until } from '../../../rigs/umpires/web'

const ROW = '^Add teams from division$'

interface Room {
  world: FixtureManifest
  draft: string
  path: string
  /** The divisions and teams as the app names them. */
  named: (name: string) => string
  /** A division of the season with no team. */
  empty: string
}

/**
 * A draft of Spring 2027 in setup: Hawks and Foxes already in it, one player
 * in its pool, and beside Majors (Hawks, Owls) and Minors (Bears, Foxes) a
 * division, Rookies, with no team.
 */
async function roomOf(ctx: HarnessContext): Promise<Room> {
  const world = await ctx.fixture(SEASON_WORLD)
  const { ids, nonce } = world
  const sql = stackSql(ctx)
  const draft = randomUUID()
  await insert(sql, 'league_drafts', {
    id: draft,
    name: 'Division draft',
    league_id: ids.harbor,
    season_id: ids.spring2027
  })
  for (const [position, team] of [ids.hawks, ids.foxes].entries())
    await insert(sql, 'draft_teams', {
      draft_id: draft,
      team_id: team,
      position,
      allow_proxy: true
    })
  await insert(sql, 'draft_players', {
    draft_id: draft,
    user_id: ids.hankAaron
  })
  const empty = newId('division')
  await insert(sql, 'divisions', {
    id: empty,
    name: `Rookies ${nonce}`,
    league_id: ids.harbor,
    season_id: ids.spring2027,
    year: 2027,
    starts_on: '2027-03-08',
    ends_on: '2027-06-30',
    timezone: 'UTC'
  })
  return {
    world,
    draft,
    path: `/groups/league/${ids.harbor}/drafts/${draft}`,
    named: name => `${name} ${nonce}`,
    empty
  }
}

/** The draft's teams in their saved order. */
async function saved(ctx: HarnessContext, draft: string): Promise<string[]> {
  const { rows } = await stackSql(ctx)(
    'select team_id from draft_teams where draft_id=$1 order by position',
    [draft]
  )
  return rows.map(row => String(row.team_id))
}

const divisionRow = (id: string): string =>
  `[data-testid="draft-division-row-${id}"]`

/** The divisions listed, each as its name, its teams, and whether it is off. */
async function listed(
  web: WebSession
): Promise<Array<{ words: string; off: boolean }>> {
  return await web.web.evaluate(() =>
    [...document.querySelectorAll('[data-testid^="draft-division-row-"]')].map(
      row => ({
        words: String(row.getAttribute('aria-label')),
        off: row.getAttribute('aria-disabled') === 'true'
      })
    )
  )
}

/** Waits until `id`'s row is off, or on. */
async function rowIs(web: WebSession, id: string, off: boolean): Promise<void> {
  await until(
    web,
    (css: string, wanted: boolean) => {
      const row = document.querySelector(css)
      return (
        row !== null &&
        (row.getAttribute('aria-disabled') === 'true') === wanted
      )
    },
    divisionRow(id),
    off
  )
}

/** The middle of the element `css` names, as a tap takes it. */
async function middleOf(web: WebSession, css: string): Promise<string> {
  const at = await web.web.evaluate((selector: string) => {
    const node = document.querySelector(selector)
    if (node === null) return ''
    const box = node.getBoundingClientRect()
    return `${Math.round(box.x + box.width / 2)},${Math.round(box.y + box.height / 2)}`
  }, css)
  if (at === '') throw new Error('Nothing on the page at ' + css)
  return at
}

/**
 * On the web: the row directly above Add teams, the divisions over their
 * teams, one press that adds Majors' other team last, and the page opened
 * again with Majors in the draft and Rookies empty, neither of which can be
 * pressed. Each page swap is checked for its motion, at phone width too.
 */
async function onWeb(ctx: HarnessContext): Promise<void> {
  const room = await roomOf(ctx)
  const { world, draft, named, empty } = room
  const { hawks, foxes, owls, majors, minors } = world.ids
  const web = await signedIn(ctx, world, 'leagueAdmin', WIDE, {
    clock: false,
    path: room.path
  })
  await web.m.assertVisible({ text: ROW, timeout: 20000 })
  const rows = await web.web.evaluate(() =>
    [
      ...document.querySelectorAll('[data-scene-role="top"] [role="button"]')
    ].map(row => String(row.getAttribute('aria-label')))
  )
  expect(rows[rows.indexOf('Add teams from division') + 1]).eq('Add teams')
  await web.m.scrollUntilVisible({
    element: { text: ROW },
    centerElement: true,
    timeout: 20000
  })
  await proof(ctx, web, 'draft-setup-after.png')

  const flags: string[] = []
  const moves = async (
    page: WebSession,
    name: string,
    act: () => Promise<void>
  ): Promise<void> => {
    const report = await checkMotion(motionPage(page.m), name, act, {
      dir: ctx.artifact('motion'),
      strip: false
    })
    expect(report.changed, `${name}: something moved`).eq(true)
    flags.push(...report.flags.map(flag => `${name}: ${flag.detail}`))
  }
  await moves(web, 'divisions-open', async () => {
    await web.m.tapOn({ text: ROW, timeout: 15000 })
    await element(web, divisionRow(majors))
  })
  expect(await listed(web)).deep.eq([
    {
      words: `${named('Majors')}, ${named('Hawks')} · ${named('Owls')}`,
      off: false
    },
    {
      words: `${named('Minors')}, ${named('Bears')} · ${named('Foxes')}`,
      off: false
    },
    { words: `${named('Rookies')}, No teams`, off: true }
  ])
  await moves(web, 'division-pressed', async () => {
    await web.m.tapOn({ css: divisionRow(majors), timeout: 15000 })
    await shownOrder(web, [hawks, foxes, owls])
  })
  await ctx.checkpoint(
    'division-added-last',
    {
      expect: [{ text: ROW, timeout: 15000 }],
      readBack: async () => {
        expect(await saved(ctx, draft)).deep.eq([hawks, foxes, owls])
      }
    },
    web.m
  )

  await web.m.tapOn({ text: ROW, timeout: 15000 })
  await rowIs(web, majors, true)
  await rowIs(web, empty, true)
  await rowIs(web, minors, false)
  await proof(ctx, web, 'draft-divisions.png')
  for (const id of [majors, empty]) {
    // By its place: a tap on the element waits for it to be enabled.
    await web.m.tapOn({ point: await middleOf(web, divisionRow(id)) })
    await new Promise(resolve => setTimeout(resolve, 1000))
    await element(web, '[data-testid="draft-division-picker"]')
  }
  await moves(web, 'divisions-cancel', async () => {
    await web.m.tapOn({ text: '^Cancel$', timeout: 15000 })
    await shownOrder(web, [hawks, foxes, owls])
  })
  expect(await saved(ctx, draft), 'nothing more was added').deep.eq([
    hawks,
    foxes,
    owls
  ])

  const narrow = await signedIn(ctx, world, 'leagueAdmin', NARROW, {
    clock: false,
    path: room.path
  })
  await narrow.m.assertVisible({ text: ROW, timeout: 20000 })
  await moves(narrow, 'divisions-open-narrow', async () => {
    await narrow.m.tapOn({ text: ROW, timeout: 15000 })
    await element(narrow, divisionRow(majors))
  })
  await proof(ctx, narrow, 'draft-divisions-390.png')
  expect(flags, 'each change eases').deep.eq([])

  // Owls has no manager: the draft starts once an administrator may pick.
  const proxy = `input[aria-label="Allow proxy for ${named('Owls')}"]`
  await web.m.tapOn({ css: proxy, timeout: 15000 })
  await until(
    web,
    (css: string) => {
      const node = document.querySelector<HTMLInputElement>(css)
      return node !== null && node.checked && !node.disabled
    },
    proxy
  )
  await web.m.tapOn({ text: '^Start draft$', timeout: 15000 })
  await web.m.tapOn({ text: '^Confirm start$', timeout: 15000 })
  await web.m.assertVisible({
    text: '^1 available · 0 picked$',
    timeout: 20000
  })
}

/** A row's place on the phone, by the start of its label. */
async function placeOf(m: Phone, words: RegExp): Promise<number> {
  const node = (await shownNodes(m)).find(n => words.test(label(n)))
  if (node?.bounds == null) throw new Error(`Nothing reads ${String(words)}`)
  return node.bounds.y
}

/** The same on a phone, the add recorded, ending with the draft started. */
async function onPhone(ctx: HarnessContext): Promise<void> {
  const room = await roomOf(ctx)
  const { world, draft, named } = room
  const { hawks, foxes, owls } = world.ids
  const platform = ctx.surface === 'ios-app' ? 'ios' : 'android'
  const appId = ctx.app(
    platform === 'ios' ? 'teamstation-ios' : 'teamstation-android'
  )
  const m = await ctx.attach('phone', { platform, appId })
  await launchAppFresh(m, { appId })
  await pointAtStack(m, ctx.stack.origin, appId)
  await ctx.signIn('leagueAdmin', m)
  await openInApp(m, appId, appLink(room.path))
  await m.scrollUntilVisible({
    element: { text: '^Add teams$' },
    direction: 'DOWN',
    timeout: 20000
  })
  expect(await placeOf(m, /^Add teams from division$/), 'the new row').lt(
    await placeOf(m, /^Add teams$/)
  )

  const majors = `^${named('Majors')}, .*`
  // A team's row by its switch: an iPhone reads its name without its number.
  const proxyOf = (team: string): string => `Allow proxy for ${named(team)}`
  await recordScreen(m, ctx.runDir, `draft-divisions-${platform}`, async () => {
    await tapRow(m, ROW)
    await m.assertVisible({ text: majors, timeout: 20000 })
    await m.takeScreenshot(ctx.artifact(`draft-divisions-${platform}.png`))
    await m.tapOn({ text: majors, timeout: 15000 })
    await m.scrollUntilVisible({
      element: { text: `^${proxyOf('Owls')}$` },
      direction: 'DOWN',
      timeout: 20000
    })
  })
  expect(
    await placeOf(m, new RegExp(`^${proxyOf('Owls')}$`)),
    'the team added stands last'
  ).gt(await placeOf(m, new RegExp(`^${proxyOf('Foxes')}$`)))
  await ctx.checkpoint(
    'division-added-last-phone',
    {
      readBack: async () => {
        expect(await saved(ctx, draft)).deep.eq([hawks, foxes, owls])
      }
    },
    m
  )
  await m.scrollUntilVisible({
    element: { text: ROW },
    direction: 'UP',
    timeout: 20000
  })
  await tapRow(m, ROW)
  await m.assertVisible({ text: `${majors}In draft$`, timeout: 20000 })
  await m.takeScreenshot(
    ctx.artifact(`draft-divisions-in-draft-${platform}.png`)
  )
  for (const words of [majors, `^${named('Rookies')}, No teams$`]) {
    await m.tapOn({ text: words, timeout: 15000 })
    await m.assertVisible({ text: `^${named('Minors')}, .*` })
  }
  await m.tapOn({ text: '^Cancel$', timeout: 15000 })
  // Owls has no manager: the draft starts once an administrator may pick.
  await tapRow(m, `^${proxyOf('Owls')}$`)
  await tapRow(m, '^Start draft$')
  await m.tapOn({ text: '^Confirm start$', timeout: 15000 })
  await turnOnPhone(m, 1, named('Hawks'))
  expect(await saved(ctx, draft)).deep.eq([hawks, foxes, owls])
}

async function addFromDivision(ctx: HarnessContext): Promise<void> {
  if (ctx.surface === 'web-chromium') await onWeb(ctx)
  else await onPhone(ctx)
}

export default defineHarness({
  id: 'league/draft/division-teams',
  title:
    'A league administrator adds every team of one division to a draft in setup with one press',
  kind: 'e2e',
  covers: [
    'src/app/drafts/DraftDivisionPicker.tsx',
    'src/app/drafts/LeagueDraftScreen.tsx',
    'src/common/leagueDraftClient.ts',
    'src/server/drafts/divisions.ts',
    'src/server/drafts/setup.ts',
    'src/server/assessments/candidates.ts',
    'src/server/seasons/seasons.ts'
  ],
  stack: 'isolated',
  fixtures: [SEASON_WORLD],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } },
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'never' }]
    },
    'android-app': {
      devices: [{ role: 'phone', needs: ['android-phone'], simulator: 'never' }]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: ['api-500', 'not-saved', 'wrong-data', 'hidden-element'],
  manual: false,
  scenarios: { 'add-from-division': addFromDivision }
})
