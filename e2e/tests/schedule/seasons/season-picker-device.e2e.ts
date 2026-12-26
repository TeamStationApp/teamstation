import { expect } from 'chai'

import { REQUEST_DEADLINE_MS } from '../../../../src/common/api'
import type { HarnessContext } from '../../../core/spec'
import { defineHarness } from '../../../core/spec'
import {
  type Bounds,
  byId,
  screenOf,
  type ViewNode
} from '../../../rigs/app-shell/longListsLogic'
import {
  all,
  pause,
  settled,
  tapAt
} from '../../../rigs/app-shell/longListsPhone'
import {
  clear,
  shapeLink,
  whileShaped
} from '../../../rigs/platform/phoneNetwork'
import {
  bottomOf,
  bringClear,
  check,
  named,
  onPhone,
  open,
  picture,
  press,
  type SeasonsPhone,
  see,
  shownNow,
  stroke,
  until
} from '../../../rigs/schedule/seasonsPhone'
import { apiAs } from '../divisions/divisionWeb'

/**
 * The season picker on the phone app over the `seasonless-league` world,
 * whose web half is `schedule/seasons/seasonless-divisions#long-season-list`.
 *
 * `long-list`: Riverside LL is given two seasons a year back to 2015, more
 * than a screen holds. Copy divisions from (opened as the Add divisions
 * sheet leaves), Choose a season and Add to season each come up over the
 * whole screen, keep their title and Cancel in place while the list scrolls
 * to its last row, and go away on Cancel, on a choice and, on Android, on
 * Back.
 *
 * `none-on-a-slow-link`: in a league with no seasons, Create division tapped
 * before the phone has read that puts the picker up once; it closes itself
 * when the read answers and the form follows. The link is slowed through
 * Mason once Home has drawn.
 */

const SPRING = 'Spring 2027'
const PICKER = 'season-picker'
const COPY = 'Copy divisions from a previous season'
const EMPTY_LEAGUE = 'Quiet Valley LL'
/** The create form's first caption, which Android's tree has in capitals. */
const NAME_CAPTION = /^Division name$/i

const picker = (nodes: ViewNode[]): Bounds | undefined =>
  byId(nodes, PICKER)?.bounds

/** Riverside LL's added seasons, newest first: Fall 2026 to Spring 2015. */
const PAST = Array.from({ length: 12 }, (_, index) => 2026 - index).flatMap(
  year => [`Fall ${year}`, `Spring ${year}`]
)
const OLDEST = PAST[PAST.length - 1]

/** Makes them all; answers the id of each by its name. */
async function makePast(
  ctx: HarnessContext,
  world: SeasonsPhone['world']
): Promise<Record<string, string>> {
  const made: Record<string, string> = {}
  for (const name of PAST) {
    const [part, year] = name.split(' ')
    const [starts, ends] =
      part === 'Fall' ? ['09-01', '11-30'] : ['03-01', '05-31']
    const reply = await apiAs(ctx, world, 'leagueAdmin', 'POST', '/seasons', {
      leagueId: world.ids.riverside,
      name,
      startsOn: `${year}-${starts}`,
      endsOn: `${year}-${ends}`,
      timezone: 'UTC',
      idempotencyKey: `${world.nonce}-phone-${part}-${year}`
    })
    expect(reply.status, JSON.stringify(reply.body)).equals(201)
    made[name] = (reply.body as { id: string }).id
  }
  return made
}

/** Waits until the picker has left the screen. */
async function pickerGone(run: SeasonsPhone, how: string): Promise<void> {
  await until(
    run,
    `the picker goes away on ${how}`,
    nodes => picker(nodes) == null
  )
}

/**
 * The picker just opened, scrolled to its last row: `title` and Cancel stay
 * where they are, clear of the screen's top, and the last row ends clear of
 * its foot.
 */
async function wholeList(
  run: SeasonsPhone,
  title: string,
  first: string,
  last: string
): Promise<Bounds> {
  const { m } = run.phone
  await see(run, first)
  const top = await settled(m)
  const screen = screenOf(top)
  const header = shownNow(top, title)
  const cancel = shownNow(top, 'Cancel')
  check(run, header != null && cancel != null, `${title} and its Cancel show`)
  // Under a notch or a status bar it would start at the very top.
  check(
    run,
    header!.y - screen.y >= header!.height / 2,
    `${title} stands clear of the screen’s top`
  )
  check(
    run,
    shownNow(top, last) == null,
    `the list is longer than a screen: ${last} is not on it yet`
  )
  await picture(run, `picker-${title.replace(/\W+/g, '-').toLowerCase()}`)
  let row: Bounds | undefined
  let nodes = top
  for (let strokes = 0; strokes < 30 && row == null; strokes++) {
    await stroke(run, 70, 30)
    nodes = await settled(m)
    row = shownNow(nodes, last)
  }
  // At the list's own end, not where its last row first shows.
  for (let before = ''; before !== JSON.stringify(nodes);) {
    before = JSON.stringify(nodes)
    await stroke(run, 70, 30)
    nodes = await settled(m)
  }
  row = shownNow(nodes, last)
  check(run, row != null, `the list scrolls to ${last}`)
  // An iPhone's home indicator and Android's gesture bar lie at the very
  // foot; the row's own padding alone would reach it.
  check(
    run,
    bottomOf(row!) < bottomOf(screen),
    `${last} ends clear of the screen’s foot`
  )
  for (const [name, was] of [
    [title, header!],
    ['Cancel', cancel!]
  ] as const) {
    const now = shownNow(nodes, name)
    check(
      run,
      now != null && Math.abs(now.y - was.y) <= was.height / 10,
      `${name} stays put while the list scrolls`
    )
  }
  await picture(run, `picker-${title.replace(/\W+/g, '-').toLowerCase()}-end`)
  return row!
}

async function longList(ctx: HarnessContext): Promise<void> {
  let seasons: Record<string, string> = {}
  await onPhone(
    ctx,
    'season-picker-long-list',
    'leagueAdmin',
    async run => {
      const { ids, n, world } = run
      const { m, android } = run.phone

      // Copy, from a season with no divisions: the picker comes up as the
      // sheet that offered it goes.
      await open(run, `seasons/${seasons['Fall 2026']}`, 'No divisions yet')
      const openCopy = async (): Promise<void> => {
        await press(run, 'Add Division')
        await press(run, COPY)
        await until(run, 'the picker comes up as the sheet goes', picker)
      }
      await openCopy()
      await wholeList(run, 'Copy divisions from', SPRING, OLDEST)
      await press(run, 'Cancel')
      await pickerGone(run, 'Cancel')
      await see(run, 'No divisions yet')
      if (android) {
        await openCopy()
        await see(run, SPRING)
        await settled(m)
        await m.pressKey({ key: 'BACK' })
        await pickerGone(run, 'Back')
        // Back closed the picker alone: the season is still under it.
        await see(run, 'No divisions yet')
      }
      await openCopy()
      await press(run, SPRING)
      await pickerGone(run, 'a choice')
      await see(run, `Open ${n('12U')}`)

      // Choose a season, whose last row is No season: the form follows.
      await open(
        run,
        `groups/league/${ids.riverside}?tab=divisions`,
        'Create division'
      )
      await press(run, 'Create division')
      await until(run, 'Choose a season comes up', picker)
      await tapAt(
        m,
        await wholeList(run, 'Choose a season', SPRING, 'No season')
      )
      await pickerGone(run, 'No season')
      await until(
        run,
        'the create form follows',
        nodes => named(nodes, NAME_CAPTION).length > 0
      )

      // Add to season, on Majors' settings: the oldest, from the list's end.
      await open(
        run,
        `groups/division/${ids.majors}/settings`,
        /^Division Settings$/i
      )
      await tapAt(m, await bringClear(run, /^Add to season\b/))
      await until(run, 'Add to season comes up', picker)
      await tapAt(m, await wholeList(run, 'Add to season', SPRING, OLDEST))
      await pickerGone(run, 'a choice')
      await bringClear(run, /^Remove from season\b/)
      const read = await apiAs(
        ctx,
        world,
        'leagueAdmin',
        'GET',
        `/divisions/${ids.majors}`
      )
      const { group } = read.body as { group: { season: { id: string } } }
      check(
        run,
        group.season?.id === seasons[OLDEST],
        `Majors is in ${OLDEST}, the season chosen`
      )
    },
    async ({ world }) => {
      seasons = await makePast(ctx, world)
    }
  )
}

/** What the screen is on the way from the league's page to the form. */
function stageOf(nodes: ViewNode[]): string | undefined {
  if (named(nodes, NAME_CAPTION).length > 0) return 'form'
  if (picker(nodes) != null || named(nodes, 'Choose a season').length > 0)
    return 'picker'
  if (named(nodes, 'Create division').length > 0) return 'league'
  return undefined
}

/**
 * From Home, the league's Divisions tab and Create division over a slowed
 * link: the screens that follow, in turn, to the form and a while after.
 */
async function createOnSlowLink(run: SeasonsPhone): Promise<string> {
  const { m } = run.phone
  const row = await bringClear(run, new RegExp(`^${run.n(EMPTY_LEAGUE)}`))
  // Each answer now takes much of the time the app gives a request: the page
  // draws, and its seasons are read only after that. An Android phone opens a
  // new connection once its link is shaped, three trips there and back before
  // the first answer, and all of them must fit in that time.
  const share = run.phone.platform === 'android' ? 0.12 : 0.35
  await shapeLink(m, {
    latencyMs: Math.round(REQUEST_DEADLINE_MS * share),
    direction: 'both'
  })
  await tapAt(m, row)
  // No wait for a still screen between these two.
  for (const name of ['Divisions', 'Create division'])
    await tapAt(m, await see(run, name))
  const stages: string[] = []
  const note = (nodes: ViewNode[]): string | undefined => {
    const stage = stageOf(nodes)
    if (stage != null && stage !== stages.at(-1)) {
      stages.push(stage)
      run.lines.push(`on screen: ${stage}`)
    }
    return stage
  }
  await until(run, 'the create form follows', nodes => note(nodes) === 'form')
  await picture(run, 'season-picker-slow-form')
  // Nothing comes back over the form once its own reads have answered.
  for (let read = 0; read < 10; read++) {
    note(await all(m))
    await pause(500)
  }
  run.lines.push(`the screens in turn: ${stages.join(', ')}`)
  return stages.filter(stage => stage !== 'league').join(' ')
}

async function noneOnASlowLink(ctx: HarnessContext): Promise<void> {
  await onPhone(
    ctx,
    'season-picker-slow-link',
    'leagueAdmin',
    async run => {
      const { m } = run.phone
      await whileShaped(m, async () => {
        // The taps race a read: a phone that answers a tap later than its
        // league does goes straight to the form, and tries again.
        let seen = ''
        for (
          let attempt = 0;
          attempt < 3 && seen !== 'picker form';
          attempt++
        ) {
          if (attempt > 0) {
            check(run, seen === 'form', `no other screens came: ${seen}`)
            await clear(m)
            await m.launchApp({ appId: run.phone.appId, stopApp: true })
          }
          seen = await createOnSlowLink(run)
        }
        check(
          run,
          seen === 'picker form',
          'the picker comes up once, closes by itself and the form stays'
        )
      })
    },
    async ({ world, n }) => {
      const made = await apiAs(ctx, world, 'leagueAdmin', 'POST', '/leagues', {
        name: n(EMPTY_LEAGUE),
        locality: {
          city: 'Demo City',
          region: 'Demo Region',
          country: 'US',
          placeId: null,
          timezone: 'UTC'
        },
        idempotencyKey: `${world.nonce}-quiet-valley`
      })
      expect(made.status, JSON.stringify(made.body)).equals(201)
    }
  )
}

export default defineHarness({
  id: 'schedule/seasons/season-picker-device',
  title:
    'The season picker on the phone app scrolls a long list under a header that stays, closes on Cancel, a choice and Back, and closes itself once when a slow league has no seasons',
  kind: 'e2e',
  covers: [
    'src/app/screens/SeasonPicker.tsx',
    'src/app/components/PickerScene.tsx',
    'src/app/components/ChoiceSheet.tsx',
    'src/app/screens/SeasonScreen.tsx',
    'src/app/screens/LeaguePage.tsx',
    'src/app/screens/GroupSettingsScreen.tsx',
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
  scenarioNeeds: { 'none-on-a-slow-link': ['network-shaping'] },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: ['api-500', 'wrong-data', 'api-hang'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'long-list': longList,
    'none-on-a-slow-link': noneOnASlowLink
  }
})
