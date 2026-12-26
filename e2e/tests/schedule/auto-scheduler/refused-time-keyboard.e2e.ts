import { expect } from 'chai'

import type { WeekdayHours } from '../../../../src/common/weeklyHours'
import type { WindowPeriod } from '../../../../src/common/windowPeriods'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { focusOf, readTextField } from '../../../core/typeInto'
import { recordScreen } from '../../../core/video'
import { captureUnavailable, typeKeys } from '../../../rigs/app/keyboardDock'
import {
  iphoneKeyboardTop,
  keyboardFrame,
  pressActionKey
} from '../../../rigs/app/pageKeyboard'
import {
  centerOnPhone,
  must,
  type Node,
  nodesOf,
  openStageApp,
  sqlRows,
  type StageApp,
  stagePaths
} from '../../../rigs/schedule/divisionStages'
import { steer } from '../../../rigs/schedule/gridOnPhone'

/**
 * On a phone, a time that a week of hours refuses says why where the person
 * looks: directly under the field, and with the field between the app's
 * header and the keyboard. It follows the focus to another field, of either
 * row, and comes out from under the header when the return key moves up the
 * page. It moves nothing in the week.
 */

const NOT_TIME = 'Type a time such as 4:30 PM'
const ORDER = 'The end must be after the start'

/** The first date a window can start: hours kept before windows had dates. */
const EXISTING = '0001-01-01'

/** Monday 5:00 PM to 9:00 PM, and every other day open all day. */
const HOURS: WeekdayHours[] = Array.from({ length: 7 }, (_, weekday) =>
  weekday === 1
    ? { weekday, start: '17:00', end: '21:00' }
    : { weekday, start: '00:00', end: '24:00' }
)

type Box = NonNullable<Node['bounds']>
type Role = 'start' | 'end'

const bottomOf = (box: Box): number => box.y + box.height

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** What the scenarios do to the week on the phone's screen. */
interface WeekOnPhone {
  /** The box of the node with this test id, once the screen holds still. */
  boxOf: (id: string) => Promise<Box>
  /** Drags the page until a field's top is `at` of the way down the screen; throws if it never is. */
  place: (id: string, at: number, slack: number) => Promise<void>
  /** Waits for the keyboard, up and still, and answers its top. */
  keyboardTop: () => Promise<number>
  /** Puts `text` in the focused field, in place of what it holds. */
  type: (id: string, text: string) => Promise<void>
  /** The return key. */
  enter: () => Promise<void>
  /** The message reads `text`, under `row`'s fields, and is on screen with the focused field. */
  shows: (text: string, row: Role, day: string) => Promise<void>
  /** Waits until no message shows. */
  silent: () => Promise<void>
}

function weekOnPhone(ctx: HarnessContext, m: any): WeekOnPhone {
  const android = ctx.surface === 'android-app'
  const find = (nodes: Node[], id: string): Box | undefined =>
    nodes.find(
      node => node.id === id && node.bounds != null && node.bounds.height > 0
    )?.bounds
  /** Reads the screen until `seen` answers the same twice; throws what is missing. */
  const still = async <T>(
    what: string,
    seen: (nodes: Node[]) => T | undefined
  ): Promise<{ found: T; nodes: Node[] }> => {
    const until = Date.now() + 15000
    let last: string | undefined
    for (;;) {
      const nodes = await nodesOf(m)
      const found = seen(nodes)
      const now = found == null ? undefined : JSON.stringify(found)
      if (found != null && now === last) return { found, nodes }
      last = now
      if (Date.now() > until)
        throw new Error(
          found == null
            ? `No ${what} on the screen`
            : `${what} never held still`
        )
      await pause(300)
    }
  }
  const boxOf = async (id: string): Promise<Box> =>
    (await still(id, nodes => find(nodes, id))).found
  const keyboardTop = async (): Promise<number> => {
    if (android) return (await keyboardFrame(m)).y
    return (
      await still('keyboard', nodes => {
        try {
          return iphoneKeyboardTop(nodes)
        } catch {
          return undefined
        }
      })
    ).found
  }
  return {
    boxOf,
    keyboardTop,
    place: async (id, at, slack) => {
      const there = await steer(
        m,
        'y',
        0.03,
        async () => {
          const nodes = await nodesOf(m)
          const box = find(nodes, id)
          // Off the screen of an Android phone, whose tree holds no more: the
          // week is down the page from where it opens.
          if (box == null) return 0.3
          const off = box.y / nodes[0].bounds!.height - at
          return Math.abs(off) < slack ? 0 : off
        },
        14
      )
      if (!there)
        throw new Error(`Could not bring ${id} to ${at} of the way down`)
    },
    type: async (id, text) => {
      await keyboardTop()
      for (let attempt = 1; ; attempt++) {
        await m.eraseText({ characters: 10 })
        await typeKeys(m, !android, text)
        // An iPhone can lose a key; Android's tree gives a field no value.
        const held = android ? undefined : await readTextField(m, id)
        if (held == null || held === text) return
        if (attempt === 3)
          throw new Error(`${id} reads ${held}, not the ${text} typed`)
      }
    },
    enter: async () => {
      if (android) await pressActionKey(m)
      else await m.pressKey({ key: 'Enter' })
    },
    shows: async (text, row, day) => {
      const field = `week-${row}-${day}`
      const { found, nodes } = await still('week-error', all => {
        const message = all.filter(
          node => node.id === 'week-error' && node.bounds != null
        )
        const box = find(all, field)
        const header = find(all, 'app-header')
        // One alone: the last to go has faded out.
        return message.length === 1 && box != null && header != null
          ? { message: message[0], box, header }
          : undefined
      })
      const top = await keyboardTop()
      const message = found.message.bounds!
      const { box, header } = found
      expect(found.message.text, 'the message').equals(text)
      for (const [name, part] of [
        ['the message', message],
        [field, box]
      ] as const) {
        expect(bottomOf(part), `${name}, above the keyboard`).at.most(top + 1)
        expect(part.y, `${name}, below the header`).at.least(
          bottomOf(header) - 1
        )
      }
      // An iPhone's tree is in points; Android's is in pixels, on phones
      // about 411 dp wide.
      const unit = android ? nodes[0].bounds!.width / 411.4 : 1
      const under = message.y - bottomOf(box)
      expect(under, `the message, under ${field}`).within(0, 14 * unit)
      const focus = await focusOf(m, node => node.id === field, {
        focusMs: 2000,
        anyFocusMs: 500
      })
      expect(focus, `the focus, on ${field}`).not.equals('elsewhere')
    },
    silent: async () => {
      await still('week with no message', nodes =>
        nodes.some(node => node.id === 'week-error') ? undefined : true
      )
    }
  }
}

/** Opens Field 1 on `HOURS`, one window and no blackouts, in the app. */
async function openFieldOne(ctx: HarnessContext): Promise<StageApp> {
  const app = await openStageApp(ctx, 'setup')
  // Written as the field save writes them: there is no browser here to ask
  // the API through.
  await sqlRows(
    ctx,
    'update venue_fields set windows = $1, hours = $2 where id = $3',
    [
      JSON.stringify([{ from: EXISTING, hours: HOURS }]),
      JSON.stringify(HOURS),
      must(app.ids.field, 'Field 1')
    ]
  )
  await app.visit(stagePaths(app.ids).field)
  await app.m.assertVisible({ text: 'Field 1', timeout: 20000 })
  return app
}

/**
 * Monday's end, low on the screen, refuses `25`: the keyboard comes up over
 * where the field was, and the message is on screen with it.
 */
async function refuseMondayEnd(
  ctx: HarnessContext,
  m: any,
  week: WeekOnPhone,
  still: string
): Promise<void> {
  // A short Android phone's tab bar takes the taps from 0.83 of it down.
  if (ctx.surface === 'android-app')
    await week.place('week-end-mon', 0.72, 0.04)
  else await week.place('week-end-mon', 0.8, 0.06)
  const low = await week.boxOf('week-end-mon')
  await m.tapOn({ id: 'week-end-mon', retryTapIfNoChange: false })
  const top = await week.keyboardTop()
  await week.type('week-end-mon', '25')
  await week.enter()
  // Its fade, and the page's scroll.
  await pause(1500)
  await m.takeScreenshot(ctx.artifact(still))
  await ctx.checkpoint(
    'end-refused',
    {
      readBack: async () => {
        expect(
          bottomOf(low),
          'Monday’s end before the tap, under where the keyboard comes up'
        ).greaterThan(top)
        await week.shows(NOT_TIME, 'end', 'mon')
      }
    },
    m
  )
}

/** Films the screen around `action`; a device that cannot be filmed runs it alone. */
async function filmed(
  ctx: HarnessContext,
  m: any,
  action: () => Promise<void>
): Promise<void> {
  let acted = false
  try {
    await recordScreen(m, ctx.runDir, 'refused-time', async () => {
      acted = true
      await action()
    })
  } catch (error) {
    if (acted || !captureUnavailable(error)) throw error
    ctx.degrade('this device’s screen cannot be recorded: no film')
    await action()
  }
}

async function aboveKeyboard(ctx: HarnessContext): Promise<void> {
  const { m, ids } = await openFieldOne(ctx)
  const week = weekOnPhone(ctx, m)
  /** A drag down the page, which puts the keyboard away. */
  const dragDown = async (): Promise<void> => {
    await m.swipe({ start: '3%,30%', end: '3%,50%', duration: 1000 })
    await m.waitForAnimationToEnd()
  }
  const shown = async (
    id: string,
    text: string,
    row: Role,
    day: string
  ): Promise<void> => {
    await ctx.checkpoint(
      id,
      {
        readBack: async () => {
          await week.shows(text, row, day)
        }
      },
      m
    )
  }
  await filmed(ctx, m, async () => {
    // 1: text that is not a time.
    await refuseMondayEnd(ctx, m, week, 'end-refused.png')
    // 2: a time before the start.
    await week.type('week-end-mon', '4pm')
    await week.enter()
    await shown('end-out-of-order', ORDER, 'end', 'mon')
    // 3: the message goes with the focus along the row, and Monday's end
    // goes back to its last time.
    await m.tapOn({ id: 'week-end-tue', retryTapIfNoChange: false })
    await shown('order-follows-focus', ORDER, 'end', 'tue')
    const back = await readTextField(m, 'week-end-mon')
    if (back != null) expect(back).oneOf(['9p', '9:00 PM'])
    await m.takeScreenshot(ctx.artifact('order-refused.png'))
    // 4: the return key goes up the page, to Wednesday's start.
    await week.type('week-end-tue', '9pm')
    await week.enter()
    await week.silent()
    await week.type('week-start-wed', '25')
    await week.enter()
    await shown('start-from-under-header', NOT_TIME, 'start', 'wed')
    await week.type('week-start-wed', '12am')
    await week.enter()
    await week.silent()
    // 5: the focus takes the message to the other row. The return key left
    // the focus on Wednesday's end, so the end row is above the keyboard.
    await m.tapOn({ id: 'week-end-mon', retryTapIfNoChange: false })
    await week.type('week-end-mon', '4pm')
    await week.enter()
    await shown('order-before-row-change', ORDER, 'end', 'mon')
    await dragDown()
    const screen = (await nodesOf(m))[0].bounds!
    const header = await week.boxOf('app-header')
    // Monday's start just under the header, which leaves the end row and the
    // message above the tab bar.
    await week.place(
      'week-start-mon',
      bottomOf(header) / screen.height + 0.04,
      0.035
    )
    await week.boxOf('week-end-mon')
    await week.boxOf('week-error')
    await m.tapOn({ id: 'week-start-mon', retryTapIfNoChange: false })
    await shown('order-changes-row', ORDER, 'start', 'mon')
    const again = await readTextField(m, 'week-end-mon')
    if (again != null) expect(again).oneOf(['9p', '9:00 PM'])
    // 6: a refused start, from the middle of the screen.
    await dragDown()
    await week.place('week-start-mon', 0.45, 0.08)
    const before = await week.boxOf('week-start-mon')
    const track = await week.boxOf('week-track-mon')
    await m.tapOn({ id: 'week-start-mon', retryTapIfNoChange: false })
    await week.type('week-start-mon', '25')
    await week.enter()
    await shown('start-refused', NOT_TIME, 'start', 'mon')
    await m.takeScreenshot(ctx.artifact('start-refused.png'))
    const after = await week.boxOf('week-start-mon')
    const trackAfter = await week.boxOf('week-track-mon')
    expect(
      trackAfter.y - bottomOf(after),
      'the tracks’ place under the start fields'
    ).closeTo(track.y - bottomOf(before), 2)
  })
  // 7: the refused times were saved nowhere, and Tuesday's end was.
  await ctx.checkpoint(
    'only-accepted-times-saved',
    {
      readBack: async () => {
        const until = Date.now() + 15000
        for (;;) {
          const [row] = await sqlRows(
            ctx,
            'select windows from venue_fields where id = $1',
            [must(ids.field, 'Field 1')]
          )
          const windows = (
            typeof row.windows === 'string'
              ? JSON.parse(row.windows)
              : row.windows
          ) as WindowPeriod[]
          const day = (weekday: number): WeekdayHours | undefined =>
            windows[0].hours.find(hours => hours.weekday === weekday)
          if (day(2)?.end === '21:00' || Date.now() > until) {
            expect(day(2)).deep.equals({
              weekday: 2,
              start: '00:00',
              end: '21:00'
            })
            expect(day(1)).deep.equals(HOURS[1])
            return
          }
          await pause(500)
        }
      }
    },
    m
  )
}

/** Presses the switch in the row with this label: a tap on the row's words does nothing. */
async function pressSwitch(m: any, label: string): Promise<void> {
  const until = Date.now() + 15000
  for (;;) {
    const nodes = await nodesOf(m)
    const words = nodes.find(
      node =>
        node.text === label &&
        node.bounds != null &&
        !/switch$/i.test(node.type ?? '')
    )?.bounds
    const thumb = nodes.find(
      node =>
        /switch$/i.test(node.type ?? '') &&
        node.bounds != null &&
        (words == null ||
          (node.bounds.y < bottomOf(words) + words.height * 3 &&
            bottomOf(node.bounds) > words.y))
    )?.bounds
    if (thumb != null) {
      const screen = nodes[0].bounds!
      const across = ((thumb.x + thumb.width / 2) / screen.width) * 100
      const down = ((thumb.y + thumb.height / 2) / screen.height) * 100
      await m.tapOn({
        point: `${across.toFixed(1)}%,${down.toFixed(1)}%`,
        retryTapIfNoChange: false
      })
      return
    }
    if (Date.now() > until) throw new Error(`No switch by ${label}`)
    await pause(500)
  }
}

/** The league's own times for the field: the shortest page with a week on it. */
async function leagueHours(ctx: HarnessContext): Promise<void> {
  const { m, names } = await openFieldOne(ctx)
  const week = weekOnPhone(ctx, m)
  const labelled =
    (label: string) =>
    (node: Node): boolean =>
      node.text === label
  const add = `Add time windows for ${names.league}`
  await centerOnPhone(m, labelled(add), add)
  await m.tapOn({ text: add, retryTapIfNoChange: false })
  await m.assertVisible({ text: 'Use league hours', timeout: 20000 })
  await m.waitForAnimationToEnd()
  await pressSwitch(m, 'Use league hours')
  // The league starts from the field's own hours: one window, no blackouts.
  await week.boxOf('week-end-mon')
  /** How far "Add date window" is below the end fields. */
  const belowEnds = async (): Promise<number> => {
    const end = await week.boxOf('week-end-mon')
    const button = (await nodesOf(m)).find(
      node => node.text === 'Add date window' && node.bounds != null
    )
    expect(button, 'Add date window').not.equals(undefined)
    return button!.bounds!.y - bottomOf(end)
  }
  const before = await belowEnds()
  await refuseMondayEnd(ctx, m, week, 'league-hours.png')
  await ctx.checkpoint(
    'league-page-unmoved',
    {
      readBack: async () => {
        expect(await belowEnds(), 'Add date window’s place').closeTo(before, 1)
      }
    },
    m
  )
}

export default defineHarness({
  id: 'schedule/auto-scheduler/refused-time-keyboard',
  title:
    'On a phone, a time a week of hours refuses says why directly under its field, both between the header and the keyboard, wherever the focus goes',
  kind: 'e2e',
  covers: [
    'src/app/components/WeekScheduleBlocks.tsx',
    'src/app/components/WeekScheduleFrame.tsx',
    'src/app/components/GridNumberCell.tsx',
    'src/app/components/revealAboveKeyboard.ts',
    'src/app/components/usePageKeyboard.tsx',
    'src/app/components/keyboardGap.ts',
    'src/app/components/DateWindowsEditor.tsx',
    'src/app/screens/LeagueFieldTimesScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['auto-scheduler-division'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'admin', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'android-app': {
      devices: [
        { role: 'admin', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 12,
  guards: [],
  faults: [],
  manual: false,
  // "Add date window" is under the keyboard on Android, whose tree holds only
  // what is on screen.
  scenarioOn: { 'league-hours': ['ios-app'] },
  scenarios: {
    'above-keyboard': aboveKeyboard,
    'league-hours': leagueHours
  }
})
