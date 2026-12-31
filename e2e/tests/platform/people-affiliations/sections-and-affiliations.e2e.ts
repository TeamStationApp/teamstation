import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { makeId } from '../../../../src/common/ids'
import type { FixtureManifest } from '../../../core/fixtures'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { recordPage } from '../../../core/video'
import { pickPhotoFile } from '../../../rigs/app-shell/creationSteps'
import { overlayScrollbars } from '../../../rigs/motionSession'
import { scriptLiteral } from '../../../rigs/pageScript'
import { atRowTop, pillBesideCount } from '../../../rigs/platform/geometry'
import {
  focusBefore,
  focusedLabel,
  holdReads,
  letGo,
  letGoOncePressed,
  opened,
  untilHeld,
  watchFocus
} from '../../../rigs/platform/heldList'
import {
  bodyText,
  byLabel,
  exactly,
  location,
  openPath,
  signedInBrowser,
  stackSql,
  tapNamed,
  waitForLocation,
  waitForText,
  worldGolden
} from '../../../rigs/platform/nodeActivity'
import {
  affiliationsBelowAddEmail,
  affiliationsInView,
  affiliationsText,
  type BadgeRow,
  badgeRows,
  centreAffiliations,
  hasLabel,
  leafCount,
  peoplePath,
  pillAndCount,
  playerRowLabel,
  scrollToLeaf,
  sectionCount,
  signedInAt,
  switchesOf
} from '../../../rigs/platform/peopleSections'
import {
  badgeProblem,
  easeProblem,
  lineProblem,
  pictureProblem,
  rowSeries,
  type RowsFrame,
  slideProblem,
  slidTops,
  slideStart,
  steadyProblem,
  watchRows
} from '../../../rigs/platform/rowFrames'

/**
 * The People sections of a league, a division and a team, with their Add
 * Staff, Add Spectator and Add Player actions, and the Affiliations section
 * of a person's account (`people-affiliations` world on the group tree).
 * Groups are named `<name> <nonce>`, so each scenario reads its own world.
 * The People lists are pictured without a scrollbar (`overlayScrollbars`),
 * which not every Mason browser draws.
 */

const WORLD = 'people-affiliations'
const ADDS = ['Add Admin', 'Add Staff', 'Add Spectator', 'Add Player']

/** The world, and its groups' names under its nonce. */
async function seed(ctx: HarnessContext): Promise<{
  world: FixtureManifest
  name: (base: string) => string
}> {
  const world = await ctx.fixture(WORLD)
  return { world, name: base => `${base} ${world.nonce}` }
}

/** Scrolls the leaf reading exactly `text` to just below the page's top bar. */
async function scrollBelowBar(web: WebSession, text: string): Promise<void> {
  await web.m.evalBrowserScript({
    script: `const node = [...document.querySelectorAll('*')].find(candidate =>
        candidate.childElementCount === 0 &&
        candidate.textContent === ${scriptLiteral(text)})
      if (node !== undefined) {
        node.style.scrollMarginTop = '80px'
        node.scrollIntoView({ block: 'start' })
      }
      return true`
  })
}

/** A row's inset, the app's `cardContentInsetRem`: where its content starts. */
const ROW_INSET = 16

/** Gives a person of the world another name, as the lists read it. */
async function rename(
  ctx: HarnessContext,
  userId: string,
  first: string,
  last: string
): Promise<void> {
  await stackSql(
    ctx,
    'update users set first_name = $2, last_name = $3, display_name = $4 where id = $1',
    [userId, first, last, `${first} ${last}`]
  )
}

/** The row of `title` among the rows with a badge reading `label`. */
async function badgeRowOf(
  web: WebSession,
  label: string,
  title: string
): Promise<BadgeRow> {
  const rows = await badgeRows(web, label)
  const row = rows.find(each => each.title === title)
  expect(row, `${title}'s row, with a ${label} badge`).not.equals(undefined)
  return row!
}

/** The badge is under the name, from the name's left edge, and whole. */
function expectBadgeUnder({ title, name, badge, badgeCut }: BadgeRow): void {
  expect(badge.top, `${title}'s badge, below the name`).gte(
    name.top + name.height
  )
  expect(badge.left, `${title}'s badge, from the name's left edge`).closeTo(
    name.left,
    1
  )
  expect(badgeCut, `${title}'s badge is cut`).equals(false)
}

/** The badge is at the row's upper right, right of the name, and whole. */
function expectBadgeBeside(found: BadgeRow): void {
  const { title, row, name, badge, badgeCut } = found
  expect(
    atRowTop(row, badge, { inset: ROW_INSET, label: `${title}'s badge` })
  ).equals(undefined)
  expect(badge.left, `${title}'s badge, right of the name`).gte(
    name.left + name.width
  )
  expect(badgeCut, `${title}'s badge is cut`).equals(false)
}

/** Longer than a row's slide, its change of height and its fade. */
const SETTLED_MS = 900

/** A section of the list by its heading, and the heading under it, if any. */
type Watched = readonly [heading: string, below: string | null]
const ADMINS: Watched = ['ADMINS', 'STAFF']

/**
 * Has the list read again while it shows, and answers each frame it drew of
 * a section meanwhile: opens Babe Ruth's profile over it, makes `change`, and
 * goes back, until the section's people are `names`, who may be nobody.
 */
async function readAgain(
  web: WebSession,
  [heading, below]: Watched,
  names: readonly string[],
  change: () => Promise<void>
): Promise<RowsFrame[]> {
  const path = (await location(web)).pathname
  await tapNamed(web, 'Babe Ruth')
  await waitForLocation(web, at => at.pathname !== path, 'the profile opens')
  await web.m.waitForAnimationToEnd()
  await change()
  const stop = await watchRows(web, heading, below)
  await web.m.back()
  try {
    await web.web.waitFor(
      (wanted: string) => {
        const page = window as unknown as { __rowFrames: RowsFrame[] }
        return page.__rowFrames
          .slice(-1)
          .some(last => last.rows.map(row => row.name).join() === wanted)
      },
      { timeout: 20_000 },
      names.join()
    )
  } finally {
    await new Promise(resolve => setTimeout(resolve, SETTLED_MS))
  }
  return await stop()
}

/** What `frames` say of a row's height, and of the heading under its section. */
const heightProblems = (
  frames: readonly RowsFrame[],
  name: string
): Array<string | undefined> => [
  easeProblem(`${name}'s row height`, rowSeries(frames, name, 'height')),
  belowProblem(frames)
]

/** What `frames` say of the heading under the section. */
const belowProblem = (frames: readonly RowsFrame[]): string | undefined =>
  easeProblem(
    'the heading under the section',
    frames.flatMap(({ below }) => (below == null ? [] : [below]))
  )

/** What they say of a section's card and add as one takes the other's place. */
const exchangeProblems = (
  frames: readonly RowsFrame[]
): Array<string | undefined> => [
  easeProblem(
    'the card',
    frames.map(frame => frame.card)
  ),
  easeProblem(
    'the add',
    frames.map(frame => frame.add)
  )
]

/** Every name in every frame, at its own height: none is drawn squashed. */
const nameProblem = (frames: readonly RowsFrame[]): string | undefined =>
  steadyProblem(
    'a name’s height',
    frames.flatMap(frame => frame.rows.map(row => row.nameHeight))
  )

/** What `frames` say of two rows that change places as one changes height. */
const tradeProblems = (
  frames: readonly RowsFrame[],
  changed: string
): Array<string | undefined> => [
  ...heightProblems(frames, changed),
  ...[changed, 'Babe Ruth'].flatMap(name => [
    slideProblem(frames, name),
    easeProblem(`${name}'s row top`, slidTops(frames, name))
  ]),
  nameProblem(frames),
  ...photoProblems(frames, [changed, 'Babe Ruth']),
  lineProblem(frames, 'id')
]

/** Each of these people's photos is drawn in every frame. */
const photoProblems = (
  frames: readonly RowsFrame[],
  names: readonly string[]
): Array<string | undefined> => names.map(name => pictureProblem(frames, name))

/** A small WebP photo, as `src/test/accountHarness.ts`'s `accountTestPicture`. */
const PHOTO_WEBP = 'UklGRhwAAABXRUJQVlA4TBAAAAAvD8ADAAcQ/etf/wMR0f8A'

/** Gives the person signed in on `web` a photo, on their Account screen. */
async function addPhoto(ctx: HarnessContext, web: WebSession): Promise<void> {
  const photo = ctx.artifact('face.webp')
  writeFileSync(photo, Buffer.from(PHOTO_WEBP, 'base64'))
  await openPath(ctx, web, '/account')
  await tapNamed(web, 'Add photo')
  await waitForText(web, 'Save photo')
  await pickPhotoFile(
    web,
    async () => {
      await tapNamed(web, 'Add Photo')
    },
    photo
  )
  await waitForText(web, 'Your photo is selected')
  await tapNamed(web, 'Save photo')
  await waitForText(web, 'Photo saved')
}

/** A pointer held longer than a held answer takes to be drawn and to settle. */
const PRESS_MS = 2500

export default defineHarness({
  id: 'platform/people-affiliations/sections-and-affiliations',
  title:
    'People sections list the right people with their adds beside the counts, and Affiliations list only direct places',
  kind: 'e2e',
  covers: [
    'src/app/components/PeopleList.tsx',
    'src/app/components/EasedRow.tsx',
    'src/app/components/slidesInSight.ts',
    'src/app/components/ListRow.tsx',
    'src/app/components/AffiliationList.tsx',
    'src/app/components/SectionHeader.tsx',
    'src/app/components/PersonAffiliationLine.tsx',
    'src/app/screens/AccountScreen.tsx',
    'src/server/routes/me.ts',
    'src/server/routes/teams.ts'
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
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'league-people-no-players': async ctx => {
      const { world } = await seed(ctx)
      const web = await signedInAt(
        ctx,
        'leagueAdmin',
        peoplePath('league', world.ids.leagueA),
        'ADMINS'
      )
      // A league's People lists its Admins and Staff only: its spectators,
      // families and followers are its divisions' and teams'.
      await waitForText(web, 'STAFF')
      await overlayScrollbars(web, async () => {
        await ctx.checkpoint('league-people', {
          expect: [
            { text: 'ADMINS' },
            { text: 'STAFF' },
            { text: 'SPECTATORS', absent: true },
            { text: 'FAMILY MEMBERS', absent: true },
            { text: 'FOLLOWERS', absent: true },
            { text: 'PLAYERS', absent: true }
          ],
          readBack: async () => {
            const text = await bodyText(web)
            for (const section of [
              'PLAYERS',
              'SPECTATORS',
              'FAMILY MEMBERS',
              'FOLLOWERS'
            ])
              expect(text, section).not.includes(section)
            expect(
              await leafCount(web, 'Mookie Betts'),
              'no row for Mookie'
            ).equals(0)
            expect(text).not.includes('Guardian of Mookie Betts')
          },
          golden: await worldGolden(web, world)
        })
      })
    },

    'division-people-staff': async ctx => {
      const { world, name } = await seed(ctx)
      const web = await signedInAt(
        ctx,
        'leagueAdmin',
        peoplePath('division', world.ids.divisionA),
        'ADMINS'
      )
      await waitForText(web, 'Tim Raines')
      await overlayScrollbars(web, async () => {
        await ctx.checkpoint('division-people', {
          expect: [{ text: 'Tim Raines' }, { text: 'PLAYERS', absent: true }],
          readBack: async () => {
            expect(await leafCount(web, 'Mookie Betts')).equals(0)
            expect(
              await hasLabel(web, `Add Staff to ${name('Demo Regular')}`)
            ).equals(true)
            // The league's administrator is one here too, and says so in a
            // badge at the row's upper right.
            const rows = await badgeRows(web, 'League admin')
            expect(rows, 'rows with a League admin badge').not.deep.equals([])
            for (const row of rows) expectBadgeBeside(row)
          },
          golden: await worldGolden(web, world)
        })
      })
    },

    /**
     * At 320 px a League admin badge goes under a name it does not fit
     * beside, and a name too long even for its own line is cut above its
     * whole badge. A row with a role line keeps its badge at the upper right
     * and cuts the name. At 402 px a badge that fits is beside its name.
     */
    'badge-under-name': async ctx => {
      const { world } = await seed(ctx)
      const { bystander, member } = world.accounts
      // Two longer names, given before anybody signs in and reads a list.
      await rename(ctx, bystander.userId, 'Vladimir', 'Guerrero')
      await rename(ctx, member.userId, 'Christian', 'Encarnacion-Strand')
      const divisionPeople = peoplePath('division', world.ids.divisionA)
      const web = await signedInBrowser(ctx, 'leagueAdmin', {
        width: 320,
        height: 874
      })
      await openPath(ctx, web, divisionPeople)
      await waitForText(web, 'Christian Encarnacion-Strand')
      // The picture holds the Admins and the Spectators.
      await scrollBelowBar(web, 'ADMINS')
      await web.m.waitForAnimationToEnd()
      await web.m.takeScreenshot({
        path: ctx.artifact('division-people-320.png')
      })
      await ctx.checkpoint('badges-under-names', {
        expect: [{ text: 'Babe Ruth' }, { text: 'Vladimir Guerrero' }],
        readBack: async () => {
          for (const title of ['Babe Ruth', 'Vladimir Guerrero']) {
            const found = await badgeRowOf(web, 'League admin', title)
            expectBadgeUnder(found)
            expect(found.nameCut, `${title} is cut`).equals(false)
            // A row of one line is 72 px tall.
            expect(found.row.height - 72, `${title}'s row, taller by`).within(
              8,
              14
            )
          }
          const longest = await badgeRowOf(
            web,
            'League spectator',
            'Christian Encarnacion-Strand'
          )
          expectBadgeUnder(longest)
          expect(longest.nameCut, 'the longest name is cut').equals(true)
        }
      })

      await openPath(ctx, web, peoplePath('team', world.ids.teamA))
      await waitForText(web, 'Tim Raines')
      await scrollBelowBar(web, 'STAFF')
      await web.m.waitForAnimationToEnd()
      await web.m.takeScreenshot({ path: ctx.artifact('team-people-320.png') })
      await ctx.checkpoint('badge-beside-role', {
        expect: [{ text: 'Coach · Scorekeeper' }],
        readBack: async () => {
          const found = await badgeRowOf(web, 'Division coach', 'Tim Raines')
          expectBadgeBeside(found)
          expect(found.nameCut, 'Tim Raines is cut').equals(true)
        }
      })

      const wider = await signedInBrowser(ctx, 'leagueAdmin', {
        width: 402,
        height: 874
      })
      await openPath(ctx, wider, divisionPeople)
      await waitForText(wider, 'Babe Ruth')
      await wider.m.waitForAnimationToEnd()
      await ctx.checkpoint(
        'badge-beside-name',
        {
          expect: [{ text: 'Babe Ruth' }],
          readBack: async () => {
            const found = await badgeRowOf(wider, 'League admin', 'Babe Ruth')
            expectBadgeBeside(found)
            expect(found.nameCut, 'Babe Ruth is cut').equals(false)
          }
        },
        wider.m
      )
    },

    /**
     * A division's Admins read again while they show, each change made with
     * SQL under a profile opened over the list, and every frame of the way
     * back recorded: a badge that goes from under a name to beside it, a row
     * that grows or shrinks as it moves up or down, and one that joins or
     * leaves. A section that loses its last person exchanges its card for its
     * add, and one that gets its first grows its header too. The frames are
     * kept as `row-frames.json`. Then the answer to a
     * read is held in the page, and comes with a row focused, or pressed.
     */
    'badge-moves-in-place': async ctx => {
      const { world } = await seed(ctx)
      const { bystander, leagueAdmin, member, newcomer } = world.accounts
      const { divisionA, leagueA, playoffs } = world.ids
      const size = { width: 402, height: 874 }
      const his = await signedInBrowser(ctx, 'bystander', size)
      await addPhoto(ctx, his)
      await his.close()
      // Only now: signing in looks for the name he was made with.
      await rename(ctx, bystander.userId, 'Vladimir', 'Guerrero')
      const web = await signedInBrowser(ctx, 'leagueAdmin', size)
      await addPhoto(ctx, web)
      const people = peoplePath('division', divisionA)
      await openPath(ctx, web, people)
      await waitForText(web, 'Vladimir Guerrero')
      await web.m.waitForAnimationToEnd()

      const recorded: Record<string, unknown> = {}
      /** One change, its frames kept. What is wrong with any is told at the end. */
      const found: string[] = []
      const step = async (
        what: string,
        names: string[],
        change: () => Promise<void>,
        problems: (frames: RowsFrame[]) => Array<string | undefined>,
        section = ADMINS
      ): Promise<void> => {
        const frames = await readAgain(web, section, names, change)
        const wrong = problems(frames).filter(problem => problem != null)
        found.push(...wrong.map(problem => `${what}: ${problem}`))
        recorded[what] = {
          wrong,
          slides: names.map(name => ({ name, ...slideStart(frames, name) })),
          frames
        }
        writeFileSync(
          ctx.artifact('row-frames.json'),
          JSON.stringify(recorded, null, 1)
        )
      }
      const named =
        (first: string, last: string): (() => Promise<void>) =>
        async () => {
          await rename(ctx, bystander.userId, first, last)
        }
      /** Moves his admin role from the league to the division, or back. */
      const roleAt =
        (scope: 'league' | 'division'): (() => Promise<void>) =>
        async () => {
          await stackSql(
            ctx,
            `update scope_roles set scope_type = $2, scope_id = $3
              where user_id = $1 and role = 'admin'`,
            [bystander.userId, scope, scope === 'league' ? leagueA : divisionA]
          )
        }

      const before = await badgeRowOf(web, 'League admin', 'Vladimir Guerrero')
      expectBadgeUnder(before)

      const eases = await recordPage(web, ctx.artifact('row-eases.mp4'))
      try {
        await step(
          'badge from under to beside',
          ['Babe Ruth', 'Ty Cobb'],
          named('Ty', 'Cobb'),
          frames => [
            ...heightProblems(frames, 'Ty Cobb'),
            badgeProblem(frames, 'Ty Cobb'),
            nameProblem(frames),
            ...photoProblems(frames, ['Babe Ruth', 'Ty Cobb']),
            lineProblem(frames, 'id')
          ]
        )
      } catch (error) {
        await eases.stopAfterFailure()
        throw error
      }
      await eases.stop()
      expectBadgeBeside(await badgeRowOf(web, 'League admin', 'Ty Cobb'))

      const moves = await recordPage(
        web,
        ctx.artifact('people-move-join-leave.mp4')
      )
      try {
        await step(
          'up and taller',
          ['Andrelton Simmons', 'Babe Ruth'],
          named('Andrelton', 'Simmons'),
          frames => tradeProblems(frames, 'Andrelton Simmons')
        )
        expectBadgeUnder(
          await badgeRowOf(web, 'League admin', 'Andrelton Simmons')
        )
        await step(
          'down and shorter',
          ['Babe Ruth', 'Ty Cobb'],
          named('Ty', 'Cobb'),
          frames => tradeProblems(frames, 'Ty Cobb')
        )
        await step(
          'taller where it is',
          ['Babe Ruth', 'Vladimir Guerrero'],
          named('Vladimir', 'Guerrero'),
          frames => [
            ...heightProblems(frames, 'Vladimir Guerrero'),
            ...photoProblems(frames, ['Babe Ruth', 'Vladimir Guerrero']),
            lineProblem(frames, 'id')
          ]
        )
        await step(
          'up and shorter',
          ['Vladimir Guerrero', 'Babe Ruth'],
          roleAt('division'),
          frames => tradeProblems(frames, 'Vladimir Guerrero')
        )
        await step(
          'down and taller',
          ['Babe Ruth', 'Vladimir Guerrero'],
          roleAt('league'),
          frames => tradeProblems(frames, 'Vladimir Guerrero')
        )
        await step(
          'back up and shorter',
          ['Vladimir Guerrero', 'Babe Ruth'],
          roleAt('division'),
          frames => tradeProblems(frames, 'Vladimir Guerrero')
        )
        await step(
          'one joins',
          ['Mike Piazza', 'Vladimir Guerrero', 'Babe Ruth'],
          async () => {
            await stackSql(
              ctx,
              `insert into scope_roles
                (id, user_id, scope_type, scope_id, role, granted_by, granted_at)
                values ($1, $2, 'division', $3, 'admin', $4, now())`,
              [
                makeId('scopeRole'),
                newcomer.userId,
                divisionA,
                leagueAdmin.userId
              ]
            )
          },
          frames => [
            ...heightProblems(frames, 'Mike Piazza'),
            ...['Vladimir Guerrero', 'Babe Ruth'].map(name =>
              easeProblem(`${name}'s row top`, rowSeries(frames, name, 'top'))
            ),
            ...photoProblems(frames, ['Vladimir Guerrero', 'Babe Ruth']),
            lineProblem(frames, 'under')
          ]
        )
        expect(await sectionCount(web, byLabel('Babe Ruth'))).equals('3')
        await step(
          'one leaves',
          ['Mike Piazza', 'Babe Ruth'],
          async () => {
            await stackSql(
              ctx,
              `delete from scope_roles where user_id = $1 and role = 'admin'`,
              [bystander.userId]
            )
          },
          frames => [
            ...heightProblems(frames, 'Vladimir Guerrero'),
            easeProblem(
              "Babe Ruth's row top",
              rowSeries(frames, 'Babe Ruth', 'top')
            ),
            ...photoProblems(frames, ['Babe Ruth']),
            lineProblem(frames, 'under')
          ]
        )
        expect(await sectionCount(web, byLabel('Babe Ruth'))).equals('2')
      } catch (error) {
        await moves.stopAfterFailure()
        throw error
      }
      await moves.stop()

      // Tall enough to show the last section, clear of the tab bar.
      await web.resize({ ...size, height: 1200 })
      await web.m.waitForAnimationToEnd()
      const empties = await recordPage(web, ctx.artifact('section-empties.mp4'))
      try {
        await step(
          'a section empties',
          [],
          async () => {
            await stackSql(
              ctx,
              'delete from league_members where user_id = $1 and league_id = $2',
              [member.userId, leagueA]
            )
          },
          frames => [
            ...exchangeProblems(frames),
            steadyProblem(
              "the header's height",
              frames.map(frame => frame.header.height)
            )
          ],
          ['SPECTATORS', null]
        )
      } catch (error) {
        await empties.stopAfterFailure()
        throw error
      }
      await empties.stop()
      await web.resize(size)

      await openPath(ctx, web, peoplePath('division', playoffs))
      await waitForText(web, 'SPECTATORS')
      await waitForText(web, 'Babe Ruth')
      await web.m.waitForAnimationToEnd()
      const fills = await recordPage(web, ctx.artifact('section-fills.mp4'))
      try {
        await step(
          'a section fills',
          ['Mike Piazza'],
          async () => {
            await stackSql(
              ctx,
              `insert into scope_roles
                (id, user_id, scope_type, scope_id, role, granted_by, granted_at)
                values ($1, $2, 'division', $3, 'scorekeeper', $4, now())`,
              [
                makeId('scopeRole'),
                newcomer.userId,
                playoffs,
                leagueAdmin.userId
              ]
            )
          },
          frames => [
            ...exchangeProblems(frames),
            easeProblem(
              "the header's height",
              frames.map(frame => frame.header.height)
            ),
            easeProblem(
              "the header's title",
              frames.map(frame => frame.header.titleTop)
            ),
            belowProblem(frames)
          ],
          ['STAFF', 'SPECTATORS']
        )
      } catch (error) {
        await fills.stopAfterFailure()
        throw error
      }
      await fills.stop()
      expect(
        await sectionCount(web, '[data-testid="people-add-staff"]')
      ).equals('1')

      await ctx.checkpoint('people-eased', {
        expect: [{ text: 'Mike Piazza' }, { text: 'Babe Ruth' }],
        readBack: async () => {
          expect(found.join('; ')).equals('')
        }
      })

      /** Gives him the league's admin role, or takes it: a row's badge. */
      const leagueRole = async (userId: string, on: boolean): Promise<void> => {
        await stackSql(
          ctx,
          `delete from scope_roles
            where user_id = $1 and role = 'admin' and scope_type = 'league'`,
          [userId]
        )
        if (on)
          await stackSql(
            ctx,
            `insert into scope_roles
              (id, user_id, scope_type, scope_id, role, granted_by, granted_at)
              values ($1, $2, 'league', $3, 'admin', $4, now())`,
            [makeId('scopeRole'), userId, leagueA, leagueAdmin.userId]
          )
      }
      const { userId: ruth } = leagueAdmin
      const heldLog: string[] = []
      const tell = (line: string): void => {
        heldLog.push(line)
        writeFileSync(
          ctx.artifact('focus-and-press.log'),
          `${heldLog.join('\n')}\n`
        )
      }
      /** Changes the list under a profile, and comes back to it unread. */
      const unread = async (change: () => Promise<void>): Promise<void> => {
        await tapNamed(web, 'Babe Ruth')
        await waitForLocation(
          web,
          at => !people.startsWith(at.pathname),
          'opens'
        )
        await web.m.waitForAnimationToEnd()
        await change()
        await holdReads(web, `/divisions/${divisionA}/people`)
        await web.m.back()
        await untilHeld(web)
      }
      /** The list afresh, as SQL has it now. */
      const afresh = async (
        change: () => Promise<void>,
        last: string
      ): Promise<void> => {
        await change()
        await openPath(ctx, web, people)
        await waitForText(web, last)
        await web.m.waitForAnimationToEnd()
      }
      const admins = async (): Promise<string[]> =>
        (await badgeRows(web, 'League admin')).map(({ title }) => title)

      await afresh(async () => {
        await stackSql(
          ctx,
          `delete from scope_roles where user_id = $1 and role = 'admin'`,
          [newcomer.userId]
        )
        await leagueRole(bystander.userId, true)
      }, 'Vladimir Guerrero')

      // His row focused with the keyboard as the answer comes: he loses his
      // badge where he is, then takes a name that moves him.
      const focusThrough = async (
        what: string,
        change: () => Promise<void>,
        label: string
      ): Promise<void> => {
        await unread(change)
        await focusBefore(web, 'Babe Ruth')
        await web.m.pressKey({ key: 'Tab' })
        expect(await focusedLabel(web), `${what}: focused`).equals('Babe Ruth')
        const stop = await watchFocus(web)
        await letGo(web)
        await new Promise(resolve => setTimeout(resolve, SETTLED_MS))
        const seen = await stop()
        expect(await focusedLabel(web), `${what}: after`).equals(label)
        expect(seen.frames, `${what}: frames`).greaterThan(10)
        expect(seen.lost, `${what}: frames without the focus`).equals(0)
        await web.m.pressKey({ key: 'Enter' })
        await waitForLocation(
          web,
          at => !people.startsWith(at.pathname),
          `${what}: Enter opens him`
        )
        tell(`${what}: focus kept in ${seen.frames} frames, Enter opened him`)
        await web.m.back()
        await web.m.waitForAnimationToEnd()
      }
      await focusThrough(
        'badge changes in place',
        async () => {
          await leagueRole(ruth, false)
        },
        'Babe Ruth'
      )
      expect(await admins()).deep.equals(['Vladimir Guerrero'])
      await focusThrough(
        'a new name moves him',
        async () => {
          await leagueRole(ruth, true)
          await rename(ctx, ruth, 'Willie', 'Mays')
        },
        'Willie Mays'
      )
      expect(await admins()).deep.equals(['Vladimir Guerrero', 'Willie Mays'])

      // The pointer down on a row as the answer comes, and up after.
      const pressThrough = async (
        what: string,
        change: () => Promise<void>,
        name: string
      ): Promise<number> => {
        await unread(change)
        await letGoOncePressed(web, 300)
        await web.m.longPressOn({ css: byLabel(name), duration: PRESS_MS })
        await new Promise(resolve => setTimeout(resolve, SETTLED_MS))
        const times = await opened(web)
        tell(`${what}: pressed through, opened ${times} time(s)`)
        return times
      }
      await afresh(async () => {
        await rename(ctx, ruth, 'Babe', 'Ruth')
      }, 'Babe Ruth')
      expect(
        await pressThrough(
          'pressed as its badge changes in place',
          async () => {
            await leagueRole(ruth, false)
          },
          'Babe Ruth'
        )
      ).equals(1)
      // Noted, not asserted: a browser may drop a press on a row that moves.
      await afresh(async () => {
        await leagueRole(ruth, true)
      }, 'Babe Ruth')
      await pressThrough(
        'pressed as it goes up',
        roleAt('division'),
        'Vladimir Guerrero'
      )
      await afresh(async () => undefined, 'Babe Ruth')
      await pressThrough(
        'pressed as it goes down',
        roleAt('league'),
        'Vladimir Guerrero'
      )
    },

    'team-adds-beside-counts': async ctx => {
      const { world, name } = await seed(ctx)
      const hawks = name('Demo Hawks')
      const teamPeople = peoplePath('team', world.ids.teamA)
      const web = await signedInAt(ctx, 'leagueAdmin', teamPeople, 'PLAYERS')
      await scrollToLeaf(web, 'STAFF')
      await overlayScrollbars(web, async () => {
        await ctx.checkpoint('team-people', {
          expect: [{ text: 'PLAYERS' }, { text: 'STAFF' }],
          readBack: async () => {
            for (const add of ADDS) {
              const label = `${add} to ${hawks}`
              const boxes = await pillAndCount(web, label)
              expect(boxes, `${label} and its count`).not.equals(null)
              expect(pillBesideCount(boxes!.pill, boxes!.count, label)).equals(
                undefined
              )
            }
          },
          golden: await worldGolden(web, world)
        })
      })

      // Add Player asks whether to add an existing player or create one.
      await tapNamed(web, `Add Player to ${hawks}`)
      await waitForText(web, 'Create new player')
      await overlayScrollbars(web, async () => {
        await ctx.checkpoint('team-add-player-sheet', {
          expect: [
            { text: 'Add existing player' },
            { text: 'Create new player' }
          ],
          golden: await worldGolden(web, world)
        })
      })
      await tapNamed(web, 'Create new player')
      await waitForLocation(
        web,
        at => at.pathname.endsWith('/settings/create-player'),
        'Create Player opens'
      )
      await openPath(ctx, web, teamPeople)
      await waitForText(web, 'PLAYERS')
      await tapNamed(web, `Add Player to ${hawks}`)
      await tapNamed(web, 'Add existing player')
      await waitForLocation(
        web,
        at => at.pathname.endsWith('/settings/add-player'),
        'the Add Player search opens'
      )

      // Add Admin opens Add People with Admin checked; Spectator is last,
      // on and locked, and nothing says "Adds them as".
      await openPath(ctx, web, teamPeople)
      await waitForText(web, 'PLAYERS')
      await tapNamed(web, `Add Admin to ${hawks}`)
      await waitForLocation(
        web,
        at =>
          at.pathname.endsWith('/settings/people') &&
          at.search.includes('role=admin'),
        'Add People opens for an admin'
      )
      await waitForText(web, 'Add People')
      await scrollToLeaf(web, 'Spectator')
      await ctx.checkpoint('add-people-spectator', {
        expect: [
          { text: 'Add People' },
          {
            text: exactly('View all team members, see stats, and watch videos.')
          },
          { text: '.*Adds them as.*', absent: true }
        ],
        readBack: async () => {
          const switches = await switchesOf(web)
          expect(switches[0]?.on, 'Admin is checked').equals(true)
          const spectator = switches.find(row => row.label === 'Spectator')
          expect(spectator, 'Spectator locked on').deep.include({
            on: true,
            locked: true
          })
          expect(switches.at(-1)?.label).equals('Spectator')
          expect(await bodyText(web)).not.includes('Adds them as')
        },
        golden: await worldGolden(web, world)
      })
    },

    'follower-sees-no-adds': async ctx => {
      const { world, name } = await seed(ctx)
      const web = await signedInAt(
        ctx,
        'follower',
        peoplePath('team', world.ids.teamA),
        'ADMINS'
      )
      await ctx.checkpoint('team-people-follower', {
        expect: [
          { text: 'ADMINS' },
          ...ADDS.map(add => ({
            text: exactly(`${add} to ${name('Demo Hawks')}`),
            absent: true
          }))
        ],
        readBack: async () => {
          for (const add of ADDS) {
            const label = `${add} to ${name('Demo Hawks')}`
            expect(await hasLabel(web, label), label).equals(false)
          }
        }
      })
    },

    'affiliations-direct-only': async ctx => {
      const { world, name } = await seed(ctx)
      const web = await signedInAt(ctx, 'bystander', '/account', 'AFFILIATIONS')
      // Affiliations is below the fold: the list goes to the middle of the
      // window, so its heading and its row are on screen for the golden.
      await affiliationsText(web)
      await centreAffiliations(web)
      await web.m.waitForAnimationToEnd()
      await ctx.checkpoint('league-admin-affiliations', {
        expect: [{ text: 'AFFILIATIONS' }],
        readBack: async () => {
          expect(
            await affiliationsInView(web),
            'the heading and the whole list are on screen'
          ).equals(true)
          const text = await affiliationsText(web)
          expect(text).includes(name('Demo League A'))
          expect(text).includes('Admin')
          expect(text).not.includes(name('Demo Regular'))
          expect(text).not.includes(name('Demo Hawks'))
        },
        golden: await worldGolden(web, world)
      })
    },

    'affiliations-pills-and-unfollow': async ctx => {
      const { world, name } = await seed(ctx)
      const eagles = name('Demo Eagles')
      const regular = name('Demo Regular')
      const web = await signedInAt(ctx, 'outsider', '/account', 'AFFILIATIONS')
      await scrollToLeaf(web, 'EMAIL ADDRESSES')
      await ctx.checkpoint('account-affiliations', {
        expect: [{ text: 'AFFILIATIONS' }],
        readBack: async () => {
          expect(
            await affiliationsBelowAddEmail(web),
            'Affiliations sits below Add email address'
          ).equals(true)
          const text = await affiliationsText(web)
          for (const shown of [regular, 'Coach', 'Scorekeeper', eagles])
            expect(text).includes(shown)
        },
        golden: await worldGolden(web, world)
      })
      await tapNamed(web, `Following ${eagles}`)
      await waitForText(web, `Stop following ${eagles}?`)
      await ctx.checkpoint('unfollow-confirm', {
        expect: [{ text: exactly(`Stop following ${eagles}?`) }],
        golden: await worldGolden(web, world)
      })
      await tapNamed(web, 'Stop Following')
      await ctx.checkpoint('unfollowed', {
        expect: [{ text: 'AFFILIATIONS' }],
        readBack: async () => {
          expect(await affiliationsText(web)).not.includes(eagles)
          const rows = await stackSql(
            ctx,
            'select user_id from follows where user_id = $1 and group_id = $2',
            [world.accounts.outsider.userId, world.ids.teamB]
          )
          expect(rows).deep.equals([])
        }
      })
      await tapNamed(web, `Open ${regular}`)
      await waitForLocation(
        web,
        at => at.pathname.includes(world.ids.divisionA),
        'the row opens its division'
      )
      await ctx.checkpoint('division-opened', { expect: [{ text: regular }] })
    },

    'guardian-affiliation-opens-player': async ctx => {
      const { world, name } = await seed(ctx)
      const web = await signedInAt(ctx, 'guardian', '/account', 'AFFILIATIONS')
      let row: string | null = null
      await ctx.checkpoint('guardian-affiliations', {
        expect: [{ text: 'AFFILIATIONS' }],
        readBack: async () => {
          const text = await affiliationsText(web)
          expect(text).includes('Mookie')
          expect(text).includes('Guardian')
          expect(text).includes(name('Demo Hawks'))
          // Named as the roster names him to his guardian.
          row = await playerRowLabel(web, 'Mookie')
          expect(row, 'a row that opens Mookie').not.equals(null)
        }
      })
      // Affiliations is below the fold: the row comes to the middle first.
      await web.m.evalBrowserScript({
        script: `const row = document.querySelector(${scriptLiteral(byLabel(row!))})
          if (row !== null) row.scrollIntoView({ block: 'center' })
          return true`
      })
      await web.m.tapOn({ css: byLabel(row!), timeout: 15_000 })
      await waitForLocation(
        web,
        at => at.pathname.includes(world.accounts.player.userId),
        'the row opens the player'
      )
      await ctx.checkpoint('player-opened', {
        expect: [{ text: '.*Mookie.*' }]
      })
    }
  }
})
