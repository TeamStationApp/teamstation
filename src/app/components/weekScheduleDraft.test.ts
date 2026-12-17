import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { WeekdayHours } from '../../common/weeklyHours'
import {
  adjust,
  ALL_DAY,
  dayTimes,
  draftOf,
  dragCancel,
  dragEnd,
  dragMove,
  dragStart,
  dropBurst,
  endBurst,
  fieldOrder,
  nextField,
  sameHours,
  toggleDay,
  typedTimes,
  typeTimes,
  withValue
} from './weekScheduleDraft'

const MONDAY: WeekdayHours = { weekday: 1, start: '09:00', end: '17:00' }
const SATURDAY: WeekdayHours = { weekday: 6, start: '08:00', end: '24:00' }

describe('the week of schedule blocks’ draft', () => {
  it('compares weeks whatever their order', () => {
    expect(sameHours([MONDAY, SATURDAY], [SATURDAY, MONDAY])).equals(true)
    expect(sameHours([MONDAY], [MONDAY, SATURDAY])).equals(false)
    expect(sameHours([MONDAY], [{ ...MONDAY, end: '18:00' }])).equals(false)
    expect(sameHours([MONDAY], [{ ...MONDAY, weekday: 2 }])).equals(false)
    expect(sameHours([MONDAY], [{ ...MONDAY, start: '08:00' }])).equals(false)
  })

  it('starts from the host’s value, in weekday order, with nothing pending', () => {
    const draft = draftOf([SATURDAY, MONDAY])
    expect(draft.hours).deep.equals([MONDAY, SATURDAY])
    expect(draft.burst).equals(false)
    expect(dayTimes(draft, 1)).deep.equals({
      start: '09:00',
      end: '17:00',
      off: false
    })
    // A day that is off shows midnight to midnight.
    expect(dayTimes(draft, 2)).deep.equals({
      start: '00:00',
      end: '24:00',
      off: true
    })
  })

  it('turns a day on all day, and back off keeping its times to restore', () => {
    let draft = draftOf([MONDAY])
    draft = toggleDay(draft, 3)
    expect(dayTimes(draft, 3)).deep.equals({
      start: '00:00',
      end: '24:00',
      off: false
    })
    expect(draft.burst).equals(true)
    expect(draft.idle).equals(1)
    draft = toggleDay(draft, 1)
    // Off, Monday shows the times it keeps.
    expect(dayTimes(draft, 1)).deep.equals({
      start: '09:00',
      end: '17:00',
      off: true
    })
    expect(draft.hours).deep.equals([{ weekday: 3, ...ALL_DAY }])
    draft = toggleDay(draft, 1)
    expect(dayTimes(draft, 1)).deep.equals({
      start: '09:00',
      end: '17:00',
      off: false
    })
    expect(draft.idle).equals(3)
  })

  it('has nothing pending for a day turned off and on again', () => {
    let draft = toggleDay(draftOf([MONDAY]), 1)
    expect(draft.burst).equals(true)
    draft = toggleDay(draft, 1)
    expect(draft.burst).equals(false)
    expect(endBurst(draft).send).equals(null)
  })

  it('keeps typed times with no idle', () => {
    const draft = typeTimes(draftOf([MONDAY]), 1, {
      start: '04:00',
      end: '17:00'
    })
    expect(draft.hours).deep.equals([
      { weekday: 1, start: '04:00', end: '17:00' }
    ])
    expect(draft.burst).equals(true)
    expect(draft.idle).equals(0)
  })

  it('ends no burst while a drag has the block, and starts the idle when it lets go', () => {
    let draft = dragStart(draftOf([MONDAY]))
    expect(draft.dragging).equals(true)
    draft = dragMove(draft, 1, { start: '09:00', end: '18:00' })
    expect(dayTimes(draft, 1).end).equals('18:00')
    expect(draft.idle).equals(0)
    expect(draft.dragging).equals(true)
    // Focus leaving the week, or the idle, while the drag holds the block.
    const held = endBurst(draft)
    expect(held.send).equals(null)
    expect(held.draft).equals(draft)
    draft = dragEnd(draft, 1, { start: '09:00', end: '18:30' })
    expect(draft.dragging).equals(false)
    expect(draft.idle).equals(1)
    const ended = endBurst(draft)
    expect(ended.send).deep.equals([
      { weekday: 1, start: '09:00', end: '18:30' }
    ])
    expect(ended.draft.burst).equals(false)
    // Nothing more is pending.
    expect(endBurst(ended.draft).send).equals(null)
  })

  it('cancels a drag whose day turned off, keeping the day off and restarting a pending burst’s idle', () => {
    const held = dragMove(dragStart(draftOf([MONDAY])), 1, {
      start: '09:00',
      end: '18:00'
    })
    const off = toggleDay(held, 1)
    const cancelled = dragCancel(off)
    expect(cancelled.dragging).equals(false)
    expect(dayTimes(cancelled, 1).off).equals(true)
    expect(cancelled.idle).equals(off.idle + 1)
    expect(endBurst(cancelled).send).deep.equals([])
    // With no burst pending, the idle stays; with no drag, nothing changes.
    const refused = dragCancel(withValue(dragStart(draftOf([MONDAY])), []))
    expect(refused.dragging).equals(false)
    expect(refused.idle).equals(0)
    expect(endBurst(refused).send).equals(null)
    expect(dragCancel(refused)).equals(refused)
  })

  it('sends a drag in progress when the week unmounts', () => {
    const draft = dragMove(dragStart(draftOf([MONDAY])), 1, {
      start: '10:00',
      end: '17:00'
    })
    expect(endBurst(draft, true).send).deep.equals([
      { weekday: 1, start: '10:00', end: '17:00' }
    ])
  })

  it('starts the idle on an adjustable step', () => {
    const draft = adjust(draftOf([MONDAY]), 1, { start: '09:05', end: '17:05' })
    expect(draft.idle).equals(1)
    expect(draft.burst).equals(true)
    expect(dayTimes(draft, 1)).deep.include({ start: '09:05', end: '17:05' })
  })

  it('a drag that ends where it started leaves nothing pending', () => {
    const draft = dragEnd(dragStart(draftOf([MONDAY])), 1, {
      start: '09:00',
      end: '17:00'
    })
    expect(draft.burst).equals(false)
    expect(endBurst(draft).send).equals(null)
  })

  it('takes a new value only with no burst pending', () => {
    const draft = draftOf([MONDAY])
    // The same hours again change nothing.
    expect(withValue(draft, [{ ...MONDAY }])).equals(draft)
    const replaced = withValue(draft, [SATURDAY])
    expect(replaced.hours).deep.equals([SATURDAY])
    const typed = typeTimes(draft, 1, { start: '04:00', end: '17:00' })
    const kept = withValue(typed, [SATURDAY])
    expect(kept.hours).deep.equals([
      { weekday: 1, start: '04:00', end: '17:00' }
    ])
    expect(kept.value).deep.equals([SATURDAY])
    expect(withValue(kept, [SATURDAY])).equals(kept)
    // Once sent, the host's next value replaces the draft.
    const sent = endBurst(typed).draft
    expect(withValue(sent, [SATURDAY]).hours).deep.equals([SATURDAY])
    // The host's echo of the hours sent changes nothing; a revert (a
    // refused save) takes the week back.
    expect(
      withValue(sent, [{ weekday: 1, start: '04:00', end: '17:00' }])
    ).equals(sent)
    expect(withValue(sent, [MONDAY]).hours).deep.equals([MONDAY])
    // An edit back to the hours before the burst is a burst of its own.
    const back = typeTimes(sent, 1, { start: '09:00', end: '17:00' })
    expect(endBurst(back).send).deep.equals([MONDAY])
  })

  it('drops a burst the host has overtaken', () => {
    const draft = dropBurst(
      dragMove(dragStart(draftOf([MONDAY])), 1, {
        start: '10:00',
        end: '17:00'
      })
    )
    expect(draft.hours).deep.equals([MONDAY])
    expect(draft.burst).equals(false)
    expect(draft.dragging).equals(false)
    expect(endBurst(draft, true).send).equals(null)
    // With nothing held, the same draft: a read-only week mounts once.
    const idle = draftOf([MONDAY])
    expect(dropBurst(idle)).equals(idle)
    expect(dropBurst(draft)).equals(draft)
    // A held drag that moved nothing is still let go.
    expect(dropBurst(dragStart(idle)).dragging).equals(false)
  })

  it('reads typed times, refusing what is not a time and an end not after its start', () => {
    const draft = draftOf([MONDAY])
    expect(typedTimes(draft, 1, 'start', '4', 5)).deep.equals({
      start: '04:00',
      end: '17:00'
    })
    expect(typedTimes(draft, 1, 'end', '4pm', 5)).deep.equals({
      start: '09:00',
      end: '16:00'
    })
    expect(typedTimes(draft, 1, 'end', '25', 5)).equals('notTime')
    expect(typedTimes(draft, 1, 'end', '8am', 5)).equals('order')
    expect(typedTimes(draft, 1, 'end', '9am', 5)).equals('order')
    expect(typedTimes(draft, 1, 'start', '5pm', 5)).equals('order')
    // Midnight is always after the start.
    expect(typedTimes(draft, 1, 'end', '12am', 5)).deep.equals({
      start: '09:00',
      end: '24:00'
    })
    // Thirty-minute steps round.
    expect(typedTimes(draft, 1, 'start', '4:20', 30)).deep.equals({
      start: '04:30',
      end: '17:00'
    })
  })

  it('orders the fields Monday to Sunday, skipping days that are off', () => {
    const draft = draftOf([{ weekday: 0, ...ALL_DAY }, MONDAY, SATURDAY])
    expect(fieldOrder(draft)).deep.equals([
      { weekday: 1, role: 'start' },
      { weekday: 1, role: 'end' },
      { weekday: 6, role: 'start' },
      { weekday: 6, role: 'end' },
      { weekday: 0, role: 'start' },
      { weekday: 0, role: 'end' }
    ])
    expect(nextField(draft, { weekday: 1, role: 'end' }, 'next')).deep.equals({
      weekday: 6,
      role: 'start'
    })
    expect(
      nextField(draft, { weekday: 6, role: 'start' }, 'previous')
    ).deep.equals({ weekday: 1, role: 'end' })
    expect(nextField(draft, { weekday: 0, role: 'end' }, 'next')).equals(
      undefined
    )
    expect(nextField(draft, { weekday: 1, role: 'start' }, 'previous')).equals(
      undefined
    )
    // A field of a day that is off is in no order.
    expect(nextField(draft, { weekday: 3, role: 'start' }, 'next')).equals(
      undefined
    )
  })
})
