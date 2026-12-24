import { expect } from 'chai'

import type { HarnessContext } from '../../../core/spec'
import { defineHarness } from '../../../core/spec'
import {
  contactSheet,
  lumaDiffs,
  recordScreen,
  screenshotText,
  videoSize
} from '../../../core/video'
import { captureUnavailable } from '../../../rigs/app/keyboardDock'
import {
  type Bounds,
  byId,
  centre,
  gripOf,
  scaleOf,
  screenOf,
  type ViewNode
} from '../../../rigs/app-shell/longListsLogic'
import { pause, settled, tapAt } from '../../../rigs/app-shell/longListsPhone'
import {
  bottomOf,
  bringClear,
  check,
  named,
  onPhone,
  open,
  picture,
  press,
  pressUntil,
  type SeasonsPhone,
  see,
  shownNow,
  unseen,
  until,
  wordsOf
} from '../../../rigs/schedule/seasonsPhone'
import { apiAs } from '../divisions/divisionWeb'

/**
 * Lists of teams and divisions on the phone app over the
 * `seasonless-league` world, whose web halves are scenarios of
 * `schedule/seasons/seasonless-divisions`.
 *
 * `league-teams`: Lakeside LL's Teams tab opens on its five most recent
 * teams; More grows ten in, then the last four, the page staying where the
 * reader had it. A team's divisions open from its chips, Leave asks first
 * and then takes the team off the list, Create offers a team or a
 * placeholder, and a placeholder in no division opens from its row.
 *
 * `following-badge`: a division followed on Home loses its Following badge,
 * over frames, as a grant there makes its follower a coach.
 *
 * `sort-drops-season` and `sort-drops-requirements`: in Sort, a division
 * released on the upper or lower half of a row, or below the last, lands
 * where the web's `sort-drops-land` puts it.
 */

async function leagueTeams(ctx: HarnessContext): Promise<void> {
  await onPhone(ctx, 'league-teams', 'lakesideAdmin', async run => {
    const { ids, n, phone } = run
    const { m } = phone
    const tab = `groups/league/${ids.lakeside}?tab=teams`
    const row = (name: string): string => `Open ${n(`Lakeside ${name}`)}`
    // A team's own row, not its chips, which open its divisions.
    const teamRow = new RegExp(
      `^Open Lakeside (Comets|Visitors|Anchors|Bison|Reserves \\d+) ${run.world.nonce}$`
    )
    /** The last team listed, right over More where there is one. */
    const lastTeam = (nodes: ViewNode[]): string => {
      const foot = shownNow(nodes, 'More teams')?.y ?? Infinity
      const last = named(nodes, teamRow)
        .filter(node => node.bounds!.y < foot)
        .at(-1)
      return last == null ? '' : wordsOf(last)
    }
    await open(run, tab, row('Comets'))
    const first = named(await settled(m), teamRow).map(wordsOf)
    const five = ['Comets', 'Visitors', 'Anchors', 'Bison', 'Reserves 15'].map(
      row
    )
    check(
      run,
      first.every((name, place) => name === five[place]),
      `the tab opens on the most recent teams: ${first.join(', ')}`
    )
    /** More, with the row over it held in place. */
    const more = async (over: string, last: string): Promise<void> => {
      const button = await bringClear(run, 'More teams')
      const before = await settled(m)
      check(run, lastTeam(before) === over, `${over} is over More`)
      const stood = shownNow(before, over)!
      await tapAt(m, button)
      await until(run, 'More grows teams in under it', nodes =>
        named(nodes, teamRow).some(
          node => node.bounds!.y > stood.y + stood.height / 2
        )
      )
      const now = shownNow(await settled(m), over)
      check(
        run,
        now != null && Math.abs(now.y - stood.y) <= 2 * scaleOf(before),
        `the page stays put: ${over} has not moved`
      )
      await bringClear(run, last)
    }
    await picture(run, 'league-teams-five')
    await more(row('Reserves 15'), row('Reserves 5'))
    await more(row('Reserves 5'), row('Reserves 1'))
    await unseen(run, 'More teams')

    // Leave, from the last team, which plays nowhere in the league.
    const leaving = n('Lakeside Reserves 1')
    const leave = `Leave ${leaving} from ${n('Lakeside LL')}`
    const confirm = 'Break relationship'
    await pressUntil(run, leave, 'Leave asks first', nodes =>
      shownNow(nodes, confirm)
    )
    await picture(run, 'league-teams-leave')
    await press(run, 'Cancel')
    await unseen(run, confirm)
    await see(run, `Open ${leaving}`)
    await pressUntil(run, leave, 'Leave asks again', nodes =>
      shownNow(nodes, confirm)
    )
    await press(run, confirm)
    await unseen(run, confirm)
    await until(
      run,
      `${leaving} leaves the list`,
      nodes => named(nodes, `Open ${leaving}`).length === 0
    )

    // Create: a team, or a placeholder the league keeps.
    await open(run, tab, row('Comets'))
    await press(run, 'Create team')
    await see(run, 'Team')
    await see(run, 'Placeholder team')
    await press(run, 'Cancel')
    await unseen(run, 'Cancel')

    // The Comets' two divisions, by their chips.
    const chip = /^Open .*Lakeside Winter 2027 /
    await see(run, /^Open .*Lakeside Spring 2024 /)
    await press(run, chip)
    await see(run, 'Division')
    await see(run, n('Lakeside Winter 2027'))

    // The placeholder's row, the only way to its page.
    await open(run, tab, row('Visitors'))
    // An iPhone reads a row by its label alone, without its second line.
    if (run.phone.platform === 'android') await see(run, 'Placeholder team')
    await press(run, row('Visitors'))
    await until(
      run,
      'the placeholder’s own page opens',
      nodes =>
        shownNow(nodes, n('Lakeside Visitors')) != null &&
        named(nodes, 'More teams').length === 0 &&
        named(nodes, 'Retry group').length === 0
    )
    await picture(run, 'league-teams-placeholder')
  })
}

/** Whether the phone's own picture reads Following, as a person reads it. */
async function saysFollowing(
  run: SeasonsPhone,
  name: string
): Promise<boolean> {
  await picture(run, name)
  const file = run.ctx.artifact(`${name}-${run.phone.platform}.png`)
  // An iPhone reads the row as one element named for its division, so the
  // badge is read off the picture on both.
  return screenshotText([file])[0].lines.some(line =>
    /\bFollowing\b/.test(line)
  )
}

async function followingBadge(ctx: HarnessContext): Promise<void> {
  await onPhone(
    ctx,
    'following-badge',
    'divisionAdmin',
    async run => {
      const { ids, n, phone, world } = run
      const { m, platform } = phone
      const majors = new RegExp(`^(Open )?${n('Majors')}`)
      const row = await bringClear(run, majors)
      check(
        run,
        await saysFollowing(run, 'following-badge-before'),
        'the followed division has the Following badge'
      )
      const screen = screenOf(await settled(m))
      const grant = async (): Promise<void> => {
        const granted = await apiAs(
          ctx,
          world,
          'leagueAdmin',
          'PUT',
          `/manage/division/${ids.majors}/people/${world.accounts.divisionAdmin.userId}/roles/coach`
        )
        expect(granted.status, JSON.stringify(granted.body)).equals(200)
        // Home hears of the grant and draws the row again; what is read
        // after is a new picture each time, until the badge is not in it.
        for (let look = 0; look < 20; look++) {
          await pause(1000)
          if (!(await saysFollowing(run, 'following-badge-after'))) return
        }
        expect.fail('the Following badge never left')
      }
      let acted = false
      let file: string | undefined
      try {
        file = (
          await recordScreen(
            m,
            ctx.runDir,
            `following-badge-${platform}`,
            async () => {
              acted = true
              await grant()
            }
          )
        ).file
      } catch (error) {
        if (acted || !captureUnavailable(error)) throw error
        ctx.degrade('this phone’s screen cannot be recorded: motion not read')
        await grant()
      }
      run.lines.push('ok: the badge leaves as the follow becomes a role')
      check(
        run,
        shownNow(await settled(m), majors) != null,
        'Majors keeps its row'
      )
      if (file == null) return
      contactSheet(file, ctx.artifact(`following-badge-${platform}-strip.png`))
      // The row's end, where the badge stood, frame against frame.
      const size = videoSize(file)
      const scale = size.width / screen.width
      const diffs = lumaDiffs(
        { video: file },
        {
          x: (row.x - screen.x + row.width / 2) * scale,
          y: (row.y - screen.y) * scale,
          w: (row.width / 2) * scale,
          h: row.height * scale
        }
      )
      const most = Math.max(...diffs)
      // The first step is the largest, the name drawn whole beside a badge
      // already moving: an iPhone's clean film shows the rest at a twentieth.
      const part = platform === 'android' ? 10 : 20
      const moving = diffs.filter(diff => diff > most / part).length
      run.lines.push(`frames that differ at the row’s end: ${moving}`)
      // A jump differs in one frame. Mason films an Android screen at 10 to 20
      // frames a second, which leaves two or three of the badge's exit.
      const least = platform === 'android' ? 2 : 3
      check(
        run,
        moving >= least,
        'the badge slides away over frames, never in one'
      )
    },
    async ({ ids, world }) => {
      const follow = await apiAs(
        ctx,
        world,
        'divisionAdmin',
        'PUT',
        `/me/follows/division/${ids.majors}`
      )
      expect(follow.status, JSON.stringify(follow.body)).equals(200)
    }
  )
}

type DropAt = 'upper' | 'lower' | 'below'

/** From, onto (by place; -1 is below the last), and where it is released. */
const DROPS: Array<[number, number, DropAt]> = [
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

interface SortedRow {
  name: string
  box: Bounds
}

/** The divisions in the order the screen draws them, each with its row. */
function sortedRows(
  nodes: ViewNode[],
  divisions: ReadonlyArray<{ id: string; name: string }>
): SortedRow[] {
  return divisions
    .flatMap(({ id, name }) => {
      const box =
        byId(nodes, `division-priority-row-${id}`)?.bounds ??
        shownNow(nodes, `Reorder ${name}`) ??
        shownNow(nodes, `Open ${name}`)
      return box == null ? [] : [{ name, box }]
    })
    .sort((a, b) => a.box.y - b.box.y)
}

/**
 * Each of `DROPS` by the row's grip. A row lifted leaves its place at once,
 * so those below it move up by its height, and the last of them has that
 * height open under it: the aim is at where the rows are drawn then.
 */
async function dropEach(
  run: SeasonsPhone,
  divisions: ReadonlyArray<{ id: string; name: string }>
): Promise<void> {
  const { m } = run.phone
  const read = async (): Promise<SortedRow[]> =>
    sortedRows(await settled(m), divisions)
  for (const [from, onto, at] of DROPS) {
    const nodes = await settled(m)
    const before = sortedRows(nodes, divisions)
    expect(before, 'every row is on screen').length(divisions.length)
    const lifted = before[from]
    const grip = gripOf(nodes, lifted.name)?.bounds
    if (grip == null) expect.fail(`no grip on ${lifted.name}`)
    const rest = before.filter(row => row !== lifted)
    const target = onto < 0 ? rest[rest.length - 1] : before[onto]
    const wanted = rest.map(row => row.name)
    wanted.splice(
      rest.indexOf(target) + (at === 'upper' ? 0 : 1),
      0,
      lifted.name
    )
    const drawn =
      target.box.y > lifted.box.y
        ? target.box.y - lifted.box.height
        : target.box.y
    const y =
      at === 'below'
        ? drawn + target.box.height + lifted.box.height / 2
        : drawn + target.box.height * (at === 'upper' ? 0.25 : 0.75)
    await m.dragAndDrop({
      from: { point: centre(grip) },
      to: { point: `${Math.round(grip.x + grip.width / 2)},${Math.round(y)}` },
      holdDuration: 1000,
      duration: 1500
    })
    const drop = `${lifted.name} on ${target.name}, ${at}`
    let after = await read()
    for (
      let look = 0;
      look < 5 && after.map(row => row.name).join() !== wanted.join();
      look++
    )
      after = await read()
    check(
      run,
      after.map(row => row.name).join() === wanted.join(),
      `${drop}: ${after.map(row => row.name).join(', ')}`
    )
  }
}

/** Sort's rows, each with its grip. */
async function gripped(
  run: SeasonsPhone,
  divisions: ReadonlyArray<{ name: string }>
): Promise<void> {
  await until(run, 'each row has a grip', nodes =>
    divisions.every(({ name }) => gripOf(nodes, name) != null)
  )
}

async function sortDropsSeason(ctx: HarnessContext): Promise<void> {
  let season = ''
  await onPhone(
    ctx,
    'sort-drops-season',
    'lakesideAdmin',
    async run => {
      const { ids, n } = run
      const divisions = ['11', '12', '13'].map(one => ({
        id: ids[`lakesideClinic${one}`],
        name: n(`Lakeside Clinic ${one}`)
      }))
      await open(run, `seasons/${season}`, `Open ${divisions[0].name}`)
      await press(run, 'Sort divisions')
      await gripped(run, divisions)
      await dropEach(run, divisions)
      await picture(run, 'sort-drops-season')
      const order = sortedRows(await settled(run.phone.m), divisions)
      await press(run, 'Done sorting divisions')
      await see(run, 'Sort divisions')
      // Read again from the server, in the order the drops left.
      await open(run, `seasons/${season}`, `Open ${divisions[0].name}`)
      expect(
        sortedRows(await settled(run.phone.m), divisions).map(row => row.name),
        'Done keeps the order'
      ).deep.equals(order.map(row => row.name))
    },
    async ({ ids, world }) => {
      const made = await apiAs(
        ctx,
        world,
        'lakesideAdmin',
        'POST',
        '/seasons',
        {
          leagueId: ids.lakeside,
          name: 'Sorting',
          startsOn: '2027-04-01',
          endsOn: '2027-06-30',
          timezone: 'UTC',
          idempotencyKey: `${world.nonce}-phone-sorting`
        }
      )
      expect(made.status, JSON.stringify(made.body)).equals(201)
      season = (made.body as { id: string }).id
      for (const one of ['11', '12', '13']) {
        const joined = await apiAs(
          ctx,
          world,
          'lakesideAdmin',
          'PUT',
          `/groups/division/${ids[`lakesideClinic${one}`]}`,
          { seasonId: season }
        )
        expect(joined.status, JSON.stringify(joined.body)).equals(200)
      }
    }
  )
}

async function sortDropsRequirements(ctx: HarnessContext): Promise<void> {
  await onPhone(ctx, 'sort-drops-requirements', 'leagueAdmin', async run => {
    const { ids, n } = run
    const divisions = [
      { id: ids.tenU, name: n('10U') },
      { id: ids.twelveU, name: n('12U') },
      { id: ids.majors, name: n('Majors') }
    ]
    await open(
      run,
      `groups/league/${ids.riverside}/umpire-requirements`,
      new RegExp(`^${divisions[0].name}`)
    )
    await tapAt(
      run.phone.m,
      await until(
        run,
        'Sort is offered',
        nodes => byId(nodes, 'division-priority-sort')?.bounds
      )
    )
    await gripped(run, divisions)
    // The three rows and the room under the last clear of the tab bar.
    const rows = sortedRows(await settled(run.phone.m), divisions)
    check(
      run,
      bottomOf(rows.at(-1)!.box) <
        bottomOf(screenOf(await settled(run.phone.m))),
      'the whole list is on the screen'
    )
    await dropEach(run, divisions)
    await picture(run, 'sort-drops-requirements')
  })
}

export default defineHarness({
  id: 'schedule/seasons/seasonless-lists-device',
  title:
    'On the phone app the League page’s Teams tab grows and stays put, a Following badge slides away as the follow becomes a role, and Division Sort drops land where they are released',
  kind: 'e2e',
  covers: [
    'src/app/screens/LeaguePage.tsx',
    'src/app/screens/leagueTeamRows.ts',
    'src/app/screens/GroupRelationshipRow.tsx',
    'src/app/components/BreakParentSheet.tsx',
    'src/app/screens/HomeScreen.tsx',
    'src/app/screens/SeasonScreen.tsx',
    'src/app/umpires/UmpireRequirementsScreen.tsx',
    'src/server/dev/fixtures/seasonlessLeague.ts'
  ],
  stack: 'isolated',
  fixtures: ['seasonless-league'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: ['api-500', 'wrong-data', 'not-saved'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'league-teams': leagueTeams,
    'following-badge': followingBadge,
    'sort-drops-season': sortDropsSeason,
    'sort-drops-requirements': sortDropsRequirements
  }
})
