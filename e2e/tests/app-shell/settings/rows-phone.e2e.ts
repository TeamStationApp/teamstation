import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { typeIntoField } from '../../../core/typeInto'
import {
  type Bounds,
  scaleOf,
  screenOf,
  type ViewNode
} from '../../../rigs/app-shell/longListsLogic'
import {
  openPath,
  openPhone,
  pause,
  settled,
  signInPerson,
  tap,
  tapAt,
  visible
} from '../../../rigs/app-shell/longListsPhone'
import { personApi } from '../../../rigs/app-shell/personApi'

/**
 * Settings rows on a phone, against the `long-lists` world signed in as its
 * person: a row that flips a switch, tapped on its words, and a time frame's
 * seasons as radio rows, one of them chosen and saved. A new division's dates,
 * too long for one line of a narrow phone, are read whole as they are chosen
 * and when their step is drawn again.
 */

/** Where a row's middle is clear of the tab bar, in points. */
const LOWEST_ROW = 700

const SEASON = /^(Winter|Spring|Summer|Fall) (\d{4})$/

/** Android's hierarchy says whether a control is checked; the iPhone's does not. */
interface StateNode extends ViewNode {
  checked?: boolean
}

async function toggleAndRadio(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('long-lists')
  const phone = await openPhone(ctx)
  const { m, platform } = phone
  await signInPerson(ctx, phone)
  const api = await personApi(ctx.stack.origin, world.accounts.person)
  const read = async <T>(path: string): Promise<T> => {
    const { status, text } = await api.get(path)
    expect(status, text).equals(200)
    return JSON.parse(text) as T
  }
  /** Asks until `wanted` is what is stored. */
  const stored = async <T>(
    what: string,
    now: () => Promise<T>,
    wanted: T
  ): Promise<void> => {
    let last: T | undefined
    for (let wait = 0; wait < 30; wait++) {
      last = await now()
      if (JSON.stringify(last) === JSON.stringify(wanted)) return
      await pause(500)
    }
    expect(last, what).deep.equals(wanted)
  }
  /** The bounds of the row `named` finds, scrolled up clear of the tab bar. */
  const reach = async (
    what: string,
    named: (text: string) => boolean
  ): Promise<Bounds> => {
    for (let turn = 0; turn < 14; turn++) {
      const nodes = await settled(m)
      const screen = screenOf(nodes)
      const row = nodes.find(
        node =>
          named(node.text ?? '') &&
          node.bounds != null &&
          node.bounds.y > screen.y + 60 * scaleOf(nodes) &&
          node.bounds.y + node.bounds.height / 2 <
            screen.y + LOWEST_ROW * scaleOf(nodes)
      )
      if (row != null) return row.bounds!
      await m.swipe({ start: '50%, 70%', end: '50%, 40%', duration: 400 })
      await pause(900)
    }
    return expect.fail(`Never reached ${what}`)
  }

  // 1. The switch's row, tapped on its words, far from the switch: each tap
  //    is one save.
  await openPath(phone, `groups/league/${world.ids.league}/settings`)
  await visible(m, 'League Management', 30000)
  const management = async (): Promise<boolean> =>
    (
      await read<{ management: boolean }>(
        `/leagues/${world.ids.league}/umpire-settings`
      )
    ).management
  expect(await management()).equals(true)
  for (const wanted of [false, true]) {
    const row = await reach('Enable umpire management', text =>
      text.startsWith('Enable umpire management')
    )
    await tapAt(m, { ...row, width: Math.min(row.width, row.height * 3) })
    await stored('umpire management', management, wanted)
    // Still so once a second save would have landed.
    await pause(1500)
    expect(await management()).equals(wanted)
  }
  await ctx.checkpoint('toggle-row', {
    expect: [{ text: 'Enable umpire management.*' }]
  })

  // 2. A division's time frame: another season chosen by its row.
  await openPath(phone, `groups/division/${world.ids.division}/settings`)
  await tapAt(
    m,
    await reach('the Time frame row', text => text.startsWith('Time frame: '))
  )
  await visible(m, 'Use this range', 15000)
  const seasons = async (): Promise<StateNode[]> => {
    const nodes: StateNode[] = await settled(m)
    return nodes.filter(
      node => SEASON.test(node.text ?? '') && node.bounds != null
    )
  }
  const fall = (await seasons()).find(node => node.text!.startsWith('Fall'))
  expect(fall, 'the Fall row').not.equals(undefined)
  await tapAt(m, fall!.bounds!)
  await pause(800)
  writeFileSync(
    ctx.artifact(`phone-${platform}-season-picker.png`),
    Buffer.from(await m.screenshot())
  )
  const rows = await seasons()
  writeFileSync(ctx.artifact('season-rows.json'), JSON.stringify(rows, null, 2))
  if (platform === 'android')
    expect(
      [
        ...new Set(
          rows.filter(node => node.checked === true).map(node => node.text)
        )
      ],
      'the chosen row alone is checked'
    ).deep.equals([fall!.text])
  // Nothing clipped: each season's row stands whole inside the screen.
  const screen = screenOf(await settled(m))
  expect(new Set(rows.map(node => node.text)).size).equals(4)
  for (const { text, bounds } of rows) {
    expect(bounds!.x, `${text} from the left`).at.least(screen.x)
    expect(bounds!.x + bounds!.width, `${text} to the right`).at.most(
      screen.x + screen.width
    )
  }
  await m.tapOn({ text: 'Use this range', timeout: 10000 })
  const year = SEASON.exec(fall!.text!)![2]
  await stored(
    'the division’s dates',
    async () => {
      const { group } = await read<{
        group: { startsOn: string; endsOn: string }
      }>(`/divisions/${world.ids.division}`)
      return { startsOn: group.startsOn, endsOn: group.endsOn }
    },
    { startsOn: `${year}-09-01`, endsOn: `${year}-11-30` }
  )
  await ctx.checkpoint('season-saved', {
    expect: [{ text: `Time frame: Fall ${year}.*` }]
  })
}

/** A line of the Dates row's text is taller than this, in points. */
const LINE = 14
/** A screen at least this wide, in points, has room for a season's dates on one line. */
const ONE_LINE_WIDE = 400
/** A button's height in points, which tells how wide the screen is. */
const BUTTON = 48

async function datesInTwoLines(ctx: HarnessContext): Promise<void> {
  await ctx.fixture('long-lists')
  const phone = await openPhone(ctx)
  const { m, platform } = phone
  await signInPerson(ctx, phone)
  /** The Dates row's height in points, and what it says. */
  const dates = async (): Promise<{ height: number; text: string }> => {
    const nodes = await settled(m)
    const row = nodes.find(
      node => (node.text ?? '').startsWith('Dates: ') && node.bounds != null
    )
    if (row == null) return expect.fail('No Dates row')
    return { height: row.bounds!.height / scaleOf(nodes), text: row.text! }
  }
  const shot = async (name: string): Promise<void> => {
    writeFileSync(
      ctx.artifact(`phone-${platform}-${name}.png`),
      Buffer.from(await m.screenshot())
    )
  }
  await openPath(phone, 'create/division')
  await visible(m, 'Division name', 30000)
  const field = 'Division name'
  // Android's tree lists an empty field by its placeholder, not its label.
  const name = phone.android ? 'Majors, Minors, AAA, AA, 10U, 11U' : field
  await typeIntoField(m, { id: field, name }, 'Demo Winter')
  await tap(m, 'Continue')
  await visible(m, 'Dates: Not set', 15000)
  const unset = await dates()

  // 1. A season's dates wrap onto a second line, and the row grows by it. On a
  // wide phone they fit on one, and it stays as it was.
  const season = (await settled(m)).find(
    node => SEASON.test(node.text ?? '') && node.bounds != null
  )
  expect(season, 'a season row').not.equals(undefined)
  await tapAt(m, season!.bounds!)
  await pause(1500)
  const chosen = await dates()
  await shot('dates-chosen')
  expect(chosen.text).match(/^Dates: \w+ \d+, \d{4} – \w+ \d+, \d{4}$/)
  const nodes = await settled(m)
  const button = Math.max(
    ...nodes.map(node =>
      node.text === 'Continue' ? (node.bounds?.height ?? 0) : 0
    )
  )
  if ((screenOf(nodes).width / button) * BUTTON < ONE_LINE_WIDE)
    expect(chosen.height - unset.height, 'the second line').at.least(LINE)
  else expect(chosen.height, 'one line').closeTo(unset.height, 1)

  // 2. The step drawn again with them opens at the same height.
  await tap(m, 'Previous step')
  await visible(m, 'Division name', 15000)
  await tap(m, 'Continue')
  await visible(m, chosen.text, 15000)
  await pause(1500)
  const again = await dates()
  await shot('dates-drawn-again')
  expect(again.height).closeTo(chosen.height, 1)
}

export default defineHarness({
  id: 'app-shell/settings/rows-phone',
  title:
    'On a phone, a settings row flips its switch from its words, a season is chosen by its row, and dates of two lines are read whole',
  kind: 'e2e',
  covers: [
    'src/app/components/DateRangePicker.tsx',
    'src/app/components/DateRangeRow.tsx',
    'src/app/components/ListRow.tsx',
    'src/app/components/RadioMark.tsx',
    'src/app/components/RadioRows.tsx',
    'src/app/components/Reveal.tsx',
    'src/app/screens/CreateGroupScreen.tsx',
    'src/app/umpires/UmpireSettingsCard.tsx'
  ],
  stack: 'isolated',
  fixtures: ['long-lists'],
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
  faults: ['wrong-data', 'not-saved'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'toggle-and-radio': toggleAndRadio,
    'dates-in-two-lines': datesInTwoLines
  }
})
