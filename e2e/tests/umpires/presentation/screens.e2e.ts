import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  addNoteType,
  addUmpire,
  assign,
  copyGame,
  gameTimes,
  rows,
  stackSql,
  update
} from '../../../rigs/umpires/seed'
import {
  DESKTOP,
  LOS_ANGELES,
  NARROW,
  openPath,
  signedIn,
  WIDE
} from '../../../rigs/umpires/session'
import {
  allText,
  contains,
  element,
  evaluate,
  present,
  reveal,
  tap,
  tapCss,
  textOf,
  umpireGolden,
  until,
  type Web
} from '../../../rigs/umpires/web'

/**
 * How the umpire screens look and read: the league schedule's compact rows
 * and their targets, the requirements screens wide and narrow, an umpire's
 * conflict and sign-up dialogs, the game's umpires above its attendance,
 * the UMP mark beside LIVE on a team's and the feed's rows, and long type
 * names that stay inside their pills. The start states (Home's header, the
 * league settings, a game) are pinned too. Every screen legacy compared
 * before and after is a golden here.
 */

/**
 * The presentation setup: the game read in UTC (the page in Los Angeles),
 * Ada an umpire too, a Jersey Color note type, and Uma on the game's plate.
 */
async function presentation(ctx: HarnessContext): Promise<FixtureManifest> {
  const world = await ctx.fixture('umpire-league')
  const sql = stackSql(ctx)
  const { ids, accounts } = world
  await update(sql, 'games', { timezone: 'UTC' }, { id: ids.game })
  await addUmpire(sql, ids.league, accounts.ada.userId, accounts.ada.userId)
  await addNoteType(sql, world, 'Jersey Color', 0)
  await assign(
    sql,
    ids.game,
    `${ids.plate}:1`,
    accounts.uma.userId,
    accounts.ada.userId
  )
  return world
}

const open = async (
  ctx: HarnessContext,
  world: FixtureManifest,
  role: string,
  size: { width: number; height: number }
): Promise<WebSession> =>
  await signedIn(ctx, world, role, size, { timeZone: LOS_ANGELES })

const schedulePath = (world: FixtureManifest): string =>
  `/umpires/${world.ids.league}`
const leaguePath = (world: FixtureManifest): string =>
  `/groups/league/${world.ids.league}`

/** A requirement's pills start under its division's name, and the page fits. */
async function aligned(web: Web): Promise<void> {
  const bounds = await evaluate(web, () => {
    const name = [...document.querySelectorAll('div')].find(
      el => el.textContent === 'Demo Regular' && el.children.length === 0
    )!
    const text = name.parentElement!
    const badges = [
      ...text.querySelectorAll('[data-testid="settings-pill-badge"]')
    ]
    return {
      title: name.getBoundingClientRect().x,
      badges: badges.map(el => el.getBoundingClientRect().x),
      width: document.documentElement.scrollWidth,
      viewport: innerWidth
    }
  })
  expect(bounds.badges.length).greaterThan(0)
  expect(bounds.badges[0]).equals(bounds.title)
  expect(bounds.badges.every(x => x >= bounds.title)).equals(true)
  expect(bounds.width).at.most(bounds.viewport)
}

/** Leaves on the page whose whole text is exactly `text`. */
async function leaves(web: Web, text: string): Promise<number> {
  return await evaluate(
    web,
    (wanted: string) =>
      [...document.querySelectorAll('*')].filter(
        el => el.childElementCount === 0 && el.textContent === wanted
      ).length,
    text
  )
}

const GAME_ROW = (world: FixtureManifest): string =>
  `[data-testid="umpire-game-${world.ids.game}"]`

export default defineHarness({
  id: 'umpires/presentation/screens',
  title:
    'The umpire screens read compactly and fit, wide and narrow, from the league schedule to the game and the feed',
  kind: 'e2e',
  covers: [
    'src/app/umpires/UmpireScheduleScreen.tsx',
    'src/app/umpires/UmpireRequirementsScreen.tsx',
    'src/app/umpires/UmpireSignup.tsx',
    'src/app/umpires/GameUmpires.tsx',
    'src/app/umpires/shared.tsx',
    'src/server/umpires/schedule.ts',
    'src/server/routes/umpires.ts'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: ['layout-shift', 'missing-font', 'hidden-element', 'socket-drop'],
  manual: false,
  scenarios: {
    // The before capture's screens (umpireBefore): Home's header wide and
    // narrow, the league's settings, and a game.
    'start-states': async ctx => {
      const world = await ctx.fixture('umpire-league')
      const sql = stackSql(ctx)
      const { start, end } = gameTimes(world)
      const game = await copyGame(sql, world.ids.game, {
        start_at: new Date(Date.parse(start) - 86_400_000).toISOString(),
        end_at: new Date(Date.parse(end) - 86_400_000).toISOString(),
        venue: 'Demo Field',
        notes: null
      })
      const wide = await open(ctx, world, 'ada', DESKTOP)
      await openPath(ctx, wide, '/', 'Home')
      await ctx.checkpoint(
        'header-wide',
        { expect: [{ text: 'Home' }], golden: umpireGolden() },
        wide.m
      )
      await openPath(ctx, wide, `${leaguePath(world)}/settings`, 'Save name')
      await ctx.checkpoint(
        'league-settings',
        { expect: [{ text: 'Save name' }], golden: umpireGolden() },
        wide.m
      )
      await openPath(ctx, wide, `/games/${game}`, 'Demo Hawks')
      // The Info tab's venue: the tab has loaded, so its golden is of a
      // finished screen, and one that never loads fails here.
      await ctx.checkpoint(
        'game-screen',
        {
          expect: [{ text: 'Demo Hawks' }, { text: 'Demo Field' }],
          golden: umpireGolden()
        },
        wide.m
      )
      // A change to the game reaches the open screen over its socket, as the
      // server announces a game's writes (`notifyGameChange`): it moves an
      // hour later, and the screen follows with no reload.
      const later = (at: string): string =>
        new Date(Date.parse(at) - 86_400_000 + 3_600_000).toISOString()
      await sql('update games set start_at = $1, end_at = $2 where id = $3', [
        later(start),
        later(end),
        game
      ])
      await sql("select pg_notify('game_changes', $1)", [
        JSON.stringify({ game, kind: 'game' })
      ])
      // The time reads with narrow no-break spaces and an en dash.
      await until(
        wide,
        (shown: string) => new RegExp(shown).test(document.body.innerText),
        String.raw`6:00\sPM\s.\s8:00\sPM`
      )
      const narrow = await open(ctx, world, 'ada', NARROW)
      await openPath(ctx, narrow, '/', 'Home')
      await ctx.checkpoint(
        'header-narrow',
        { expect: [{ text: 'Home' }], golden: umpireGolden() },
        narrow.m
      )
    },

    // B1: the admin's league schedule: compact rows, 48-point targets, the
    // note and Conflicts columns last, the two 48-point tab rows.
    'admin-schedule': async ctx => {
      const world = await presentation(ctx)
      const web = await open(ctx, world, 'ada', WIDE)
      await openPath(ctx, web, `${schedulePath(world)}?view=league`, 'Sign Up')
      await ctx.checkpoint(
        'schedule',
        { expect: [{ text: 'Sign Up' }], golden: umpireGolden() },
        web.m
      )
      const row = await evaluate(
        web,
        (css: string) => {
          const el = document.querySelector(css)!
          return {
            height: el.getBoundingClientRect().height,
            text: String(el.textContent)
          }
        },
        GAME_ROW(world)
      )
      expect(row.text).contains('Apr 3').and.contains('5:00 pm')
      const targets = await evaluate(
        web,
        (css: string) =>
          [...document.querySelectorAll(css)].map(el => ({
            target: el.getBoundingClientRect().height,
            shell: el.firstElementChild!.getBoundingClientRect().height
          })),
        '[aria-label="Conflict"], [aria-label^="Sign Up,"]'
      )
      for (const target of targets) {
        expect(target.target).at.least(48)
        expect(target.shell).equals(24)
      }
      const headers = await evaluate(
        web,
        (css: string) =>
          [...document.querySelector(css)!.children].map(
            cell => cell.textContent
          ),
        '[data-testid="umpire-table-header"]'
      )
      expect(headers.at(-1)).equals('Conflicts')
      expect(headers.at(-2)).equals('Jersey Color')
      const tabs = await evaluate(
        web,
        (css: string) =>
          [...document.querySelectorAll(css)].map(el => ({
            target: el.getBoundingClientRect().height,
            shell: el.firstElementChild!.getBoundingClientRect().height
          })),
        '[aria-label="Umpire pages"] [role="tab"], [aria-label="Schedule view"] [role="tab"]'
      )
      expect(tabs).length(2)
      for (const tab of tabs) {
        expect(tab.target).at.least(48)
        expect(tab.shell).equals(36)
      }
      await tap(web, 'Leaderboard', 'tab')
      await contains(web, 'COMPLETED GAMES')
      await tap(web, 'Schedule', 'tab')
      await ctx.checkpoint('schedule-again', {
        expect: [{ text: 'Sign Up' }]
      })
    },

    // The requirements screens wide, then B2: a division chosen, Field's
    // optional count picked, applied, and read again after a reload.
    requirements: async ctx => {
      const world = await presentation(ctx)
      const web = await open(ctx, world, 'ada', WIDE)
      const base = leaguePath(world)
      await openPath(
        ctx,
        web,
        `${base}/umpire-requirements`,
        'Select divisions'
      )
      await aligned(web)
      await ctx.checkpoint(
        'requirements',
        { expect: [{ text: 'Select divisions' }], golden: umpireGolden() },
        web.m
      )
      await openPath(
        ctx,
        web,
        `${base}/umpire-requirements/edit?divisions=${world.ids.regular}`,
        'Apply umpire requirements'
      )
      await aligned(web)
      await ctx.checkpoint(
        'requirements-edit',
        {
          expect: [{ text: 'Apply umpire requirements.*' }],
          golden: umpireGolden()
        },
        web.m
      )
      await openPath(
        ctx,
        web,
        `${base}/umpire-requirements`,
        'Select divisions'
      )
      await tap(web, 'Select Demo Regular', 'checkbox')
      await tap(web, 'Next')
      await contains(web, 'Required Plate')
      await tap(web, 'Optional Field')
      await tap(web, 'Optional Field 1')
      await tap(web, 'Done')
      await tap(web, 'Apply umpire requirements to the below divisions')
      await contains(web, 'Select divisions')
      await openPath(
        ctx,
        web,
        `${base}/umpire-requirements`,
        'Field: 1 required, 1 optional'
      )
      await ctx.checkpoint('requirements-applied', {
        expect: [{ text: '.*Field: 1 required, 1 optional.*' }],
        readBack: async () => {
          const [field] = await rows(
            stackSql(ctx),
            'select required_count, optional_count from division_umpire_type_requirements where division_id = $1 and type_id = $2',
            [world.ids.regular, world.ids.field]
          )
          expect(field).deep.equals({ required_count: 1, optional_count: 1 })
        }
      })
    },

    // B3: Uma's schedule, its conflict and sign-up dialogs, a filter by day
    // and time, and a real sign-up.
    'umpire-dialogs': async ctx => {
      const world = await presentation(ctx)
      const sql = stackSql(ctx)
      const web = await open(ctx, world, 'uma', WIDE)
      await openPath(ctx, web, schedulePath(world), 'Sign Up')
      await ctx.checkpoint(
        'schedule-umpire',
        { expect: [{ text: 'Sign Up.*' }], golden: umpireGolden() },
        web.m
      )
      await tap(web, 'Conflict')
      await contains(web, 'playing')
      await ctx.checkpoint(
        'conflicts',
        { expect: [{ text: '.*playing.*' }], golden: umpireGolden() },
        web.m
      )
      expect(await allText(web)).contains('Apr 3')
      await tap(web, 'Cancel')
      await tapCss(web, '[aria-label^="Sign Up,"]')
      await contains(web, 'Confirm')
      await ctx.checkpoint(
        'signup',
        { expect: [{ text: 'Confirm' }], golden: umpireGolden() },
        web.m
      )
      await tap(web, 'Cancel')
      await tap(web, 'Schedule filters')
      await tap(web, 'Saturday')
      await tap(web, 'Start time')
      await tap(web, 'Use time')
      await tap(web, 'End time')
      await tap(web, 'Use time')
      await tap(web, 'Apply filters')
      await contains(web, '5:00 pm')
      expect(await present(web, GAME_ROW(world))).equals(true)
      await tapCss(web, '[aria-label="Schedule filters"]')
      await tap(web, 'Clear filters')
      await contains(web, 'Apply filters')
      await tap(web, 'Apply filters')
      // A real sign-up, rather than trusting a seeded assignment alone.
      await sql('delete from umpire_assignments where game_id = $1', [
        world.ids.game
      ])
      await openPath(ctx, web, schedulePath(world), 'Sign Up')
      await tapCss(web, '[aria-label^="Sign Up, Plate,"]')
      await contains(web, 'Confirm')
      await tap(web, 'Confirm')
      await contains(web, 'Uma L')
      await ctx.checkpoint('signed-up', {
        expect: [{ text: '.*Uma L.*' }],
        readBack: async () => {
          const held = await rows(
            sql,
            'select user_id, slot from umpire_assignments where game_id = $1',
            [world.ids.game]
          )
          expect(held).deep.equals([
            { user_id: world.accounts.uma.userId, slot: `${world.ids.plate}:1` }
          ])
        }
      })
    },

    // B4: the game's umpires above its attendance, UMP on the team's and the
    // feed's rows, beside LIVE once the game is live, and only for its own
    // umpire.
    'game-and-feed': async ctx => {
      const world = await presentation(ctx)
      const sql = stackSql(ctx)
      const web = await open(ctx, world, 'uma', WIDE)
      await openPath(ctx, web, `/games/${world.ids.game}?tab=info`, 'UMPIRES')
      await reveal(web, '[data-testid="game-umpires"]')
      await ctx.checkpoint(
        'attendance',
        { expect: [{ text: 'UMPIRES' }], golden: umpireGolden() },
        web.m
      )
      const groups = await evaluate(
        web,
        (css: string) =>
          [...document.querySelectorAll(css)].map(el =>
            el.getAttribute('data-testid')
          ),
        '[data-testid="game-umpires"], [data-testid^="attendance-"]'
      )
      expect(groups[0]).equals('game-umpires')
      expect(await textOf(web, '[data-testid="game-umpires"]'))
        .contains('Uma L')
        .and.contains('Plate')
        .and.not.contains('Field')
      const teamPath = `/teams/${world.ids.hawks}?tab=schedule`
      for (const [name, path] of [
        ['team', teamPath],
        ['feed', '/schedule']
      ]) {
        await openPath(ctx, web, path, 'Field 1')
        expect(await allText(web)).contains('UMP')
        await ctx.checkpoint(
          name,
          { expect: [{ text: '.*Field 1.*' }], golden: umpireGolden() },
          web.m
        )
      }
      // A real surviving pitch makes the server's LIVE true. The game is
      // live on the real clock, so these screens get no golden.
      await sql(
        `update games set start_at = $1, end_at = $2, status = 'inProgress', "currentPlay" = $3 where id = $4`,
        [
          new Date(Date.now() - 600_000).toISOString(),
          new Date(Date.now() + 3_600_000).toISOString(),
          JSON.stringify({
            teamStation: { actions: [{ type: 'pitch', kind: 'ball' }] }
          }),
          world.ids.game
        ]
      )
      for (const path of [teamPath, '/schedule?when=all']) {
        await openPath(ctx, web, path, 'LIVE')
        expect(await allText(web)).matches(/UMP.*LIVE/)
      }
      const admin = await open(ctx, world, 'ada', WIDE)
      await openPath(ctx, admin, teamPath, 'LIVE')
      expect(await leaves(admin, 'UMP')).equals(0)
      await sql('delete from umpire_assignments where game_id = $1', [
        world.ids.game
      ])
      await openPath(ctx, web, teamPath, 'LIVE')
      expect(await leaves(web, 'UMP')).equals(0)
      await openPath(
        ctx,
        web,
        `/games/${world.ids.game}?tab=info`,
        'ARE YOU GOING'
      )
      await element(web, '[data-testid="game-umpires"]', true)
      await ctx.checkpoint(
        'no-umpires',
        { expect: [{ text: 'ARE YOU GOING' }] },
        web.m
      )
    },

    // Narrow: the schedule and both requirements screens, then a type name
    // long enough to fill its pill, which stays inside its line.
    'narrow-requirements': async ctx => {
      const world = await presentation(ctx)
      const web = await open(ctx, world, 'ada', NARROW)
      const base = leaguePath(world)
      const edit = `${base}/umpire-requirements/edit?divisions=${world.ids.regular}`
      for (const [name, path, text] of [
        ['schedule-narrow', `${schedulePath(world)}?view=league`, 'Sign Up'],
        [
          'requirements-narrow',
          `${base}/umpire-requirements`,
          'Select divisions'
        ],
        ['requirements-edit-narrow', edit, 'Apply umpire requirements']
      ]) {
        await openPath(ctx, web, path, text)
        if (name !== 'schedule-narrow') await aligned(web)
        await ctx.checkpoint(
          name,
          { expect: [{ text: `.*${text}.*` }], golden: umpireGolden() },
          web.m
        )
      }
      await update(
        stackSql(ctx),
        'umpire_types',
        { name: 'First and Third Base' },
        { id: world.ids.plate }
      )
      for (const [name, path] of [
        ['requirements-long-narrow', `${base}/umpire-requirements`],
        ['requirements-edit-long-narrow', edit]
      ]) {
        await openPath(
          ctx,
          web,
          path,
          'First and Third Base: 1 required, 0 optional'
        )
        await aligned(web)
        const bounds = await evaluate(web, () => {
          const detail = document.querySelector(
            '[data-testid^="division-requirements-"]'
          )!
          const text = detail.parentElement!.getBoundingClientRect()
          return [
            ...detail.querySelectorAll('[data-testid="settings-pill-badge"]')
          ].map(el => {
            const box = el.getBoundingClientRect()
            return {
              right: box.right,
              limit: text.right,
              scroll: el.scrollWidth,
              radius: parseFloat(getComputedStyle(el).borderTopLeftRadius),
              padding: parseFloat(getComputedStyle(el).paddingLeft),
              width: el.clientWidth
            }
          })
        })
        for (const box of bounds) {
          expect(box.right).at.most(box.limit + 1)
          expect(box.scroll).at.most(box.width + 1)
          expect(box.radius).at.most(box.padding)
        }
        await ctx.checkpoint(
          name,
          {
            expect: [{ text: '.*First and Third Base: 1 required.*' }],
            golden: umpireGolden()
          },
          web.m
        )
      }
    }
  }
})
