/* eslint-disable @typescript-eslint/prefer-nullish-coalescing -- Code that runs in the page is serialized without the test transform's helpers, so it spells out `??` as a ternary. */
import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { type Accepted, checkMotion } from '../../../core/motion'
import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import {
  eased,
  type EasedFrame,
  easedFrames,
  together,
  watchEased
} from '../../../rigs/app/easedRows'
import { motionPage } from '../../../rigs/app/motionPage'
import {
  api,
  CANCEL_BLUE,
  contains,
  evaluate,
  fill,
  go,
  labelled,
  literal,
  near,
  openAs,
  type Opened,
  openSettings,
  PHONE,
  sql,
  tap,
  waitForCss
} from './settingsScreens'

/**
 * Leaving and ending relationships between groups
 * (`settingsCleanup4.e2e.ts`'s E1–E4, its read-only visitor and narrow rows,
 * `settingsCleanup3.e2e.ts`'s E1 and `settingsCleanup2.e2e.ts`'s E2): each
 * asks first, its Cancel (and Escape) writing nothing, and the confirmed one
 * changes only the relationship it names.
 */

interface Rows extends Opened {
  team: string
  league: string
  division: string
  playoffs: string
  long: string
}

/**
 * The world as `settingsCleanup4` saw it: Winter Weekends' participants are
 * Winter Wolves, the standalone team and an external team with a long name.
 */
async function rows(
  ctx: HarnessContext,
  size?: { width: number; height: number },
  reducedMotion = false
): Promise<Rows> {
  const opened = await openSettings(ctx, {
    size,
    emulation: { reducedMotion }
  })
  const { web, ids, nonce } = opened
  await go(opened, web, '/account', 'EMAIL ADDRESSES')
  const long = `Willow Woods Westward Wanderers ${nonce}`
  const made = await api(web, 'POST', '/teams', {
    kind: 'team',
    name: long,
    external: true,
    custodian: { kind: 'division', id: ids.divisionA },
    idempotencyKey: `rows-long-team-${nonce}`
  })
  expect(made.status, JSON.stringify(made.body)).equals(201)
  for (const team of [ids.standaloneTeam, made.body.id as string])
    await sql(
      ctx,
      'insert into division_teams (division_id, team_id, active) values ($1, $2, true)',
      [ids.divisionA, team]
    )
  return {
    ...opened,
    team: `Winter Wolves ${nonce}`,
    league: `Willow Woods ${nonce}`,
    division: `Winter Weekends ${nonce}`,
    playoffs: `Spring Playoffs ${nonce}`,
    long
  }
}

async function active(
  ctx: HarnessContext,
  division: string,
  team: string
): Promise<boolean> {
  const [row] = await sql(
    ctx,
    'select active from division_teams where division_id = $1 and team_id = $2',
    [division, team]
  )
  return row.active as boolean
}

async function parents(
  opened: Opened,
  team: string
): Promise<Array<{ id: string }>> {
  const read = await api(opened.web, 'GET', `/teams/${team}`)
  expect(read.status).equals(200)
  return read.body.parents
}

/**
 * Every relationship row on the page: its height, and how far the middle of
 * its action stands from its own.
 */
async function actionsOffMiddle(
  web: Opened['web']
): Promise<Array<{ height: number; off: number }>> {
  return await evaluate(
    web,
    (css: string) =>
      [...document.querySelectorAll(css)].flatMap(node => {
        const buttons = node.querySelectorAll('[role="button"]')
        if (buttons.length === 0) return []
        const row = node.getBoundingClientRect()
        const action = buttons[buttons.length - 1].getBoundingClientRect()
        return [
          {
            height: row.height,
            off: action.top + action.height / 2 - (row.top + row.height / 2)
          }
        ]
      }),
    '[data-testid="relationship-action-row"]'
  )
}

const CARD = '[data-testid="division-participations-card"]'
const SECTION = '[data-testid="division-participations"]'
const PARENTS = '[data-testid="parent-organizations"]'
const PARENTS_CARD = '[data-testid="parent-organizations-card"]'
const TEAMS = '[data-testid="participating-teams-list"]'
const LINE = `${PARENTS} [role="alert"]`
const SHEET = '[aria-modal="true"] [role="button"]'
/**
 * So tall that the whole page is in the window: with Reduce Motion on, one
 * scrolled to its end comes down at once as a row goes.
 */
const TALL = { width: 402, height: 2000 }
const SECTIONS = ['division-participations', 'parent-organizations']
const REFUSED = 'The review is not available.'

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** One change of a list, judged frame by frame, its samples kept as lines. */
async function easing(
  ctx: HarnessContext,
  web: Opened['web'],
  label: string,
  act: () => Promise<void>,
  options: {
    views: string[]
    press?: string
    reducedMotion?: boolean
    /** Where only what is watched is judged: what else changes at once. */
    besides?: Accepted[]
  }
): Promise<{ frames: EasedFrame[]; pressed: string | null }> {
  const reducedMotion = options.reducedMotion === true
  await watchEased(web.web, options.views, options.press)
  const report = await checkMotion(
    motionPage(web.m),
    label,
    async () => {
      await act()
      await pause(1200)
    },
    {
      dir: ctx.artifact('motion'),
      strip: false,
      reducedMotion,
      // A sheet's empty box, as large as the window, is there at once while
      // the sheet in it slides and its scrim fades.
      ignore: [
        '[dialog]',
        // With Reduce Motion on the boxes round the rows, which draw nothing,
        // are at their new height at once, while what they hold fades.
        ...(reducedMotion ? SECTIONS.map(name => ({ name })) : []),
        ...(options.besides ?? [])
      ]
    }
  )
  const seen = await easedFrames(web.web)
  writeFileSync(
    ctx.artifact('leave-division-samples.log'),
    [
      `# ${label}: ms, then height/opacity/top of ${options.views.join(', ')}`,
      ...seen.frames.map(({ at, views }) =>
        [
          Math.round(at - seen.frames[0].at),
          ...views.map(({ height, opacity, top }) =>
            [height.toFixed(1), opacity.toFixed(2), top.toFixed(1)].join('/')
          )
        ].join(' ')
      ),
      ''
    ].join('\n'),
    { flag: 'a' }
  )
  expect(report.changed, `${label} was sampled`).equals(true)
  expect(
    report.flags.map(flag => `${flag.kind}: ${flag.detail}`),
    label
  ).deep.equals([])
  return seen
}

const heights = (frames: EasedFrame[], view: number): number[] =>
  frames.map(({ views }) => views[view].height)
const tops = (frames: EasedFrame[], view: number): number[] =>
  frames.map(({ views }) => views[view].top)
/** Of the frames in which it is drawn. */
const opacities = (frames: EasedFrame[], view: number): number[] =>
  frames.flatMap(({ views }) =>
    views[view].height > 0 ? [views[view].opacity] : []
  )

/** It showed at part strength in more than one frame. */
function faded(frames: EasedFrame[], view: number, what: string): void {
  const part = opacities(frames, view).filter(
    opacity => opacity > 0.02 && opacity < 0.98
  )
  expect(part.length, `${what} fades`).above(1)
}

const button = (label: string): string => `[aria-label="${label}"]`

async function sheetGone(web: Opened['web']): Promise<void> {
  await web.web.waitFor(
    (css: string) => document.querySelector(css) === null,
    { timeout: 15000 },
    SHEET
  )
}

/** Confirms the sheet, whose button has the row's own words. */
async function leaveParent(web: Opened['web'], name: string): Promise<void> {
  await evaluate(
    web,
    (css: string, label: string) => {
      for (const node of document.querySelectorAll(css))
        if (node.textContent === label)
          node.setAttribute('data-e2e-confirm-leave', '')
    },
    SHEET,
    `Leave ${name}`
  )
  await web.m.tapOn({ css: '[data-e2e-confirm-leave]', timeout: 15000 })
}

/** Puts a participation back, then has the page read its group again. */
async function putBack(
  ctx: HarnessContext,
  web: Opened['web'],
  division: string,
  team: string
): Promise<void> {
  await sql(
    ctx,
    'update division_teams set active = true where division_id = $1 and team_id = $2',
    [division, team]
  )
  await tap(web, 'Save name')
}

export default defineHarness({
  id: 'account/settings/relationships',
  title:
    'A division, team or league ends a relationship only after its confirmation, and Cancel writes nothing',
  kind: 'e2e',
  covers: [
    'src/app/components/ActionRow.tsx',
    'src/app/components/BreakParentSheet.tsx',
    'src/app/components/FieldRowsCard.tsx',
    'src/app/components/SheetPanel.tsx',
    'src/app/screens/ParticipationList.tsx',
    'src/app/screens/DivisionParticipations.tsx',
    'src/app/screens/ParentOrganizations.tsx',
    'src/app/screens/LeaguePage.tsx',
    'src/app/screens/DivisionPresentation.tsx',
    'src/app/screens/useBreakParent.tsx',
    'src/server/routes/groups.ts',
    'src/server/routes/divisions.ts'
  ],
  stack: 'isolated',
  fixtures: ['settings-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 16,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'division-ends-participation': async ctx => {
      const opened = await rows(ctx)
      const { web, ids } = opened
      const end = `End participation for ${opened.team}`
      await go(
        opened,
        web,
        `/groups/division/${ids.divisionA}/settings`,
        'PARTICIPATING TEAMS'
      )
      await near(web, end)
      await ctx.checkpoint('division-participants', {
        expect: [{ text: literal(end) }]
      })
      await tap(web, end)
      await contains(web, `${end} in ${opened.division}?`)
      expect(await active(ctx, ids.divisionA, ids.teamA)).equals(true)
      await tap(web, 'Cancel')
      expect(await active(ctx, ids.divisionA, ids.teamA)).equals(true)
      await tap(web, end)
      // Escape closes the sheet on show: pressed before it has opened, it
      // reaches no sheet, and the sheet then opens and stays.
      await waitForCss(web, '[aria-label="Confirm end participation"]', {
        visible: true
      })
      await web.m.waitForAnimationToEnd().catch(() => undefined)
      await web.m.pressKey({ key: 'Escape' })
      await waitForCss(web, '[aria-label="Confirm end participation"]', {
        hidden: true
      })
      expect(await active(ctx, ids.divisionA, ids.teamA)).equals(true)
      await tap(web, end)
      await tap(web, 'Confirm end participation')
      await ctx.checkpoint('participation-ended', {
        expect: [{ text: 'PARTICIPATING TEAMS' }],
        readBack: async () => {
          await eventually(async () => {
            expect(await active(ctx, ids.divisionA, ids.teamA)).equals(false)
          })
          // Only the selected team's participation ended.
          expect(await active(ctx, ids.divisionA, ids.standaloneTeam)).equals(
            true
          )
          expect(await parents(opened, ids.teamA)).lengthOf(2)
          const division = await api(web, 'GET', `/divisions/${ids.divisionA}`)
          expect(division.body.games).lengthOf(3)
        }
      })
    },
    'team-leaves-playoffs': async ctx => {
      const opened = await rows(ctx)
      const { web, ids } = opened
      await go(
        opened,
        web,
        `/groups/team/${ids.teamA}/settings`,
        'DIVISION PARTICIPATIONS'
      )
      await near(web, `Leave division ${opened.division}`)
      await ctx.checkpoint('team-relationships', {
        expect: [{ text: literal(`Leave division ${opened.division}`) }]
      })
      await tap(web, `Leave division ${opened.playoffs}`)
      await tap(web, 'Cancel')
      expect(await active(ctx, ids.playoffs, ids.teamA)).equals(true)
      await tap(web, `Leave division ${opened.playoffs}`)
      await tap(web, `Leave ${opened.playoffs}`)
      await ctx.checkpoint('left-playoffs', {
        expect: [
          { text: literal(`Leave division ${opened.playoffs}`), absent: true }
        ],
        readBack: async () => {
          await eventually(async () => {
            expect(await active(ctx, ids.playoffs, ids.teamA)).equals(false)
          })
          expect(await active(ctx, ids.divisionA, ids.teamA)).equals(true)
        }
      })
    },
    'team-leaves-division': async ctx => {
      const opened = await rows(ctx)
      const { web, ids } = opened
      const leave = `Leave division ${opened.division}`
      await go(
        opened,
        web,
        `/groups/team/${ids.teamA}/settings`,
        'TEAM DETAILS'
      )
      await near(web, leave)
      await ctx.checkpoint('division-participations', {
        expect: [{ text: literal(leave) }]
      })
      await tap(web, leave)
      await contains(web, `Leave ${opened.division}?`)
      await ctx.checkpoint('leave-division', {
        expect: [{ text: `.*${literal(`Leave ${opened.division}?`)}.*` }]
      })
      await tap(web, 'Cancel')
      const before = await parents(opened, ids.teamA)
      expect(await active(ctx, ids.divisionA, ids.teamA)).equals(true)
      await tap(web, leave)
      await web.m.tapOn({
        css: '[data-testid="confirm-division-departure"]',
        timeout: 15000
      })
      await web.web.waitFor(
        (label: string) =>
          document.querySelector(`[aria-label="${label}"]`) == null,
        { timeout: 15000 },
        leave
      )
      await ctx.checkpoint('division-left', {
        expect: [{ text: literal(leave), absent: true }],
        readBack: async () => {
          const updated = await api(web, 'GET', `/teams/${ids.teamA}`)
          // Its parents, its other division and its scheduled game stay.
          expect(updated.body.parents).deep.equals(before)
          expect(
            (updated.body.participatingDivisions as Array<{ id: string }>).some(
              division => division.id === ids.playoffs
            )
          ).equals(true)
          const [game] = await sql(
            ctx,
            'select status from games where id = $1',
            [ids.gameScheduled]
          )
          expect(game.status).equals('scheduled')
        }
      })
    },
    'league-row-leave-cancel': async ctx => {
      const opened = await rows(ctx)
      const { web, ids } = opened
      await go(
        opened,
        web,
        `/groups/league/${ids.leagueA}?tab=divisions`,
        opened.playoffs
      )
      await ctx.checkpoint('league-divisions', {
        expect: [{ text: `.*${literal(opened.playoffs)}.*` }]
      })
      await go(
        opened,
        web,
        `/groups/league/${ids.leagueA}?tab=teams`,
        opened.team
      )
      await tap(web, `Leave ${opened.team} from ${opened.league}`)
      await contains(web, 'Review relationship changes')
      await ctx.checkpoint('league-parent-confirm', {
        expect: [{ text: '.*Review relationship changes.*' }]
      })
      await tap(web, 'Cancel')
      expect(await parents(opened, ids.teamA)).lengthOf(2)
      await tap(web, `Open ${opened.team}`)
      await contains(web, opened.team)
      await web.web.waitFor(() => location.pathname.includes('/team'), {
        timeout: 15000
      })
    },
    'division-row-break': async ctx => {
      const opened = await rows(ctx)
      const { web, ids } = opened
      const leave = `Leave ${opened.team} from ${opened.division}`
      await go(
        opened,
        web,
        `/groups/division/${ids.divisionA}?tab=teams`,
        opened.team
      )
      await ctx.checkpoint('division-teams', {
        expect: [{ text: `.*${literal(opened.team)}.*` }]
      })
      await tap(web, leave)
      await contains(web, 'Review relationship changes')
      await tap(web, 'Cancel')
      expect(
        (await parents(opened, ids.teamA)).some(row => row.id === ids.divisionA)
      ).equals(true)
      await tap(web, leave)
      await tap(web, 'Break relationship')
      await ctx.checkpoint('division-parent-broken', {
        expect: [{ text: literal(leave), absent: true }],
        readBack: async () => {
          await eventually(async () => {
            expect(
              (await parents(opened, ids.teamA)).some(
                row => row.id === ids.divisionA
              )
            ).equals(false)
          })
        }
      })
    },
    'read-only-visitor': async ctx => {
      const opened = await rows(ctx)
      const visitor = await openAs(ctx, opened, 'visitor')
      await go(
        opened,
        visitor,
        `/groups/division/${opened.ids.divisionA}?tab=teams`,
        opened.team
      )
      expect(
        await labelled(visitor, `Leave ${opened.team} from ${opened.division}`)
      ).equals(false)
      await ctx.checkpoint(
        'visitor-sees-no-leave',
        {
          expect: [
            {
              text: literal(`Leave ${opened.team} from ${opened.division}`),
              absent: true
            }
          ]
        },
        visitor.m
      )
    },
    'narrow-rows': async ctx => {
      const opened = await rows(ctx)
      const { web } = opened
      await web.resize({ width: 320, height: 874 })
      await go(
        opened,
        web,
        `/groups/division/${opened.ids.divisionA}/settings`,
        'PARTICIPATING TEAMS'
      )
      await near(web, `End participation for ${opened.long}`)
      await ctx.checkpoint('narrow-participants', {
        expect: [{ text: literal(`End participation for ${opened.long}`) }]
      })
      const found = await evaluate(
        web,
        (css: string) =>
          [...document.querySelectorAll(css)].map(node => {
            const action = node.querySelector<HTMLElement>(
              '[role="button"]:last-child'
            )
            const bounds =
              action == null ? null : action.getBoundingClientRect()
            return {
              width: bounds == null ? 0 : bounds.width,
              height: bounds == null ? 0 : bounds.height,
              right: bounds == null ? 0 : bounds.right,
              screen: innerWidth
            }
          }),
        '[data-testid="relationship-action-row"]'
      )
      expect(found.length).at.least(3)
      for (const row of found) {
        expect(row.width).at.least(48)
        expect(row.height).at.least(48)
        expect(row.right).at.most(row.screen)
      }
    },
    'leave-centred': async ctx => {
      const opened = await rows(ctx, { width: 320, height: 874 })
      const { web, ids } = opened
      const centred = async (atLeast: number): Promise<void> => {
        const found = await actionsOffMiddle(web)
        expect(found.length).at.least(atLeast)
        // A row no taller than its button would pass wherever that stood.
        expect(Math.max(...found.map(row => row.height))).above(80)
        for (const row of found) expect(Math.abs(row.off)).at.most(1)
      }
      const leave = `Leave division ${opened.division}`
      await go(
        opened,
        web,
        `/groups/team/${ids.teamA}/settings`,
        'TEAM DETAILS'
      )
      await near(web, leave)
      await ctx.checkpoint('team-leaves', {
        expect: [{ text: literal(leave) }],
        readBack: async () => {
          await centred(4)
        }
      })
      await web.m.takeScreenshot(ctx.artifact('leave-row.png'))
      const end = `End participation for ${opened.long}`
      await go(
        opened,
        web,
        `/groups/division/${ids.divisionA}/settings`,
        'PARTICIPATING TEAMS'
      )
      await near(web, end)
      await ctx.checkpoint('division-ends', {
        expect: [{ text: literal(end) }],
        readBack: async () => {
          await centred(3)
        }
      })
    },
    'left-row-eases': async ctx => {
      const opened = await rows(ctx)
      const { web, ids } = opened
      const read = await api(web, 'GET', `/teams/${ids.teamA}`)
      const names = (
        read.body.participatingDivisions as Array<{ id: string; name: string }>
      ).map(({ id, name }) => ({ id, name }))
      expect(names).lengthOf(2)
      expect(read.body.parents).lengthOf(2)
      const settings = `/groups/team/${ids.teamA}/settings`
      await go(opened, web, settings, 'PARENT ORGANIZATIONS')
      // As the list has them: the row below the one left moves up.
      const listed = await evaluate(
        web,
        (css: string) =>
          [...document.querySelectorAll(css)].map(node =>
            String(node.getAttribute('aria-label')).replace(
              'Leave division ',
              ''
            )
          ),
        `${CARD} [role="button"]`
      )
      const confirm = '[data-testid="confirm-division-departure"]'
      const video = await recordScreen(
        web.m,
        ctx.runDir,
        'leave-division-branch',
        async () => {
          for (const [index, name] of listed.entries()) {
            const leave = `Leave division ${name}`
            const last = index === listed.length - 1
            await near(web, leave)
            await tap(web, leave)
            await contains(web, `Leave ${name}?`)
            await web.m.waitForAnimationToEnd({ timeout: 3000 })
            const { frames, pressed } = await easing(
              ctx,
              web,
              last ? 'last-division-left' : 'division-left',
              async () => {
                await web.m.tapOn({ css: confirm, timeout: 15000 })
              },
              { views: [last ? SECTION : CARD, PARENTS], press: button(leave) }
            )
            eased(heights(frames, 0), `${leave}, its list`)
            eased(tops(frames, 1), `${leave}, the parents below`)
            if (!last)
              together(
                heights(frames, 0),
                tops(frames, 1),
                'the card and what is below it'
              )
            expect(pressed, 'a press on the leaving row').equals(
              'what is behind or over it'
            )
            await sheetGone(web)
          }
          // Its other parent, the league, stays: left first, it would take
          // the division, which is in it, along.
          const parent = opened.division
          await near(web, `Leave ${parent}`)
          await web.m.mockNetwork({
            url: '*/api/v1/parent-previews',
            response: {
              status: 409,
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ code: 'conflict', message: REFUSED })
            }
          })
          const refused = await easing(
            ctx,
            web,
            'review-refused',
            async () => {
              await tap(web, `Leave ${parent}`)
              await contains(web, REFUSED)
            },
            { views: [LINE] }
          )
          eased(heights(refused.frames, 0), 'the refused review’s line')
          faded(refused.frames, 0, 'the refused review’s line')
          await web.m.clearNetworkMocks()
          const again = await easing(
            ctx,
            web,
            'review-asked-again',
            async () => {
              await tap(web, `Leave ${parent}`)
              await contains(web, `will no longer manage ${opened.team}`)
            },
            { views: [LINE] }
          )
          eased(heights(again.frames, 0), 'the line asked again')
          const left = await easing(
            ctx,
            web,
            'parent-left',
            async () => {
              await leaveParent(web, parent)
            },
            { views: [PARENTS_CARD, SHEET] }
          )
          eased(heights(left.frames, 0), 'the parents’ card')
          // The sheet goes down, and out of the window.
          const down = left.frames.flatMap(({ views }) =>
            views[1].height > 0 ? [views[1].top] : []
          )
          expect(new Set(down).size, 'the sheet slides').above(4)
          expect(Math.max(...down)).above(down[0] + 100)
          await sheetGone(web)
        }
      )
      expect(video.file).not.equals('')
      await ctx.checkpoint('all-left', {
        readBack: async () => {
          for (const { id } of names)
            expect(await active(ctx, id, ids.teamA)).equals(false)
          expect(await active(ctx, ids.divisionA, ids.standaloneTeam)).equals(
            true
          )
          expect(await parents(opened, ids.teamA)).lengthOf(1)
        }
      })

      await go(
        opened,
        web,
        `/groups/division/${ids.divisionA}/settings`,
        'PARTICIPATING TEAMS'
      )
      const end = `End participation for ${opened.long}`
      await near(web, end)
      await tap(web, end)
      await contains(web, `End participation for ${opened.long} in`)
      await web.m.waitForAnimationToEnd({ timeout: 3000 })
      const ended = await easing(
        ctx,
        web,
        'team-ended',
        async () => {
          await tap(web, 'Confirm end participation')
        },
        { views: [TEAMS], press: button(end) }
      )
      eased(heights(ended.frames, 0), 'the participating teams’ card')
      expect(ended.pressed).equals('what is behind or over it')
      await sheetGone(web)

      // What comes: a page that reads its group again after a name is saved.
      const second = await openAs(ctx, opened, 'admin', TALL)
      await go(opened, second, settings, 'PARENT ORGANIZATIONS')
      for (const [index, { id }] of names.entries()) {
        await fill(
          second,
          'Name',
          opened.team.replace('Wolves', index === 0 ? 'Wolven' : 'Wolver')
        )
        const came = await easing(
          ctx,
          second,
          index === 0 ? 'first-division-comes' : 'division-comes',
          async () => {
            await putBack(ctx, second, id, ids.teamA)
            await contains(second, 'DIVISION PARTICIPATIONS')
          },
          {
            views: [index === 0 ? SECTION : CARD, PARENTS],
            besides: [/^(?!Leave|Division|Parent)/i]
          }
        )
        eased(heights(came.frames, 0), 'the list that grows')
        eased(tops(came.frames, 1), 'the parents pushed down')
      }
    },
    'left-row-fades': async ctx => {
      // The same with Reduce Motion on.
      const calm = await rows(ctx, TALL, true)
      const { web: still } = calm
      await go(
        calm,
        still,
        `/groups/team/${calm.ids.teamA}/settings`,
        'PARENT ORGANIZATIONS'
      )
      const confirm = '[data-testid="confirm-division-departure"]'
      const calmName = calm.division
      await tap(still, `Leave division ${calmName}`)
      await contains(still, `Leave ${calmName}?`)
      await pause(600)
      const gone = await easing(
        ctx,
        still,
        'reduced-division-left',
        async () => {
          await still.m.tapOn({ css: confirm, timeout: 15000 })
        },
        { views: [CARD, PARENTS], reducedMotion: true }
      )
      faded(gone.frames, 1, 'Parent Organizations')
      await sheetGone(still)
      // The old name's letters: a wider name would wrap, and move the page.
      await fill(still, 'Name', calm.team.replace('Wolves', 'Wovles'))
      const back = await easing(
        ctx,
        still,
        'reduced-division-comes',
        async () => {
          await putBack(ctx, still, calm.ids.divisionA, calm.ids.teamA)
          await still.web.waitFor(
            (css: string) => document.querySelector(css) !== null,
            { timeout: 15000 },
            button(`Leave division ${calmName}`)
          )
        },
        {
          views: [CARD, PARENTS],
          reducedMotion: true,
          besides: [/^(?!Leave|Division|Parent)/i]
        }
      )
      faded(back.frames, 1, 'Parent Organizations')
      const calmParent = calm.division
      await near(still, `Leave ${calmParent}`)
      await still.m.mockNetwork({
        url: '*/api/v1/parent-previews',
        response: {
          status: 409,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code: 'conflict', message: REFUSED })
        }
      })
      const line = await easing(
        ctx,
        still,
        'reduced-review-refused',
        async () => {
          await tap(still, `Leave ${calmParent}`)
          await contains(still, REFUSED)
        },
        { views: [LINE], reducedMotion: true }
      )
      faded(line.frames, 0, 'the refused review’s line')
      await still.m.clearNetworkMocks()
      await tap(still, `Leave ${calmParent}`)
      await contains(still, 'will no longer manage')
      await pause(600)
      const parentGone = await easing(
        ctx,
        still,
        'reduced-parent-left',
        async () => {
          await leaveParent(still, calmParent)
        },
        { views: [SHEET], reducedMotion: true }
      )
      faded(parentGone.frames, 0, 'the sheet')
      const places = parentGone.frames.flatMap(({ views }) =>
        views[0].height > 0 ? [views[0].top] : []
      )
      expect(Math.max(...places) - Math.min(...places)).at.most(1)
      await sheetGone(still)
      await ctx.checkpoint('reduced-left', {
        readBack: async () => {
          expect(await parents(calm, calm.ids.teamA)).lengthOf(1)
          expect(await active(ctx, calm.ids.divisionA, calm.ids.teamA)).equals(
            true
          )
        }
      })
    },
    'parent-review-cancel': async ctx => {
      const opened = await openSettings(ctx, { size: PHONE })
      const { web, ids, nonce } = opened
      const team = `Bluebirds ${nonce}`
      const league = `Harbor League ${nonce}`
      await sql(ctx, 'update teams set name = $2 where id = $1', [
        ids.teamA,
        team
      ])
      await sql(ctx, 'update leagues set name = $2 where id = $1', [
        ids.leagueA,
        league
      ])
      await go(
        opened,
        web,
        `/groups/team/${ids.teamA}/settings`,
        'TEAM DETAILS'
      )
      await web.m.scrollUntilVisible({
        element: { text: literal(`Leave ${league}`) }
      })
      await tap(web, `Leave ${league}`)
      await contains(web, `will no longer manage ${team}`)
      await ctx.checkpoint('parent-cancel', {
        expect: [{ text: `.*${literal(`will no longer manage ${team}`)}.*` }]
      })
      // The review's Cancel, centred on the phone's width and in the secondary blue.
      const cancel = await evaluate(
        web,
        (css: string) => {
          const node = document.querySelector(css)!
          const r = node.getBoundingClientRect()
          const text =
            node.firstElementChild == null ? node : node.firstElementChild
          return {
            center: r.x + r.width / 2,
            color: getComputedStyle(text).color
          }
        },
        '[aria-label="Cancel"]'
      )
      expect(Math.abs(cancel.center - PHONE.width / 2)).lessThan(2)
      expect(cancel.color).equals(CANCEL_BLUE)
      await tap(web, 'Cancel')
      await contains(web, 'TEAM DETAILS')
      expect(await labelled(web, `Leave ${league}`)).equals(true)
    }
  }
})
