import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { Platform } from 'react-native'

import type { TeamPreferences } from '../../common/practiceSettings'
import { firstStanding } from '../../test/fadingCopy'
import { propsOf } from '../../test/fiberProps'
import { mount, press, settle, unmount } from '../../test/gameFormDom'
import { changeTextSize } from '../../test/textSize'
import { tapLabel } from '../../test/venueDom'
import { getTheme } from '../theme/ThemeContext'
import { InPlaceFade } from './InPlaceFade'
import { PREF_COLUMN_REM, PreferredTimesTable } from './PreferredTimesTable'

const TEAMS = [
  { id: 'hawks', name: 'Hawks' },
  { id: 'owls', name: 'Owls' }
]
const ALL_DAY = { on: true, start: '00:00', end: '24:00' }

let saved: TeamPreferences = {}
let saves = 0
let notices: unknown[][] = []

async function show(initial: TeamPreferences = {}): Promise<void> {
  saved = initial
  saves = 0
  notices = []
  function Host(): React.ReactElement {
    const [value, setValue] = useState(initial)
    return (
      <PreferredTimesTable
        teams={TEAMS}
        value={value}
        onChange={change => {
          saves++
          saved = change(saved)
          setValue(saved)
        }}
        onNotice={(...notice) => {
          notices.push(notice)
        }}
      />
    )
  }
  await mount(<Host />)
}

const cell = (team: string, weekday: number): HTMLElement =>
  document.querySelector<HTMLElement>(
    `[data-testid="preferred-${team}-${weekday}"]`
  )!
const time = (team: string, weekday: number): HTMLElement =>
  firstStanding(`[data-testid="preferred-time-${team}-${weekday}"]`)!
const entry = (): HTMLTextAreaElement =>
  firstStanding<HTMLTextAreaElement>('textarea')!

async function type(value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      'value'
    )!.set!.call(entry(), value)
    entry().dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}
/** A key in the open entry; answers whether the browser's own is left to it. */
async function key(name: string, more = {}): Promise<boolean> {
  const event = new window.KeyboardEvent('keydown', {
    key: name,
    bubbles: true,
    cancelable: true,
    ...more
  })
  await act(async () => {
    entry().dispatchEvent(event)
  })
  await settle(20)
  return !event.defaultPrevented
}
/** A copy or a paste where the focus is; answers whether the table took it. */
async function clipboard(type: 'copy' | 'paste', text = ''): Promise<boolean> {
  const event = new window.Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: { getData: () => text }
  })
  await act(async () => {
    document.activeElement!.dispatchEvent(event)
  })
  await settle(20)
  return event.defaultPrevented
}
/** Runs `work` with a clipboard that keeps what it is given. */
async function copying(work: () => Promise<void>): Promise<string[]> {
  const was = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  const copied: string[] = []
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        copied.push(text)
      }
    }
  })
  try {
    await work()
  } finally {
    if (was == null) Reflect.deleteProperty(navigator, 'clipboard')
    else Object.defineProperty(navigator, 'clipboard', was)
  }
  return copied
}

describe('the preferred practice times', () => {
  const was = Platform.OS
  afterEach(async () => {
    Platform.OS = was
    await unmount()
  })

  it('has a row a team and a column a weekday, Monday first', async () => {
    await show()
    const words = [...document.querySelectorAll('[dir="auto"]')].map(
      node => node.textContent
    )
    expect(words).deep.equals([
      'Team',
      'Hawks',
      'Owls',
      'Mon',
      'Tue',
      'Wed',
      'Thu',
      'Fri',
      'Sat',
      'Sun'
    ])
  })

  it('prefers a tapped day all day, the empty box and the filled one crossing at the same size', async () => {
    await show()
    /** The id of the first swap of the hawks' Tuesday, the row's second cell. */
    const swaps = (): string[] =>
      propsOf<{ id: string }>(InPlaceFade)
        .map(({ id }) => id)
        .filter(id => id === 'empty' || id === 'filled')
    expect(swaps()).deep.equals(Array(14).fill('empty'))
    const before = cell('hawks', 2).style
    const size = [before.width, before.height]
    await tapLabel('Hawks Tuesday: no preferred time')
    expect(saved).deep.equals({ hawks: [{ weekday: 2, ...ALL_DAY }] })
    expect(swaps().filter(id => id === 'filled')).length(1)
    const after = cell('hawks', 2).style
    expect([after.width, after.height]).deep.equals(size)
    expect(time('hawks', 2).textContent).equals('All\nday')
    expect(time('hawks', 2).getAttribute('aria-label')).equals(
      'Hawks Tuesday preferred time: all day'
    )
    expect(
      document
        .querySelector('[aria-label="Prefer Hawks Tuesday"]')!
        .getAttribute('aria-checked')
    ).equals('true')
    // The time has the focus the empty cell had, for a copy or a paste.
    expect(document.activeElement).equals(time('hawks', 2))
  })

  it('opens a time as two lines, all selected: Enter goes from the first to the second, then keeps it', async () => {
    await show({ hawks: [{ weekday: 2, ...ALL_DAY }] })
    await press('Hawks Tuesday preferred time: all day')
    await settle(20)
    expect(entry().value).equals('12:00 AM\n12:00 AM')
    expect(document.activeElement).equals(entry())
    expect([entry().selectionStart, entry().selectionEnd]).deep.equals([0, 17])
    // Typed over, one line: the browser's own Enter starts the second.
    await type('4:30')
    entry().setSelectionRange(4, 4)
    expect(await key('Enter')).equals(true)
    await type('4:30\n7:30')
    // Back on the first line, Enter selects the second and commits nothing.
    entry().setSelectionRange(2, 2)
    expect(await key('Enter')).equals(false)
    expect([entry().selectionStart, entry().selectionEnd]).deep.equals([5, 9])
    expect(saves).equals(0)
    expect(await key('Enter')).equals(false)
    expect(saved.hawks).deep.equals([
      { weekday: 2, on: true, start: '16:30', end: '19:30' }
    ])
    expect(entry()).equals(null)
    expect(time('hawks', 2).textContent).equals('4:30 PM\n7:30 PM')
    expect(document.activeElement).equals(time('hawks', 2))
    // Opened and kept as it is, it saves nothing.
    await press('Hawks Tuesday preferred time: 4:30 PM to 7:30 PM')
    await settle(20)
    entry().setSelectionRange(9, 9)
    await key('Enter')
    expect(entry()).equals(null)
    expect(saves).equals(1)
  })

  it('goes on to the team’s next filled day with Tab, and leaves a time as it was on Esc', async () => {
    const day = { on: true, start: '16:00', end: '18:00' }
    await show({
      hawks: [
        { weekday: 1, ...day },
        { weekday: 4, ...day }
      ]
    })
    await press('Hawks Monday preferred time: 4:00 PM to 6:00 PM')
    await settle(20)
    await type('5-7')
    await key('Tab')
    expect(saved.hawks[0]).deep.includes({ start: '17:00', end: '19:00' })
    expect(entry().getAttribute('aria-label')).equals(
      'Edit Hawks Thursday preferred time'
    )
    await type('nonsense')
    await key('Escape')
    expect(entry()).equals(null)
    expect(saved.hawks[1]).deep.includes(day)
    expect(saves).equals(1)
  })

  it('keeps an entry that is no time, or ends before it starts, open and says why', async () => {
    await show({ hawks: [{ weekday: 2, ...ALL_DAY }] })
    await press('Hawks Tuesday preferred time: all day')
    await settle(20)
    const why = (): string | null | undefined =>
      document.querySelector('[role="alert"]')?.textContent
    await type('late')
    await act(async () => {
      entry().blur()
    })
    expect(why()).equals('Type a start and an end time, such as 4:30-7.')
    await type('7-10')
    await act(async () => {
      entry().focus()
    })
    await act(async () => {
      entry().blur()
    })
    expect(why()).equals('Say AM or PM, such as 7-10 pm.')
    await type('7 pm-4')
    entry().setSelectionRange(3, 3)
    expect(entry().value).equals('7 pm-4')
    await act(async () => {
      entry().focus()
    })
    await act(async () => {
      entry().blur()
    })
    expect(why()).equals('End the time after it starts.')
    expect(saves).equals(0)
  })

  it('greys an unticked time, which can still be changed and stays off', async () => {
    await show({ hawks: [{ weekday: 2, ...ALL_DAY }] })
    const theme = getTheme()
    const rgb = (hex: string): string => {
      const n = parseInt(hex.slice(1), 16)
      return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`
    }
    const colour = (): string => {
      const words = time('hawks', 2).firstElementChild as HTMLElement
      const drawn = words.style.color
      return drawn !== '' ? drawn : getComputedStyle(words).color
    }
    expect(colour()).equals(rgb(theme.inputTextColor))
    await tapLabel('Prefer Hawks Tuesday')
    expect(saved.hawks).deep.equals([{ weekday: 2, ...ALL_DAY, on: false }])
    await settle(300)
    expect(colour()).equals(rgb(theme.tertiaryTextColor))
    await press('Hawks Tuesday preferred time: all day')
    await settle(20)
    await type('4-6')
    await act(async () => {
      entry().blur()
    })
    expect(saved.hawks).deep.equals([
      { weekday: 2, on: false, start: '16:00', end: '18:00' }
    ])
  })

  it('copies a cell, or its whole entry, as one line that pastes back', async () => {
    await show({
      hawks: [{ weekday: 2, on: true, start: '16:30', end: '19:00' }]
    })
    const copied = await copying(async () => {
      time('hawks', 2).focus()
      expect(await clipboard('copy')).equals(true)
      await press('Hawks Tuesday preferred time: 4:30 PM to 7:00 PM')
      await settle(20)
      expect(await clipboard('copy')).equals(true)
      // Part of the entry, and an empty cell, are the browser's own.
      entry().setSelectionRange(0, 4)
      expect(await clipboard('copy')).equals(false)
      await key('Escape')
      cell('owls', 1).focus()
      expect(await clipboard('copy')).equals(false)
    })
    expect(copied).deep.equals(['4:30 PM - 7:00 PM', '4:30 PM - 7:00 PM'])
    expect(await clipboard('paste', copied[0])).equals(true)
    expect(saved.owls).deep.equals([
      { weekday: 1, on: true, start: '16:30', end: '19:00' }
    ])
    // The cell that was empty keeps the focus as its time comes in.
    expect(document.activeElement).equals(time('owls', 1))
  })

  it('fills a pasted block right and down, turning each time on, and counts the values it could not read once', async () => {
    await show({
      owls: [{ weekday: 6, on: false, start: '08:00', end: '09:00' }]
    })
    cell('hawks', 5).focus()
    // Friday to Sunday for two teams; what falls past the last team is left.
    expect(
      await clipboard(
        'paste',
        '4-6\t5-7\tx\r\n4-6\t5:30-7\t\r\n1-2\t1-2\t1-2\r\n'
      )
    ).equals(true)
    const on = { on: true }
    expect(saved).deep.equals({
      hawks: [
        { weekday: 5, ...on, start: '16:00', end: '18:00' },
        { weekday: 6, ...on, start: '17:00', end: '19:00' }
      ],
      owls: [
        { weekday: 5, ...on, start: '16:00', end: '18:00' },
        { weekday: 6, ...on, start: '17:30', end: '19:00' }
      ]
    })
    // One save, and one notice.
    expect(saves).equals(1)
    expect(notices).deep.equals([
      ['1 pasted value is not a time and was left out.', 'error']
    ])
    expect(
      propsOf<{ id: string }>(InPlaceFade).filter(({ id }) => id === 'filled')
    ).length(4)
    cell('hawks', 1).focus()
    await clipboard('paste', 'x\ty')
    expect(saves).equals(1)
    expect(notices.at(-1)).deep.equals([
      '2 pasted values are not times and were left out.',
      'error'
    ])
  })

  it('pastes a block over an open entry, letting its text go, and types one time into it', async () => {
    await show({ hawks: [{ weekday: 1, ...ALL_DAY }] })
    await press('Hawks Monday preferred time: all day')
    await settle(20)
    for (const one of ['4-6', '4:30\n7:30', 'noon'])
      expect(await clipboard('paste', one), one).equals(false)
    await type('9-10')
    expect(await clipboard('paste', '4-6\n5-7')).equals(true)
    expect(entry()).equals(null)
    expect(saved).deep.equals({
      hawks: [{ weekday: 1, on: true, start: '16:00', end: '18:00' }],
      owls: [{ weekday: 1, on: true, start: '17:00', end: '19:00' }]
    })
    expect(saves).equals(1)
  })

  it('takes a phone’s Enter from the line break it types, and its Paste of a block from the text', async () => {
    Platform.OS = 'ios'
    await show({ hawks: [{ weekday: 2, ...ALL_DAY }] })
    const open = async (): Promise<void> => {
      await press('Hawks Tuesday preferred time: all day')
      await settle(20)
    }
    await open()
    // On the first line, the draft stands and the second line is selected.
    await type('12:00 AM\n\n12:00 AM')
    await settle(20)
    expect(entry().value).equals('12:00 AM\n12:00 AM')
    expect([entry().selectionStart, entry().selectionEnd]).deep.equals([9, 17])
    await type('4:30\n7:30')
    await type('4:30\n7:30\n')
    expect(saved.hawks[0]).deep.includes({ start: '16:30', end: '19:30' })
    expect(entry()).equals(null)
    await press('Hawks Tuesday preferred time: 4:30 PM to 7:30 PM')
    await settle(20)
    await type('4-6\t5-7')
    expect(saved.hawks).deep.equals([
      { weekday: 2, on: true, start: '16:00', end: '18:00' },
      { weekday: 3, on: true, start: '17:00', end: '19:00' }
    ])
    expect(entry()).equals(null)
  })

  it('leaves its longest time room beside the check box', async () => {
    expect(PREF_COLUMN_REM).equals(8.25)
    await show({
      hawks: [{ weekday: 2, on: true, start: '12:30', end: '22:30' }]
    })
    await press('Hawks Tuesday preferred time: 12:30 PM to 10:30 PM')
    await settle(20)
    // The frame's width: the entry's, within its two borders. `12:30 PM` is
    // about 59 px in the app's font at this size.
    let frame: HTMLElement = entry()
    while (frame.style.width === '' || frame.style.width === '100%')
      frame = frame.parentElement!
    const room = (): number => parseFloat(frame.style.width) - 2
    expect(room()).at.least(60)
    expect(getComputedStyle(entry()).fontSize).equals('14px')
    // The words grow with the phone's text size, and their room with them.
    const back = await changeTextSize(1.35)
    expect(room()).at.least(80)
    await back()
  })
})
