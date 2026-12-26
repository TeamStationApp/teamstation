import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'

import type { TimedBlackout } from '../../common/blackouts'
import { rangeDates } from '../../common/venues'
import { wordsOf } from '../../test/fadingCopy'
import { propsAbove, propsOf } from '../../test/fiberProps'
import {
  find,
  mount,
  preferMotion,
  press,
  rowTextColor,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { boxIn, layOutEach, onPhone, visibleOf } from '../../test/revealDom'
import {
  chooseDateRange,
  hasLabel,
  tapLabel,
  tapText
} from '../../test/venueDom'
import { committedPropsAround } from '../../test/weekDom'
import { ScopedThemeProvider } from '../theme/ThemeContext'
import { tsDark } from '../theme/tsDark'
import { ActionRow } from './ActionRow'
import {
  BlackoutDatesEditor,
  blackoutRangeLabel,
  BlackoutRangeList
} from './BlackoutDatesEditor'
import { Modal } from './Modal'
import { CarriedFade, MoveScope } from './Moved'
import { PickerDialog } from './PickerDialog'
import { PHONE_CROSS_FADE } from './presenceMotion'
import { RadioMark } from './RadioMark'
import { Reveal } from './Reveal'

/** The editor over its own value, recording each change. */
function Editor({
  initial,
  changes,
  today = '2027-03-01'
}: {
  initial: string[]
  changes: string[][]
  today?: string
}): React.ReactElement {
  const [value, setValue] = useState(initial)
  return (
    <BlackoutDatesEditor
      value={value}
      today={today}
      onChange={next => {
        changes.push(next)
        setValue(next)
      }}
    />
  )
}

/** Turns "All day", and waits for the panel's new layout. */
async function turnAllDay(): Promise<void> {
  await tapLabel('All day')
  await settle(320)
}

/** The rows' titles and details, in order. */
function rows(): string[] {
  return [
    ...document.querySelectorAll('[data-testid="relationship-action-row"]')
  ].map(row => wordsOf(row).replace(/Remove$/, ''))
}

/** The props each blackout's row was last drawn with: one object a draw. */
const cardProps = (): Array<Record<string, unknown>> =>
  committedPropsAround(
    document.querySelector('[data-testid="relationship-action-row"]')!,
    fiber => fiber.elementType === ActionRow
  )

describe('the blackout dates editor', () => {
  it('keeps its ranges readable on a dark shared card', async () => {
    await mount(
      <ScopedThemeProvider theme={tsDark}>
        <BlackoutRangeList dates={['2027-07-04']} onRemove={() => undefined} />
      </ScopedThemeProvider>
    )
    expect(rowTextColor('Jul 4')).equals('rgb(31, 36, 24)')
    expect(rowTextColor('Remove')).equals('rgb(186, 26, 26)')
  })
  afterEach(unmount)

  it('reads a range with its day count, and one day alone', () => {
    expect(
      blackoutRangeLabel({ from: '2026-12-20', to: '2027-01-02' })
    ).deep.equals({
      title: 'Dec 20 – Jan 2 · 14 days',
      detail: '2026 – 2027',
      spoken: 'Sunday, December 20, 2026 – Saturday, January 2, 2027'
    })
    expect(
      blackoutRangeLabel({ from: '2027-04-10', to: '2027-04-10' })
    ).deep.equals({
      title: 'Apr 10',
      detail: '2027',
      spoken: 'Saturday, April 10, 2027'
    })
    expect(
      blackoutRangeLabel({ from: '2027-03-10', to: '2027-03-11' }).title
    ).equals('Mar 10 – Mar 11 · 2 days')
  })

  it('says when there are none, and adds a range and a single day', async () => {
    const changes: string[][] = []
    await mount(<Editor initial={[]} changes={changes} />)
    expect(text()).includes('No blackout days.')
    // Cancel adds nothing.
    await press('Add blackout dates')
    await tapText('Cancel')
    expect(changes).deep.equals([])
    await press('Add blackout dates')
    await chooseDateRange('2027-04-02', '2027-04-05')
    // The same day twice is one day.
    await press('Add blackout dates')
    await chooseDateRange('2027-05-29', '2027-05-29')
    expect(changes).deep.equals([
      ['2027-04-02', '2027-04-03', '2027-04-04', '2027-04-05'],
      ['2027-04-02', '2027-04-03', '2027-04-04', '2027-04-05', '2027-05-29']
    ])
    expect(rows()).deep.equals(['Apr 2 – Apr 5 · 4 days2027', 'May 292027'])
    expect(text()).not.includes('No blackout days.')
  })

  it('joins ranges that overlap or touch, and removes a whole range', async () => {
    const changes: string[][] = []
    await mount(
      <Editor
        initial={['2027-04-02', '2027-04-03', '2027-04-10']}
        changes={changes}
      />
    )
    expect(rows()).deep.equals(['Apr 2 – Apr 3 · 2 days2027', 'Apr 102027'])
    // Apr 3 – Apr 5 overlaps the first range; Apr 6 – Apr 9 touches both.
    await press('Add blackout dates')
    await chooseDateRange('2027-04-03', '2027-04-05')
    expect(rows()).deep.equals(['Apr 2 – Apr 5 · 4 days2027', 'Apr 102027'])
    await press('Add blackout dates')
    await chooseDateRange('2027-04-06', '2027-04-09')
    expect(rows()).deep.equals(['Apr 2 – Apr 10 · 9 days2027'])
    expect(changes.at(-1)).deep.equals(rangeDates('2027-04-02', '2027-04-10'))
    // Removing it removes every one of its days.
    await press(
      'Remove blackout Friday, April 2, 2027 – Saturday, April 10, 2027'
    )
    expect(changes.at(-1)).deep.equals([])
    expect(text()).includes('No blackout days.')
  })

  it('removes a single day and leaves the other ranges', async () => {
    const changes: string[][] = []
    await mount(
      <Editor
        initial={['2027-04-02', '2027-04-03', '2027-05-29']}
        changes={changes}
      />
    )
    await press('Remove blackout Saturday, May 29, 2027')
    expect(changes).deep.equals([['2027-04-02', '2027-04-03']])
  })

  it('refuses more than 366 days, and clears the message on the next change', async () => {
    const changes: string[][] = []
    const year = rangeDates('2027-01-01', '2027-12-31')
    await mount(
      <Editor initial={year.slice(1)} changes={changes} today="2026-12-01" />
    )
    // 364 days; Dec 31, 2026 and Jan 1 make 366, and one more would be 367.
    await press('Add blackout dates')
    await chooseDateRange('2026-12-31', '2027-01-01')
    expect(changes.at(-1)).length(366)
    await press('Add blackout dates')
    await chooseDateRange('2026-12-29', '2026-12-29')
    await settle(0)
    expect(text()).includes('Blackouts can cover at most 366 days.')
    expect(changes).length(1)
    // Adding days already there is no more than before, and is allowed.
    await press('Add blackout dates')
    await chooseDateRange('2027-01-01', '2027-01-02')
    expect(text()).not.includes('at most 366')
    expect(changes).length(2)
    await press('Add blackout dates')
    await chooseDateRange('2026-12-29', '2026-12-29')
    expect(text()).includes('at most 366')
    await press(
      'Remove blackout Thursday, December 31, 2026 – Friday, December 31, 2027'
    )
    expect(text()).not.includes('at most 366')
    expect(changes.at(-1)).deep.equals([])
  })

  it('takes away why a blackout could not be added as its host replaces them all', async () => {
    let replace: (dates: string[]) => void = () => undefined
    function Host(): React.ReactElement {
      const [dates, setDates] = useState(rangeDates('2027-01-01', '2027-12-31'))
      const [replaced, setReplaced] = useState(0)
      replace = next => {
        setDates(next)
        setReplaced(count => count + 1)
      }
      return (
        <BlackoutDatesEditor
          value={dates}
          replaced={replaced}
          today="2026-12-01"
          onChange={setDates}
        />
      )
    }
    await mount(<Host />)
    await press('Add blackout dates')
    await chooseDateRange('2026-12-01', '2026-12-31')
    const alerts = (): string[] =>
      [...document.querySelectorAll('[role="alert"]')]
        .filter(node => node.closest('[aria-hidden="true"]') == null)
        .map(node => node.textContent!)
        .filter(words => words !== '')
    expect(alerts()).deep.equals(['Blackouts can cover at most 366 days.'])
    await act(async () => {
      replace(['2027-04-10'])
    })
    expect(alerts()).deep.equals([])
    expect(rows()).includes('Apr 102027')
  })

  it('switches between a range and a single day and saves half-hour spans', async () => {
    const changes: TimedBlackout[][] = []
    const existing = { date: '2027-04-05', start: '13:00', end: '14:00' }
    function TimedEditor(): React.ReactElement {
      const [timed, setTimed] = useState([existing])
      return (
        <BlackoutDatesEditor
          value={['2027-04-03']}
          onChange={() => {
            throw new Error('A timed edit changed whole days')
          }}
          timedValue={timed}
          onTimedChange={next => {
            changes.push(next)
            setTimed(next)
          }}
          today="2027-04-01"
        />
      )
    }
    await mount(<TimedEditor />)
    await press('Add blackout dates')
    await turnAllDay()
    expect(text()).includes('Choose the day')
    await turnAllDay()
    expect(text()).includes('Choose the first day')
    expect(hasLabel('Blackout start time')).equals(false)
    await turnAllDay()
    await tapLabel('2027-04-04')
    await press('Blackout start time')
    const options = [...document.querySelectorAll('[aria-label]')]
      .map(node => node.getAttribute('aria-label')!)
      .filter(label => /^\d{1,2}:\d{2} [AP]M$/.test(label))
    expect(options).length(48)
    expect(
      options.every(label => /^\d{1,2}:(00|30) [AP]M$/.test(label))
    ).equals(true)
    await tapLabel('11:30 PM')
    await press('Blackout end time')
    expect(hasLabel('11:30 PM')).equals(false)
    await tapLabel('12:00 AM')
    await press('Blackout start time')
    await tapLabel('9:00 AM')
    await press('Blackout end time')
    await press('Cancel blackout time')
    expect(text()).includes('12:00 AM')
    await press('Blackout end time')
    await tapLabel('1:00 PM')
    await tapText('Use this range')
    expect(changes).deep.equals([
      [{ date: '2027-04-04', start: '09:00', end: '13:00' }, existing]
    ])
    expect(rows()).deep.equals([
      'Apr 32027',
      'Apr 4, 9:00 AM – 1:00 PM2027',
      'Apr 5, 1:00 PM – 2:00 PM2027'
    ])
    await press('Remove blackout Sunday, April 4, 2027, 9:00 AM – 1:00 PM')
    expect(changes.at(-1)).deep.equals([existing])
  })

  it('refuses a new timed entry at the limit but permits adding a duplicate', async () => {
    const spans = rangeDates('2027-01-01', '2028-01-01').map(date => ({
      date,
      start: '09:00',
      end: '17:00'
    }))
    const changes: TimedBlackout[][] = []
    await mount(
      <BlackoutDatesEditor
        value={[]}
        onChange={() => undefined}
        timedValue={spans}
        onTimedChange={next => {
          changes.push(next)
        }}
        today="2028-01-01"
      />
    )
    for (const date of ['2028-01-02', '2028-01-01']) {
      await press('Add blackout dates')
      await tapLabel('All day')
      await tapLabel(date)
      await tapText('Use this range')
      if (date === '2028-01-02') {
        expect(text()).includes('Choose at most 366 timed blackouts.')
        expect(changes).deep.equals([])
      }
    }
    expect(changes).deep.equals([spans])
    expect(text()).not.includes('Choose at most')
  })

  it('draws no row for its host drawing again with the same lists, and its removes act on the lists as they are now', async () => {
    const span = { date: '2027-04-05', start: '13:00', end: '14:00' }
    for (const timed of [true, false]) {
      // The rows read the dates once each time they draw.
      const dates = ['2027-04-02', '2027-04-03', '2027-04-10']
      const read = dates[Symbol.iterator].bind(dates)
      let drawn = 0
      dates[Symbol.iterator] = () => {
        drawn++
        return read()
      }
      // Each change, with how many times the host had drawn again by then.
      const changes: Array<[number, string[]]> = []
      const timedChanges: Array<[number, TimedBlackout[]]> = []
      let drawAgain: () => void = () => undefined
      function Host(): React.ReactElement {
        const [draws, setDraws] = useState(0)
        const [value, setValue] = useState(dates)
        const [spans, setSpans] = useState([span])
        drawAgain = () => {
          setDraws(count => count + 1)
        }
        return (
          <BlackoutDatesEditor
            value={value}
            onChange={next => {
              changes.push([draws, next])
              setValue(next)
            }}
            today="2027-04-01"
            {...(timed && {
              timedValue: spans,
              onTimedChange: next => {
                timedChanges.push([draws, next])
                setSpans(next)
              }
            })}
          />
        )
      }
      await mount(<Host />)
      expect(rows()).length(timed ? 3 : 2)
      const before = drawn
      expect(before).greaterThan(0)
      for (let again = 0; again < 2; again++)
        await act(async () => {
          drawAgain()
        })
      expect(drawn).equals(before)
      // The rows drawn at first still remove through the host as it is now.
      await press('Remove blackout Saturday, April 10, 2027')
      expect(changes).deep.equals([[2, ['2027-04-02', '2027-04-03']]])
      await press('Add blackout dates')
      await chooseDateRange('2027-04-20', '2027-04-20')
      await press(
        'Remove blackout Friday, April 2, 2027 – Saturday, April 3, 2027'
      )
      expect(changes.at(-1)).deep.equals([2, ['2027-04-20']])
      if (timed) {
        await press('Remove blackout Monday, April 5, 2027, 1:00 PM – 2:00 PM')
        expect(timedChanges).deep.equals([[2, []]])
      }
      expect(rows()).deep.equals(['Apr 202027'])
      await unmount()
    }
  })

  it('draws no card for a host’s new lists that say the same, and none but the removed one for a Remove', async () => {
    const span = { date: '2027-04-05', start: '13:00', end: '14:00' }
    const changes: string[][] = []
    let answer: () => void = () => undefined
    function Host(): React.ReactElement {
      const [value, setValue] = useState([
        '2027-04-02',
        '2027-04-03',
        '2027-04-10'
      ])
      const [spans, setSpans] = useState<TimedBlackout[]>([span])
      // A save's answer: the same lists, every one of them a new object.
      answer = () => {
        setValue(current => current.slice())
        setSpans(current => current.map(item => ({ ...item })))
      }
      return (
        <BlackoutDatesEditor
          value={value}
          today="2027-04-01"
          onChange={next => {
            changes.push(next)
            setValue(next)
          }}
          timedValue={spans}
          onTimedChange={setSpans}
        />
      )
    }
    await mount(<Host />)
    const drawn = cardProps()
    expect(drawn).length(3)
    await act(async () => {
      answer()
    })
    expect(cardProps()).length(3)
    expect(cardProps().every(props => drawn.includes(props))).equals(true)
    await press('Remove blackout Saturday, April 10, 2027')
    expect(changes).deep.equals([['2027-04-02', '2027-04-03']])
    expect(cardProps()).length(2)
    expect(cardProps().every(props => drawn.includes(props))).equals(true)
    // The span drawn is removed from the host's equal one of a later answer.
    await act(async () => {
      answer()
    })
    await press('Remove blackout Monday, April 5, 2027, 1:00 PM – 2:00 PM')
    expect(rows()).deep.equals(['Apr 2 – Apr 3 · 2 days2027'])
    await unmount()
  })

  it('draws a card for each blackout, in date order, over the dark pill', async () => {
    await mount(
      <BlackoutDatesEditor
        value={['2027-04-02', '2027-04-03', '2027-04-10']}
        onChange={() => undefined}
        timedValue={[{ date: '2027-04-05', start: '13:00', end: '14:00' }]}
        onTimedChange={() => undefined}
      />
    )
    expect(rows()).deep.equals([
      'Apr 2 – Apr 3 · 2 days2027',
      'Apr 5, 1:00 PM – 2:00 PM2027',
      'Apr 102027'
    ])
    const headers = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid="relationship-action-row"]'
      )
    ]
    const cards = headers.map(row => row.parentElement!)
    for (const [index, card] of cards.entries()) {
      // The header is all there is, with Remove at its right.
      expect([...card.children]).deep.equals([headers[index]])
      expect(headers[index].lastElementChild!.textContent).equals('Remove')
      expect(getComputedStyle(card).backgroundColor).equals(
        'rgb(255, 255, 255)'
      )
    }
    const pill = find('Add blackout dates')!
    expect(getComputedStyle(pill).backgroundColor).equals('rgb(0, 0, 0)')
    const row = pill.parentElement!
    expect(getComputedStyle(row).alignItems).equals('center')
    // The cards, then the pill's row, all as far apart.
    const editor = row.parentElement!
    expect([...editor.children]).deep.equals([
      ...cards.map(card => boxIn(editor, card)),
      row
    ])
    expect(getComputedStyle(editor).gap).equals('16px')
    // A card's box holds the gap after it, which goes with it.
    for (const card of cards) {
      expect(boxIn(editor, card).style.marginBottom).equals('-16px')
      expect(getComputedStyle(card.parentElement!).paddingBottom).equals('16px')
    }
  })

  it('lists ranges to read only as the same cards, with no remove', async () => {
    await mount(
      <BlackoutRangeList
        dates={['2027-07-04', '2027-07-05', '2027-07-09']}
        timedValue={[{ date: '2027-07-07', start: '13:00', end: '14:00' }]}
      />
    )
    expect(rows()).deep.equals([
      'Jul 4 – Jul 5 · 2 days2027',
      'Jul 7, 1:00 PM – 2:00 PM2027',
      'Jul 92027'
    ])
    const cards = new Set(
      [
        ...document.querySelectorAll('[data-testid="relationship-action-row"]')
      ].map(row => row.parentElement)
    )
    expect(cards.size).equals(3)
    expect(text()).not.includes('Remove')
  })

  it('dims its removes and its pill while locked, and drops none', async () => {
    const changes: unknown[] = []
    const change = (next: unknown): void => {
      changes.push(next)
    }
    const editor = (disabled: boolean): React.ReactElement => (
      <BlackoutDatesEditor
        value={['2027-07-04']}
        onChange={change}
        timedValue={[{ date: '2027-07-07', start: '13:00', end: '14:00' }]}
        onTimedChange={change}
        today="2027-07-01"
        disabled={disabled}
      />
    )
    const controls = [
      'Remove blackout Sunday, July 4, 2027',
      'Remove blackout Wednesday, July 7, 2027, 1:00 PM – 2:00 PM',
      'Add blackout dates'
    ]
    await mount(editor(true))
    for (const label of controls) {
      const control = find(label)!
      expect(control.getAttribute('aria-disabled'), label).equals('true')
      expect(Number(getComputedStyle(control).opacity), label).lessThan(1)
      await press(label)
    }
    expect(changes).deep.equals([])
    expect(hasLabel('Next month')).equals(false)
    await unmount()
    await mount(editor(false))
    for (const label of controls)
      expect(find(label)!.getAttribute('aria-disabled')).not.equals('true')
    await press(controls[0])
    expect(changes).deep.equals([[]])
  })
})

describe('the blackout dates editor, as its blackouts come and go', () => {
  let undo: Array<() => void> = []
  afterEach(async () => {
    await unmount()
    for (const one of undo.reverse()) one()
    undo = []
  })
  const moving = (): void => {
    undo.push(
      preferMotion(false),
      layOutEach(() => 60)
    )
  }
  let set: (dates: string[], spans?: TimedBlackout[]) => void
  /** Whole days and times over the host's own state, in a page's scope. */
  function Page({
    dates: initial,
    spans: first = [],
    children
  }: {
    dates: string[]
    spans?: TimedBlackout[]
    children?: React.ReactNode
  }): React.ReactElement {
    const [dates, setDates] = useState(initial)
    const [spans, setSpans] = useState(first)
    set = (nextDates, nextSpans = spans) => {
      setDates(nextDates)
      setSpans(nextSpans)
    }
    return (
      <MoveScope arrangement={JSON.stringify([dates, spans])}>
        <BlackoutDatesEditor
          value={dates}
          timedValue={spans}
          today="2027-04-01"
          onChange={setDates}
          onTimedChange={setSpans}
        />
        {children}
      </MoveScope>
    )
  }
  const span = { date: '2027-04-05', start: '13:00', end: '14:00' }
  /** The box the card reading `title` comes and goes in. */
  function boxOf(title: string): HTMLElement {
    const row = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid="relationship-action-row"]'
      )
    ].find(node => wordsOf(node).includes(title))
    expect(row, title).not.equals(undefined)
    return row!.parentElement!.parentElement!.parentElement!
  }

  it('grows each kind in, and shrinks each out, inert', async () => {
    moving()
    await mount(<Page dates={['2027-04-02']} />)
    expect(boxOf('Apr 2').style.height).equals('auto')
    await act(async () => {
      set(['2027-04-02', '2027-04-10', '2027-04-11'], [span])
    })
    for (const title of ['Apr 5, 1:00', 'Apr 10 – Apr 11'])
      expect(parseFloat(boxOf(title).style.height), title).lessThan(60)
    expect(boxOf('Apr 2').style.height).equals('auto')
    await settle(400)
    for (const [title, name] of [
      ['Apr 2', 'Friday, April 2, 2027'],
      ['Apr 5, 1:00', 'Monday, April 5, 2027, 1:00 PM – 2:00 PM'],
      ['Apr 10', 'Saturday, April 10, 2027 – Sunday, April 11, 2027']
    ]) {
      const box = boxOf(title)
      const remove = find(`Remove blackout ${name}`)!
      await act(async () => {
        remove.click()
      })
      expect(box.isConnected).equals(true)
      expect(box.getAttribute('aria-hidden')).equals('true')
      expect(box.style.pointerEvents).equals('none')
      await act(async () => {
        remove.click()
      })
      await settle(400)
      expect(box.isConnected).equals(false)
    }
    expect(text()).includes('No blackout days.')
  })

  it('grows and shrinks the cards of a read-only list too', async () => {
    moving()
    let show: (dates: string[]) => void = () => undefined
    function ReadOnly(): React.ReactElement {
      const [dates, setDates] = useState(['2027-04-02'])
      show = setDates
      return <BlackoutRangeList dates={dates} />
    }
    await mount(<ReadOnly />)
    await act(async () => {
      show(['2027-04-10'])
    })
    const [leaving, coming] = [boxOf('Apr 2'), boxOf('Apr 10')]
    expect(leaving.getAttribute('aria-hidden')).equals('true')
    expect(parseFloat(coming.style.height)).lessThan(60)
    await settle(400)
    expect(rows()).deep.equals(['Apr 102027'])
  })

  it('keeps a range’s card as it grows, joins and parts', async () => {
    moving()
    await mount(
      <Page dates={['2027-04-03', '2027-04-08', '2027-04-09', '2027-04-10']} />
    )
    const [first, second] = [boxOf('Apr 3'), boxOf('Apr 8')]
    const eighth = ['2027-04-08', '2027-04-09', '2027-04-10']
    await act(async () => {
      set(['2027-04-02', '2027-04-03', ...eighth])
    })
    expect(boxOf('Apr 2 – Apr 3')).equals(first)
    await act(async () => {
      set(rangeDates('2027-04-02', '2027-04-10'))
    })
    expect(boxOf('Apr 2 – Apr 10')).equals(first)
    expect(second.getAttribute('aria-hidden')).equals('true')
    await settle(400)
    expect(second.isConnected).equals(false)
    await act(async () => {
      set(['2027-04-02', '2027-04-10'])
    })
    expect(boxOf('Apr 22027')).equals(first)
    expect(boxOf('Apr 10')).not.equals(first)
  })

  it('cross-fades a card’s words with Reduce Motion on, with no exit of their own', async () => {
    undo.push(preferMotion(true))
    await mount(<Page dates={['2027-04-02']} />)
    const row = (): Element =>
      document.querySelector('[data-testid="relationship-action-row"]')!
    const words = (): Array<{ id: string }> =>
      [row().querySelector('[dir="auto"]')!].flatMap(node =>
        propsAbove<{ id: string }>(node, CarriedFade)
      )
    const before = boxOf('Apr 2')
    expect(words()[0].id).equals('Apr 2\n2027')
    await act(async () => {
      set(['2027-04-02', '2027-04-03', '2027-04-04'])
    })
    expect(boxOf('Apr 2 – Apr 4')).equals(before)
    expect(words()[0].id).includes('Apr 2 – Apr 4')
    // Only the card's own reveal may fade out: none is drawn inside it.
    expect(propsAbove(row().querySelector('[dir="auto"]')!, Reveal)).length(
      propsAbove(row(), Reveal).length
    )
  })

  it('never swaps a timed blackout’s card and a range’s, and keeps both as they change places', async () => {
    const later = { ...span, start: '16:00', end: '17:00' }
    await mount(<Page dates={['2027-04-07']} spans={[span, later]} />)
    const [range, timed, other] = [
      boxOf('Apr 7'),
      boxOf('1:00 PM – 2:00 PM'),
      boxOf('4:00 PM')
    ]
    await act(async () => {
      set(rangeDates('2027-04-03', '2027-04-07'), [
        { ...span, end: '15:00' },
        later
      ])
    })
    expect(rows()).length(3)
    expect(boxOf('Apr 3 – Apr 7')).equals(range)
    expect(boxOf('1:00 PM – 3:00 PM')).equals(timed)
    expect(boxOf('4:00 PM')).equals(other)
    expect(range.nextElementSibling).equals(timed)
  })

  it('keeps one card for a range put back while it leaves', async () => {
    moving()
    await mount(<Page dates={['2027-04-02', '2027-04-10']} />)
    const card = boxOf('Apr 10')
    await press('Remove blackout Saturday, April 10, 2027')
    await act(async () => {
      set(['2027-04-02', '2027-04-09', '2027-04-10'])
    })
    await settle(400)
    expect(boxOf('Apr 9 – Apr 10')).equals(card)
    expect(rows()).length(2)
  })

  it('moves the cards below a removed one with Reduce Motion on, until a phone’s next frame', async () => {
    undo.push(preferMotion(true), onPhone())
    const ask = globalThis.requestAnimationFrame
    let asked: FrameRequestCallback[] = []
    globalThis.requestAnimationFrame = callback => asked.push(callback)
    undo.push(() => {
      globalThis.requestAnimationFrame = ask
    })
    await mount(<Page dates={['2027-04-02', '2027-04-10']} />)
    const move = (): unknown =>
      propsAbove<{ layout?: unknown }>(
        find('Remove blackout Saturday, April 10, 2027')!.closest(
          '[data-testid="relationship-action-row"]'
        )!,
        Reveal
      )[0].layout
    expect(move()).equals(undefined)
    await press('Remove blackout Friday, April 2, 2027')
    expect(rows()).length(1)
    expect(move()).equals(PHONE_CROSS_FADE)
    const due = asked
    asked = []
    for (const callback of due) callback(performance.now())
    await press('Add blackout dates')
    await act(async () => {
      set(['2027-04-10', '2027-04-20'])
    })
    const again = asked
    asked = []
    for (const callback of again) callback(performance.now())
    await act(async () => {
      set(['2027-04-10', '2027-04-20'].slice())
    })
    expect(move()).equals(PHONE_CROSS_FADE)
  })

  it('takes the slide back from cards that changed places once it is over, on the phones', async () => {
    undo.push(preferMotion(false), onPhone())
    await mount(<Page dates={['2027-04-07']} spans={[span]} />)
    const slides = (): boolean[] =>
      [
        ...document.querySelectorAll('[data-testid="relationship-action-row"]')
      ].map(
        row =>
          propsAbove<{ layout?: unknown }>(row, Reveal)[0].layout !== undefined
      )
    expect(slides()).deep.equals([false, false])
    // The range now begins before the time, and sorts before it.
    await act(async () => {
      set(rangeDates('2027-04-04', '2027-04-07'))
    })
    expect(slides()).includes(true)
    await settle(260)
    expect(slides()).deep.equals([false, false])
  })

  it('moves the parts of a card whose words change, not the card, with Reduce Motion on', async () => {
    undo.push(preferMotion(true), onPhone())
    const ask = globalThis.requestAnimationFrame
    let asked: FrameRequestCallback[] = []
    globalThis.requestAnimationFrame = callback => asked.push(callback)
    undo.push(() => {
      globalThis.requestAnimationFrame = ask
    })
    const nextFrame = (): void => {
      const due = asked
      asked = []
      for (const callback of due) callback(performance.now())
    }
    await mount(<Page dates={['2027-04-02', '2027-04-10']} />)
    // Each card's own move, then its Remove's.
    const moves = (): unknown[][] =>
      cardProps().map((props, index) => [
        propsAbove<{ layout?: unknown }>(
          document.querySelectorAll('[data-testid="relationship-action-row"]')[
            index
          ],
          Reveal
        )[0].layout,
        props.layout
      ])
    await act(async () => {
      set(['2027-04-02', '2027-04-03', '2027-04-10'])
    })
    expect(moves()).deep.equals([
      [undefined, PHONE_CROSS_FADE],
      [PHONE_CROSS_FADE, undefined]
    ])
    nextFrame()
    // A range that passes another in the list moves whole all the same.
    await act(async () => {
      set(['2027-04-10'], [{ ...span, date: '2027-04-08' }])
    })
    nextFrame()
    await act(async () => {
      set(rangeDates('2027-04-06', '2027-04-10'))
    })
    expect(moves()).deep.equals([
      [PHONE_CROSS_FADE, undefined],
      [PHONE_CROSS_FADE, undefined]
    ])
  })

  it('keeps its dialog drawn as it closes, and opens it afresh', async () => {
    const changes: string[][] = []
    await mount(<Editor initial={[]} changes={changes} />)
    await press('Add blackout dates')
    expect(visibleOf(PickerDialog)).deep.equals([true])
    await tapLabel('2027-03-10')
    await tapText('Cancel')
    expect(visibleOf(PickerDialog)).deep.equals([false])
    await press('Add blackout dates')
    expect(visibleOf(PickerDialog)).deep.equals([true])
    expect(text()).includes('Choose the first day')
    await tapLabel('2027-03-10')
    await tapLabel('2027-03-11')
    const use = find('Use this range')!
    for (let press = 0; press < 2; press++)
      await act(async () => {
        use.click()
      })
    expect(changes).deep.equals([['2027-03-10', '2027-03-11']])
  })

  it('opens each time with All day on, and grows the time rows in and out', async () => {
    moving()
    await mount(<Page dates={[]} />)
    await press('Add blackout dates')
    await tapLabel('All day')
    const timeRow = find('Blackout start time')!
    const box = propsAbove<{ shown?: boolean }>(timeRow, Reveal)
    expect(box[0].shown).equals(true)
    expect(text()).includes('Choose the day')
    await settle(400)
    await tapLabel('All day')
    expect(timeRow.isConnected).equals(true)
    expect(propsAbove<{ shown?: boolean }>(timeRow, Reveal)[0].shown).equals(
      false
    )
    await settle(400)
    expect(timeRow.isConnected).equals(false)
    await tapLabel('All day')
    await tapText('Cancel')
    await press('Add blackout dates')
    expect(hasLabel('Blackout start time')).equals(false)
    expect(text()).includes('Both the first and last day')
  })

  it('lays the dialog out anew only once its panel has faded out, with Reduce Motion on', async () => {
    undo.push(preferMotion(true))
    const spans: TimedBlackout[][] = []
    await mount(
      <BlackoutDatesEditor
        value={[]}
        today="2027-04-01"
        onChange={() => undefined}
        onTimedChange={next => {
          spans.push(next)
        }}
      />
    )
    await press('Add blackout dates')
    await tapLabel('Next month')
    await tapLabel('2027-05-10')
    const all = (): boolean =>
      document.querySelector<HTMLInputElement>('[aria-label="All day"]')!
        .checked
    const panel = (): number =>
      Number(
        document.querySelector<HTMLElement>(
          '[aria-modal="true"] [style*="max-width"]'
        )?.style.opacity ?? 1
      )
    await tapLabel('All day')
    // The switch at once; the rows and the line not yet.
    expect(all()).equals(false)
    expect(hasLabel('Blackout start time')).equals(false)
    expect(text()).includes('Both the first and last day')
    await settle(60)
    expect(panel()).lessThan(1)
    // Pressed again, it comes back as it was.
    await tapLabel('All day')
    await settle(320)
    expect(all()).equals(true)
    expect(hasLabel('Blackout start time')).equals(false)
    await tapLabel('All day')
    await settle(320)
    expect(hasLabel('Blackout start time')).equals(true)
    expect(text()).not.includes('Both the first and last day')
    // The month and the day chosen stay.
    expect(
      find('2027-05-10')!.getAttribute('aria-selected') ??
        find('2027-05-10')!.getAttribute('aria-label')
    ).not.equals(null)
    await tapText('Use this range')
    expect(spans).deep.equals([
      [{ date: '2027-05-10', start: '09:00', end: '17:00' }]
    ])
    // A choice during the fade goes by the switch.
    await press('Add blackout dates')
    await tapLabel('2027-04-10')
    await tapLabel('All day')
    await tapText('Use this range')
    expect(spans).length(2)
  })

  it('keeps a time list’s mark on the time it opened with until it has gone', async () => {
    await mount(<Page dates={[]} />)
    await press('Add blackout dates')
    await turnAllDay()
    await press('Blackout start time')
    const option = find('11:00 AM')!
    await act(async () => {
      option.click()
    })
    expect(visibleOf(Modal).at(-1) === true).equals(false)
    // The options are half hours: the one marked is still 9:00 AM's.
    expect(
      propsOf<{ on: boolean }>(RadioMark).findIndex(({ on }) => on)
    ).equals(18)
    // Pressed as it leaves, another time changes nothing.
    await act(async () => {
      find('10:00 AM')!.click()
    })
    expect(find('Blackout start time')!.textContent).includes('11:00 AM')
  })

  it('looks as it did while a write that locks is out', async () => {
    const changes: string[][] = []
    const editor = (busy: boolean): React.ReactElement => (
      <BlackoutDatesEditor
        value={['2027-07-04']}
        onChange={next => {
          changes.push(next)
        }}
        busy={busy}
      />
    )
    let lock: (busy: boolean) => void = () => undefined
    function Locking(): React.ReactElement {
      const [busy, setBusy] = useState(false)
      lock = setBusy
      return editor(busy)
    }
    await mount(<Locking />)
    const [drawn] = cardProps()
    await act(async () => {
      lock(true)
    })
    // The write's going out draws the Remove, not its card.
    expect(cardProps()[0]).equals(drawn)
    for (const label of [
      'Remove blackout Sunday, July 4, 2027',
      'Add blackout dates'
    ]) {
      const control = find(label)!
      expect(control.getAttribute('aria-disabled')).equals('true')
      expect(['', '1']).includes(getComputedStyle(control).opacity)
      await press(label)
    }
    expect(changes).deep.equals([])
    expect(propsOf(PickerDialog)).length(0)
  })
})
