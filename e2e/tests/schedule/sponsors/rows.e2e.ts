import { expect } from 'chai'

import { makeId } from '../../../../src/common/ids'
import type { FixtureAccount } from '../../../../src/server/dev/fixtures/accounts'
import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  AL_ROW,
  AL_TITLE,
  HOUR,
  NL_ROW,
  NL_TITLE,
  sponsoredWorld
} from './sponsoredRows'

/**
 * E12 and E13, sponsored rows in Schedules (#220): on the `sponsors` world,
 * the American League places "Bayside Bakery" and the National League
 * "Pacific Diner" through the API, both between Yankees @ Red Sox and
 * Dodgers @ Yankees. The Yankees Schedule shows the AL row between its two
 * games, styled as a sponsored row with its background cropped upper-right,
 * and leaves it at its time when a game moves past it; a person on the
 * Yankees and the Dodgers sees both rows on their own Schedule; the AL
 * division's Schedule shows both, since the Dodgers play in it; a signed-out
 * visitor sees the AL row on the public Yankees page. Tapping a row opens its
 * https address in a new tab. The scenarios take the after pictures of the
 * plan's before ones, on the same window and pages. The iPhone app's row,
 * and Safari opening it, are `schedule/sponsors/phone-rows`.
 */

const DESKTOP = { width: 1280, height: 800 }

/** `account` signed in on the web through the password form. */
async function signedInWeb(
  ctx: HarnessContext,
  account: FixtureAccount
): Promise<WebSession> {
  const web = await ctx.browser(DESKTOP)
  await web.m.openLink({ link: ctx.stack.origin })
  await web.m.assertVisible({ text: 'Use a password instead', timeout: 30_000 })
  await web.m.tapOn({ text: 'Use a password instead' })
  await web.m.tapOn({
    css: 'input[aria-label="E-mail address"]',
    timeout: 15_000
  })
  await web.m.inputText({ text: account.email })
  await web.m.tapOn({ css: 'input[aria-label="Password"]', timeout: 15_000 })
  await web.m.inputText({ text: account.password })
  await web.m.pressKey({ key: 'Enter' })
  await eventually(async () => {
    const signedIn = await web.page.evaluate(
      () => document.querySelector('input[aria-label="Password"]') == null
    )
    expect(signedIn, 'the password form has gone').equals(true)
  }, 30_000)
  return web
}

/**
 * Opens `path` and waits for `titles` to show, in that order on the page
 * with `between` in between: each entry is a text the page draws, a game's
 * or a row's.
 */
async function shows(
  ctx: HarnessContext,
  web: WebSession,
  path: string,
  order: string[]
): Promise<void> {
  await web.m.openLink({ link: `${ctx.stack.origin}${path}` })
  await eventually(async () => {
    const text = await web.page.evaluate(() => document.body.innerText)
    const places = order.map(each => text.indexOf(each))
    expect(places, `${order.join(' < ')} on ${path}`).not.includes(-1)
    expect([...places].sort((a, b) => a - b)).deep.equals(places)
  }, 45_000)
  // The pictures load after the text.
  await new Promise(resolve => setTimeout(resolve, 2500))
}

/** The rows a page draws, by title. */
async function rowTitles(web: WebSession): Promise<string[]> {
  return await web.page.evaluate(() =>
    [
      ...document.querySelectorAll('[data-testid="sponsored-schedule-row"]')
    ].map(node => String(node.getAttribute('aria-label')))
  )
}

/**
 * The first row's background covers the row and is anchored to its
 * upper-right corner: its right and top edges are the row's.
 */
async function croppedUpperRight(web: WebSession): Promise<void> {
  await eventually(async () => {
    const boxes = await web.page.evaluate(() => {
      const row = document.querySelector(
        '[data-testid="sponsored-schedule-row"]'
      )
      // The page has no helpers for `?.` or `??`.
      if (row == null) return null
      const background = row.querySelector(
        '[data-testid="sponsored-row-background"]'
      )
      if (background == null) return null
      // Inside the row's border, where its children are placed.
      const box = row.getBoundingClientRect()
      const left = box.left + row.clientLeft
      const top = box.top + row.clientTop
      const inner = background.getBoundingClientRect()
      // The row lays its picture out on its border box, so the picture's
      // edge may run under the border, which hides it: up to its width.
      const over = Math.round(inner.right - (left + row.clientWidth))
      return {
        right: over >= 0 && over <= box.width - row.clientWidth ? 0 : over,
        top: Math.round(inner.top - top),
        coversWidth: inner.width >= row.clientWidth - 1,
        coversHeight: inner.height >= row.clientHeight - 1
      }
    })
    expect(boxes, 'the row’s background').deep.equals({
      right: 0,
      top: 0,
      coversWidth: true,
      coversHeight: true
    })
  }, 30_000)
}

async function shot(
  ctx: HarnessContext,
  web: WebSession,
  name: string
): Promise<void> {
  await web.m.takeScreenshot({ path: ctx.artifact(name) })
}

/** E12: the Yankees Schedule, and a game moved past its row. */
async function teamWeb(ctx: HarnessContext): Promise<void> {
  const { world, sql, firstGame } = await sponsoredWorld(ctx)
  const web = await signedInWeb(ctx, world.accounts.yankeesPlayer)
  const path = `/teams/${world.ids.yankees}?tab=schedule`
  await shows(ctx, web, path, ['@ Red Sox', AL_ROW.title, 'vs Dodgers'])
  expect(await rowTitles(web), 'the AL row alone').deep.equals([
    `Sponsored: ${AL_ROW.title}`
  ])
  await croppedUpperRight(web)
  await ctx.checkpoint('team-schedule-row', {
    expect: [{ text: AL_ROW.message }, { text: 'Sponsored' }]
  })
  await shot(ctx, web, 'team-schedule-web-after.png')

  // Moved past the row: the game takes its new place, the row keeps its.
  await sql('update games set start_at = $2 where id = $1', [
    world.ids.yankeesAtRedSox,
    new Date(firstGame.getTime() + 18 * HOUR).toISOString()
  ])
  await shows(ctx, web, path, [AL_ROW.title, '@ Red Sox', 'vs Dodgers'])
  await shot(ctx, web, 'team-schedule-moved-web.png')
  await web.close()
}

/** E12: the combined Schedule of a person on the Yankees and the Dodgers. */
async function combinedWeb(ctx: HarnessContext): Promise<void> {
  const { world, sql } = await sponsoredWorld(ctx)
  await sql(
    'insert into memberships (id, user_id, team_id, is_player) values ($1, $2, $3, true)',
    [
      makeId('membership'),
      world.accounts.yankeesPlayer.userId,
      world.ids.dodgers
    ]
  )
  const web = await signedInWeb(ctx, world.accounts.yankeesPlayer)
  await shows(ctx, web, '/schedule', [
    '@ Red Sox',
    AL_ROW.title,
    NL_ROW.title,
    'Dodgers'
  ])
  expect(await rowTitles(web)).deep.equals([
    `Sponsored: ${AL_ROW.title}`,
    `Sponsored: ${NL_ROW.title}`
  ])
  await ctx.checkpoint('combined-schedule-rows', {
    expect: [{ text: AL_ROW.message }, { text: NL_ROW.message }]
  })
  await shot(ctx, web, 'combined-schedule-web-after.png')
  await web.close()
}

/** E12: the AL division's Schedule, which the Dodgers play in. */
async function divisionWeb(ctx: HarnessContext): Promise<void> {
  const { world } = await sponsoredWorld(ctx)
  const web = await signedInWeb(ctx, world.accounts.alAdmin)
  await shows(
    ctx,
    web,
    `/divisions/${world.ids.division}?tab=schedule&when=upcoming`,
    ['@ Red Sox', AL_ROW.title, NL_ROW.title, '@ Yankees']
  )
  expect(await rowTitles(web)).deep.equals([
    `Sponsored: ${AL_ROW.title}`,
    `Sponsored: ${NL_ROW.title}`
  ])
  await ctx.checkpoint('division-schedule-rows', {
    expect: [{ text: AL_TITLE }, { text: NL_TITLE }]
  })
  await shot(ctx, web, 'division-schedule-web-after.png')
  await web.close()
}

/** E12: the public Yankees page, signed out. */
async function publicSignedOut(ctx: HarnessContext): Promise<void> {
  const { world } = await sponsoredWorld(ctx)
  const web = await ctx.browser(DESKTOP)
  await shows(ctx, web, `/teams/${world.ids.yankees}?tab=schedule`, [
    'Red Sox',
    AL_ROW.title,
    'Dodgers'
  ])
  expect(await rowTitles(web)).deep.equals([`Sponsored: ${AL_ROW.title}`])
  await ctx.checkpoint('public-team-row', {
    expect: [{ text: AL_ROW.message }]
  })
  await shot(ctx, web, 'public-team-web-after.png')
  await web.close()
}

/** E13: a tap opens the row's address in a new tab. */
async function tapOpensUrl(ctx: HarnessContext): Promise<void> {
  const { world } = await sponsoredWorld(ctx)
  const web = await signedInWeb(ctx, world.accounts.yankeesPlayer)
  await shows(ctx, web, `/teams/${world.ids.yankees}?tab=schedule`, [
    '@ Red Sox',
    AL_ROW.title
  ])
  await web.page.evaluate(() => {
    const opened: unknown[][] = []
    ;(window as unknown as { opened: unknown[][] }).opened = opened
    window.open = (...args: unknown[]) => {
      opened.push(args)
      return null
    }
  })
  await web.m.tapOn({ css: '[data-testid="sponsored-schedule-row"]' })
  await eventually(async () => {
    const opened = await web.page.evaluate(
      () => (window as unknown as { opened: unknown[][] }).opened
    )
    expect(opened).deep.equals([[AL_ROW.url, '_blank', 'noopener']])
  }, 15_000)
  await web.close()
}

export default defineHarness({
  id: 'schedule/sponsors/rows',
  title:
    'Schedules show sponsored rows from the leagues that manage their teams, and a tap opens the sponsor’s site',
  kind: 'e2e',
  covers: [
    'src/server/sponsors/rows.ts',
    'src/server/routes/sponsors.ts',
    'src/app/sponsors/sponsoredRows.ts',
    'src/app/sponsors/useSponsoredRows.ts',
    'src/app/sponsors/SponsoredScheduleRow.tsx',
    'src/app/sponsors/openSponsorUrl.ts',
    'src/app/screens/GamesFeedScreen.tsx',
    'src/app/screens/TeamScreen.tsx',
    'src/app/screens/PublicTeamContent.tsx',
    'src/app/screens/DivisionPresentation.tsx'
  ],
  stack: 'isolated',
  fixtures: ['sponsors'],
  exclusive: false,
  surfaces: {
    // Schedules and their sponsored rows: no video plays.
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  sendsNoMail: true,
  minutes: 6,
  guards: [],
  faults: ['blank-screen', 'hidden-element'],
  manual: false,
  scenarios: {
    'team-web': teamWeb,
    'combined-web': combinedWeb,
    'division-web': divisionWeb,
    'public-signed-out': publicSignedOut,
    'tap-opens-url': tapOpensUrl
  }
})
