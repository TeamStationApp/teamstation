import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { exists, expression, waitForExpression } from '../../../core/webReads'
import { plainPicture, tileBeside } from '../../../rigs/platform/displayNames'
import { holdUnseen, letGo, tapUnderHeld } from '../../../rigs/unseenMoves'
import {
  apiAs,
  fill,
  holding,
  pathMatches,
  rows,
  visit
} from '../divisions/divisionWeb'
import {
  boundsOf,
  bringIntoView,
  dragAbove,
  type DropAt,
  dropOn,
  focus,
  hasNamed,
  into,
  kindPill,
  labelled,
  labelsOnTop,
  motion,
  motionClean,
  offered,
  open,
  overlayScrollbars,
  PHONE,
  pillBeforeGear,
  press,
  pressNamed,
  type Seasonless,
  seasonlessOf,
  type Session,
  session,
  settle,
  shot,
  shows,
  sortedNames,
  tabsOnTop,
  tabsRead,
  topText,
  WIDE,
  WORLD
} from './seasonlessWeb'

/**
 * League divisions with no season, on the `seasonless-league` world, in a
 * browser (E1–E6 of the Seasons to Divisions 2 plan):
 *
 * - `league-lists-seasonless`: Riverside LL's League pill, its tabs, its
 *   Divisions tab interleaving its seasonless divisions and Spring
 *   2027 newest first with their team counts, and no Auto-Scheduler row,
 *   which its admin has on Spring 2027's page; its People tab lists Admins
 *   and Staff alone.
 * - `league-teams`: Lakeside LL's Teams tab lists its nineteen teams, the
 *   most recent first, a placeholder in no division among them: five, then
 *   fifteen, then all as More is pressed, which keeps its focus and the
 *   page's place. On a phone and in a wide window.
 * - `add-and-remove-season`: Majors joins Spring 2027 from its settings and
 *   leaves it keeping the season's dates; 10U is refused, naming Owls; a
 *   rename's "Name saved" overlays the page, and the name's Clear, pressed
 *   from the keyboard, leaves focus in the field; the picture sheet and the Add a
 *   team sheet rise and leave down.
 * - `orgs-tabs`: the Division and Team pills and Orgs tabs, and for a
 *   division's staff the People pill and the Orgs row arriving when a held
 *   group read answers.
 * - `home-seasons`: Home's Seasons section above Divisions, windowed with
 *   More and Less, and growing in when a grant gives it a season.
 * - `create-in-league`: Create division in a league asks the season first,
 *   with No season, and skips the photo step; from Home it keeps it.
 * - `long-season-list`: with twenty-five seasons, Add to season, Choose a
 *   season and Copy divisions from each open a scene of their own, its title
 *   and Cancel staying while every season scrolls into reach, on a phone and
 *   in a wide window.
 * - `season-add-existing`: the Season screen's Add Division pill, Add
 *   existing division's "In Riverside LL" section and its search, Sort, and
 *   Lakeside LL's See more.
 * - `rows-scroll-by-touch`: on a phone's screen, a finger that starts on a
 *   division row scrolls the Season screen and Umpire requirements, for an
 *   administrator and for a visitor, and in Sort it does not.
 * - `sort-drops-land`: in Sort on the Season screen and Umpire requirements,
<<<<<<< origin/develop
 *   with a mouse, a division dropped on a row's upper half lands before it,
 *   on its lower half after it, and below the last row at the end, wherever
 *   the row is drawn once the lifted one has closed.
 * - `sort-drops-land-touch`: the same drops with a finger.
=======
 *   with a mouse and with a finger, a division dropped on a row's upper half
 *   lands before it, on its lower half after it, and below the last row at
 *   the end, wherever the row is drawn once the lifted one has closed.
 * - `season-add-existing`: the Season screen's Add Division pill, Add
 *   existing division's "In Riverside LL" section and its search, Sort, and
 *   Lakeside LL's See more.
 * - `joined-row-takes-tap`: with Reduce Motion on, a tap on a division that
 *   joined the Season screen above another opens it, while the other still
 *   lies over it unseen on its way down.
>>>>>>> paul/schedulingImprovements
 *
 * Each but the last three has a sibling ending `-motion`, which takes the same
 * steps with every state change in `checkMotion`, each report and its strip in
 * the run directory's `motion`; those of `league-teams`,
 * `add-and-remove-season` and `long-season-list` go once more with Reduce
 * Motion. The plan's proof frames go to the run directory.
 */

const AUTO_SCHEDULER = 'Auto-Scheduler, Fields, division settings and schedules'
const SEARCH = 'Search by name or city'

/** A season choice's row label in Add to season's picker. */
const SPRING = 'Spring 2027'

/** The routes the scenarios open. */
const leaguePath = (id: string): string => `/groups/league/${id}`
const divisionPath = (id: string): string => `/divisions/${id}`
const settingsPath = (id: string): string => `/groups/division/${id}/settings`

/** The division as the API reads it for its league's admin. */
async function divisionRead(
  w: Seasonless,
  id: string
): Promise<{
  startsOn: string
  endsOn: string
  datesOverridden: boolean
  season: { id: string; name: string } | null
}> {
  const reply = await apiAs(
    w.ctx,
    w.world,
    'leagueAdmin',
    'GET',
    `/divisions/${id}`
  )
  expect(reply.status, JSON.stringify(reply.body)).equals(200)
  return reply.body.group
}

/** Opens the League page on its Divisions tab, with every entry shown. */
async function divisionsTab(
  s: Session,
  w: Seasonless,
  leagueId: string,
  name: string,
  growAll = true
): Promise<void> {
  await open(s, leaguePath(leagueId), name)
  // The Seasons tab's Create season and the Divisions tab's Create share
  // the section header's test id, so the check would take the one leaving
  // with the content for the other arriving: two buttons, not one jump.
  await motion(
    s,
    'league tab to Divisions',
    async () => {
      await pressNamed(s.web, 'Divisions')
      await shows(s.web, 'No divisions in this league yet', true, 1000).catch(
        () => undefined
      )
    },
    ['settings-pill-header-action', 'Create season', 'Create']
  )
  await labelled(s.web, 'Add division', false, 30000).catch(() => undefined)
  if (!growAll) return
  while (await hasNamed(s.web, 'See more'))
    await motion(s, 'league See more', async () => {
      const before = (await labelsOnTop(s.web, l => l.startsWith('Open ')))
        .length
      await pressNamed(s.web, 'See more')
      await waitForExpression(
        s.web,
        `Array.from(document.querySelectorAll('[aria-label^="Open "]')).filter(n => n.getClientRects().length > 0).length > ${before}`,
        { timeout: 15000 }
      )
    })
}

/** E1. */
async function leagueListsSeasonless(
  ctx: HarnessContext,
  checked: boolean
): Promise<void> {
  const w = await seasonlessOf(ctx, checked)
  const { ids, n } = w
  const admin = await session(w, 'leagueAdmin', WIDE)
  await open(admin, leaguePath(ids.riverside), n('Riverside LL'))
  await kindPill(admin.web, 'League')
  await tabsRead(admin.web, [
    'Seasons',
    'Divisions',
    'Teams',
    'Chats',
    'People'
  ])
  await divisionsTab(admin, w, ids.riverside, n('Riverside LL'))
  const order = [
    `Open ${n('10U')}`,
    `Open season ${SPRING}`,
    `Open ${n('12U')}`,
    `Open ${n('Majors')}`,
    `Open ${n('Minors')}`
  ]
  await eventually(async () => {
    expect(
      await labelsOnTop(admin.web, label => order.includes(label))
    ).deep.equals(order)
  })
  // Each seasonless division with its team count.
  const counts = await expression<Record<string, string>>(
    admin.web,
    `(() => {
    const out = {}
    for (const node of Array.from(document.querySelectorAll('[aria-label^="Open "]'))) {
      if (node.getClientRects().length === 0) continue
      const row = node.closest('[data-roster-target]') || node.parentElement.parentElement
      out[node.getAttribute('aria-label')] = String(row.innerText)
    }
    return out
  })()`
  )
  expect(counts[`Open ${n('10U')}`], '10U').includes('1 team')
  expect(counts[`Open ${n('Majors')}`], 'Majors').includes('0 teams')
  expect(counts[`Open ${n('Minors')}`], 'Minors').includes('1 team')
  // The Auto-Scheduler is on each season's page, not here.
  await labelled(admin.web, AUTO_SCHEDULER, true)
  await ctx.checkpoint('league-divisions', {
    expect: [
      { text: holding(n('10U')) },
      { text: holding(n('Majors')) },
      { text: holding(n('Minors')) },
      { text: AUTO_SCHEDULER, absent: true }
    ],
    readBack: async () => {
      const tabs = await tabsOnTop(admin.web)
      expect(tabs.selected).deep.equals(['Divisions'])
    }
  })
  await shot(admin, 'league-divisions-after.png')
  await open(admin, `/seasons/${ids.spring2027}`, n('12U'))
  await pressNamed(admin.web, AUTO_SCHEDULER)
  await pathMatches(admin.web, /^\/groups\/league\/[^/]+\/scheduler/)
  motionClean(admin)

  // The People tab: Admins and Staff alone, on a phone.
  const phone = await session(w, 'leagueAdmin', PHONE)
  await open(phone, leaguePath(ids.riverside), n('Riverside LL'))
  await pressNamed(phone.web, 'People')
  await shows(phone.web, 'Admins')
  await shows(phone.web, 'Staff')
  await ctx.checkpoint('league-people', {
    expect: [{ text: 'Admins' }, { text: 'Staff' }],
    readBack: async () => {
      const text = await topText(phone.web)
      expect(text).not.includes('spectators')
      expect(text).not.includes('family members')
      expect(text).not.includes('followers')
    }
  })
  await shot(phone, 'league-people-after.png')

  // Minors' own admin sees the league's divisions but no Auto-Scheduler.
  const division = await session(w, 'divisionAdmin', WIDE)
  await divisionsTab(division, w, ids.riverside, n('Riverside LL'))
  await labelled(division.web, `Open ${n('Minors')}`)
  await ctx.checkpoint('league-divisions-not-admin', {
    expect: [{ text: holding(n('Minors')) }],
    readBack: async () => {
      expect(await hasNamed(division.web, AUTO_SCHEDULER)).equals(false)
      expect(await topText(division.web)).not.includes('auto-scheduler')
    }
  })
}

/** Lakeside LL's teams, most recent first, as the world seeds them. */
const LAKESIDE_TEAM_NAMES = [
  'Lakeside Comets',
  'Lakeside Visitors',
  'Lakeside Anchors',
  'Lakeside Bison',
  ...Array.from({ length: 15 }, (_, index) => `Lakeside Reserves ${15 - index}`)
]

/** The Season screen's rows as a division joins above them, tapped through. */
async function joinedRowTakesTap(ctx: HarnessContext): Promise<void> {
  const w = await seasonlessOf(ctx)
  const { ids, n } = w
  const s = await session(ctx, 'leagueAdmin', PHONE, true)
  const { web } = s
  await open(s, `/seasons/${ids.spring2027}`, n('12U'))
  await pressNamed(web, `Open ${n('12U')}`)
  await pathMatches(web, /^\/(?:divisions|groups\/division)\//)
  await settle(web)
  // While its page is covered, Majors joins the season above 12U.
  for (const [path, body] of [
    [`/groups/division/${ids.majors}`, { seasonId: ids.spring2027 }],
    [
      `/seasons/${ids.spring2027}/division-order`,
      { divisionIds: [ids.majors, ids.twelveU] }
    ]
  ] as const) {
    const reply = await apiAs(ctx, w.world, 'leagueAdmin', 'PUT', path, body)
    expect(reply.status, JSON.stringify(reply.body)).equals(200)
  }
  await holdUnseen(web, n('12U'))
  await pressNamed(web, 'Back')
  // 12U, on its way down, can't be seen where Majors now stands.
  const majors = `Open ${n('Majors')}`
  expect(
    await tapUnderHeld(web, `[aria-label="${majors}"]`),
    'what took the tap on the row that joined'
  ).equals(majors)
  await letGo(web)
  await pathMatches(web, new RegExp(ids.majors))
  await ctx.checkpoint('joined-row-tapped', {
    expect: [{ text: holding(n('Majors')) }]
  })
  // 12U takes its own again once it is seen, where it stands now.
  await pressNamed(web, 'Back')
  await shows(web, 'Add Division')
  await settle(web)
  expect(await seasonOrder(s, [n('12U'), n('Majors')])).deep.equals([
    majors,
    `Open ${n('12U')}`
  ])
  await pressNamed(web, `Open ${n('12U')}`)
  await pathMatches(web, new RegExp(ids.twelveU))
}

/** The League page's Teams tab: the order, and five, fifteen, then all. */
async function leagueTeams(
  ctx: HarnessContext,
  checked: boolean
): Promise<void> {
  const w = await seasonlessOf(ctx, checked)
  const { ids, n } = w
  const all = LAKESIDE_TEAM_NAMES.map(name => `Open ${n(name)}`)
  for (const [size, reduced, frame] of [
    [PHONE, false, 'league-teams'],
    [WIDE, false, 'league-teams-wide'],
    [PHONE, true, 'league-teams-reduced']
  ] as const) {
    if (reduced && !checked) continue
    const s = await session(w, 'lakesideAdmin', size, { reduced })
    const { web } = s
    const listed = async (count: number): Promise<void> => {
      await eventually(async () => {
        expect(
          await labelsOnTop(web, label => all.includes(label))
        ).deep.equals(all.slice(0, count))
      })
    }
    await open(s, leaguePath(ids.lakeside), n('Lakeside LL'))
    const teamsTab = async (): Promise<void> => {
      await pressNamed(web, 'Teams')
      await labelled(web, all[0])
    }
    // With Reduce Motion a tab's page takes the other's place at once.
    if (reduced) await teamsTab()
    else
      await motion(
        s,
        `${frame}: the tab slides to Teams`,
        teamsTab,
        // Each tab's header pills share a test id, as in `divisionsTab`.
        ['settings-pill-header-action', 'Create season', 'Create']
      )
    await listed(5)
    // The heading counts them all.
    await shows(web, String(all.length))
    await ctx.checkpoint(frame, {
      expect: [
        { text: holding(n('Lakeside Comets')) },
        { text: 'Placeholder team' },
        { text: 'More teams' }
      ]
    })
    await shot(s, `${frame}-after.png`)
    /**
     * Presses More: the rows grow in below, and it keeps focus and place. The
     * place is read before and after under the overlay scroll bars `motion`
     * films with: the rig's classic one narrows the rows, and a long name
     * above that fits one line under these takes two beside it.
     */
    const more = async (count: number): Promise<void> => {
      await overlayScrollbars(web, async () => {
        await bringIntoView(web, 'More teams')
        await settle(web)
        const last = (await labelsOnTop(web, label => all.includes(label))).at(
          -1
        )!
        const above = (await boundsOf(web, [last]))[last]
        await motion(
          s,
          `${frame}: More grows in to ${count}`,
          async () => {
            await pressNamed(web, 'More teams')
            await listed(count)
          },
          // With Reduce Motion the card is its full height at once, its new
          // rows fading in on it.
          reduced ? ['league-teams-card'] : []
        )
        // The rows above More stay where the reader had them.
        expect(
          (await boundsOf(web, [last]))[last],
          'the page holds'
        ).deep.equals(above)
      })
    }
    await more(15)
    expect(
      await expression(
        web,
        `document.activeElement.getAttribute('aria-label')`
      ),
      'More keeps the focus'
    ).equals('More teams')
    await more(19)
    expect(await hasNamed(web, 'More teams')).equals(false)
    await shot(s, `${frame}-all-after.png`)
    motionClean(s)
    if (frame !== 'league-teams') continue
    // The placeholder is in no division: this row is the way to its page.
    await pressNamed(web, all[1])
    await pathMatches(web, /^\/(?:teams|groups\/team)\//)
    await shows(web, n('Lakeside Visitors'))
  }
}

/**
 * E2's steps in one browser: with `reduced`, under Reduce Motion, and
 * without the proof frames, which the first pass takes.
 */
async function seasonMoves(w: Seasonless, reduced: boolean): Promise<void> {
  const { ctx, ids, n } = w
  const s = await session(w, 'leagueAdmin', PHONE, { reduced })
  const { web } = s
  const proof = async (file: string): Promise<void> => {
    if (!reduced) await shot(s, file)
  }
  // Majors' page first, with no season row, so going back to it shows the
  // row arriving.
  await open(s, divisionPath(ids.majors), n('Majors'))
  await labelled(web, `Open season ${SPRING}`, true, 5000)
  await pressNamed(web, 'Division settings')
  await shows(web, 'Add to season')
  await proof('division-settings-after.png')
  await motion(
    s,
    'Add to season picker slides up, its seasons fade in',
    async () => {
      await press(web, { startsWith: ['Add to season,'] })
      await labelled(web, SPRING)
    }
  )
  // The choice says, before it is made, whose dates the division takes.
  await shows(web, `${n('Majors')} takes ${SPRING}’s dates: `)
  await motion(
    s,
    'Spring 2027 chosen: the picker leaves, the row and dates cross-fade, the note grows',
    async () => {
      await pressNamed(web, SPRING)
      await shows(web, 'Remove from season')
      await shows(web, 'From the season.')
    },
    // The row's name reads its dates where it shows the season's name: a
    // name changing, with nothing drawn swapping. Its value cross-fades.
    [/^Time frame: /]
  )
  await shows(web, `${SPRING} • Season`)
  await ctx.checkpoint(reduced ? 'in-season-reduced' : 'division-in-season', {
    expect: [
      { text: holding('Remove from season') },
      { text: holding(`${SPRING} • Season`) },
      { text: holding('From the season.') }
    ],
    readBack: async () => {
      const read = await divisionRead(w, ids.majors)
      expect(read.season?.id).equals(ids.spring2027)
      expect(read.startsOn).equals('2027-03-08')
      expect(read.endsOn).equals('2027-06-30')
      expect(read.datesOverridden).equals(false)
    }
  })
  await proof('division-settings-in-season.png')
  // Back on Majors' page, its hero's season row grows in when the page reads
  // the division again. Back itself is the stack's own move, not checked
  // here; the check starts on the page, and the row may already stand.
  await pressNamed(web, 'Back')
  await shows(web, n('Majors'))
  await motion(
    s,
    'Majors hero season row grows in',
    async () => {
      await labelled(web, `Open season ${SPRING}`)
      await settle(web)
    },
    [],
    { settledOk: true }
  )
  await shows(web, `${SPRING} • Season`)
  // Remove: the row reads Add to season, the note collapses, the dates stay.
  await pressNamed(web, 'Division settings')
  await shows(web, 'Remove from season')
  // It asks first, naming the division and the season; Cancel changes nothing.
  const leave = `Remove ${n('Majors')} from ${SPRING}?`
  await motion(s, 'Remove from season asks first', async () => {
    await press(web, { startsWith: ['Remove from season,'] })
    await shows(web, leave)
  })
  await proof('division-remove-asks.png')
  await motion(s, 'Cancel lowers the ask', async () => {
    await pressNamed(web, 'Cancel')
    await shows(web, leave, true)
  })
  expect((await divisionRead(w, ids.majors)).season?.id).equals(ids.spring2027)
  await press(web, { startsWith: ['Remove from season,'] })
  await shows(web, leave)
  await settle(web)
  await motion(s, 'Remove from season: the note collapses', async () => {
    await press(web, { exact: ['Remove from season'] })
    await shows(web, 'Add to season')
    await shows(web, 'From the season.', true)
  })
  await ctx.checkpoint(reduced ? 'removed-reduced' : 'division-removed', {
    expect: [{ text: holding('Add to season') }],
    readBack: async () => {
      const read = await divisionRead(w, ids.majors)
      expect(read.season).equals(null)
      expect(read.startsOn).equals('2027-03-08')
      expect(read.endsOn).equals('2027-06-30')
    }
  })

  // "Name saved" rises and nothing moves, both read as `motion` hides scrollbars.
  const steady = [`Add to season, Reports to its league with no season`]
  await fill(web, 'Name', n('Majors 2'))
  await motion(s, 'Name saved rises over the page', async () => {
    const before = await boundsOf(web, steady, true)
    await pressNamed(web, 'Save name')
    await shows(web, 'Name saved')
    // Read while it is up: it leaves by itself.
    const under = await boundsOf(web, steady, true)
    expect(
      under,
      `rows under the toast: ${JSON.stringify([before, under])}`
    ).deep.equals(before)
  })
  await eventually(async () => {
    const [row] = await rows(ctx, 'select name from divisions where id = $1', [
      ids.majors
    ])
    expect(row.name).equals(n('Majors 2'))
  })
  // Clear, reached and pressed from the keyboard, hands its focus straight
  // to the field, so the field was never left.
  const clearName = '[aria-label="Clear Name"]'
  await focus(web, clearName)
  await web.web.evaluate(() => {
    document.addEventListener(
      'focusin',
      event => {
        const name = (at: EventTarget | null): string =>
          at instanceof Element ? String(at.getAttribute('aria-label')) : ''
        document.body.dataset.e2eFocusFrom = name(event.relatedTarget)
        document.body.dataset.e2eFocusFirst = name(event.target)
      },
      { once: true }
    )
  })
  await web.m.pressKey({ key: 'enter' })
  await eventually(async () => {
    const focus = await web.web.evaluate(() => {
      const node = document.activeElement
      return {
        on: node === null ? null : node.getAttribute('aria-label'),
        value: node instanceof HTMLInputElement ? node.value : null,
        from: document.body.dataset.e2eFocusFrom,
        // Where it landed first: no stop on the way to the field.
        first: document.body.dataset.e2eFocusFirst
      }
    })
    expect(focus).deep.equals({
      on: 'Name',
      value: '',
      from: 'Clear Name',
      first: 'Name'
    })
  })
  await fill(web, 'Name', n('Majors'))
  await pressNamed(web, 'Save name')
  await eventually(async () => {
    const [row] = await rows(ctx, 'select name from divisions where id = $1', [
      ids.majors
    ])
    expect(row.name).equals(n('Majors'))
  })

  // The hero's emblem opens the picture sheet, which closes down its path.
  await motion(s, 'picture sheet slides up', async () => {
    await press(web, { exact: ['Add picture', 'Change picture'] })
    await labelled(web, 'Dismiss photo chooser')
  })
  await motion(s, 'picture sheet slides down', async () => {
    await pressNamed(web, 'Cancel')
    await labelled(web, 'Dismiss photo chooser', true)
  })

  // 10U cannot join: Owls play in 12U this season.
  await open(s, settingsPath(ids.tenU), 'Add to season')
  await press(web, { startsWith: ['Add to season,'] })
  await labelled(web, SPRING)
  const refusal = `${n('Owls')} already plays in ${n('12U')} this season`
  await motion(s, 'the refusal grows in under the season row', async () => {
    await pressNamed(web, SPRING)
    await shows(web, refusal)
  })
  await ctx.checkpoint(reduced ? 'conflict-reduced' : 'division-conflict', {
    expect: [{ text: holding(refusal) }],
    readBack: async () => {
      expect((await divisionRead(w, ids.tenU)).season).equals(null)
      // Directly under the season row.
      const text = await topText(web)
      const row = text.indexOf('add to season')
      expect(row).greaterThan(-1)
      expect(text.indexOf(refusal.toLowerCase())).greaterThan(row)
      expect(text.indexOf('time frame')).greaterThan(
        text.indexOf(refusal.toLowerCase())
      )
    }
  })
  await proof('division-settings-conflict.png')

  // Majors' page: the Add a team sheet rises and leaves down.
  // The league admin manages Majors' teams from its group page.
  await open(s, `/groups/division/${ids.majors}`, n('Majors'))
  await pressNamed(web, 'Teams')
  await settle(web)
  await motion(s, 'Add a team sheet rises', async () => {
    await pressNamed(web, 'Add team')
    await labelled(web, 'Team that competes')
  })
  await motion(s, 'Add a team sheet leaves down', async () => {
    await pressNamed(web, 'Cancel')
    await labelled(web, 'Team that competes', true)
  })
  motionClean(s)
}

/** E2. */
async function addAndRemoveSeason(
  ctx: HarnessContext,
  checked: boolean
): Promise<void> {
  const w = await seasonlessOf(ctx, checked)
  await seasonMoves(w, false)
  // Minors' own admin may not move it: no season row.
  const minors = await session(w, 'divisionAdmin', PHONE)
  await open(minors, settingsPath(w.ids.minors), 'Time frame')
  await ctx.checkpoint('no-season-row', {
    expect: [{ text: 'Time frame' }],
    readBack: async () => {
      const text = await topText(minors.web)
      expect(text).not.includes('add to season')
      expect(text).not.includes('remove from season')
    }
  })
  if (checked) await seasonMoves(w, true)
}

/** E3 on the web. */
async function orgsTabs(ctx: HarnessContext, checked: boolean): Promise<void> {
  const w = await seasonlessOf(ctx, checked)
  const { ids, n } = w
  const s = await session(w, 'leagueAdmin', PHONE)
  const { web } = s
  // 12U: the Division pill, its season row, Orgs last.
  await open(s, divisionPath(ids.twelveU), n('12U'))
  await kindPill(web, 'Division')
  await shows(web, `${SPRING} • Season`)
  await eventually(async () => {
    const tabs = await tabsOnTop(web)
    expect(tabs.names[tabs.names.length - 1]).equals('Orgs')
  })
  expect(await pillBeforeGear(web, '[aria-label="Division settings"]')).equals(
    true
  )
  await ctx.checkpoint('division-hero', {
    expect: [{ text: holding(`${SPRING} • Season`) }],
    readBack: async () => {
      expect((await tabsOnTop(web)).names).includes('Orgs')
    }
  })
  await shot(s, 'division-hero-after.png')
  // The season link is 44 pixels high to a finger, all of it its own.
  const target = await expression<{
    width: number
    height: number
    top: boolean
    bottom: boolean
  } | null>(
    web,
    `(() => {
    const link = Array.from(document.querySelectorAll('[aria-label="Open season ${SPRING}"]')).find(n => n.getClientRects().length > 0)
    if (link == null) return null
    const r = link.getBoundingClientRect()
    const x = r.left + r.width / 2
    const own = y => link.contains(document.elementFromPoint(x, y))
    return { width: r.width, height: r.height, top: own(r.top + 1), bottom: own(r.bottom - 1) }
  })()`
  )
  expect(target?.height, JSON.stringify(target)).at.least(44)
  expect(target?.top, JSON.stringify(target)).equals(true)
  expect(target?.bottom, JSON.stringify(target)).equals(true)
  // Orgs first unchecked: `TabPages` (`keep`) slides a page chosen for the
  // first time in as a spinner and draws it once it has landed. The tab bar
  // is scrolled to it before each check, so a check sees the press alone.
  await bringIntoView(web, 'Orgs')
  await pressNamed(web, 'Orgs')
  await shows(web, 'Parent Season')
  await shows(web, 'Parent League')
  await shows(web, n('Riverside LL'))
  await ctx.checkpoint('division-orgs', {
    expect: [
      { text: 'Parent League' },
      { text: 'Parent Season' },
      { text: holding(n('Riverside LL')) }
    ],
    readBack: async () => {
      const text = await topText(web)
      expect(text.indexOf('parent league')).lessThan(
        text.indexOf('parent season')
      )
    }
  })
  await shot(s, 'division-orgs-after.png')
  // Teams, beside it: Chats would ask this adult's age first.
  await pressNamed(web, 'Teams')
  await shows(web, 'Parent Season', true)
  await settle(web)
  await bringIntoView(web, 'Orgs')
  await motion(s, 'choosing Orgs slides the content', async () => {
    await pressNamed(web, 'Orgs')
    await shows(web, 'Parent Season')
    await settle(web)
  })
  await pressNamed(web, 'Teams')
  await shows(web, 'Parent Season', true)
  await settle(web)
  await bringIntoView(web, 'Orgs')
  await motion(s, 'the Orgs pill fill cross-fades', async () => {
    await pressNamed(web, 'Orgs')
    await shows(web, 'Parent Season')
  })
  // Each row opens its page.
  await pressNamed(web, n('Riverside LL'))
  await pathMatches(web, new RegExp(`^/groups/league/${ids.riverside}$`))
  await open(s, `${divisionPath(ids.twelveU)}?tab=orgs`, n('12U'))
  await pressNamed(web, 'Orgs').catch(() => undefined)
  await press(web, { exact: [`${SPRING}, Season`] })
  await pathMatches(web, new RegExp(`^/seasons/${ids.spring2027}$`))

  // Majors: Parent League only. Labor Day Classic: no Orgs.
  await open(s, divisionPath(ids.majors), n('Majors'))
  await pressNamed(web, 'Orgs')
  await shows(web, 'Parent League')
  await shows(web, 'Parent Season', true, 2000)
  await open(s, `/groups/division/${ids.laborDay}`, n('Labor Day Classic'))
  await kindPill(web, 'Division')
  expect((await tabsOnTop(web)).names).not.includes('Orgs')

  // Tigers: the Team pill left of the gear; Orgs lists the league, then
  // 12U above Minors.
  await open(s, `/teams/${ids.tigers}`, n('Tigers'))
  await kindPill(web, 'Team')
  expect(await pillBeforeGear(web, '[data-testid="team-card-gear"]')).equals(
    true
  )
  await ctx.checkpoint('team-hero', {
    expect: [{ text: holding(n('Tigers')) }, { text: 'Orgs' }]
  })
  await shot(s, 'team-hero-after.png')
  await pressNamed(web, 'Orgs')
  await shows(web, 'Parent League')
  const twelve = `${n('12U')}, ${SPRING} • Season · ${n('Riverside LL')}`
  const minors = `${n('Minors')}, ${n('Riverside LL')}`
  await labelled(web, twelve)
  await labelled(web, minors)
  expect(await labelsOnTop(web, l => l === twelve || l === minors)).deep.equals(
    [twelve, minors]
  )
  await ctx.checkpoint('team-orgs', {
    expect: [{ text: 'Parent League' }, { text: holding(n('Minors')) }]
  })
  await shot(s, 'team-orgs-after.png')
  motionClean(s)

  // 12U's staff: People joins the strip when the held division read answers.
  const member = await session(w, 'divisionMember', PHONE)
  // Held for whoever reads the group: no one else reads 12U or 10U while it
  // is, and a rule naming a person misses when the stack cannot tell whose
  // request it is.
  const hold = async (groupId: string): Promise<string> => {
    const { rule } = (await ctx.stack.control!.call('PUT', 'rules', {
      conversation: groupId,
      class: 'group-read',
      action: 'defer'
    })) as { rule: { id: string } }
    return rule.id
  }
  const release = async (id: string): Promise<void> => {
    await ctx.stack.control!.call('DELETE', `rules/${id}`)
  }
  const held12 = await hold(ids.twelveU)
  try {
    await open(member, divisionPath(ids.twelveU), n('12U'))
    await tabsOnTop(member.web).then(tabs => {
      expect(tabs.names).not.includes('People')
      expect(tabs.names).includes('Orgs')
    })
    await motion(
      member,
      'People joins the strip, Orgs moving along',
      async () => {
        await release(held12)
        await waitForExpression(
          member.web,
          `Array.from(document.querySelectorAll('[role="tab"]')).some(n => String(n.textContent).trim() === 'People')`,
          { timeout: 30000 }
        )
      }
    )
  } finally {
    await release(held12).catch(() => undefined)
  }
  const strip = (await tabsOnTop(member.web)).names
  expect(strip.slice(-2)).deep.equals(['People', 'Orgs'])

  // 10U's Orgs: no organization until the held read answers.
  const held10 = await hold(ids.tenU)
  try {
    await open(member, divisionPath(ids.tenU), n('10U'))
    await pressNamed(member.web, 'Orgs')
    await shows(member.web, 'No organizations you can see')
    await motion(
      member,
      'the Parent League row replaces the empty text',
      async () => {
        await release(held10)
        await shows(member.web, 'Parent League')
        await shows(member.web, 'No organizations you can see', true)
      }
    )
  } finally {
    await release(held10).catch(() => undefined)
  }
  await ctx.checkpoint('member-orgs', {
    expect: [{ text: 'Parent League' }, { text: holding(n('Riverside LL')) }]
  })
  motionClean(member)
}

/** The Seasons rows Home shows now, by their labels. */
async function seasonRows(s: Session, names: string[]): Promise<string[]> {
  return await labelsOnTop(s.web, label =>
    names.some(name => label.startsWith(`${name}, `))
  )
}

/** E4. */
async function homeSeasons(
  ctx: HarnessContext,
  checked: boolean
): Promise<void> {
  const w = await seasonlessOf(ctx, checked)
  const { ids, n } = w
  const seasons = [
    'Fall 2026',
    'Spring 2026',
    'Fall 2025',
    'Spring 2025',
    'Fall 2024',
    'Spring 2024',
    'Winter 2027'
  ]
  const s = await session(w, 'homeUser', PHONE)
  const { web } = s
  await shows(web, 'Seasons')
  await labelled(web, 'More seasons')
  const five = await seasonRows(s, seasons)
  expect(five).deep.equals([
    'Fall 2026, 2 divisions',
    'Spring 2026, 1 division',
    'Fall 2025, 1 division',
    'Spring 2025, 1 division',
    'Fall 2024, 1 division'
  ])
  // Seasons above Divisions.
  const text = await topText(web)
  expect(text.indexOf('seasons')).lessThan(text.indexOf('divisions'))
  await ctx.checkpoint('home-seasons', {
    expect: [{ text: 'Seasons' }, { text: 'Divisions' }],
    readBack: async () => {
      expect(await hasNamed(web, 'Create Season')).equals(false)
    }
  })
  await shot(s, 'home-after.png')
  await into(web, 'More seasons')
  await motion(s, 'More grows the seasons in', async () => {
    await pressNamed(web, 'More seasons')
    await labelled(web, 'Spring 2024, 1 division')
  })
  // A reload keeps the choice; the followed division's season is not listed.
  await visit(ctx, web, '/')
  await labelled(web, 'Less seasons')
  expect(await seasonRows(s, seasons)).deep.equals([
    ...five,
    'Spring 2024, 1 division'
  ])
  await into(web, 'Less seasons')
  await motion(s, 'Less collapses the seasons past five', async () => {
    await pressNamed(web, 'Less seasons')
    await labelled(web, 'Spring 2024, 1 division', true)
  })
  // From the keyboard, Enter on More and Enter again on the Less it becomes:
  // one button, which keeps the focus.
  const focused = async (): Promise<string | null> =>
    await web.web.evaluate(() =>
      document.activeElement === null
        ? null
        : document.activeElement.getAttribute('aria-label')
    )
  await focus(web, '[aria-label="More seasons"]')
  await web.m.pressKey({ key: 'enter' })
  await labelled(web, 'Spring 2024, 1 division')
  expect(await focused()).equals('Less seasons')
  await web.m.pressKey({ key: 'enter' })
  await labelled(web, 'Spring 2024, 1 division', true)
  expect(await focused()).equals('More seasons')
  // Divisions' More and Less are their own, and move too.
  await labelled(web, 'More divisions')
  await into(web, 'More divisions')
  await motion(s, 'More grows the divisions in', async () => {
    await pressNamed(web, 'More divisions')
    await labelled(web, 'Less divisions')
  })
  expect(await hasNamed(web, 'More seasons')).equals(true)
  await into(web, 'Less divisions')
  await motion(s, 'Less collapses the divisions', async () => {
    await pressNamed(web, 'Less divisions')
    await labelled(web, 'More divisions')
  })
  await press(web, { exact: ['Fall 2026, 2 divisions'] })
  await pathMatches(web, new RegExp(`^/seasons/${ids.fall2026}$`))
  await shows(web, 'Fall 2026')
  motionClean(s)

  // Minors' admin: no Seasons until a grant puts them in 12U.
  const follow = await apiAs(
    ctx,
    w.world,
    'divisionAdmin',
    'PUT',
    `/me/follows/division/${ids.twelveU}`
  )
  expect(follow.status, JSON.stringify(follow.body)).equals(200)
  const admin = await session(w, 'divisionAdmin', PHONE)
  await shows(admin.web, n('Minors'))
  await labelled(admin.web, `${SPRING}, 1 division`, true, 3000)
  await motion(
    admin,
    'the Seasons section grows in, pushing Divisions down',
    async () => {
      const granted = await apiAs(
        ctx,
        w.world,
        'leagueAdmin',
        'PUT',
        `/manage/division/${ids.twelveU}/people/${w.world.accounts.divisionAdmin.userId}/roles/coach`
      )
      expect(granted.status, JSON.stringify(granted.body)).equals(200)
      await labelled(admin.web, `${SPRING}, 1 division`)
    }
  )
  await ctx.checkpoint('home-seasons-appear', {
    expect: [{ text: 'Seasons' }, { text: holding(SPRING) }]
  })
  motionClean(admin)
}

/** The league's picture, uploaded by its admin; answers its stored name. */
async function leaguePicture(w: Seasonless): Promise<string> {
  const reply = await apiAs(
    w.ctx,
    w.world,
    'leagueAdmin',
    'PUT',
    `/groups/league/${w.ids.riverside}`,
    {
      picture: {
        image: {
          contentType: 'image/png',
          base64: plainPicture().toString('base64')
        }
      }
    }
  )
  expect(reply.status, JSON.stringify(reply.body)).equals(200)
  const [row] = await rows(
    w.ctx,
    'select logo_path from leagues where id = $1',
    [w.ids.riverside]
  )
  const stored = String(row?.logo_path ?? '')
  expect(stored, 'the league picture').not.equals('')
  return stored.split('/').filter(Boolean).pop()!
}

/** Presses a time-frame preset on the create screen's dates step. */
async function anyPreset(s: Session): Promise<void> {
  await press(s.web, {
    startsWith: ['Spring 2', 'Summer 2', 'Fall 2', 'Winter 2']
  })
}

/** E5. */
async function createInLeague(
  ctx: HarnessContext,
  checked: boolean
): Promise<void> {
  const w = await seasonlessOf(ctx, checked)
  const { ids, n } = w
  const picture = await leaguePicture(w)
  const s = await session(w, 'leagueAdmin', PHONE)
  const { web } = s
  await divisionsTab(s, w, ids.riverside, n('Riverside LL'), false)
  await motion(
    s,
    'the Choose a season picker slides up with its seasons',
    async () => {
      await pressNamed(web, 'Create division')
      await labelled(web, 'No season')
    }
  )
  await labelled(web, SPRING)
  await shows(web, `Reports to ${n('Riverside LL')} directly.`)
  await pressNamed(web, 'No season')
  await pathMatches(web, /^\/create\/division/)
  const placeholder = await web.web.evaluate(() =>
    document
      .querySelector('[aria-label="Division name"]')!
      .getAttribute('placeholder')
  )
  expect(placeholder).equals('Majors, Minors, AAA, AA, 10U, 11U')
  await shot(s, 'create-division-after.png')
  const made = n('Juniors')
  await fill(web, 'Division name', made)
  await pressNamed(web, 'Continue')
  await anyPreset(s)
  // The dates are the last step: no photo step.
  await labelled(web, 'Create Division')
  expect(await hasNamed(web, 'Continue')).equals(false)
  await ctx.checkpoint('create-in-league', {
    expect: [{ text: 'Create Division' }]
  })
  await pressNamed(web, 'Create Division')
  await pathMatches(web, /^\/create\//, true)
  await shows(web, made)
  const [row] = await rows(
    ctx,
    'select id, league_id, season_id from divisions where name = $1',
    [made]
  )
  expect(row.league_id).equals(ids.riverside)
  expect(row.season_id).equals(null)
  await eventually(async () => {
    const tile = await tileBeside(web, made, picture)
    expect(tile.pictures.length, "the league's picture").greaterThan(0)
  })

  // From Home, Create division keeps its photo step.
  await visit(ctx, web, '/')
  await shows(web, 'Home').catch(() => undefined)
  if (await hasNamed(web, 'Create Division'))
    await pressNamed(web, 'Create Division')
  else await visit(ctx, web, '/create/division')
  await pathMatches(web, /^\/create\/division/)
  await fill(web, 'Division name', n('Fall Ball'))
  await pressNamed(web, 'Continue')
  await anyPreset(s)
  await labelled(web, 'Continue')
  expect(await hasNamed(web, 'Create Division')).equals(false)
  await ctx.checkpoint('create-from-home', { expect: [{ text: 'Continue' }] })
  motionClean(s)
}

/** The Season screen's division rows, in order. */
async function seasonOrder(s: Session, names: string[]): Promise<string[]> {
  return await labelsOnTop(s.web, label =>
    names.some(name => label === `Open ${name}`)
  )
}

/**
 * Types `more` after what the field labelled `label` holds, and waits for
 * it to read `value`.
 */
async function typeOn(
  web: Session['web'],
  label: string,
  more: string,
  value: string
): Promise<void> {
  const bare = `[aria-label="${label}"]:is(input, textarea)`
  const top = `[data-scene-role="top"] ${bare}`
  const selector = (await exists(web, top)) ? top : bare
  // The field has kept its focus since it was filled, its caret after what it
  // holds: End makes sure of it, where a tap would put it where it landed.
  await web.m.pressKey({ key: 'End' })
  await web.m.inputText({ text: more })
  await web.web
    .waitFor(
      // No `??` or `?.` in here: this runs in the page, which has no helper
      // for them.
      (css: string, wanted: string) => {
        const input = document.querySelector<HTMLInputElement>(css)
        return input !== null && input.value === wanted
      },
      { timeout: 10000, pollMs: 100 },
      selector,
      value
    )
    .catch(async (error: unknown) => {
      const read = await web.web.evaluate(
        (css: string) =>
          Array.from(document.querySelectorAll<HTMLInputElement>(css)).map(
            node => node.value
          ),
        bare
      )
      throw new Error(
        `${label} read ${JSON.stringify(read)} by ${selector}, wanted ${value}: ${String(error)}`
      )
    })
}

/** E6. */
async function seasonAddExisting(
  ctx: HarnessContext,
  checked: boolean
): Promise<void> {
  const w = await seasonlessOf(ctx, checked)
  const { ids, n } = w
  const s = await session(w, 'leagueAdmin', PHONE)
  const { web } = s
  const seasonPath = `/seasons/${ids.spring2027}`
  await open(s, seasonPath, SPRING)
  await kindPill(web, 'Season')
  await labelled(web, 'Add Division')
  await ctx.checkpoint('season-screen', {
    expect: [{ text: 'Add Division' }, { text: holding(n('12U')) }]
  })
  await shot(s, 'season-screen-after.png')
  await pressNamed(web, 'Add Division')
  const league = `In ${n('Riverside LL')}`
  const adds = (name: string): string => `Add ${n(name)}`
  const inLeague = ['10U', 'Majors', 'Minors'].map(adds)
  const added = async (): Promise<string[]> =>
    await labelsOnTop(
      web,
      label => label.startsWith('Add ') && label.includes(w.world.nonce)
    )
  // Opening the search is the stack's move; the section is checked growing
  // back in below, when the search is cleared.
  await pressNamed(web, 'Add existing division')
  await shows(web, league)
  await labelled(web, inLeague[2])
  await settle(web)
  expect(await added()).deep.equals(inLeague)
  await ctx.checkpoint('season-add-existing', {
    expect: [
      { text: 'Add existing division' },
      { text: holding(league) },
      { text: 'Other divisions' }
    ],
    readBack: async () => {
      expect(await topText(web)).not.includes('share roles and permissions')
    }
  })
  await shows(web, `${n('Majors')} takes this season’s dates.`)
  await shot(s, 'season-add-existing-after.png')
  const wide = await session(w, 'leagueAdmin', WIDE)
  await open(wide, seasonPath, SPRING)
  await pressNamed(wide.web, 'Add Division')
  await pressNamed(wide.web, 'Add existing division')
  await labelled(wide.web, inLeague[2])
  // In a browser of any width the field is above the divisions it searches.
  const boxes = await boundsOf(wide.web, [SEARCH, inLeague[0]])
  expect(boxes[SEARCH][1]).lessThan(boxes[inLeague[0]][1])
  await shot(wide, 'season-add-existing-wide-after.png')
  await motion(s, "typing swaps the hint's sentence", async () => {
    await fill(web, SEARCH, 'm')
    await shows(web, 'Choose the group to invite.')
  })
  // Typed on from what the field holds, as a person types: `fill` would
  // clear it first, through the full list.
  await motion(s, 'maj: only Majors stays', async () => {
    await typeOn(web, SEARCH, 'aj', 'maj')
    await eventually(async () => {
      expect(await added()).deep.equals([adds('Majors')])
    })
  })
  await motion(s, 'zzz: the section collapses', async () => {
    await typeOn(web, SEARCH, 'zzz', 'majzzz')
    await shows(web, league, true)
  })
  await fill(web, SEARCH, 'labor')
  const labor = `Choose ${n('Labor Day Classic')}`
  await labelled(web, labor)
  await settle(web)
  await bringIntoView(web, labor)
  await motion(s, 'the search gives way to the review card', async () => {
    await pressNamed(web, labor)
    await labelled(web, 'Choose another group')
  })
  // Joining the league shares its roles: said here, and not on the page.
  await shows(
    web,
    `Joining ${n('Riverside LL')} shares roles and permissions: its administrators can manage ${n('Labor Day Classic')}.`
  )
  await settle(web)
  await shot(s, 'season-review-roles-after.png')
  await bringIntoView(web, 'Choose another group')
  await motion(s, 'the review card gives way to the search', async () => {
    await pressNamed(web, 'Choose another group')
    await labelled(web, labor)
  })
  await motion(s, 'In Riverside LL grows back in', async () => {
    await pressNamed(web, 'Clear search')
    await shows(web, league)
    await labelled(web, adds('Majors'))
  })
  // Adding goes back to the Season screen, the stack's move; Majors' row
  // joins as the screen reads the season again.
  await pressNamed(web, adds('Majors'))
  await shows(web, 'Add Division')
  await motion(
    s,
    'Majors joins the season',
    async () => {
      await labelled(web, `Open ${n('Majors')}`)
      await settle(web)
    },
    [],
    { settledOk: true }
  )
  const both = [n('12U'), n('Majors')]
  expect((await divisionRead(w, ids.majors)).season?.id).equals(ids.spring2027)

  // Sort: grips grow in, Majors dragged above 12U, Done.
  // Sorting names each row's drag wrapper ("Reorder …") around the row it
  // already drew: a label arriving, not a box popping in.
  await motion(
    s,
    'Sort grows the grips in and swaps the header pills',
    async () => {
      await pressNamed(web, 'Sort divisions')
      await waitForExpression(
        web,
        `document.querySelectorAll('[data-roster-grip]').length === 2`,
        { timeout: 15000 }
      )
    },
    [/^Reorder /]
  )
  const first = await seasonOrder(s, both)
  const [lower, upper] = [first[1], first[0]].map(label =>
    label.slice('Open '.length)
  )
  // The lifted row hands its place to the dragged card at the pickup and
  // takes it back at the drop, each where the other stands: a swap the
  // check cannot pair, not a pop. The rows around it are still judged.
  await motion(
    s,
    'the drag opens a gap and the drop lands in it',
    async () => {
      await dragAbove(web, lower, upper)
    },
    [
      'Roster dragged card',
      `Reorder ${lower}`,
      `Drag ${lower}`,
      `Open ${lower}`,
      lower,
      'sort-grip',
      'emblem',
      'chevron_right',
      /^[A-Z0-9]{1,3}$/,
      // The insertion line follows the pointer, as the dragged card does.
      'Division insertion point'
    ]
  )
  await motion(
    s,
    'Done shrinks the grips and fades the header pills back',
    async () => {
      await pressNamed(web, 'Done sorting divisions')
      await waitForExpression(
        web,
        `document.querySelectorAll('[data-roster-grip]').length === 0`,
        { timeout: 15000 }
      )
    },
    // Done takes the drag wrappers' names away from the rows they hold.
    [/^Reorder /]
  )
  await eventually(async () => {
    expect(await seasonOrder(s, both)).deep.equals([
      `Open ${lower}`,
      `Open ${upper}`
    ])
  })
  // On the phone: the wide window, opened after it, is the default.
  await ctx.checkpoint(
    'season-sorted',
    { expect: [{ text: holding(lower) }, { text: holding(upper) }] },
    web.m
  )

  // Lakeside LL: the tab opens on 20 of its 21 entries, and See more grows
  // the last, Clinic 01, in at the end.
  const clinic = `Open ${n('Lakeside Clinic 01')}`
  await open(s, leaguePath(ids.lakeside), n('Lakeside LL'))
  await pressNamed(web, 'Divisions')
  await offered(web, 'See more')
  const entries = async (): Promise<string[]> =>
    await labelsOnTop(
      web,
      l => l.startsWith('Open season ') || l.includes('Lakeside Clinic')
    )
  const opening = await entries()
  expect(opening).length(20)
  expect(opening).not.includes(clinic)
  await into(web, 'See more')
  await motion(s, 'Lakeside See more grows Clinic 01 in', async () => {
    await pressNamed(web, 'See more')
    await labelled(web, clinic)
  })
  expect(await entries()).deep.equals([...opening, clinic])
  await eventually(async () => {
    expect(await hasNamed(web, 'See more')).equals(false)
  })

  // An empty season: "No divisions yet" gives way to the list as Minors,
  // added from Add existing division, joins it.
  const made = await apiAs(ctx, w.world, 'leagueAdmin', 'POST', '/seasons', {
    leagueId: ids.riverside,
    name: 'Fall 2027',
    startsOn: '2027-09-01',
    endsOn: '2027-11-30',
    timezone: 'UTC',
    idempotencyKey: `${w.world.nonce}-fall-2027`
  })
  expect(made.status, JSON.stringify(made.body)).equals(201)
  const fall = (made.body as { id: string }).id
  await open(s, `/seasons/${fall}`, 'Fall 2027')
  await shows(web, 'No divisions yet')
  await pressNamed(web, 'Add Division')
  await pressNamed(web, 'Add existing division')
  await labelled(web, adds('Minors'))
  // The page is as tall as it will be before it is scrolled to the row.
  await settle(web)
  await bringIntoView(web, adds('Minors'))
  // Back to the Season screen is the stack's move; the list grows in as the
  // screen reads the season again.
  await pressNamed(web, adds('Minors'))
  await shows(web, 'Add Division')
  await motion(
    s,
    'No divisions yet gives way to the list',
    async () => {
      await labelled(web, `Open ${n('Minors')}`)
      await shows(web, 'No divisions yet', true)
      await settle(web)
    },
    [],
    { settledOk: true }
  )
  motionClean(s)
}

/** The season picker as drawn: its header, its list, and what of it shows. */
async function pickerDrawn(s: Session): Promise<{
  width: number
  height: number
  window: { width: number; height: number }
  cancel: { top: number; bottom: number }
  labels: string[]
  shown: string[]
}> {
  return await expression(
    s.web,
    `(() => {
    const scenes = Array.from(document.querySelectorAll('[data-testid="season-picker"]'))
      .filter(node => node.getClientRects().length > 0)
    const scene = scenes[scenes.length - 1]
    const box = scene.getBoundingClientRect()
    const rows = Array.from(scene.querySelectorAll('[role="button"][aria-label]'))
      .filter(node => node.getAttribute('aria-label') !== 'Cancel')
    const cancel = Array.from(scene.querySelectorAll('[role="button"]'))
      .find(node => String(node.textContent).trim() === 'Cancel').getBoundingClientRect()
    return {
      width: box.width,
      height: box.height,
      window: { width: window.innerWidth, height: window.innerHeight },
      cancel: { top: cancel.top, bottom: cancel.bottom },
      labels: rows.map(node => node.getAttribute('aria-label')),
      shown: rows.filter(node => {
        const row = node.getBoundingClientRect()
        const at = document.elementFromPoint(row.left + row.width / 2, row.top + row.height / 2)
        return at !== null && node.contains(at)
      }).map(node => node.getAttribute('aria-label'))
    }
  })()`
  )
}

/** A league with more seasons than a screen holds, in each season picker. */
async function longSeasonList(
  ctx: HarnessContext,
  checked: boolean
): Promise<void> {
  const w = await seasonlessOf(ctx, checked)
  const { ids, n } = w
  // Two a year before Spring 2027, back to 2015.
  const past: string[] = []
  let oldestId = ''
  for (let year = 2026; year >= 2015; year--)
    for (const [name, starts, ends] of [
      ['Fall', '09-01', '11-30'],
      ['Spring', '03-01', '05-31']
    ]) {
      const made = await apiAs(
        ctx,
        w.world,
        'leagueAdmin',
        'POST',
        '/seasons',
        {
          leagueId: ids.riverside,
          name: `${name} ${year}`,
          startsOn: `${year}-${starts}`,
          endsOn: `${year}-${ends}`,
          timezone: 'UTC',
          idempotencyKey: `${w.world.nonce}-${name}-${year}`
        }
      )
      expect(made.status, JSON.stringify(made.body)).equals(201)
      oldestId = (made.body as { id: string }).id
      past.push(`${name} ${year}`)
    }
  const oldest = past[past.length - 1]
  for (const [size, reduced, frame] of [
    [PHONE, false, 'season-list'],
    [WIDE, false, 'season-list-wide'],
    [PHONE, true, 'season-list-reduced']
  ] as const) {
    if (reduced && !checked) continue
    const s = await session(w, 'leagueAdmin', size, { reduced })
    const { web } = s
    /**
     * The picker `opens` puts up: the whole window, every one of `wanted`
     * listed, the last brought into reach under a header that stays; then
     * Cancel takes it down.
     */
    const picker = async (
      name: string,
      title: string,
      wanted: string[],
      opens: () => Promise<void>
    ): Promise<void> => {
      await motion(s, `${frame}: ${name} comes up`, async () => {
        await opens()
        await shows(web, title)
        await labelled(web, wanted[0])
      })
      const top = await pickerDrawn(s)
      expect(top.labels, name).deep.equals(wanted)
      expect([top.width, top.height], `${name} fills the window`).deep.equals([
        top.window.width,
        top.window.height
      ])
      const last = wanted[wanted.length - 1]
      expect(top.shown, `${name} is longer than a screen`).not.includes(last)
      await ctx.checkpoint(`${frame}-${name}`, {
        expect: [{ text: title }, { text: 'Cancel' }, { text: wanted[0] }]
      })
      await shot(s, `${frame}-${name}-after.png`)
      await bringIntoView(web, last)
      await settle(web)
      const end = await pickerDrawn(s)
      expect(end.shown, `${name} reaches its last row`).includes(last)
      expect(end.cancel, `${name} keeps its header`).deep.equals(top.cancel)
      await shot(s, `${frame}-${name}-end-after.png`)
      await motion(s, `${frame}: ${name} goes back down`, async () => {
        await pressNamed(web, 'Cancel')
        await labelled(web, last, true)
      })
    }
    const createDivision = async (): Promise<void> => {
      await pressNamed(web, 'Create division')
    }
    await open(s, leaguePath(ids.riverside), n('Riverside LL'))
    await pressNamed(web, 'Divisions')
    await labelled(web, `Open season ${SPRING}`)
    await settle(web)
    await picker(
      'choose',
      'Choose a season',
      [SPRING, ...past, 'No season'],
      createDivision
    )
    await open(s, `/seasons/${ids.spring2027}`, SPRING)
    await pressNamed(web, 'Add Division')
    await labelled(web, 'Copy divisions from a previous season')
    await settle(web)
    await picker('copy', 'Copy divisions from', past, async () => {
      await press(web, { exact: ['Copy divisions from a previous season'] })
    })
    await open(s, settingsPath(ids.majors), 'Add to season')
    const addToSeason = async (): Promise<void> => {
      await press(web, { startsWith: ['Add to season,'] })
    }
    await picker('add', 'Add to season', [SPRING, ...past], addToSeason)
    // The first pass: the oldest season, from the end of the list.
    if (frame === 'season-list') {
      await addToSeason()
      await labelled(web, oldest)
      // Named by its dates, which are not said twice.
      await shows(web, `${n('Majors')} takes ${oldest}’s dates`)
      await shows(web, `takes ${oldest}’s dates: `, true)
      await bringIntoView(web, oldest)
      await settle(web)
      await pressNamed(web, oldest)
      await shows(web, `${oldest} • Season`)
      const read = await divisionRead(w, ids.majors)
      expect(read.season?.id).equals(oldestId)
      const left = await apiAs(
        ctx,
        w.world,
        'leagueAdmin',
        'PUT',
        `/groups/division/${ids.majors}`,
        { seasonId: null }
      )
      expect(left.status, JSON.stringify(left.body)).equals(200)
    }
    motionClean(s)
  }
}

/** How far the page on top is scrolled, and how far it can be. */
async function scrolled(s: Session): Promise<{ at: number; room: number }> {
  return await expression(
    s.web,
    `(() => {
    const row = Array.from(document.querySelectorAll('[aria-label^="Open "], [data-testid^="division-priority-row-"]'))
      .find(node => node.getClientRects().length > 0)
    for (let at = row; at; at = at.parentElement) {
      const style = getComputedStyle(at)
      if (/auto|scroll/.test(style.overflowY) && at.scrollHeight > at.clientHeight + 1)
        return { at: at.scrollTop, room: at.scrollHeight - at.clientHeight }
    }
    const page = document.scrollingElement
    return { at: page.scrollTop, room: page.scrollHeight - page.clientHeight }
  })()`
  )
}

/** One quick stroke up with a finger, starting on the middle of a row. */
async function flickRow(s: Session, css: string): Promise<void> {
  const from = await expression<{ x: number; y: number } | null>(
    s.web,
    `(() => {
    const rows = Array.from(document.querySelectorAll(${JSON.stringify(css)}))
      .map(node => node.getBoundingClientRect())
      .filter(box => box.height > 0 && box.top > 350 && box.bottom < 740)
    return rows.length === 0 ? null : { x: Math.round(rows[0].x + rows[0].width / 2), y: Math.round(rows[0].y + rows[0].height / 2) }
  })()`
  )
  expect(from, `a row of ${css} on screen`).not.equals(null)
  const { m } = s.web
  await m.pointerDown({ ...from!, pointerType: 'touch' })
  await m.pointerMove({ x: from!.x, y: from!.y - 220, pointerType: 'touch' })
  await m.pointerUp({ pointerType: 'touch' })
}

/** A finger on a division row scrolls the page, except in Sort. */
async function rowsScrollByTouch(ctx: HarnessContext): Promise<void> {
  const w = await seasonlessOf(ctx)
  const { ids, n } = w
  // A season long enough to scroll: ten of Lakeside LL's clinics.
  const made = await apiAs(ctx, w.world, 'lakesideAdmin', 'POST', '/seasons', {
    leagueId: ids.lakeside,
    name: 'Clinics',
    // Ahead, so Umpire requirements lists its divisions.
    startsOn: '2027-04-01',
    endsOn: '2027-06-30',
    timezone: 'UTC',
    idempotencyKey: `${w.world.nonce}-clinics`
  })
  expect(made.status, JSON.stringify(made.body)).equals(201)
  const clinics = (made.body as { id: string }).id
  for (let clinic = 1; clinic <= 10; clinic++) {
    const id = ids[`lakesideClinic${String(clinic).padStart(2, '0')}`]
    const joined = await apiAs(
      ctx,
      w.world,
      'lakesideAdmin',
      'PUT',
      `/groups/division/${id}`,
      { seasonId: clinics }
    )
    expect(joined.status, JSON.stringify(joined.body)).equals(200)
  }
  const row = '[aria-label^="Open Lakeside Clinic"]'
  for (const role of ['lakesideAdmin', 'homeUser']) {
    const s = await session(w, role, PHONE, { touch: true })
    await open(s, `/seasons/${clinics}`, 'Clinics')
    await labelled(s.web, `Open ${n('Lakeside Clinic 05')}`)
    await settle(s.web)
    expect((await scrolled(s)).room, 'room to scroll').greaterThan(150)
    await flickRow(s, row)
    await eventually(async () => {
      expect((await scrolled(s)).at, `${role} scrolls`).greaterThan(100)
    })
    // A flick opens nothing.
    await pathMatches(s.web, /^\/seasons\//)
    await ctx.checkpoint(`season-row-scrolls-${role.toLowerCase()}`, {
      expect: [{ text: holding(n('Lakeside Clinic 05')) }]
    })
    if (role !== 'lakesideAdmin') continue
    await shot(s, 'season-touch-scroll-after.png')

    // The league's Umpire requirements: every division of it, the same way.
    await open(
      s,
      `/groups/league/${ids.lakeside}/umpire-requirements`,
      n('Lakeside Clinic 05')
    )
    await settle(s.web)
    await flickRow(s, '[data-testid^="division-priority-row-"]')
    await eventually(async () => {
      expect((await scrolled(s)).at, 'requirements scroll').greaterThan(100)
    })
    await shot(s, 'requirements-touch-scroll-after.png')
  }
}

/**
 * Every drop a Sort takes lands where its rows are drawn: on the Season
 * screen and Umpire requirements, with a mouse or with a finger.
 */
async function sortDropsLand(
  ctx: HarnessContext,
  pointerType: 'mouse' | 'touch'
): Promise<void> {
  const w = await seasonlessOf(ctx)
  const { ids, n } = w
  // A season of three of Lakeside LL's clinics, and Riverside LL's three
  // divisions not yet over under Umpire requirements: each list whole on a phone's screen.
  const made = await apiAs(ctx, w.world, 'lakesideAdmin', 'POST', '/seasons', {
    leagueId: ids.lakeside,
    name: 'Sorting',
    startsOn: '2027-04-01',
    endsOn: '2027-06-30',
    timezone: 'UTC',
    idempotencyKey: `${w.world.nonce}-sorting`
  })
  expect(made.status, JSON.stringify(made.body)).equals(201)
  const season = (made.body as { id: string }).id
  for (const id of [
    ids.lakesideClinic11,
    ids.lakesideClinic12,
    ids.lakesideClinic13
  ]) {
    const joined = await apiAs(
      ctx,
      w.world,
      'lakesideAdmin',
      'PUT',
      `/groups/division/${id}`,
      { seasonId: season }
    )
    expect(joined.status, JSON.stringify(joined.body)).equals(200)
  }
  const screens = [
    {
      screen: 'season',
      role: 'lakesideAdmin',
      path: `/seasons/${season}`,
      names: ['11', '12', '13'].map(one => n(`Lakeside Clinic ${one}`))
    },
    {
      screen: 'requirements',
      role: 'leagueAdmin',
      path: `/groups/league/${ids.riverside}/umpire-requirements`,
      names: ['10U', '12U', 'Majors'].map(n)
    }
  ]
  /** From, onto (both by place), and where on the row it is released. */
  const drops: Array<[number, number, DropAt]> = [
    [0, 1, 'upper'],
    [0, 1, 'lower'],
    [0, 2, 'upper'],
    [0, 2, 'lower'],
    [0, -1, 'below'],
    [2, 0, 'upper'],
    [2, 0, 'lower'],
    [2, 1, 'upper'],
    [1, 2, 'lower'],
    [1, 0, 'upper']
  ]
  for (const { screen, role, path, names } of screens) {
    const s = await session(w, role, PHONE, {
      touch: pointerType === 'touch'
    })
    await open(s, path, names[0])
    await pressNamed(s.web, 'Sort divisions')
    await waitForExpression(
      s.web,
      `document.querySelectorAll('[data-roster-grip]').length === ${names.length}`,
      { timeout: 15000 }
    )
    await settle(s.web)
    for (const [from, onto, at] of drops) {
      const before = await sortedNames(s.web, names)
      expect(before, 'every row is listed').length(names.length)
      const moving = before[from]
      const rest = before.filter(name => name !== moving)
      const target = onto < 0 ? rest[rest.length - 1] : before[onto]
      const wanted = [...rest]
      wanted.splice(rest.indexOf(target) + (at === 'upper' ? 0 : 1), 0, moving)
      await dropOn(s.web, moving, target, at, pointerType)
      const drop = `${screen}, ${pointerType}: ${moving} on ${target}, ${at}`
      await eventually(async () => {
        expect(await sortedNames(s.web, names), drop).deep.equals(wanted)
      }, 5000)
    }
    await ctx.checkpoint(`sorted-${screen}-${pointerType}`, {
      expect: [{ text: holding(names[0]) }]
    })
  }
}

type Steps = (ctx: HarnessContext, checked: boolean) => Promise<void>

/** A scenario that takes `steps` and leaves their motion unchecked. */
function unchecked(steps: Steps): (ctx: HarnessContext) => Promise<void> {
  return async ctx => {
    await steps(ctx, false)
  }
}

/** Its sibling: the same steps with each change in `checkMotion`, and again under Reduce Motion where `steps` says so. */
function withMotion(steps: Steps): (ctx: HarnessContext) => Promise<void> {
  return async ctx => {
    await steps(ctx, true)
  }
}

export default defineHarness({
  id: 'schedule/seasons/seasonless-divisions',
  title:
    'League divisions need no season: the League page interleaves them with its seasons, a league admin adds one to a season and takes it out, Orgs tabs, Home lists its seasons, and the Season screen adds existing divisions, on the web',
  kind: 'e2e',
  covers: [
    'src/app/screens/LeaguePage.tsx',
    'src/app/screens/leagueDivisionRows.ts',
    'src/app/screens/leagueTeamRows.ts',
    'src/app/components/SearchField.tsx',
    'src/app/screens/GroupSettingsScreen.tsx',
    'src/app/screens/DivisionPresentation.tsx',
    'src/app/screens/OrgsTab.tsx',
    'src/app/screens/teamOrgs.ts',
    'src/app/screens/TeamScreen.tsx',
    'src/app/screens/TeamPage.tsx',
    'src/app/screens/HomeScreen.tsx',
    'src/app/screens/homeListExpanded.ts',
    'src/app/screens/CreateGroupScreen.tsx',
    'src/app/screens/SeasonScreen.tsx',
    'src/app/umpires/UmpireRequirementsScreen.tsx',
    'src/app/screens/GroupLinkScreen.tsx',
    'src/app/screens/existingDivisions.ts',
    'src/app/screens/GroupScreen.tsx',
    'src/app/screens/LevelPeopleTab.tsx',
    'src/app/components/KindPill.tsx',
    'src/app/components/PillTabs.tsx',
    'src/app/components/ChoiceSheet.tsx',
    'src/app/components/PickerScene.tsx',
    'src/app/screens/SeasonPicker.tsx',
    'src/app/components/DateRangeRow.tsx',
    'src/app/components/HeroCard.tsx',
    'src/app/components/PictureSheet.tsx',
    'src/app/components/Reveal.tsx',
    'src/app/components/presenceMotion.ts',
    'src/app/components/SectionHeader.tsx',
    'src/server/routes/groups.ts',
    'src/server/routes/seasons.ts',
    'src/server/seasons/**',
    'src/server/groups/publicSummary.ts',
    'src/server/groups/createGroup.ts',
    'src/server/home/*',
    'src/migrate/migrations/157thinSeasons.ts',
    'src/server/dev/fixtures/seasonlessLeague.ts',
    'e2e/faults/requestRules.ts'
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
  minutes: 12,
  guards: [],
  faults: ['api-500', 'wrong-data', 'hidden-element', 'blank-screen'],
  manual: false,
  scenarios: {
<<<<<<< origin/develop
    'league-lists-seasonless': unchecked(leagueListsSeasonless),
    'league-lists-seasonless-motion': withMotion(leagueListsSeasonless),
    'league-teams': unchecked(leagueTeams),
    'league-teams-motion': withMotion(leagueTeams),
    'add-and-remove-season': unchecked(addAndRemoveSeason),
    'add-and-remove-season-motion': withMotion(addAndRemoveSeason),
    'orgs-tabs': unchecked(orgsTabs),
    'orgs-tabs-motion': withMotion(orgsTabs),
    'home-seasons': unchecked(homeSeasons),
    'home-seasons-motion': withMotion(homeSeasons),
    'create-in-league': unchecked(createInLeague),
    'create-in-league-motion': withMotion(createInLeague),
    'season-add-existing': unchecked(seasonAddExisting),
    'season-add-existing-motion': withMotion(seasonAddExisting),
    'long-season-list': unchecked(longSeasonList),
    'long-season-list-motion': withMotion(longSeasonList),
=======
    'league-lists-seasonless': leagueListsSeasonless,
    'league-teams': leagueTeams,
    'add-and-remove-season': addAndRemoveSeason,
    'orgs-tabs': orgsTabs,
    'home-seasons': homeSeasons,
    'create-in-league': createInLeague,
    'season-add-existing': seasonAddExisting,
    'joined-row-takes-tap': joinedRowTakesTap,
    'long-season-list': longSeasonList,
>>>>>>> paul/schedulingImprovements
    'rows-scroll-by-touch': rowsScrollByTouch,
    'sort-drops-land': async ctx => {
      await sortDropsLand(ctx, 'mouse')
    },
    'sort-drops-land-touch': async ctx => {
      await sortDropsLand(ctx, 'touch')
    }
  }
})
