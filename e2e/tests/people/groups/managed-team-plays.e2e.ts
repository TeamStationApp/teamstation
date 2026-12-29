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
import {
  answer,
  type Api,
  apiAs,
  type CreationPage,
  openPage,
  rows
} from '../../../rigs/people/creationWeb'
import { containing } from '../../../rigs/people/creationWebLogic'

/**
 * A team a division manages plays in that division, however the management is
 * added. On the `league-pair` world, whose two Demo League A divisions are
 * put in one season: a team made in one is listed, and drafted for, at once;
 * one linked to it plays there; and one that plays in the season's other
 * division is refused by name until the same batch takes it out of there.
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
  const sampled = motionPage(page.m)
  const flags: string[] = []
  /** Makes a change, and keeps what its motion check flags. */
  const moves = async (
    label: string,
    act: () => Promise<void>
  ): Promise<void> => {
    const report = await checkMotion(sampled, label, act, {
      dir: ctx.artifact('motion'),
      strip: false
    })
    expect(report.changed, `${label}: something moved`).equals(true)
    flags.push(...report.flags.map(flag => `${label}: ${flag.detail}`))
  }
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

export default defineHarness({
  id: 'people/groups/managed-team-plays',
  title:
    'A team a division manages plays in it, and one that plays elsewhere in the season is refused by name',
  kind: 'e2e',
  covers: [
    'src/app/screens/CreateGroupScreen.tsx',
    'src/app/screens/DivisionPresentation.tsx',
    'src/app/screens/GroupLinkScreen.tsx',
    'src/app/screens/ParticipationList.tsx',
    'src/server/drafts/setup.ts',
    'src/server/groups/createGroup.ts',
    'src/server/groups/participation.ts',
    'src/server/groups/relationships.ts',
    'src/server/groups/requests.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: ['api-500', 'wrong-data', 'not-saved', 'hidden-element'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'create-and-draft': createAndDraft,
    'link-existing': linkExisting
  }
})
