import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { launchAppFresh } from '../../../core/cloudPhone'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'
import { tapRow } from '../../../rigs/league/draftTurn'
import { seedAgeRoom } from '../../../rigs/league/leagueAgeDraft'
import { insert, newId, stackSql } from '../../../rigs/umpires/seed'
import { DESKTOP, signedIn } from '../../../rigs/umpires/session'
import {
  address,
  element,
  fitsWidth,
  focus,
  reveal,
  tapCss,
  until
} from '../../../rigs/umpires/web'

/** Times a sort is chosen: a modal lost to another was lost only sometimes. */
const SORTS = 12
/** Ratings enough for the list of sorts to run past a phone's screen. */
const RATINGS = 24

/** Seasons enough to run past a short phone's screen several times over. */
const SEASONS = 24

/**
 * On a phone the draft goes on taking touches after each of its dialogs that
 * once put a modal over another, or went with one still up: a sort is chosen
 * from Sort and columns, or cancelled, many times over, its long list opening
 * at its top each time, and each time the board under it opens a player; then the administrator confirms the publication, and the
 * next page opens and comes back.
 */
async function takesTouches(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const room = await seedAgeRoom(ctx, world)
  const sql = stackSql(ctx)
  const platform = ctx.surface === 'ios-app' ? 'ios' : 'android'
  const appId = ctx.app(
    platform === 'ios' ? 'teamstation-ios' : 'teamstation-android'
  )
  const m = await ctx.attach('phone', { platform, appId })
  const state = async (next: string): Promise<void> => {
    await sql(
      'update league_drafts set state=$2, version=version+1 where id=$1',
      [room.draft, next]
    )
  }
  await sql('update league_assessments set rubric=$2 where id=$1', [
    room.source,
    JSON.stringify([
      {
        id: 'arm',
        letter: 'A',
        name: 'Throwing',
        description: 'Accuracy to target',
        type: 'integer',
        minimum: 0,
        maximum: 5
      },
      ...Array.from({ length: RATINGS }, (_, one) => ({
        id: 'skill' + (one + 1),
        letter: String.fromCharCode(66 + one),
        name: 'Skill ' + String(one + 1).padStart(2, '0'),
        description: 'A station',
        type: 'integer',
        minimum: 0,
        maximum: 5
      }))
    ])
  ])
  await state('live')
  await launchAppFresh(m, { appId })
  await pointAtStack(m, ctx.stack.origin, appId)
  await ctx.signIn('ada', m)
  await openInApp(m, appId, appLink(room.path))
  await m.assertVisible({ text: '^Age draft$', timeout: 20000 })

  // Clear of the tab bar, which would take a tap on a button under it.
  const openSort = async (): Promise<void> => {
    await tapRow(m, '^Sort and columns$')
  }
  await openSort()
  await m.tapOn({ id: 'draft-sort-field-1', timeout: 15000 })
  await m.assertVisible({ text: '^Choose Throwing$', timeout: 15000 })
  await m.takeScreenshot({
    path: ctx.artifact('sort-choices-' + platform + '.png')
  })
  await m.tapOn({ id: 'draft-sort-choices-cancel' })
  await m.tapOn({ id: 'draft-sort-done', timeout: 15000 })
  const taken: string[] = []
  for (let time = 1; time <= SORTS; time++) {
    await openSort()
    await m.tapOn({ id: 'draft-sort-field-1', timeout: 15000 })
    // It opens at its top each time, wherever the last one was left.
    await m.assertVisible({ text: '^Choose League age$', timeout: 15000 })
    if (time % 3 === 2) await m.tapOn({ text: '^Choose Player$' })
    else {
      const last = '^Choose Skill ' + RATINGS + '$'
      for (let swipe = 0; swipe < 4; swipe++)
        await m.swipe({ start: '45%, 75%', end: '45%, 25%', duration: 250 })
      await m.assertVisible({ text: last, timeout: 15000 })
      // From its foot, the last one is chosen, or the list only cancelled.
      if (time % 3 === 1) await m.tapOn({ text: last })
      else await m.tapOn({ id: 'draft-sort-choices-cancel' })
    }
    await m.tapOn({ id: 'draft-sort-done', timeout: 15000 })
    // Nothing unseen lies over the board: a row opens its player.
    await tapRow(m, '^Player details for Zack.*')
    await m.assertVisible({ text: '^Combined ratings$', timeout: 15000 })
    await m.tapOn({ text: '^Done$' })
    taken.push(`sort ${time} of ${SORTS}: the board still takes touches`)
    writeFileSync(ctx.artifact('sorts.log'), taken.join('\n') + '\n')
  }
  await ctx.checkpoint(
    'sorted',
    { expect: [{ text: '^Sort by Player.*', timeout: 15000 }] },
    m
  )

  await state('finished')
  await tapRow(m, '^Review publication$')
  await tapRow(m, '^Publish placements$')
  await m.tapOn({ text: '^Confirm publication$', timeout: 15000 })
  await m.assertVisible({ id: 'draft-family-announcements', timeout: 30000 })
  await m.tapOn({ id: 'draft-family-announcements' })
  await m.assertVisible({
    text: '^Review family announcements$',
    timeout: 20000
  })
  await tapRow(m, '^Back$')
  await ctx.checkpoint(
    'published',
    {
      expect: [{ id: 'draft-family-announcements', timeout: 20000 }],
      readBack: async () => {
        const { rows } = await sql(
          'select state from league_drafts where id=$1',
          [room.draft]
        )
        expect(rows).deep.eq([{ state: 'published' }])
      }
    },
    m
  )
}

/**
 * A league with more seasons than a short, narrow phone shows: the page the
 * create dialog chooses one on scrolls to its last, Cancel at its head stays
 * in reach, and the form under it scrolls to its own Cancel.
 */
async function manySeasons(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const sql = stackSql(ctx)
  for (let one = 1; one <= SEASONS; one++) {
    // The newest-ending first, so the last of them is the last in the list.
    const year = 2060 - one
    await insert(sql, 'seasons', {
      id: newId('szn'),
      league_id: world.ids.league,
      name: 'Autumn Season ' + String(one).padStart(2, '0'),
      starts_on: `${year}-09-01`,
      ends_on: `${year}-11-30`,
      timezone: 'America/Los_Angeles'
    })
  }
  // The narrowest and shortest phone; any shorter, the sign-in page's own
  // buttons lie under its tab bar.
  const size = { width: 320, height: 568 }
  const web = await signedIn(ctx, world, 'ada', size, {
    clock: false,
    path: '/groups/league/' + world.ids.league + '/drafts'
  })
  /** Scrolls the dialog as far as it goes; whether `css` then shows whole. */
  const atTheEnd = async (css: string): Promise<boolean> =>
    await web.web.evaluate(async (wanted: string) => {
      const target = document.querySelector<HTMLElement>(wanted)!
      let scroller = target.parentElement!
      while (
        !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY) &&
        scroller !== document.body
      )
        scroller = scroller.parentElement!
      scroller.scrollTop = scroller.scrollHeight
      await new Promise(resolve => setTimeout(resolve, 200))
      const box = target.getBoundingClientRect()
      const top = document.elementFromPoint(
        box.left + box.width / 2,
        box.top + box.height / 2
      )
      return (
        box.height > 0 &&
        box.top >= 0 &&
        box.bottom <= window.innerHeight &&
        box.left >= 0 &&
        box.right <= window.innerWidth &&
        top !== null &&
        (target.contains(top) || top.contains(target))
      )
    }, css)
  const cancelChoice = '[data-testid="season-choices-cancel"]'
  const seasons = '[data-testid="season-choices"]'
  const form = '[data-testid="draft-create-form"]'
  await web.m.tapOn({ text: '^Create draft$', timeout: 20000 })
  await element(web, form)
  await web.m.tapOn({ text: '^Season, Choose a season$', timeout: 15000 })
  await element(web, seasons)
  await new Promise(resolve => setTimeout(resolve, 600))
  const last = seasons + ' [role="button"][aria-label="Autumn Season 24"]'
  await element(web, last)
  expect(await atTheEnd(last), 'the last season in reach').eq(true)
  expect(await atTheEnd(cancelChoice), 'Cancel in reach above them').eq(true)
  expect(await fitsWidth(web), 'no sideways scrolling').eq(true)
  await web.m.takeScreenshot({ path: ctx.artifact('many-seasons-end.png') })
  await tapCss(web, cancelChoice)
  await element(web, seasons, true)
  // The last season, which only the scroll brings into reach.
  await web.m.tapOn({ text: '^Season, Choose a season$', timeout: 15000 })
  await element(web, last)
  await new Promise(resolve => setTimeout(resolve, 600))
  await atTheEnd(last)
  await tapCss(web, last)
  await element(web, seasons, true)
  await until(
    web,
    (css: string) => {
      const node = document.querySelector<HTMLElement>(css)
      if (node === null) return false
      return node.innerText.includes('Autumn Season 24')
    },
    form
  )
  await new Promise(resolve => setTimeout(resolve, 600))
  // Cancel is named by its words alone: marked, to be found by css.
  const cancel = '[data-e2e-cancel]'
  await web.web.evaluate((css: string) => {
    for (const node of document.querySelectorAll(css + ' [role="button"]'))
      if (String(node.textContent).trim() === 'Cancel')
        node.setAttribute('data-e2e-cancel', '')
  }, form)
  expect(await atTheEnd(cancel), 'Cancel in reach under the form').eq(true)
  await tapCss(web, cancel)
  await element(web, form, true)
}

/**
 * A browser's own click, and Enter, on a team's name in draft setup's Team
 * order open the team, though the row the name sits in is dragged with the
 * mouse.
 */
async function teamName(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const room = await seedAgeRoom(ctx, world)
  const web = await signedIn(ctx, world, 'ada', DESKTOP, {
    clock: false,
    path: room.path
  })
  const name = '[aria-label="Open Draft Eagles"]'
  const onTeam = async (): Promise<void> => {
    await web.m.assertVisible({ text: '^Draft Eagles$', timeout: 20000 })
    const { pathname } = await address(web)
    expect(pathname).contains(room.secondTeamId)
  }
  await element(web, name)
  // The driver's own press, through the pointer, never a scripted click.
  await reveal(web, name)
  await tapCss(web, name)
  await onTeam()
  await web.m.openLink({ link: ctx.stack.origin + room.path })
  await element(web, name)
  await focus(web, name)
  await web.m.pressKey({ key: 'enter' })
  await onTeam()
}

export default defineHarness({
  id: 'league/draft/dialogs',
  title:
    'The draft takes touches after a sort is chosen and a publication confirmed, a long season list scrolls to its end, and a team opens from its name',
  kind: 'e2e',
  covers: [
    'src/app/drafts/DraftSort.tsx',
    'src/app/drafts/DraftPublication.tsx',
    'src/app/drafts/DraftTeamOrder.tsx',
    'src/app/drafts/LeagueDraftScreen.tsx',
    'src/app/scoring/RosterDrag.tsx'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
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
  minutes: 12,
  guards: [],
  faults: ['app-crash'],
  manual: false,
  scenarioOn: {
    'takes-touches': ['ios-app', 'android-app'],
    'many-seasons': ['web-chromium'],
    'team-name': ['web-chromium']
  },
  scenarios: {
    'takes-touches': takesTouches,
    'many-seasons': manySeasons,
    'team-name': teamName
  }
})
