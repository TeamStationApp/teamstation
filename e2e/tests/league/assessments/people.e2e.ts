import { expect } from 'chai'

import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  assessorIds,
  at,
  buttonColour,
  flip,
  gapBetween,
  isRed,
  onTop,
  playerNumbers,
  proof,
  search,
  seedPeople,
  switchIs,
  switchOf,
  textColour
} from '../../../rigs/league/assessmentPeople'
import { stackSql } from '../../../rigs/umpires/seed'
import { NARROW, openPath, signedIn, WIDE } from '../../../rigs/umpires/session'
import { fill, fitsWidth, until } from '../../../rigs/umpires/web'

/** The Players and Assessors screens, their Add screens and their routes. */
async function screensAndSearch(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const people = await seedPeople(ctx, world)
  const { path, id, ids } = people
  const sql = stackSql(ctx)
  const ada = await signedIn(ctx, world, 'ada', WIDE, { clock: false, path })
  const tap = async (web: WebSession, text: string): Promise<void> =>
    await web.m.tapOn({ text, timeout: 15000 })

  // The overview links to the two screens in place of its inline lists.
  await ctx.checkpoint(
    'overview-rows',
    {
      expect: [
        { text: '^Players · 2$', timeout: 20000 },
        { text: '^Assessors · 1$' },
        { text: '^Automatic numbering$', absent: true },
        { text: '^Add players$', absent: true },
        { text: '^Add assessors$', absent: true }
      ]
    },
    ada.m
  )
  await proof(ctx, ada, 'assessment-overview-1440.png')

  // Players: the numbering row, both of its messages, and the numbers.
  await tap(ada, '^Players · 2$')
  await at(ada, '/assessments/' + id + '/players')
  await onTop(ada, 'Number unnumbered players')
  await tap(ada, '^Number unnumbered players.*')
  await ctx.checkpoint(
    'numbered-one',
    {
      expect: [{ text: '.*Numbered 1 player$', timeout: 15000 }],
      readBack: async () => {
        expect(await playerNumbers(ctx, id)).deep.eq({
          [ids.billy]: 10,
          [ids.banks]: 1
        })
      }
    },
    ada.m
  )
  await onTop(ada, '#1')
  await proof(ctx, ada, 'players-screen-numbered-1440.png')
  await tap(ada, '^Number unnumbered players.*')
  await ctx.checkpoint(
    'all-numbered',
    {
      expect: [
        { text: '.*All players already have numbers\\.$', timeout: 15000 }
      ],
      readBack: async () => {
        expect(await playerNumbers(ctx, id)).deep.eq({
          [ids.billy]: 10,
          [ids.banks]: 1
        })
      }
    },
    ada.m
  )
  await proof(ctx, ada, 'players-screen-all-numbered-1440.png')

  // A player's dialog: tryout number, birth date, the gap above Save and a
  // red Remove player. The birth date saves to the league registration.
  await tap(ada, '^Billy Lee$')
  await ada.m.assertVisible({ id: 'registration-save', timeout: 15000 })
  await ada.m.assertVisible({ text: 'Tryout number' })
  await ada.m.assertVisible({ text: '^Remove player$' })
  const registration = await sql(
    'select coalesce(max(version), 0) as v from league_player_registrations where league_id=$1 and user_id=$2',
    [world.ids.league, ids.billy]
  )
  await ada.m.tapOn({ id: 'registration-birth-date' })
  await fill(ada, 'Year', '2014')
  await ada.m.tapOn({ css: '[aria-label^="Choose month:"]' })
  await ada.m.tapOn({ css: '[aria-label="August"]' })
  await ada.m.tapOn({ css: '[aria-label="Choose 2014-08-16"]' })
  await ada.m.tapOn({ text: '^Use date$' })
  await ctx.checkpoint(
    'player-dialog',
    {
      expect: [
        { text: '.*Birth date \\(optional\\).*' },
        { text: '.*2014-08-16.*' },
        { text: '^Remove player$' },
        { id: 'registration-save' }
      ],
      readBack: async () => {
        const gap = await gapBetween(
          ada,
          '[data-testid="registration-birth-date"]',
          '[data-testid="registration-save"]'
        )
        expect(gap, 'the gap above Save').to.be.at.least(15)
        expect(
          isRed(await textColour(ada, 'Remove player')),
          'Remove player is red'
        ).eq(true)
      }
    },
    ada.m
  )
  await proof(ctx, ada, 'player-dialog-birth-date-1440.png')
  await ada.m.tapOn({ id: 'registration-save' })
  await until(
    ada,
    () => document.querySelector('[data-testid="registration-save"]') === null
  )
  await ctx.checkpoint(
    'birth-date-saved',
    {
      readBack: async () => {
        const { rows } = await sql(
          'select birth_date::text as d, version from league_player_registrations where league_id=$1 and user_id=$2',
          [world.ids.league, ids.billy]
        )
        expect(rows.map(row => row.d)).deep.eq(['2014-08-16'])
        expect(Number(rows[0].version)).gt(Number(registration.rows[0].v))
      }
    },
    ada.m
  )

  // Add players: Search person rows, toggles, staged changes and Done.
  await tap(ada, '^Add players$')
  await at(ada, '/assessments/' + id + '/players/add')
  await switchIs(ada, 'Billy Lee', true)
  await switchIs(ada, 'Ernie Banks', true)
  await ada.m.assertVisible({ text: '^Cancel$' })
  await ada.m.assertVisible({ text: '^Done$' })
  // The screen has slid in once it is the scene on top.
  await onTop(ada, 'Create player')
  const header = await ada.page.evaluate(() => {
    const box = (label: string): DOMRect | null => {
      const scene = document.querySelector('[data-scene-role="top"]')
      if (scene === null) return null
      const leaf = [...scene.querySelectorAll('div, span')].find(
        n =>
          n.children.length === 0 &&
          String(n.textContent).trim() === label &&
          n.getBoundingClientRect().width > 0
      )
      if (leaf === undefined) return null
      const button = leaf.closest('[role="button"]')
      if (button !== null) return button.getBoundingClientRect()
      return leaf.getBoundingClientRect()
    }
    const cancel = box('Cancel')
    const done = box('Done')
    return cancel === null || done === null
      ? null
      : {
          cancelRight: cancel.right,
          doneLeft: done.left,
          doneRight: done.right,
          top: Math.max(cancel.top, done.top),
          width: innerWidth
        }
  })
  expect(header, 'Cancel and Done in the header').not.eq(null)
  expect(header!.doneLeft, 'Done to the right of Cancel').gte(
    header!.cancelRight
  )
  expect(header!.doneRight, 'Done at the upper right').gt(header!.width * 0.6)
  expect(header!.top, 'in the header').lt(200)
  await search(ada, 'Search players', 'willie')
  await switchIs(ada, 'Willie Mays', false)
  await switchIs(ada, 'Willie McCovey', false)
  await ctx.checkpoint(
    'league-players-only',
    {
      expect: [
        { text: '^Willie Mays.*' },
        { text: '^Willie McCovey.*' },
        { text: '.*Willie Randolph.*', absent: true }
      ],
      readBack: async () => {
        // Each is the Search screen's person row, whose switch is in the
        // chevron's place.
        const rows = await ada.page.evaluate(() =>
          [
            ...document.querySelectorAll(
              '[data-scene-role="top"] [data-testid="search-result-row"]'
            )
          ].map(card => {
            const target = card.querySelector('[role="button"][aria-label]')
            return {
              label: target === null ? '' : target.getAttribute('aria-label'),
              toggle: card.querySelector('input[role="switch"]') !== null
            }
          })
        )
        const labels = rows.map(row => String(row.label))
        expect(
          rows.every(row => row.toggle),
          'a switch on every row'
        ).eq(true)
        expect(labels.some(label => label.startsWith('Willie Mays'))).eq(true)
        expect(labels.some(label => label.startsWith('Willie McCovey'))).eq(
          true
        )
        expect(labels.some(label => label.includes('Randolph'))).eq(false)
      }
    },
    ada.m
  )
  await flip(ada, 'Willie Mays', true)
  await flip(ada, 'Willie McCovey', true)
  await proof(ctx, ada, 'add-players-toggles-1440.png')
  // A switch flipped under one search stays flipped under the next.
  await search(ada, 'Search players', 'banks')
  await flip(ada, 'Ernie Banks', false)
  await search(ada, 'Search players', '')
  for (const [name, on] of [
    ['Billy Lee', true],
    ['Ernie Banks', false],
    ['Willie Mays', true],
    ['Willie McCovey', true]
  ] as const)
    await switchIs(ada, name, on)
  expect(await playerNumbers(ctx, id)).deep.eq({
    [ids.billy]: 10,
    [ids.banks]: 1
  })
  await tap(ada, '^Done$')
  await at(ada, '/assessments/' + id + '/players')
  await ctx.checkpoint(
    'staged-done',
    {
      expect: [{ text: '^Willie McCovey$', timeout: 15000 }],
      readBack: async () => {
        expect(await playerNumbers(ctx, id)).deep.eq({
          [ids.billy]: 10,
          [ids.mays]: null,
          [ids.mccovey]: null
        })
      }
    },
    ada.m
  )
  await onTop(ada, 'Willie Mays')
  await tap(ada, '^Number unnumbered players.*')
  await ctx.checkpoint(
    'numbered-two',
    {
      expect: [{ text: '.*Numbered 2 players$', timeout: 15000 }],
      readBack: async () => {
        // The lowest free numbers, by last name: Mays before McCovey.
        expect(await playerNumbers(ctx, id)).deep.eq({
          [ids.billy]: 10,
          [ids.mays]: 1,
          [ids.mccovey]: 2
        })
      }
    },
    ada.m
  )

  // Cancel writes nothing.
  await tap(ada, '^Add players$')
  await at(ada, '/players/add')
  await flip(ada, 'Willie McCovey', false)
  await search(ada, 'Search players', 'banks')
  await flip(ada, 'Ernie Banks', true)
  await tap(ada, '^Cancel$')
  await at(ada, '/assessments/' + id + '/players')
  await ctx.checkpoint(
    'cancel-writes-nothing',
    {
      expect: [{ text: '^Willie McCovey$', timeout: 15000 }],
      readBack: async () => {
        expect(await playerNumbers(ctx, id)).deep.eq({
          [ids.billy]: 10,
          [ids.mays]: 1,
          [ids.mccovey]: 2
        })
      }
    },
    ada.m
  )

  // Removing a player with ratings asks first, in red.
  await tap(ada, '^Add players$')
  await at(ada, '/players/add')
  await flip(ada, 'Billy Lee', false)
  await tap(ada, '^Done$')
  await ctx.checkpoint(
    'rated-removal-confirmation',
    {
      expect: [
        { text: '^Remove Billy Lee\\?$', timeout: 15000 },
        {
          text: '^Their ratings and notes on this assessment will be deleted\\.$'
        },
        { text: '^Remove$' }
      ],
      readBack: async () => {
        expect(isRed(await buttonColour(ada, 'Remove')), 'Remove is red').eq(
          true
        )
        expect(Object.keys(await playerNumbers(ctx, id))).to.include(ids.billy)
      }
    },
    ada.m
  )
  await proof(ctx, ada, 'rated-removal-confirmation-1440.png')
  await tap(ada, '^Remove$')
  await at(ada, '/assessments/' + id + '/players')
  await ctx.checkpoint(
    'rated-player-removed',
    {
      expect: [{ text: '^Billy Lee$', absent: true, timeout: 15000 }],
      readBack: async () => {
        expect(await playerNumbers(ctx, id)).deep.eq({
          [ids.mays]: 1,
          [ids.mccovey]: 2
        })
        const { rows } = await sql(
          'select count(*) as n from assessment_entries where assessment_id=$1 and player_id=$2',
          [id, ids.billy]
        )
        expect(Number(rows[0].n)).eq(0)
      }
    },
    ada.m
  )

  // Assessors: only those of the league who can sign in.
  await openPath(ctx, ada, path)
  await tap(ada, '^Assessors · 1$')
  await at(ada, '/assessments/' + id + '/assessors')
  await onTop(ada, 'Uma Lee')
  await ada.m.assertVisible({ text: '^Add assessors$' })
  await proof(ctx, ada, 'assessors-screen-1440.png')
  await tap(ada, '^Add assessors$')
  await at(ada, '/assessors/add')
  await switchIs(ada, 'Uma Lee', true)
  await search(ada, 'Search assessors', 'lee')
  await switchIs(ada, 'Ada Lee', false)
  await switchIs(ada, 'Uma Lee', true)
  await ctx.checkpoint(
    'assessors-league-only',
    {
      expect: [
        { text: '^Ada Lee.*' },
        // Bobby is only Uma's ward: nothing ties him to the league.
        { text: '.*Bobby Lee.*', absent: true }
      ]
    },
    ada.m
  )
  await proof(ctx, ada, 'assessor-search-1440.png')
  await search(ada, 'Search assessors', 'willie')
  await ctx.checkpoint(
    'assessors-sign-in-only',
    {
      // The league's Willies play but cannot sign in; Randolph is not the
      // league's at all.
      expect: [
        { text: '^Nothing matches\\.$', timeout: 15000 },
        { text: '.*Willie Mays.*', absent: true },
        { text: '.*Willie McCovey.*', absent: true }
      ]
    },
    ada.m
  )
  await search(ada, 'Search assessors', 'ada')
  await flip(ada, 'Ada Lee', true)
  await tap(ada, '^Done$')
  await at(ada, '/assessments/' + id + '/assessors')
  await ctx.checkpoint(
    'assessor-added',
    {
      expect: [{ text: '^Ada Lee$', timeout: 15000 }],
      readBack: async () => {
        expect(await assessorIds(ctx, id)).deep.eq(
          [world.accounts.ada.userId, world.accounts.uma.userId].sort()
        )
      }
    },
    ada.m
  )

  // Each new address opens its own screen when loaded afresh.
  for (const [suffix, shown] of [
    ['/players', 'Number unnumbered players'],
    ['/assessors', 'Add assessors'],
    ['/players/add', 'Search players'],
    ['/assessors/add', 'Search assessors']
  ] as const) {
    await openPath(ctx, ada, path + suffix)
    await at(ada, path + suffix)
    await ctx.checkpoint(
      'reload-' + suffix.slice(1).replace('/', '-'),
      {
        readBack: async () => {
          if (suffix.endsWith('/add'))
            await until(
              ada,
              (selector: string) =>
                document.querySelector(
                  '[data-scene-role="top"] input[aria-label="' + selector + '"]'
                ) !== null,
              shown
            )
          else await onTop(ada, shown)
          await at(ada, path + suffix)
        }
      },
      ada.m
    )
  }

  // At phone width: the overview rows, the Players screen and the search rows.
  const phone = await signedIn(ctx, world, 'ada', NARROW, {
    clock: false,
    path
  })
  await ctx.checkpoint(
    'phone-overview-rows',
    {
      expect: [
        { text: '^Players · 2$', timeout: 20000 },
        { text: '^Assessors · 2$' }
      ],
      readBack: async () => {
        expect(await fitsWidth(phone)).eq(true)
      }
    },
    phone.m
  )
  await proof(ctx, phone, 'assessment-overview-390.png')
  await tap(phone, '^Players · 2$')
  await at(phone, '/players')
  await onTop(phone, 'Willie McCovey')
  await tap(phone, '^Number unnumbered players.*')
  await ctx.checkpoint(
    'phone-players-screen',
    {
      expect: [
        { text: '.*All players already have numbers\\.$', timeout: 15000 }
      ],
      readBack: async () => {
        expect(await fitsWidth(phone)).eq(true)
      }
    },
    phone.m
  )
  await proof(ctx, phone, 'players-screen-390.png')
  await tap(phone, '^Add players$')
  await at(phone, '/players/add')
  await search(phone, 'Search players', 'willie')
  await switchIs(phone, 'Willie Mays', true)
  await switchIs(phone, 'Willie McCovey', true)
  await ctx.checkpoint(
    'phone-search-rows',
    {
      expect: [
        { text: '^Cancel$' },
        { text: '^Done$' },
        { text: '.*Willie Randolph.*', absent: true }
      ],
      readBack: async () => {
        expect(await fitsWidth(phone)).eq(true)
        const inside = await phone.page.evaluate((selector: string) => {
          const node = document.querySelector(selector)
          if (node === null) return false
          const box = node.getBoundingClientRect()
          return box.width > 0 && box.right <= innerWidth
        }, switchOf('Willie Mays'))
        expect(inside, 'the switch is inside the phone-width page').eq(true)
      }
    },
    phone.m
  )
  await proof(ctx, phone, 'add-players-toggles-390.png')
  await tap(phone, '^Cancel$')
  await at(phone, '/players')
  expect(await playerNumbers(ctx, id)).deep.eq({
    [ids.mays]: 1,
    [ids.mccovey]: 2
  })
}

export default defineHarness({
  id: 'league/assessments/people',
  title:
    "An administrator numbers, edits and stages an assessment's players and assessors from their own screens, finding only the league's people",
  kind: 'e2e',
  covers: [
    'src/app/assessments/LeagueAssessmentsScreen.tsx',
    'src/app/assessments/PoolSearch.tsx',
    'src/app/assessments/PlayerRegistrationDialog.tsx',
    'src/app/components/SearchResultRow.tsx',
    'src/server/assessments/access.ts',
    'src/server/assessments/service.ts',
    'src/server/search/gather.ts'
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
  minutes: 8,
  guards: [],
  faults: ['api-500', 'not-saved', 'wrong-data'],
  manual: false,
  scenarios: { 'screens-and-search': screensAndSearch }
})
