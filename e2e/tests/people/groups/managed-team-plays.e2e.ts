import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { checkMotion } from '../../../core/motion'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { motionPage } from '../../../rigs/app/motionPage'
import {
  add,
  addedIs,
  saveIs,
  search
} from '../../../rigs/league/assessmentPeople'
import { dialogClosing } from '../../../rigs/league/draftMotion'
import {
  answer,
  type Api,
  apiAs,
  type CreationPage,
  openPage,
  rows
} from '../../../rigs/people/creationWeb'
import { containing } from '../../../rigs/people/creationWebLogic'
import { insertRows } from '../../../rigs/search/resultLines'
import { stackSql } from '../../../rigs/umpires/seed'

/**
 * A team a division manages plays in that division, however the management is
 * added. On the `league-pair` world, whose two Demo League A divisions are
 * put in one season: a team made in one is listed, and drafted for, at once;
 * one linked to it plays there; and one that plays in the season's other
 * division is refused by name until the same batch takes it out of there.
 * Ending its participation, from either side, ends the management with it,
 * unless the team would have no administrator left.
 */

const WORLD = 'league-pair'
const WINDOW = { width: 1280, height: 800 }

interface Season {
  world: FixtureManifest
  /** The API as the league's administrator. */
  api: Api
  seasonId: string
}

/** The world, with Demo Regular and Demo Playoffs in one new season. */
async function seasonOf(ctx: HarnessContext): Promise<Season> {
  const world = await ctx.fixture(WORLD)
  const { ids, nonce } = world
  const api = await apiAs(ctx, world.accounts.leagueAdmin)
  const season = await answer<{ id: string }>(
    await api('POST', '/seasons', {
      leagueId: ids.leagueA,
      name: `Demo Spring ${nonce}`,
      startsOn: ids.divisionStartsOn,
      endsOn: ids.divisionEndsOn,
      timezone: 'UTC',
      idempotencyKey: `managed-season-${nonce}`
    }),
    201,
    'Creating the season'
  )
  for (const division of [ids.divisionA, ids.playoffs])
    await answer(
      await api('PUT', `/groups/division/${division}`, {
        seasonId: season.id
      }),
      200,
      'Putting a division in the season'
    )
  return { world, api, seasonId: season.id }
}

/** The divisions `team` plays in, and those that manage it, sorted. */
async function divisionsOf(
  ctx: HarnessContext,
  team: string
): Promise<{ plays: string[]; managed: string[] }> {
  const read = async (text: string): Promise<string[]> =>
    (await rows(ctx, text, [team])).map(row => String(row.division_id)).sort()
  return {
    plays: await read(
      'SELECT division_id FROM division_teams WHERE team_id = $1 AND active'
    ),
    managed: await read(
      'SELECT division_id FROM division_team_parents WHERE team_id = $1'
    )
  }
}

/** Waits for a division's settings to list `name` under Participating teams, or not. */
async function participates(
  page: CreationPage,
  division: string,
  name: string,
  listed: boolean
): Promise<void> {
  await page.go(`/groups/division/${division}/settings`)
  await page.text('Division settings')
  const row = `[data-testid="participating-teams-list"] [aria-label="End participation for ${name}"]`
  if (listed) await page.present(row)
  else await page.gone(row)
}

async function createAndDraft(ctx: HarnessContext): Promise<void> {
  const { world, api, seasonId } = await seasonOf(ctx)
  const { ids, nonce } = world
  const name = `Demo Larks ${nonce}`
  const page = await openPage(ctx, 'leagueAdmin', {}, WINDOW)
  try {
    await page.go(`/groups/division/${ids.playoffs}`)
    await page.press('Teams', 'tab')
    await page.press('Create team')
    await page.press('Team')
    await page.fill('Team name', name)
    await page.press('Continue')
    await page.press('Continue')
    await page.press('Use initials')
    await page.press('Create Team')
    await page.waitPath(path => !path.includes('/create'), 'the team to save')
    const [team] = await rows(ctx, 'SELECT id FROM teams WHERE name = $1', [
      name
    ])
    const id = String(team.id)

    await participates(page, ids.playoffs, name, true)
    await ctx.checkpoint(
      'created-team-listed',
      {
        expect: [{ text: containing(`End participation for ${name}`) }],
        readBack: async () => {
          expect(await divisionsOf(ctx, id)).deep.equals({
            plays: [ids.playoffs],
            managed: [ids.playoffs]
          })
        }
      },
      page.m
    )
    await page.m.scrollUntilVisible({
      element: { css: '[data-testid="participating-teams-list"]' },
      centerElement: true,
      timeout: 20000
    })
    await page.m.waitForAnimationToEnd()
    await page.m.takeScreenshot(ctx.artifact('created-team-after.png'))

    // With no games yet, it is one of the division's unscheduled teams.
    await page.go(`/groups/division/${ids.playoffs}?tab=teams`)
    await page.text('Unscheduled')
    await page.text(name)
    await ctx.checkpoint(
      'created-team-unscheduled',
      {
        expect: [
          { text: containing('Unscheduled') },
          { text: containing(name) }
        ]
      },
      page.m
    )

    const draft = `managed-draft-${nonce}`
    await answer(
      await api('POST', `/leagues/${ids.leagueA}/drafts`, {
        id: draft,
        name: 'Demo draft',
        seasonId
      }),
      201,
      'Creating the draft'
    )
    await page.go(`/groups/league/${ids.leagueA}/drafts/${draft}`)
    await page.press('Add teams')
    await search(page.web, 'Search teams', name)
    await add(page.web, name)
    await saveIs(page.web, true)
    await page.press('Save')
    await page.present(
      `[data-scene-role="top"] [data-testid="draft-team-row-${id}"]`
    )
    await ctx.checkpoint(
      'created-team-drafts',
      {
        expect: [{ text: containing(name) }],
        readBack: async () => {
          expect(
            await rows(
              ctx,
              'SELECT team_id FROM draft_teams WHERE draft_id = $1',
              [draft]
            )
          ).deep.equals([{ team_id: id }])
        }
      },
      page.m
    )
    await page.press('Add teams')
    await addedIs(page.web, name, true)
  } finally {
    await page.close()
  }
}

/** Opens `division`'s "Team this division manages" and finds `name` there. */
async function findManaged(
  page: CreationPage,
  division: string,
  name: string
): Promise<void> {
  await page.go(`/groups/division/${division}?tab=teams`)
  await page.press('Add team')
  await page.press('Team this division manages')
  await page.fill('Search by name or city', name)
  await page.present(`[aria-label="Choose ${name}"]`)
}

/** A page's changes, each sampled, and what their motion checks flagged. */
function movesOf(
  ctx: HarnessContext,
  page: CreationPage
): {
  flags: string[]
  /** `ignore`: what the step moves that is known and accepted elsewhere. */
  moves: (
    label: string,
    act: () => Promise<void>,
    ignore?: Array<string | RegExp>
  ) => Promise<void>
} {
  const sampled = motionPage(page.m)
  const flags: string[] = []
  return {
    flags,
    moves: async (label, act, ignore) => {
      const report = await checkMotion(sampled, label, act, {
        dir: ctx.artifact('motion'),
        strip: false,
        ignore
      })
      expect(report.changed, `${label}: something moved`).equals(true)
      flags.push(...report.flags.map(flag => `${label}: ${flag.detail}`))
    }
  }
}

async function linkExisting(ctx: HarnessContext): Promise<void> {
  const { world, api } = await seasonOf(ctx)
  const { ids, nonce } = world
  const { teamA, teamAName, divisionA, divisionAName } = ids
  const { playoffs, playoffsName } = ids
  const free = `Demo Larks ${nonce}`
  const { id: freeId } = await answer<{ id: string }>(
    await api('POST', '/teams', {
      name: free,
      locality: {
        city: ids.city,
        region: ids.region,
        country: 'US',
        placeId: null,
        timezone: 'UTC'
      },
      parent: { kind: 'league', id: ids.leagueA },
      idempotencyKey: `managed-free-${nonce}`
    }),
    201,
    'Creating the team that plays nowhere'
  )
  const page = await openPage(ctx, 'leagueAdmin', {}, WINDOW)
  const { flags, moves } = movesOf(ctx, page)
  try {
    // A team that plays nowhere: the review says it also plays there.
    const joins = `${free} also plays in ${playoffsName}.`
    await findManaged(page, playoffs, free)
    await page.press(`Choose ${free}`)
    await page.text(joins)
    await page.text('You can approve every affected group')
    await ctx.checkpoint(
      'link-review',
      { expect: [{ text: containing(joins) }] },
      page.m
    )
    await page.m.waitForAnimationToEnd()
    await page.m.takeScreenshot(ctx.artifact('link-review-after.png'))
    await page.press('Save')
    await page.waitPath(path => !path.includes('/link'), 'the link to save')
    await participates(page, playoffs, free, true)
    await ctx.checkpoint(
      'linked-team-listed',
      {
        expect: [{ text: containing(`End participation for ${free}`) }],
        readBack: async () => {
          expect(await divisionsOf(ctx, freeId)).deep.equals({
            plays: [playoffs],
            managed: [playoffs]
          })
        }
      },
      page.m
    )

    // One that plays in the season's other division is refused by name.
    const refusal = `${teamAName} already plays in ${divisionAName} this season`
    const leaves = `${teamAName} stops playing in ${divisionAName}.`
    await findManaged(page, playoffs, teamAName)
    await recordScreen(
      page.m,
      ctx.artifact('.'),
      'link-review-refusal',
      async () => {
        await moves('the refusal grows in below the review', async () => {
          await page.press(`Choose ${teamAName}`)
          await page.text(refusal)
        })
        await ctx.checkpoint(
          'link-refused',
          {
            expect: [{ text: containing(refusal) }],
            readBack: async () => {
              expect(await divisionsOf(ctx, teamA)).deep.equals({
                plays: [divisionA],
                managed: [divisionA]
              })
            }
          },
          page.m
        )

        // The same batch takes it out of the other division.
        await moves('the refusal closes as a change is added', async () => {
          await page.press('Add another parent change')
          await page.text('Add an explicit parent change')
          await page.textGone(refusal)
        })
        await page.press('Remove parent')
        await page.fill('Search additional group', teamAName)
        await moves('the parent choices take the child ones', async () => {
          await page.press(`Choose change ${teamAName}`)
          await page.text(`Choose the parent for ${teamAName}.`)
        })
        await page.press('Find a division parent')
        await page.fill('Search additional group', divisionAName)
        await page.press(`Choose change ${divisionAName}`)
        await page.text('Remove change 2')
        await moves('the review grows in as it answers', async () => {
          await page.press('Review all parent changes')
          await page.text(leaves)
        })
      }
    )
    await page.text(`${teamAName} also plays in ${playoffsName}.`)
    await ctx.checkpoint(
      'move-review',
      {
        expect: [
          { text: containing(leaves) },
          { text: containing(`${teamAName} also plays in ${playoffsName}.`) },
          { text: containing(refusal), absent: true }
        ]
      },
      page.m
    )
    await page.press('Save')
    await page.waitPath(path => !path.includes('/link'), 'the move to save')
    await participates(page, divisionA, teamAName, false)
    await participates(page, playoffs, teamAName, true)
    await ctx.checkpoint(
      'moved-team-listed',
      {
        expect: [{ text: containing(`End participation for ${teamAName}`) }],
        readBack: async () => {
          expect(await divisionsOf(ctx, teamA)).deep.equals({
            plays: [playoffs],
            managed: [playoffs]
          })
        }
      },
      page.m
    )
    expect(flags, 'motion flags').deep.equals([])
  } finally {
    await page.close()
  }
}

/**
 * Holds a whole settings page. In a shorter one, scrolled to its end, the
 * browser moves the page down as a section closes and shortens it, which
 * would be judged as the rows' own motion.
 */
const TALL = { width: 1280, height: 1600 }
const LEAVE_SHEET = '[aria-label="Leave division"]'
const REVIEW = '[aria-label="Review relationship changes"]'
const PARTICIPATIONS = '[data-testid="division-participations"]'
const PARENTS = '[data-testid="parent-organizations"]'
/**
 * React Native for Web names a modal's own box only while it is up; the sheet
 * in it is what is drawn.
 */
const MODAL = ['[dialog]']

/** A row of a card of the settings on top, by its action's name. */
const rowIn = (card: string, action: string): string =>
  `[data-scene-role="top"] ${card} [aria-label="${action}"]`

async function endBoth(ctx: HarnessContext): Promise<void> {
  const { world, api } = await seasonOf(ctx)
  const { ids, nonce, accounts } = world
  const { teamA, teamAName, divisionA, divisionAName } = ids
  const { leagueAName, playoffs, playoffsName } = ids
  /** A team the division manages, made by the administrator `make` acts as. */
  const managedBy = async (
    make: Api,
    division: string,
    name: string
  ): Promise<string> =>
    (
      await answer<{ id: string }>(
        await make('POST', '/teams', {
          name,
          locality: {
            city: ids.city,
            region: ids.region,
            country: 'US',
            placeId: null,
            timezone: 'UTC'
          },
          parent: { kind: 'division', id: division },
          idempotencyKey: `managed-by-${name.replace(/\W+/g, '-')}`
        }),
        201,
        'Creating a team the division manages'
      )
    ).id
  const larks = `Demo Larks ${nonce}`
  const finches = `Demo Finches ${nonce}`
  const larksId = await managedBy(api, playoffs, larks)
  const finchesId = await managedBy(
    await apiAs(ctx, accounts.standaloneAdmin),
    ids.standaloneDivision,
    finches
  )
  const game = `managed-game-${nonce}`
  await insertRows(stackSql(ctx), 'games', [
    {
      id: game,
      home_team_id: teamA,
      away_team_id: ids.teamB,
      division_id: divisionA,
      start_at: `${ids.divisionStartsOn}T19:00:00Z`,
      status: 'scheduled'
    }
  ])

  const page = await openPage(ctx, 'leagueAdmin', {}, TALL)
  try {
    const { flags, moves } = movesOf(ctx, page)
    const leave = rowIn(PARTICIPATIONS, `Leave division ${divisionAName}`)
    const parent = rowIn(PARENTS, `Leave ${divisionAName}`)
    const hint =
      'Leaving a division that manages the team also ends its management. Scheduled games stay as they are.'
    const ends = `${divisionAName} also stops managing ${teamAName}, and its administrators lose their access to the team. Scheduled games stay as they are.`
    await page.go(`/groups/team/${teamA}/settings`)
    await page.present(leave)
    await page.present(parent)
    await page.text(hint)
    await page.m.scrollUntilVisible({
      element: { css: parent },
      timeout: 20000
    })
    await page.m.waitForAnimationToEnd()

    // The review of leaving a parent slides up, and back down on Cancel.
    await recordScreen(page.m, ctx.artifact('.'), 'leave-parent', async () => {
      await moves(
        'the review slides up',
        async () => {
          await page.press(`Leave ${leagueAName}`)
          await page.present(REVIEW)
        },
        MODAL
      )
      await moves(
        'the review slides back down',
        async () => {
          await page.press('Cancel')
          await page.gone(REVIEW)
        },
        MODAL
      )
    })

    await recordScreen(
      page.m,
      ctx.artifact('.'),
      'end-participation',
      async () => {
        await moves(
          'the confirmation slides up',
          async () => {
            await page.press(`Leave division ${divisionAName}`)
            await page.present(LEAVE_SHEET)
          },
          MODAL
        )
        await page.text(ends)
        await ctx.checkpoint(
          'end-management-asked',
          {
            expect: [{ text: containing(ends) }],
            readBack: async () => {
              expect(await divisionsOf(ctx, teamA)).deep.equals({
                plays: [divisionA],
                managed: [divisionA]
              })
            }
          },
          page.m
        )
        await page.m.takeScreenshot(ctx.artifact('end-participation-after.png'))
        // The confirm button and the parent row's button have one label. The
        // row's name and its card are still judged as it closes.
        await moves(
          'the sheet slides down as both rows close',
          async () => {
            await page.m.tapOn({
              css: '[data-testid="confirm-division-departure"]'
            })
            await page.gone(leave)
            await page.gone(parent)
            await page.gone(LEAVE_SHEET)
          },
          dialogClosing(`Leave ${divisionAName}`)
        )
      }
    )
    await page.gone(PARTICIPATIONS)
    await page.present(rowIn(PARENTS, `Leave ${leagueAName}`))
    await ctx.checkpoint(
      'both-ended',
      {
        expect: [
          { text: containing('Parent Organizations') },
          { text: containing('Division Participations'), absent: true }
        ],
        readBack: async () => {
          expect(await divisionsOf(ctx, teamA)).deep.equals({
            plays: [],
            managed: []
          })
          expect(
            await rows(ctx, 'SELECT status FROM games WHERE id = $1', [game])
          ).deep.equals([{ status: 'scheduled' }])
        }
      },
      page.m
    )
    await page.go(`/groups/team/${teamA}?tab=schedule`)
    await page.text(ids.teamBName)
    await ctx.checkpoint(
      'game-still-scheduled',
      { expect: [{ text: containing(ids.teamBName) }] },
      page.m
    )
    expect(flags, 'motion flags').deep.equals([])
  } finally {
    await page.close()
  }

  // From the division's side, whose last managed team it is.
  const division = await openPage(ctx, 'leagueAdmin', {}, TALL)
  try {
    const { flags, moves } = movesOf(ctx, division)
    await participates(division, playoffs, larks, true)
    await division.m.scrollUntilVisible({
      element: { css: '[data-testid="participating-teams-list"]' },
      centerElement: true,
      timeout: 20000
    })
    await moves(
      'the division’s confirmation slides up',
      async () => {
        await division.press(`End participation for ${larks}`)
        await division.present('[data-testid="confirm-participation-end"]')
      },
      MODAL
    )
    await division.text(`${playoffsName} also stops managing ${larks}`)
    await moves(
      'the last row closes with its section',
      async () => {
        await division.m.tapOn({
          css: '[data-testid="confirm-participation-end"]'
        })
        await division.gone('[data-testid="participating-teams"]')
        await division.gone('[data-testid="confirm-participation-end"]')
      },
      dialogClosing('End participation')
    )
    await division.go(`/groups/team/${larksId}/settings`)
    await division.present(rowIn(PARENTS, `Leave ${leagueAName}`))
    await division.gone(PARTICIPATIONS)
    await division.gone(rowIn(PARENTS, `Leave ${playoffsName}`))
    await ctx.checkpoint(
      'ended-from-the-division',
      {
        expect: [
          { text: containing('Parent Organizations') },
          { text: containing('Division Participations'), absent: true }
        ],
        readBack: async () => {
          expect(await divisionsOf(ctx, larksId)).deep.equals({
            plays: [],
            managed: []
          })
        }
      },
      division.m
    )
    expect(flags, 'motion flags of the division’s side').deep.equals([])
  } finally {
    await division.close()
  }

  // The division's administrators are the only ones the Finches have.
  const last = await openPage(ctx, 'standaloneAdmin', {}, TALL)
  try {
    const { flags, moves } = movesOf(ctx, last)
    const division = ids.standaloneDivisionName
    const leave = rowIn(PARTICIPATIONS, `Leave division ${division}`)
    const refusal =
      'This change leaves the team with no administrator, because its parent link carried their authority. Add a direct administrator to the team first.'
    await last.go(`/groups/team/${finchesId}/settings`)
    await last.present(leave)
    await last.press(`Leave division ${division}`)
    await last.present(LEAVE_SHEET)
    await moves(
      'the refusal grows in in the sheet',
      async () => {
        await last.m.tapOn({
          css: '[data-testid="confirm-division-departure"]'
        })
        await last.text(refusal)
      },
      dialogClosing(`Leave ${division}`)
    )
    await ctx.checkpoint(
      'last-administrator-kept',
      {
        expect: [{ text: containing(refusal) }],
        readBack: async () => {
          expect(await divisionsOf(ctx, finchesId)).deep.equals({
            plays: [ids.standaloneDivision],
            managed: [ids.standaloneDivision]
          })
        }
      },
      last.m
    )
    await last.press('Cancel')
    await last.gone(LEAVE_SHEET)
    await last.present(leave)
    await last.present(rowIn(PARENTS, `Leave ${division}`))
    expect(flags, 'motion flags of the refusal').deep.equals([])
  } finally {
    await last.close()
  }
}

export default defineHarness({
  id: 'people/groups/managed-team-plays',
  title:
    'A team a division manages plays in it, one that plays elsewhere in the season is refused by name, and leaving ends both',
  kind: 'e2e',
  covers: [
    'src/app/components/BreakParentSheet.tsx',
    'src/app/screens/CreateGroupScreen.tsx',
    'src/app/screens/DivisionParticipations.tsx',
    'src/app/screens/DivisionPresentation.tsx',
    'src/app/screens/GroupLinkScreen.tsx',
    'src/app/screens/ParentOrganizations.tsx',
    'src/app/screens/ParticipationList.tsx',
    'src/app/screens/useBreakParent.tsx',
    'src/server/drafts/setup.ts',
    'src/server/groups/createGroup.ts',
    'src/server/groups/participation.ts',
    'src/server/groups/relationships.ts',
    'src/server/groups/requests.ts',
    'src/server/routes/groups.ts'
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
  faults: ['api-500', 'wrong-data', 'not-saved', 'hidden-element'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'create-and-draft': createAndDraft,
    'link-existing': linkExisting,
    'end-both': endBoth
  }
})
