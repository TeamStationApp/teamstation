import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useLayoutEffect, useState } from 'react'
import { Platform, Pressable, Text } from 'react-native'

import { formatDateRange } from '../../common/seasonTimeFrames'
import { copyOf } from '../../test/fadingCopy'
import { propsAbove, propsOf } from '../../test/fiberProps'
import {
  endLeavingDialogs,
  find,
  mount,
  preferMotion,
  press as pressed,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { layOutEach, onPhone, visibleOf } from '../../test/revealDom'
import { onSteadyClock } from '../../test/steadyClock'
import { getTheme } from '../theme/ThemeContext'
import { DateRangePicker, type DateRangePickerProps } from './DateRangePicker'
import {
  DateRangeDialog,
  DateRangeRow,
  type DateRangeRowProps,
  rangeHalves,
  type StoredDateRange
} from './DateRangeRow'
import { InPlaceFade } from './InPlaceFade'
import { ListCard } from './ListCard'
import { getListRowStyles, ListRow, type ListRowProps } from './ListRow'
import { PickerDialog } from './PickerDialog'
import { Reveal, type RevealProps } from './Reveal'

type InPlaceFadeProps = React.ComponentProps<typeof InPlaceFade>
type PickerDialogProps = React.ComponentProps<typeof PickerDialog>

/**
 * Whether each note, and with Reduce Motion on the range, was last drawn with
 * a move to make.
 */
const noteMoves = (): boolean[] =>
  propsOf<RevealProps>(Reveal).map(({ layout }) => layout != null)

/** Whether the row's chevron was. */
const chevronMoves = (): boolean =>
  propsOf<ListRowProps>(ListRow)[0].chevronLayout != null

/** Each range the row was given, as the host stores it. */
let saved: StoredDateRange[]

/** A host that stores what it is given, as a screen does. */
function Host({
  openEnded = false,
  clearable = false,
  ...props
}: Partial<DateRangeRowProps> & {
  openEnded?: boolean
  clearable?: boolean
}): React.ReactElement {
  const [range, setRange] = useState<StoredDateRange>({
    startsOn: props.startsOn ?? null,
    endsOn: props.endsOn ?? null
  })
  const save = (next: StoredDateRange): void => {
    saved.push(next)
    setRange(next)
  }
  return (
    <ListCard>
      <DateRangeRow
        title="Dates"
        emptyText="Not set"
        now={new Date(2027, 2, 10)}
        {...props}
        {...range}
        onChoose={save}
        onNoEnd={
          openEnded
            ? startsOn => {
                save({ startsOn, endsOn: null })
              }
            : undefined
        }
        onClear={
          clearable
            ? () => {
                save({ startsOn: null, endsOn: null })
              }
            : undefined
        }
      />
    </ListCard>
  )
}
async function open(
  props: React.ComponentProps<typeof Host> = {}
): Promise<void> {
  saved = []
  await mount(<Host {...props} />)
}

/** Presses a control; a calendar that closes with it has gone. */
async function press(label: string): Promise<void> {
  await pressed(label)
  await endLeavingDialogs()
}

const one = (day: string): string => formatDateRange(day, day)
const MARCH = { startsOn: '2027-03-01', endsOn: '2027-03-20' }
const marchText = formatDateRange(MARCH.startsOn, MARCH.endsOn)
const disabled = (label: string): boolean =>
  find(label)!.getAttribute('aria-disabled') === 'true'
const row = (): HTMLElement =>
  document.querySelector<HTMLElement>('[role="button"][aria-label^="Dates"]')!
/** The text of the row reading exactly `words`. */
const leaf = (words: string): HTMLElement =>
  [...row().querySelectorAll<HTMLElement>('*')].find(
    node => node.children.length === 0 && node.textContent === words
  )!
/** The innermost element of the row reading exactly `words`, its parts and all. */
const drawn = (words: string): HTMLElement =>
  [...row().querySelectorAll<HTMLElement>('*')]
    .reverse()
    .find(node => node.textContent === words)!
const rgb = (hex: string): string =>
  `rgb(${[1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)).join(', ')})`
const chevron = (): boolean => row().textContent!.includes('chevron_right')

/** What a screen reader reads after the row's name: the texts it is tied to. */
const described = (node: HTMLElement): string =>
  (node.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map(id => document.getElementById(id)?.textContent ?? '')
    .join(' ')

describe('a Dates row', function () {
  onSteadyClock()
  let putBack: (() => void) | undefined
  afterEach(async () => {
    await unmount()
    putBack?.()
    putBack = undefined
  })

  it('reads both dates, a start alone, an end alone, or the caller’s words', async function () {
    for (const [range, value] of [
      [MARCH, marchText],
      [{ startsOn: '2027-03-01', endsOn: null }, `From ${one('2027-03-01')}`],
      [{ startsOn: null, endsOn: '2027-06-30' }, `Until ${one('2027-06-30')}`],
      [{ startsOn: null, endsOn: null }, 'Open all year']
    ] as const) {
      await unmount()
      await open({ ...range, emptyText: 'Open all year' })
      expect(find(`Dates: ${value}`), value).not.equals(undefined)
      expect(drawn(value), value).not.equals(undefined)
      expect(text()).not.includes('Time frame not set')
    }
  })

  it('takes the first tap as the start and the second as the end', async function () {
    await open()
    // With neither date it opens on the month it is given.
    await press('Dates: Not set')
    await press('2027-03-01')
    await press('2027-03-20')
    expect(saved).deep.equals([])
    await press('Use this range')
    expect(saved).deep.equals([MARCH])
    expect(find('Use this range')).equals(undefined)
    // The row reads the range, and its calendar opens on it.
    await press(`Dates: ${marchText}`)
    expect(disabled('Use this range')).equals(false)
    expect(text().split(marchText).length - 1).equals(2)
    await press('Cancel')
    expect(find('Use this range')).equals(undefined)
    expect(saved).deep.equals([MARCH])
  })

  it('offers No end date once a first day is tapped', async function () {
    await open({ openEnded: true })
    await press('Dates: Not set')
    expect(find('Clear dates')).equals(undefined)
    expect(disabled('No end date')).equals(true)
    await press('No end date')
    expect(saved).deep.equals([])
    await press('2027-03-08')
    await press('No end date')
    expect(saved).deep.equals([{ startsOn: '2027-03-08', endsOn: null }])
    expect(find('Use this range')).equals(undefined)
    const from = `Dates: From ${one('2027-03-08')}`
    expect(find(from)).not.equals(undefined)

    // Re-dating it opens on its month with nothing chosen: the first tap
    // starts the range.
    await press(from)
    expect(text()).includes('Choose the first day')
    expect(disabled('No end date')).equals(true)
    await press('2027-03-10')
    expect(text()).includes('Choose the last day')
    expect(disabled('No end date')).equals(false)
    await press('2027-03-12')
    await press('Use this range')
    expect(saved[1]).deep.equals({
      startsOn: '2027-03-10',
      endsOn: '2027-03-12'
    })
  })

  it('opens an end alone on that end’s month with nothing chosen', async function () {
    await open({ endsOn: '2028-06-30' })
    await press(`Dates: Until ${one('2028-06-30')}`)
    expect(find('2028-06-30')).not.equals(undefined)
    expect(text()).includes('Choose the first day')
    expect(disabled('Use this range')).equals(true)
    expect(find('No end date')).equals(undefined)
  })

  it('clears the dates where the caller lets it', async function () {
    await open({ ...MARCH, clearable: true, emptyText: 'Open all year' })
    await press(`Dates: ${marchText}`)
    const places = ['Use this range', 'Clear dates', 'Cancel'].map(label =>
      [...document.querySelectorAll('*')].indexOf(find(label)!)
    )
    expect(places).deep.equals([...places].sort((a, b) => a - b))
    await press('Clear dates')
    expect(saved).deep.equals([{ startsOn: null, endsOn: null }])
    expect(find('Dates: Open all year')).not.equals(undefined)
    expect(find('Use this range')).equals(undefined)
  })

  it('reads a season’s own dates as that season, and offers the four', async function () {
    const fall = { startsOn: '2026-09-01', endsOn: '2026-11-30' }
    await open({ ...fall, seasons: true })
    expect(find('Dates: Fall 2026')).not.equals(undefined)
    await press('Dates: Fall 2026')
    expect(document.querySelector('[aria-label="Spring 2026"]')).not.equals(
      null
    )
    await unmount()
    await open({ ...MARCH, seasons: true })
    expect(find(`Dates: ${marchText}`)).not.equals(undefined)
    // Without `seasons` it is dates like any other range.
    await unmount()
    await open(fall)
    const dates = `Dates: ${formatDateRange(fall.startsOn, fall.endsOn)}`
    await press(dates)
    expect(document.querySelector('[role="radio"]')).equals(null)
  })

  it('stays drawn as it closes when animated, presses nothing, and opens afresh', async function () {
    await open({ ...MARCH, seasons: true, animated: true })
    const dialog = (): PickerDialogProps =>
      propsOf<PickerDialogProps>(PickerDialog)[0]
    expect(dialog()).equals(undefined)
    await press(`Dates: ${marchText}`)
    expect(dialog().visible).equals(true)
    await press('2027-03-15')
    await press('Cancel')
    expect(dialog().visible).equals(false)
    // A key can still reach what is leaving: it saves and closes nothing.
    const leaving = propsOf<DateRangePickerProps>(DateRangePicker)[0]
    if (leaving != null)
      await act(async () => {
        leaving.onChoose({ startsOn: '2027-03-15', endsOn: '2027-03-16' })
        leaving.onCancel()
      })
    expect(saved).deep.equals([])
    await press(`Dates: ${marchText}`)
    expect(dialog().visible).equals(true)
    // The day tapped before Cancel is forgotten.
    expect(text()).not.includes('Choose the last day')
    await press('Use this range')
    expect(saved).deep.equals([MARCH])
    expect(dialog().visible).equals(false)
  })

  it('calls the host’s own opening, and shows no dialog', async function () {
    let opened = 0
    await open({
      ...MARCH,
      accessibilityLabel: 'Clear date range',
      onOpen: () => {
        opened++
      }
    })
    await press('Clear date range')
    expect(opened).equals(1)
    expect(find('Use this range')).equals(undefined)
  })

  it('keeps its value and its name with nothing to press while locked', async function () {
    const theme = getTheme()
    await open(MARCH)
    expect(getComputedStyle(drawn(marchText)).color).equals(
      rgb(theme.linkTextColor)
    )
    expect(chevron()).equals(true)

    await unmount()
    await open({ ...MARCH, disabled: true })
    expect(find(`Dates: ${marchText}`)).equals(row())
    expect(row().getAttribute('aria-disabled')).equals('true')
    expect(chevron()).equals(false)
    expect(getComputedStyle(drawn(marchText)).color).equals(
      rgb(theme.primaryTextColor)
    )
    await press(`Dates: ${marchText}`)
    expect(find('Use this range')).equals(undefined)

    await unmount()
    const name = `Dates of Field hours from Monday, March 1, 2027: ${marchText}`
    await open({ ...MARCH, disabled: true, accessibilityLabel: name })
    expect(disabled(name)).equals(true)
  })

  it('looks as it did while a request is out, and does not press', async function () {
    await open({ ...MARCH, busy: true })
    expect(disabled(`Dates: ${marchText}`)).equals(true)
    expect(chevron()).equals(true)
    expect(getComputedStyle(drawn(marchText)).color).equals(
      rgb(getTheme().linkTextColor)
    )
    await press(`Dates: ${marchText}`)
    expect(find('Use this range')).equals(undefined)
  })

  it('splits a range after its dash, and keeps any other text whole', function () {
    expect(rangeHalves(marchText)).deep.equals([
      'Mar 1, 2027 –',
      'Mar 20, 2027'
    ])
    expect(rangeHalves(`From ${one('2027-03-01')}`)).deep.equals([
      'From Mar 1, 2027'
    ])
    expect(rangeHalves('Not set')).deep.equals(['Not set'])
  })

  it('breaks a range between its dates before inside one, and reads it whole', async function () {
    await open(MARCH)
    const value = drawn(marchText)
    // Each half is a box the line breaks around before it breaks inside.
    const halves = [...value.children] as HTMLElement[]
    expect(halves.map(half => half.textContent)).deep.equals(
      rangeHalves(marchText)
    )
    expect(halves.map(half => getComputedStyle(half).display)).deep.equals([
      'inline-block',
      'inline-block'
    ])
    // The spare point beside them, kept whole while they fit, gives way
    // before they do.
    const spare = getComputedStyle(value.previousElementSibling!)
    expect(spare.width).equals('1px')
    expect(Number(spare.flexShrink)).greaterThan(
      Number(getComputedStyle(value).flexShrink) * 1000
    )
    // The page and the row's name read the range as written.
    expect(value.textContent).equals(marchText)
    expect(row().getAttribute('aria-label')).equals(`Dates: ${marchText}`)
  })

  it('draws the halves side by side where they fit, else one above the other, in the apps', async function () {
    const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' })
    try {
      await open(MARCH)
      const halves = leaf(rangeHalves(marchText)[0]).parentElement!
      expect([...halves.children].map(half => half.textContent)).deep.equals(
        rangeHalves(marchText)
      )
      const wrap = getComputedStyle(halves)
      expect([
        wrap.flexDirection,
        wrap.flexWrap,
        wrap.justifyContent,
        wrap.flexShrink
      ]).deep.equals(['row', 'wrap', 'flex-end', '1'])
      expect(row().getAttribute('aria-label')).equals(`Dates: ${marchText}`)
      // The pair sits at the right edge; each half keeps beside the other.
      expect(
        [halves, ...halves.children].map(
          box => getComputedStyle(box).marginLeft
        )
      ).deep.equals(['auto', '0px', '0px'])
    } finally {
      Object.defineProperty(Platform, 'OS', os)
    }
  })

  it('keeps the title column at its own width in the apps, with no flex beside its basis', function () {
    // Beside `flex`, Yoga in the apps reads an `auto` basis as 0 and cuts the
    // title. The page cannot show it: the web expands `flex` into the same
    // grow, shrink and basis.
    const kept = getListRowStyles(getTheme()).keptText
    expect(kept).not.to.have.property('flex')
    expect([kept.flexGrow, kept.flexShrink, kept.flexBasis]).deep.equals([
      1,
      0,
      'auto'
    ])
  })

  it('lets the title give way past half the row, so the range and the chevron keep their room', async function () {
    // At the largest text sizes in the apps a whole title would leave the
    // range no room and push the chevron out of the row.
    expect(getListRowStyles(getTheme()).keptText.maxWidth).equals('50%')
    await open(MARCH)
    expect(getComputedStyle(leaf('Dates').parentElement!).maxWidth).equals(
      '50%'
    )
  })

  it('keeps the value at the right edge, whatever it reads', async function () {
    await open(MARCH)
    const range = drawn(marchText)
    expect(
      [range, ...range.children].map(box => getComputedStyle(box).marginLeft)
    ).deep.equals(['auto', '0px', '0px'])
    await unmount()
    await open()
    expect(getComputedStyle(drawn('Not set')).marginLeft).equals('auto')
  })

  it('gives a long range its own width and keeps the title whole', async function () {
    await open(MARCH)
    const value = getComputedStyle(drawn(marchText))
    const title = getComputedStyle(leaf('Dates').parentElement!)
    // The range is as wide as its words and gives way when the row is narrow.
    expect([value.flexGrow, value.flexShrink]).deep.equals(['0', '1'])
    expect(value.maxWidth).not.equals('60%')
    // The title's column keeps its own width and takes what is left.
    expect([title.flexGrow, title.flexShrink, title.flexBasis]).deep.equals([
      '1',
      '0',
      'auto'
    ])
    expect(value.textAlign).equals('right')
  })

  it('takes no more room for the reach its range’s box has over the title, so a narrow row still breaks the range', async function () {
    putBack = preferMotion(false)
    await open(MARCH)
    let box = drawn(marchText)
    while (!getComputedStyle(box).marginLeft.startsWith('-'))
      box = box.parentElement!
    const reach = -parseFloat(getComputedStyle(box).marginLeft)
    expect(reach).greaterThan(0)
    // What the box takes on its left it gives back inside: with that padding
    // lost, the row would leave the range no width of its own, and draw it
    // over the notes.
    expect(
      getComputedStyle(box.firstElementChild as HTMLElement).paddingLeft
    ).equals(`${reach}px`)
  })

  it('draws each note as a wrapped line of the row’s subtitle, pressable or locked', async function () {
    const notes = ['From the season.', 'Editing this does not move games.']
    for (const locked of [false, true]) {
      await open({ ...MARCH, notes, disabled: locked })
      for (const note of notes) {
        const line = [...document.querySelectorAll<HTMLElement>('*')].find(
          node => node.children.length === 0 && node.textContent === note
        )!
        expect(line, `${note} ${String(locked)}`).not.equals(undefined)
        const style = getComputedStyle(line)
        const listRow = getListRowStyles(getTheme()).subtitle
        expect(style.color).equals(rgb(String(listRow.color)))
        expect(style.fontSize).equals(`${String(listRow.fontSize)}px`)
        // Wrapped, never cut to one line.
        expect(style.webkitLineClamp ?? '').not.equals('1')
      }
      // The row's name stands for all it holds, so they describe it.
      expect(row().getAttribute('aria-label')).equals(`Dates: ${marchText}`)
      expect(described(row())).equals(notes.join(' '))
      // The notes come in the order given.
      expect(text().indexOf(notes[0])).lessThan(text().indexOf(notes[1]))
      await unmount()
    }
  })

  it('grows a note that joins and collapses one taken away, each in a Reveal of its own', async function () {
    const season = 'From the season.'
    const games = 'Editing this does not move games.'
    function Toggle(): React.ReactElement {
      const [inSeason, setInSeason] = useState(false)
      return (
        <>
          <Host {...MARCH} notes={inSeason ? [season, games] : [games]} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Toggle season"
            onPress={() => {
              setInSeason(was => !was)
            }}
          />
        </>
      )
    }
    const reveals = (): Array<{
      key: string
      shown?: boolean
      appear?: boolean
    }> =>
      // Each line's own, not the one around them all or the row's value's.
      propsOf<RevealProps>(Reveal)
        .filter(
          ({ children }) =>
            React.isValidElement(children) && children.type === Text
        )
        .map(props => ({
          key: String(
            (props.children as React.ReactElement<{ children: string }>).props
              .children
          ),
          shown: props.shown,
          appear: props.appear
        }))
    saved = []
    await mount(<Toggle />)
    // The first notes stand.
    expect(reveals()).deep.equals([{ key: games, shown: true, appear: false }])
    await press('Toggle season')
    // A note that joins grows in, ahead of the one that stays.
    expect(reveals()).deep.equals([
      { key: season, shown: true, appear: true },
      { key: games, shown: true, appear: false }
    ])
    expect(described(row())).equals(`${season} ${games}`)
    await press('Toggle season')
    expect(described(row())).equals(games)
    const going = reveals().find(entry => entry.key === season)
    // Taken away, it collapses where it was, then leaves the row.
    if (going != null) expect(going.shown).equals(false)
    await settle(500)
    expect(reveals().map(entry => entry.key)).deep.equals([games])
    expect(text()).not.includes(season)
  })

  it('crosses its notes’ old wrapping and the new as the range changes, none of them growing in again', async function () {
    const games = 'Editing this does not move games.'
    const drawn = (): HTMLElement[] =>
      [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].filter(
        node => node.textContent === games
      )
    // Out past the note's own box, which eases it as it joins or leaves.
    const crossing = (node: HTMLElement): ReturnType<typeof copyOf> =>
      copyOf(copyOf(node).view)
    putBack = preferMotion(false)
    saved = []
    await mount(<Host {...MARCH} notes={[games]} />)
    await settle()
    expect(drawn().map(node => crossing(node).opacity)).deep.equals([1])
    await press(`Dates: ${marchText}`)
    await press('2027-03-02')
    await press('2027-03-05')
    await press('Use this range')
    const copies = drawn().map(crossing)
    expect(copies.map(copy => copy.leaving)).has.members([false, true])
    expect(
      propsOf<RevealProps>(Reveal).every(props => props.appear !== true)
    ).equals(true)
    await settle(300)
    expect(drawn().map(node => crossing(node).opacity)).deep.equals([1])
  })

  it('with Reduce Motion on, fades what a joining note moves to its new place', async function () {
    const putBack = preferMotion(true)
    const season = 'From the season.'
    const games = 'Editing this does not move games.'
    let join: () => void = () => {}
    /** Whether the row's lines and range, and its chevron, each move by fade. */
    let lines: boolean[] = []
    let chevron = false
    function Joining(): React.ReactElement {
      const [joined, setJoined] = useState(false)
      join = () => {
        setJoined(true)
      }
      // Read in the commit that draws the note: the fade is given only then.
      useLayoutEffect(() => {
        lines = noteMoves()
        chevron = chevronMoves()
      }, [joined])
      return <Host {...MARCH} notes={joined ? [season, games] : [games]} />
    }
    try {
      saved = []
      await mount(<Joining />)
      await settle()
      await act(async () => {
        join()
      })
      expect(lines).deep.equals([true, true, true])
      expect(chevron).equals(true)
      // Standing again, neither has a move to make.
      await settle()
      expect(described(row())).equals(`${season} ${games}`)
      await press(`Dates: ${marchText}`)
      expect(noteMoves()).deep.equals([false, false, false])
    } finally {
      putBack()
    }
  })

  it('with Reduce Motion on, fades a new range in a box of its own', async function () {
    const putBack = preferMotion(true)
    try {
      await open({ ...MARCH, notes: ['From the season.'] })
      await settle()
      expect(propsOf<InPlaceFadeProps>(InPlaceFade)).deep.equals([])
      await press(`Dates: ${marchText}`)
      await press('2027-03-02')
      await press('2027-03-05')
      await press('Use this range')
      await settle(500)
      // The new range came into a box of its own, as its note wrapped anew
      // did; the old ones have gone.
      expect(
        propsOf<RevealProps>(Reveal).map(({ shown, appear }) => [shown, appear])
      ).deep.equals([
        [true, true],
        [true, true]
      ])
      expect(row().textContent).includes(
        formatDateRange('2027-03-02', '2027-03-05')
      )
      expect(row().textContent).not.includes(marchText)
    } finally {
      putBack()
    }
  })

  it('with Reduce Motion on, eases a new range’s height only where its host moves nothing by it, the chevron never fading along', async function () {
    const undo = [preferMotion(true), onPhone()]
    putBack = () => {
      for (const one of undo.reverse()) one()
    }
    for (const settles of [false, true]) {
      await open({ ...MARCH, settles })
      await settle()
      expect(
        propsOf<RevealProps>(Reveal).some(({ eases }) => eases === true),
        String(settles)
      ).equals(!settles)
      expect(chevronMoves()).equals(false)
      await unmount()
    }
    // A note that comes or goes does move it.
    await open({ ...MARCH, notes: ['From the season.'] })
    expect(
      propsOf<RevealProps>(Reveal).some(({ eases }) => eases === true)
    ).equals(false)
    expect(chevronMoves()).equals(true)
  })

  it('cross-fades its value when the range changes, and draws the first one at once', async function () {
    putBack = preferMotion(false)
    await open(MARCH)
    await settle()
    const fade = (): InPlaceFadeProps =>
      propsOf<InPlaceFadeProps>(InPlaceFade)[0]
    expect(fade().id).equals(marchText)
    expect(fade().appear).not.equals(true)
    // A range that wraps onto a second line eases the row taller.
    expect(
      propsAbove<RevealProps>(leaf(marchText.split(' – ')[0] + ' –'), Reveal)[0]
        .resizes
    ).equals(true)
    await press(`Dates: ${marchText}`)
    await press('2027-03-02')
    await press('2027-03-05')
    await press('Use this range')
    expect(fade().id).equals(formatDateRange('2027-03-02', '2027-03-05'))
    expect(saved).deep.equals([
      { startsOn: '2027-03-02', endsOn: '2027-03-05' }
    ])
    expect(row().getAttribute('aria-label')).equals(
      `Dates: ${formatDateRange('2027-03-02', '2027-03-05')}`
    )
  })

  it('fades its own calendar out after a choice or a Cancel, and opens a fresh one', async function () {
    await open(MARCH)
    await pressed(`Dates: ${marchText}`)
    expect(visibleOf(DateRangeDialog)).deep.equals([true])
    await pressed('2027-03-02')
    await pressed('2027-03-05')
    await pressed('Use this range')
    expect(saved).length(1)
    // Still drawn, on its way out.
    expect(visibleOf(DateRangeDialog)).deep.equals([false])
    expect(find('Use this range')).not.equals(undefined)
    await endLeavingDialogs()
    expect(find('Use this range')).equals(undefined)
    const now = formatDateRange('2027-03-02', '2027-03-05')
    await pressed(`Dates: ${now}`)
    await pressed('2027-03-20')
    expect(text()).includes('Choose the last day')
    await pressed('Cancel')
    expect(visibleOf(DateRangeDialog)).deep.equals([false])
    // Opened again before it has gone, on the row's own dates.
    await pressed(`Dates: ${now}`)
    expect(visibleOf(DateRangeDialog)).deep.equals([true])
    expect(text()).not.includes('Choose the last day')
    expect(saved).length(1)
  })

  it('leaves its closing calendar as it was when the first range brings a way to clear it', async function () {
    function First(): React.ReactElement {
      const [range, setRange] = useState<StoredDateRange>({
        startsOn: null,
        endsOn: null
      })
      return (
        <DateRangeRow
          title="Dates"
          emptyText="Open all year"
          now={new Date(2027, 2, 10)}
          {...range}
          onChoose={setRange}
          onClear={range.startsOn == null ? undefined : () => undefined}
        />
      )
    }
    await mount(<First />)
    await pressed('Dates: Open all year')
    await pressed('2027-03-01')
    await pressed('2027-03-20')
    const buttons = (): number =>
      document.querySelectorAll('[aria-modal] [role="button"]').length
    const before = buttons()
    await pressed('Use this range')
    expect(visibleOf(DateRangeDialog)).deep.equals([false])
    expect(buttons()).equals(before)
    await endLeavingDialogs()
    await pressed(`Dates: ${marchText}`)
    expect(buttons()).equals(before + 1)
  })

  it('keeps its closing calendar when the choice locks the row', async function () {
    function Locks(): React.ReactElement {
      const [locked, setLocked] = useState(false)
      return (
        <DateRangeRow
          title="Dates"
          emptyText="Not set"
          {...MARCH}
          disabled={locked}
          onChoose={() => {
            setLocked(true)
          }}
        />
      )
    }
    await mount(<Locks />)
    await pressed(`Dates: ${marchText}`)
    await pressed('Use this range')
    expect(row().getAttribute('aria-disabled')).equals('true')
    expect(visibleOf(DateRangeDialog)).deep.equals([false])
  })

  it('eases to its height when its value takes another number of lines, with Reduce Motion on too', async function () {
    for (const reduced of [false, true]) {
      // A range on two lines, one date on one.
      const undo = [
        preferMotion(reduced),
        layOutEach(node => (node.textContent!.includes('From') ? 21 : 42))
      ]
      try {
        await open({ ...MARCH, openEnded: true })
        const box = (): HTMLElement => {
          let at = leaf('Dates').parentElement!.nextElementSibling!
          while ((at as HTMLElement).style.height === '')
            at = at.firstElementChild!
          return at as HTMLElement
        }
        expect(box().style.height).equals('auto')
        await pressed(`Dates: ${marchText}`)
        await pressed('2027-03-02')
        await act(async () => {
          find('No end date')!.click()
        })
        const height = parseFloat(box().style.height)
        expect(height, String(reduced)).within(22, 42)
        await settle(400)
        expect(box().style.height).equals('auto')
      } finally {
        for (const one of undo.reverse()) one()
        await unmount()
      }
    }
  })

  it('is on show unless its host closes it, and gives nothing once closed', async function () {
    const given: string[] = []
    let close: () => void = () => undefined
    function Kept({ hides }: { hides: boolean }): React.ReactElement {
      const [visible, setVisible] = useState(true)
      close = () => {
        setVisible(false)
      }
      return (
        <DateRangeDialog
          {...MARCH}
          {...(hides && { visible })}
          onChoose={() => given.push('range')}
          onNoEnd={() => given.push('no end')}
          onClear={() => given.push('clear')}
          onClose={() => undefined}
        />
      )
    }
    const choices = (): HTMLElement[] =>
      ['Use this range', 'No end date', 'Clear dates'].map(label =>
        find(label)!
      )
    await mount(<Kept hides={false} />)
    expect(propsOf<{ visible: boolean }>(PickerDialog)[0].visible).equals(true)
    for (const choice of choices())
      await act(async () => {
        choice.click()
      })
    expect(given).deep.equals(['range', 'no end', 'clear'])
    await unmount()
    await mount(<Kept hides />)
    const leaving = choices()
    await act(async () => {
      close()
    })
    for (const choice of leaving)
      await act(async () => {
        choice.click()
      })
    expect(given).length(3)
  })
})
