import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { expression } from '../../../core/webReads'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  at,
  boxTexts,
  byLabel,
  chooseDate,
  DESKTOP,
  disabled,
  DIVISION_A_SETTINGS,
  element,
  FIELD_ONE_HOURS,
  firstRejectLabel,
  gone,
  holds,
  lastSegment,
  loadEngine,
  overlapsOn,
  type PageAnswer,
  pageApi,
  pageApiOk,
  pageText,
  pickTime,
  pillChosen,
  readerOf,
  scrollTo,
  shown,
  signedIn,
  sqlOf,
  storedPreview,
  tapLabel,
  tapLast,
  tapLastLabel,
  tapTarget,
  tapText,
  visit,
  wheel,
  wheelTo,
  WORLD,
  worldNames
} from '../../../rigs/schedule/schedulerSteps'

/**
 * The league admin builds the division's schedule around its existing games
 * and reads the preview: its options, counts, weeks, filters and pinned
 * rows, on a phone and at 1280 wide. Publishing puts every game on the
 * schedule at once and tells each team. A withdrawal and a rainout are
 * listed for rescheduling, recalculated for just those teams, edited by
 * hand and published. A build that cannot give what was asked says what it
 * couldn't and why, or that no schedule fits; the API's own calls are
 * logged; and a box's ✕ asks first, then Recalculate places it again.
 *
 * Each scenario starts from the world's `setup` stage; one that starts
 * from a preview or a published schedule builds (and publishes) it through
 * the page first, as the legacy full pass did before it.
 */

/** A build that asks for more than the field holds searches longest. */
const BUILD_MS = 180_000
const TAB = '[role="tab"]'
/**
 * The preview's own Schedule and Fairness tabs: the floating tab bar's
 * Schedule tab (`AppNavCapsule`) is a tab of that text too, after them.
 */
const SECTION = '[aria-label="Preview sections"] [role="tab"]'

/** Builds from the Auto-Scheduler, answering the existing-games question. */
async function buildFromScheduler(
  ctx: HarnessContext,
  web: WebSession,
  league: string,
  existing: 'Work around them' | 'Replace them',
  prompt?: string
): Promise<string> {
  await visit(ctx, web, `/groups/league/${league}/scheduler`)
  await tapText(web.m, 'Build schedule')
  if (prompt != null) await shown(readerOf(web), prompt)
  await tapTarget(web.m, { css: byLabel(existing) })
  return await openPreview(web)
}

/** The preview the address bar names, once it is open. */
async function openPreview(web: WebSession): Promise<string> {
  const page = readerOf(web)
  const path = await at(page, /\/scheduler\/previews\/[^/]+$/, BUILD_MS)
  await shown(page, 'Publish this option')
  return lastSegment(path)
}

/**
 * Where the preview's pinned rows are: the band's top, each strip's top,
 * the header's bottom, Recalculate's bottom and how far the title has
 * handed up into the header (0 hidden to 1 shown).
 */
async function pinnedLayout(web: WebSession): Promise<{
  band: number
  rows: number[]
  headerBottom: number
  recalculateBottom: number
  titleInHeader: number
}> {
  return await expression<Awaited<ReturnType<typeof pinnedLayout>>>(
    web,
    `(() => {
    const band = document.querySelector('[data-testid="previewPinnedRows"]')
    const slot = document.getElementById('headerHandoff')
    let header = slot
    while (header !== null && header.getBoundingClientRect().width < window.innerWidth * 0.9)
      header = header.parentElement
    let shown = 1
    for (let node = slot; node !== null; node = node.parentElement)
      shown *= Number(getComputedStyle(node).opacity)
    const recalculate = [...document.querySelectorAll('[role="button"]')].find(
      node => node.textContent === 'Recalculate')
    return {
      band: band.getBoundingClientRect().top,
      rows: [...band.querySelectorAll('[role="tablist"]')].map(row => row.getBoundingClientRect().top),
      headerBottom: header === null ? 0 : header.getBoundingClientRect().bottom,
      recalculateBottom: recalculate.getBoundingClientRect().bottom,
      titleInHeader: slot.textContent === '' ? 0 : shown
    }
  })()`
  )
}

/** The title of the week whose head sits at the pinned rows' bottom, if any. */
async function stuckWeek(web: WebSession): Promise<string | null> {
  return await expression<string | null>(
    web,
    `(() => {
    const bottom = document.querySelector('[data-testid="previewPinnedRows"]').getBoundingClientRect().bottom
    const head = [...document.querySelectorAll('[data-testid="preview-week-head"]')].find(
      node => Math.abs(node.getBoundingClientRect().top - bottom) <= 1)
    const title = head === undefined ? null : head.querySelector('[data-testid="preview-week-title"]')
    return title == null ? null : title.innerText
  })()`
  )
}

/**
 * Scrolls the element whose own text is this to just under the preview's
 * pinned rows: to the top, then back by the rows' bottom edge and 8px.
 */
async function scrollUnderPinnedRows(
  web: WebSession,
  text: string
): Promise<void> {
  await web.m.evalBrowserScript({
    script: `
      const found = [...document.querySelectorAll('div, span')].find(
        node => node.childElementCount === 0 && node.textContent === ${scriptLiteral(text)})
      const rows = document.querySelector('[data-testid="previewPinnedRows"]')
      if (found === undefined || rows === null) return 'none'
      found.scrollIntoView({ block: 'start' })
      const back = rows.getBoundingClientRect().bottom + 8
      let scroller = found.parentElement
      while (scroller !== null && scroller.scrollHeight <= scroller.clientHeight)
        scroller = scroller.parentElement
      if (scroller !== null) scroller.scrollTop -= back
      else window.scrollBy(0, -back)
      return 'scrolled'`
  })
  await new Promise(resolve => setTimeout(resolve, 700))
}

/** A notice count of one kind for one division or league, from the stack's database. */
async function notices(
  ctx: HarnessContext,
  type: string,
  key: 'divisionId' | 'leagueId',
  id: string
): Promise<number> {
  const { rows } = await sqlOf(ctx)(
    `select count(*)::int as n from notification_events
     where source_type = $1 and metadata->>'${key}' = $2`,
    [type, id]
  )
  return Number(rows[0].n)
}

export default defineHarness({
  id: 'schedule/auto-scheduler/league-build',
  title:
    'A league admin builds, reads, publishes, reschedules and edits a division’s schedule from the Auto-Scheduler',
  kind: 'e2e',
  covers: [
    'src/app/screens/AutoSchedulerScreen.tsx',
    'src/app/screens/SchedulePreviewScreen.tsx',
    'src/app/screens/schedulePreviewCalendar.ts',
    'src/app/screens/DivisionScreen.tsx',
    'src/app/screens/NotificationsScreen.tsx',
    'src/common/schedulePreviews.ts',
    'src/common/scheduler/**',
    'src/server/autoScheduler/**',
    'src/server/routes/schedulePreviews.ts',
    'src/server/routes/venues.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 15,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    // Legacy E7.
    'work-around': async ctx => {
      const world = await ctx.fixture(WORLD)
      const { ids } = world
      const sql = sqlOf(ctx)
      const admin = await signedIn(ctx, 'setupAdmin')
      const { m } = admin
      const page = readerOf(admin)
      const previewId = await buildFromScheduler(
        ctx,
        admin,
        ids.setupLeague,
        'Work around them',
        'These divisions already have 2 upcoming games'
      )
      const stored = await storedPreview(sql, previewId)
      const [best] = stored.options
      await ctx.checkpoint(
        'options-and-counts',
        {
          readBack: async () => {
            expect(stored.options.length).within(1, 3)
            // Every active team, the two flagged exhibition teams included,
            // gets its 4 games; no exhibition games are scheduled.
            expect(best.fairness).length(9)
            for (const row of best.fairness) expect(row.regularGames).equals(4)
            const { rows: fixed } = await sql(
              'select start_at, end_at from games where field_id = $1',
              [ids.setupField]
            )
            for (const option of stored.options)
              for (const game of option.games)
                for (const held of fixed)
                  expect(
                    Date.parse(game.startAt) < Date.parse(held.end_at) &&
                      Date.parse(held.start_at) < Date.parse(game.endAt)
                  ).equals(false)
            await shown(page, 'Option 1 · Recommended')
          }
        },
        m
      )
      // The title row's Recalculate is drawn, greyed out until an edit; the
      // three filter rows and the weeks, with their day headers; no game is an
      // exhibition, so no box carries an EXH tag.
      const weekTitles = (await page.evaluate(
        `[...document.querySelectorAll('[data-testid="preview-week-title"]')].map(title => title.innerText)`
      )) as string[]
      const games = (await boxTexts(page)).length
      await ctx.checkpoint(
        'weeks-on-a-phone',
        {
          readBack: async () => {
            expect(await disabled(page, 'Recalculate')).equals(true)
            for (const all of ['All divisions', 'All teams', 'All fields'])
              await shown(page, all)
            await gone(page, 'EXH')
            expect(weekTitles.length).greaterThan(0)
            for (const title of weekTitles)
              expect(title).matches(
                /^Week \d+ · [A-Z][a-z]{2} \d+ – [A-Z][a-z]{2} \d+$/
              )
            expect(await pageText(page)).matches(
              /(Mon|Tue|Wed|Thu|Fri|Sat|Sun) · [A-Z][a-z]{2} · \d\d/
            )
            expect(games).equals(best.games.length)
            // On a phone each day's column is its narrowest, 6.75rem,
            // whatever its boxes hold, and the weeks scroll sideways.
            const columns = (await page.evaluate(
              `[...document.querySelector('[data-testid="preview-week-days"]').children].map(cell => Math.round(cell.getBoundingClientRect().width))`
            )) as number[]
            expect(columns).deep.equals(Array(7).fill(108))
          }
        },
        m
      )
      await wheel(m, -5000)
      await m.takeScreenshot(ctx.artifact('preview-phone-after.png'))
      // A team's pill leaves only its games; the field's keeps them.
      const team = String(
        await page.evaluate(
          `document.querySelectorAll('[aria-label="Teams"] [role="tab"]')[1].innerText`
        )
      )
      await tapText(m, team, TAB)
      await pillChosen(page, 'Teams', team)
      const teamGames = await boxTexts(page)
      const field = String(
        await page.evaluate(
          `document.querySelectorAll('[aria-label="Fields"] [role="tab"]')[1].innerText`
        )
      )
      // "Example Park <nonce>" is three words, so its label is their
      // initials (src/common/placeholderNames.ts), where the legacy
      // module's "Example Park" was XMPL PRK.
      expect(field).equals(`EP${world.nonce[0].toUpperCase()}/Field 1`)
      await tapText(m, field, TAB)
      await pillChosen(page, 'Fields', field)
      await ctx.checkpoint(
        'filters',
        {
          readBack: async () => {
            expect(teamGames.length).within(1, games - 1)
            for (const box of teamGames) expect(box).includes(team)
            expect((await boxTexts(page)).length).equals(teamGames.length)
          }
        },
        m
      )
      await tapText(m, 'All teams', TAB)
      await tapText(m, 'All fields', TAB)
      // Scrolled, the title is in the header, Recalculate has gone with its
      // row, and the tabs and filter rows stay pinned under the header.
      await wheel(m, 300)
      const once = await pinnedLayout(admin)
      await wheel(m, 300)
      const twice = await pinnedLayout(admin)
      // As one week's end pushes its head up, for about a head's height,
      // none sits at the rows' bottom until the next arrives: scroll on in
      // short steps.
      const stuckSoon = async (): Promise<string | null> => {
        for (let step = 0; step < 6; step++) {
          const title = await stuckWeek(admin)
          if (title !== null) return title
          await wheel(m, 30)
        }
        return await stuckWeek(admin)
      }
      const firstStuck = await stuckSoon()
      await wheel(m, 900)
      const laterStuck = await stuckSoon()
      await ctx.checkpoint(
        'pinned-rows',
        {
          readBack: async () => {
            expect(twice.band).closeTo(twice.headerBottom, 1)
            expect(twice.rows.length).equals(4)
            twice.rows.forEach((top, index) => {
              expect(top).closeTo(once.rows[index], 1)
            })
            expect(twice.recalculateBottom).lessThan(twice.headerBottom + 1)
            expect(twice.titleInHeader).greaterThan(0.9)
            // The week under the pinned rows keeps its title and days stuck
            // just below them, until the next week's head takes its place.
            expect(firstStuck).matches(/^Week \d+ · /)
            expect(laterStuck).matches(/^Week \d+ · /)
            expect(Number(/\d+/.exec(laterStuck!)![0])).greaterThan(
              Number(/\d+/.exec(firstStuck!)![0])
            )
          }
        },
        m
      )
      await m.takeScreenshot(ctx.artifact('preview-phone-scrolled.png'))
      await wheel(m, -5000)
      await tapText(m, 'Fairness', SECTION)
      // Each team's line counts its games, with no exhibition games.
      await shown(page, '4 games')
      await gone(page, 'exhibition game')
      await m.takeScreenshot(ctx.artifact('preview-fairness.png'))
      await tapText(m, 'Schedule', SECTION)
      if (stored.options.length > 1) {
        expect(stored.options[1].reasons.length).greaterThan(0)
        await tapText(m, 'Option 2', '[role="tab"], [role="button"]')
        await ctx.checkpoint(
          'option-2-reasons',
          {
            readBack: async () => {
              await shown(page, stored.options[1].reasons[0])
            }
          },
          m
        )
        await m.takeScreenshot(ctx.artifact('preview-option-2.png'))
      }
      // At 1280 wide the seven columns fill the pane without scrolling sideways.
      const desktop = await signedIn(ctx, 'setupAdmin', DESKTOP)
      const desktopPage = readerOf(desktop)
      await visit(
        ctx,
        desktop,
        `/groups/league/${ids.setupLeague}/scheduler/previews/${previewId}`
      )
      await ctx.checkpoint(
        'desktop-week-fits',
        {
          readBack: async () => {
            await shown(desktopPage, 'All divisions')
            const fits = (await desktopPage.evaluate(`(() => {
              const week = document.querySelector('[data-testid="preview-week"]')
              const row = document.querySelector('[data-testid="preview-week-row"]')
              if (week === null || row === null) return null
              let scroller = row.parentElement
              while (scroller !== null &&
                getComputedStyle(scroller).overflowX !== 'auto' &&
                getComputedStyle(scroller).overflowX !== 'scroll')
                scroller = scroller.parentElement
              return {
                right: week.getBoundingClientRect().right,
                width: window.innerWidth,
                sideways: scroller === null ? 0 : scroller.scrollWidth - scroller.clientWidth
              }
            })()`)) as { right: number; width: number; sideways: number } | null
            expect(fits).not.equals(null)
            expect(fits!.right).lessThan(fits!.width)
            expect(fits!.sideways).at.most(1)
          }
        },
        desktop.m
      )
      await desktop.m.takeScreenshot(ctx.artifact('preview-desktop-after.png'))
    },

    // Legacy E8, from a preview the page builds around the existing games.
    publish: async ctx => {
      const world = await ctx.fixture(WORLD)
      const named = worldNames(world.nonce)
      const { ids } = world
      const sql = sqlOf(ctx)
      const admin = await signedIn(ctx, 'setupAdmin')
      const page = readerOf(admin)
      const previewId = await buildFromScheduler(
        ctx,
        admin,
        ids.setupLeague,
        'Work around them'
      )
      const stored = await storedPreview(sql, previewId)
      await tapText(admin.m, 'Publish this option')
      await ctx.checkpoint(
        'published',
        {
          readBack: async () => {
            await shown(
              page,
              `${stored.options[0].games.length} games scheduled`
            )
            const { rows: games } = await sql(
              `select status, field_id, home_team_id, away_team_id from games
               where schedule_preview_id = $1`,
              [previewId]
            )
            expect(games.length).equals(stored.options[0].games.length)
            expect(
              games.every(
                game =>
                  game.status === 'scheduled' &&
                  game.field_id === ids.setupField
              )
            ).equals(true)
            expect(
              games.some(
                game =>
                  game.home_team_id === ids.setupTeamVisitors ||
                  game.away_team_id === ids.setupTeamVisitors
              )
            ).equals(true)
            // Publication is silent until the administrator sends the division.
            expect(
              await notices(
                ctx,
                'schedulePublished',
                'divisionId',
                ids.setupDivision
              )
            ).equals(0)
          }
        },
        admin.m
      )
      await visit(
        ctx,
        admin,
        `/groups/league/${ids.setupLeague}/scheduler/previews/${previewId}`
      )
      await shown(page, 'Published schedule')
      await visit(
        ctx,
        admin,
        `/groups/division/${ids.setupDivision}?tab=schedule`
      )
      await tapText(
        admin.m,
        'Upcoming',
        '[role="tab"], [role="button"], [role="radio"]'
      )
      await ctx.checkpoint(
        'division-schedule',
        {
          readBack: async () => {
            await shown(page, named.team('Visitors'))
          }
        },
        admin.m
      )
      await scrollTo(admin.m, { text: 'Upcoming' }, 'start')
      await admin.m.takeScreenshot(
        ctx.artifact('division-schedule-published.png')
      )
      const sent = await pageApiOk(
        admin.m,
        'POST',
        '/leagues/' + ids.setupLeague + '/schedule-sends',
        { divisionIds: [ids.setupDivision] }
      )
      expect(sent.teams).equals(9)
      expect(
        await notices(ctx, 'schedulePublished', 'divisionId', ids.setupDivision)
      ).equals(9)
      const outside = await signedIn(ctx, 'outsideAdmin')
      const outsidePage = readerOf(outside)
      await visit(ctx, outside, '/notifications')
      await tapText(outside.m, 'History')
      const told = `Schedule for ${named.team('Visitors')}`
      // The publication's game invitations come before its notice.
      await wheelTo(outside.m, outsidePage, told)
      await ctx.checkpoint(
        'outside-team-told',
        {
          readBack: async () => {
            await shown(outsidePage, told)
          }
        },
        outside.m
      )
      await outside.m.takeScreenshot(ctx.artifact('outside-team-notice.png'))
    },

    // Legacy E9, from a schedule the page builds and publishes.
    reschedule: async ctx => {
      const world = await ctx.fixture(WORLD)
      const named = worldNames(world.nonce)
      const { ids } = world
      const sql = sqlOf(ctx)
      const admin = await signedIn(ctx, 'setupAdmin')
      const { m } = admin
      const page = readerOf(admin)
      const previewId = await buildFromScheduler(
        ctx,
        admin,
        ids.setupLeague,
        'Work around them'
      )
      await tapText(m, 'Publish this option')
      await shown(page, 'games scheduled')
      const { rows } = await sql(
        `select game_id, home_team_id, away_team_id from schedule_preview_games
         where preview_id = $1 and game_id is not null order by game_key`,
        [previewId]
      )
      const visitorsGame = rows.find(
        row =>
          row.home_team_id === ids.setupTeamVisitors ||
          row.away_team_id === ids.setupTeamVisitors
      )!
      const outside = await signedIn(ctx, 'outsideAdmin')
      await pageApiOk(
        outside.m,
        'POST',
        `/games/${visitorsGame.game_id}/withdrawals`,
        { teamId: ids.setupTeamVisitors }
      )
      const rained = rows.find(
        row =>
          row.game_id !== visitorsGame.game_id &&
          ![row.home_team_id, row.away_team_id].some(id =>
            [visitorsGame.home_team_id, visitorsGame.away_team_id].includes(id)
          )
      )!
      const scheduling = (await pageApiOk(
        m,
        'GET',
        `/games/${rained.game_id}/scheduling`
      )) as { game: Record<string, unknown>; version: string }
      await pageApiOk(m, 'POST', '/game-requests', {
        sender: { kind: 'division', id: ids.setupDivision },
        gameId: rained.game_id,
        expected: scheduling.version,
        game: { ...scheduling.game, status: 'cancelled' },
        idempotencyKey: `e9-rainout-${world.nonce}`
      })
      expect(
        await notices(
          ctx,
          'scheduleNeedsAttention',
          'leagueId',
          ids.setupLeague
        )
      ).equals(2)
      const listedTeams = new Set<string>([
        visitorsGame.home_team_id,
        visitorsGame.away_team_id,
        rained.home_team_id,
        rained.away_team_id
      ])
      const scheduled = async (): Promise<Array<Record<string, any>>> =>
        (
          await sql(
            `select id, start_at, home_team_id, away_team_id from games
             where division_id = $1 and status = 'scheduled'`,
            [ids.setupDivision]
          )
        ).rows
      const before = await scheduled()
      await visit(ctx, admin, `/groups/league/${ids.setupLeague}/scheduler`)
      await shown(page, 'Needs rescheduling')
      await scrollTo(m, { text: 'Needs rescheduling' }, 'start')
      await m.takeScreenshot(ctx.artifact('needs-rescheduling.png'))
      await tapText(m, 'Recalculate just these teams')
      const partialId = await openPreview(admin)
      const option = (await storedPreview(sql, partialId)).options[0]
      await ctx.checkpoint(
        'only-listed-teams',
        {
          readBack: async () => {
            for (const game of option.games)
              expect(
                listedTeams.has(game.homeTeamId) &&
                  listedTeams.has(game.awayTeamId)
              ).equals(true)
          }
        },
        m
      )
      // Reject one more game, then add it back by hand at its own time.
      const rejected = [...option.games].sort((a, b) =>
        a.startAt === b.startAt
          ? a.key.localeCompare(b.key)
          : a.startAt.localeCompare(b.startAt)
      )[0]
      await tapLabel(m, await firstRejectLabel(page))
      await shown(page, 'Reject this game?')
      await m.waitForAnimationToEnd()
      await m.takeScreenshot(ctx.artifact('reject-detail-after.png'))
      await tapLast(m, 'Reject')
      await shown(page, 'Game rejected.')
      expect(await disabled(page, 'Recalculate')).equals(false)
      await tapText(m, 'Add game')
      const { rows: teams } = await sql(
        'select id, name from teams where id = any($1)',
        [[rejected.homeTeamId, rejected.awayTeamId]]
      )
      const nameOf = (id: string): string =>
        String(teams.find(team => team.id === id)?.name)
      // The sheet's team rows share their labels with the Teams filter pills
      // behind it; the sheet's are the last on the page.
      await tapLabel(m, 'Home: Choose')
      await tapLastLabel(m, nameOf(rejected.homeTeamId))
      await tapLabel(m, 'Away: Choose')
      await tapLastLabel(m, nameOf(rejected.awayTeamId))
      await tapLabel(m, 'Field: Choose')
      await element(page, byLabel(`${named.park}/Field 1`))
      await m.waitForAnimationToEnd()
      await m.takeScreenshot(ctx.artifact('add-game-field-choices-after.png'))
      await tapLabel(m, `${named.park}/Field 1`)
      await m.waitForAnimationToEnd()
      await m.takeScreenshot(ctx.artifact('add-game-field-row-after.png'))
      await tapLabel(m, 'Size: Choose')
      await tapLabel(m, '50/70')
      const local = new Date(rejected.startAt).toLocaleString('sv-SE', {
        timeZone: 'America/New_York'
      })
      await tapLabel(m, 'Date: Choose')
      await chooseDate(m, page, local.slice(0, 10))
      await tapLabel(m, 'Start: Choose')
      await pickTime(m, local.slice(11, 16))
      await tapText(m, 'Add this game')
      await shown(page, 'Game added.')
      await tapText(m, 'Publish this option')
      await ctx.checkpoint(
        'rescheduled',
        {
          readBack: async () => {
            await shown(page, 'scheduled')
            expect(
              (
                (await pageApiOk(
                  m,
                  'GET',
                  `/leagues/${ids.setupLeague}/games-to-reschedule`
                )) as { items: unknown[] }
              ).items
            ).deep.equals([])
            const after = await scheduled()
            // Only the listed teams' games moved.
            const moved = before.filter(
              game =>
                !after.some(
                  other =>
                    other.id === game.id &&
                    Date.parse(other.start_at) === Date.parse(game.start_at)
                )
            )
            for (const game of moved)
              expect(
                listedTeams.has(game.home_team_id) &&
                  listedTeams.has(game.away_team_id)
              ).equals(true)
            // The added game is on the schedule at the rejected game's time.
            expect(
              after.some(
                game =>
                  new Date(game.start_at).toISOString() ===
                    new Date(rejected.startAt).toISOString() &&
                  game.home_team_id === rejected.homeTeamId
              )
            ).equals(true)
            expect(await overlapsOn(sql, ids.setupField)).deep.equals([])
          }
        },
        m
      )
    },

    // Legacy E10, its builds: Saturdays only and 40 games asked for, then
    // no slot at all.
    'capacity-and-blocked': async ctx => {
      const world = await ctx.fixture(WORLD)
      const { ids } = world
      const sql = sqlOf(ctx)
      const admin = await signedIn(ctx, 'setupAdmin')
      const { m } = admin
      const page = readerOf(admin)
      const field = `/venues/${ids.setupVenue}/fields/${ids.setupField}`
      await pageApiOk(m, 'PUT', field, {
        hours: [{ weekday: 6, start: '08:00', end: '18:00' }]
      })
      await pageApiOk(
        m,
        'PUT',
        `/divisions/${ids.setupDivision}/schedule-settings`,
        {
          ...DIVISION_A_SETTINGS,
          regularGames: 40
        }
      )
      const capacityId = await buildFromScheduler(
        ctx,
        admin,
        ids.setupLeague,
        'Replace them'
      )
      const capacity = await storedPreview(sql, capacityId)
      const unmet = capacity.options[0].unmet[0]
      await ctx.checkpoint(
        'capacity-said',
        {
          readBack: async () => {
            // Short of 40 for every team: the same count each ("every team
            // gets…"), or one apart team by team, as the ids fall.
            expect(unmet.message).matches(
              /^(every team gets \d+ of the 40 requested regular-season games|[^;]+ gets \d+ of 40 regular-season games(?:; [^;]+ gets? \d+ of 40)+)$/
            )
            expect(unmet.cause).equals(
              'not enough 50/70 field time to give every team 40 games'
            )
            const counts = new Set(
              capacity.options[0].fairness.map(row => row.regularGames)
            )
            expect(counts.size).equals(1)
            await shown(page, unmet.message)
          }
        },
        m
      )
      await scrollUnderPinnedRows(admin, 'WHAT COULDN’T BE MET')
      await m.takeScreenshot(ctx.artifact('preview-capacity.png'))
      await pageApiOk(m, 'PUT', field, {
        startsOn: '2027-03-06',
        endsOn: '2027-03-06',
        hours: [{ weekday: 6, start: '08:00', end: '09:00' }]
      })
      await visit(ctx, admin, `/groups/league/${ids.setupLeague}/scheduler`)
      await tapText(m, 'Build schedule')
      await tapTarget(m, { css: byLabel('Replace them') })
      const blockedId = lastSegment(
        await at(page, /\/scheduler\/previews\/[^/]+$/, BUILD_MS)
      )
      await ctx.checkpoint(
        'no-schedule-fits',
        {
          readBack: async () => {
            await shown(
              page,
              'No schedule fits: not enough 50/70 field time to give every team 40 games.'
            )
            expect(await holds(page, 'Publish this option')).equals(false)
            expect(await holds(page, 'Option 1')).equals(false)
            expect((await storedPreview(sql, blockedId)).options).deep.equals(
              []
            )
          }
        },
        m
      )
      // This short page is still: a moment for its last draw, then its picture.
      await new Promise(resolve => setTimeout(resolve, 700))
      await m.takeScreenshot(ctx.artifact('preview-blocked.png'))
    },

    // Legacy E10, its API log: a search, a claim, settings, a build, an
    // edit, a recalculation and the publications.
    'api-log': async ctx => {
      const world = await ctx.fixture(WORLD)
      const { ids } = world
      const engine = await loadEngine()
      const admin = await signedIn(ctx, 'setupAdmin')
      const { m } = admin
      const lines: string[] = []
      const logged = async (
        method: string,
        path: string,
        body?: unknown
      ): Promise<PageAnswer> => {
        const answer = await pageApi(m, method, path, body)
        // A preview's body is long; the log keeps its start.
        const text =
          answer.text.length > 1500
            ? `${answer.text.slice(0, 1500)} … (${answer.text.length - 1500} more characters)`
            : answer.text
        lines.push(
          `$ ${method} /api/v1${path}${body === undefined ? '' : ` ${JSON.stringify(body)}`}`,
          text,
          `HTTP ${answer.status}`,
          ''
        )
        return answer
      }
      const harbor = (await pageApiOk(
        m,
        'GET',
        `/venues/${ids.harborVenue}`
      )) as { placeId: string }
      await logged('GET', '/venues?query=Example')
      await logged('POST', '/venues', {
        placeId: harbor.placeId,
        leagueId: ids.setupLeague
      })
      await logged('GET', `/divisions/${ids.setupDivision}/schedule-settings`)
      await pageApiOk(
        m,
        'PUT',
        `/venues/${ids.setupVenue}/fields/${ids.setupField}`,
        { startsOn: null, endsOn: null, hours: FIELD_ONE_HOURS }
      )
      // Two more games a team, so the logged build has games to place.
      await pageApiOk(
        m,
        'PUT',
        `/divisions/${ids.setupDivision}/schedule-settings`,
        {
          ...DIVISION_A_SETTINGS,
          regularGames: 6
        }
      )
      const preparations = `/leagues/${ids.setupLeague}/schedule-previews/preparations`
      await logged('POST', preparations, {
        mode: 'full',
        supportsRunInput: true
      })
      const complete = async (prepared: PageAnswer): Promise<PageAnswer> => {
        expect(prepared.status, prepared.text).within(200, 299)
        const { id, input } = prepared.json as { id: string; input: unknown }
        return await logged(
          'PUT',
          `/schedule-previews/${id}/result`,
          engine.engineResult(await engine.buildSchedule({ input }))
        )
      }
      const first = (
        await complete(
          await logged('POST', preparations, {
            mode: 'full',
            existing: 'workAround',
            supportsRunInput: true
          })
        )
      ).json as {
        id: string
        options: Array<{ games: Array<{ key: string }> }>
      }
      expect(first.options[0].games.length).greaterThan(1)
      // Reject one game, then recalculate: the rest stay, and it is placed again.
      await logged('PUT', `/schedule-previews/${first.id}`, {
        option: 0,
        rejectedGameKeys: [first.options[0].games[0].key]
      })
      // Recalculating replaces the first preview, so publishing it is refused.
      const built = (
        await complete(
          await logged('POST', preparations, {
            mode: 'partial',
            fromPreviewId: first.id,
            option: 0,
            supportsRunInput: true
          })
        )
      ).json as { id: string }
      const refused = await logged(
        'POST',
        `/schedule-previews/${first.id}/publications`,
        { option: 0, supportsScheduleSend: true }
      )
      const published = await logged(
        'POST',
        `/schedule-previews/${built.id}/publications`,
        { option: 0, supportsScheduleSend: true }
      )
      writeFileSync(ctx.artifact('scheduler-api.log'), lines.join('\n'))
      await ctx.checkpoint(
        'api-log',
        {
          readBack: async () => {
            expect(refused.status).equals(409)
            expect(published.status).equals(200)
            expect(published.text).not.includes('"scheduled":0')
          }
        },
        m
      )
    },

    // Legacy E11, on a fresh open preview that replaces the existing games.
    'reject-and-recalculate': async ctx => {
      const world = await ctx.fixture(WORLD)
      const { ids } = world
      const sql = sqlOf(ctx)
      const admin = await signedIn(ctx, 'setupAdmin')
      const { m } = admin
      const page = readerOf(admin)
      const builtId = await buildFromScheduler(
        ctx,
        admin,
        ids.setupLeague,
        'Replace them'
      )
      const count = (await storedPreview(sql, builtId)).options[0].games.length
      await ctx.checkpoint(
        'fresh-preview',
        {
          readBack: async () => {
            expect(count).greaterThan(1)
            expect(await disabled(page, 'Recalculate')).equals(true)
            expect((await boxTexts(page)).length).equals(count)
          }
        },
        m
      )
      const rejectLabel = await firstRejectLabel(page)
      // Cancel keeps the game, and nothing is edited.
      await tapLabel(m, rejectLabel)
      await shown(page, 'Reject this game?')
      await tapLast(m, 'Cancel')
      await ctx.checkpoint(
        'cancel-keeps',
        {
          readBack: async () => {
            await gone(page, 'Reject this game?')
            expect((await boxTexts(page)).length).equals(count)
            expect(await disabled(page, 'Recalculate')).equals(true)
          }
        },
        m
      )
      // Reject removes it, and Recalculate can run.
      await tapLabel(m, rejectLabel)
      await shown(page, 'Recalculate places it again')
      await m.takeScreenshot(ctx.artifact('reject-confirm.png'))
      await tapLast(m, 'Reject')
      await ctx.checkpoint(
        'rejected',
        {
          readBack: async () => {
            await shown(page, 'Game rejected.')
            expect((await boxTexts(page)).length).equals(count - 1)
            expect(await disabled(page, 'Recalculate')).equals(false)
          }
        },
        m
      )
      await wheel(m, -5000)
      await m.takeScreenshot(ctx.artifact('recalculate-enabled.png'))
      await tapText(m, 'Recalculate')
      const path = await at(
        page,
        new RegExp(`/scheduler/previews/(?!${builtId}$)[^/]+$`),
        BUILD_MS
      )
      const recalculated = lastSegment(path)
      await ctx.checkpoint(
        'placed-again',
        {
          readBack: async () => {
            // The preview before it, still drawn until this one has loaded,
            // is a game short: the one rejected.
            await eventually(async () => {
              expect((await boxTexts(page)).length).equals(count)
            })
            await shown(page, 'Publish this option')
            expect(await disabled(page, 'Recalculate')).equals(true)
            const again = await storedPreview(sql, recalculated)
            expect(again.options[0].games.length).equals(count)
          }
        },
        m
      )
    }
  }
})
