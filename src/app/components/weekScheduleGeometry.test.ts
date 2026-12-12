import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  COLUMN_MIN_REM,
  DAY_MINUTES,
  draggedSpan,
  dragStep,
  grabAt,
  minutesFor,
  minutesOf,
  POINTER_GRAB,
  pointsAt,
  resizeZones,
  shiftedSpan,
  timeOf,
  TOUCH_GRAB,
  weekLayout
} from './weekScheduleGeometry'

const insets = { insetRem: 1, gapRem: 0.25 }
// A track 24 rem tall at 16 points a rem: 16 points an hour.
const HEIGHT = 384
const at = (time: string): number => pointsAt(minutesOf(time), HEIGHT)

describe("the week of schedule blocks' geometry", () => {
  describe('the columns', () => {
    it('shares a wide card among seven columns of at most 8 rem', () => {
      // 1 + 2.5 for the axis, 7 × (8 + 0.25), 1 after Sunday.
      const wide = weekLayout(80, insets)
      expect(wide).deep.equals({
        widthRem: 8,
        compact: false,
        scrolls: false,
        weekRem: 62.25
      })
      const fits = weekLayout(50, insets)
      expect(fits.scrolls).equals(false)
      expect(fits.widthRem).closeTo((50 - 3.5 - 1 - 1.75) / 7, 1e-9)
      expect(fits.compact).equals(false)
      expect(fits.weekRem).closeTo(50, 1e-9)
    })

    it('marks a column under 6 rem compact, and keeps seven down to 4.5 rem', () => {
      const narrow = weekLayout(3.5 + 1 + 7 * 4.75, insets)
      expect(narrow.widthRem).closeTo(4.5, 1e-9)
      expect(narrow.compact).equals(true)
      expect(narrow.scrolls).equals(false)
      expect(weekLayout(3.5 + 1 + 7 * 6.25, insets).compact).equals(false)
    })

    it('shows four columns on a phone and scrolls to the rest', () => {
      // A 402-point phone's card, 368 points inside: 23 rem.
      const phone = weekLayout(23, insets)
      expect(phone.scrolls).equals(true)
      expect(phone.widthRem).closeTo((23 - 3.5 - 1) / 4, 1e-9)
      expect(phone.compact).equals(true)
    })

    it('keeps each column 4.5 rem on a narrower phone, for a focused full time', () => {
      // A 375-point phone's card, 341 points inside: 21.3125 rem. Four
      // sharing it would get 4.2 rem, too narrow for `10:00 AM`.
      expect((21.3125 - 3.5 - 1) / 4).lessThan(COLUMN_MIN_REM)
      const phone = weekLayout(21.3125, insets)
      expect(phone.scrolls).equals(true)
      expect(phone.widthRem).equals(COLUMN_MIN_REM)
      expect(phone.compact).equals(true)
      expect(weekLayout(0, insets).widthRem).equals(COLUMN_MIN_REM)
    })
  })

  describe('times on the track', () => {
    it('reads and writes stored times, midnight at the end as 24:00', () => {
      expect(minutesOf('09:30')).equals(570)
      expect(minutesOf('24:00')).equals(DAY_MINUTES)
      expect(timeOf(570)).equals('09:30')
      expect(timeOf(0)).equals('00:00')
      expect(timeOf(DAY_MINUTES)).equals('24:00')
    })

    it('puts an hour 1 rem down the track and turns travel back into minutes', () => {
      expect(at('09:00')).equals(144)
      expect(at('24:00')).equals(HEIGHT)
      expect(minutesFor(16, HEIGHT)).equals(60)
      expect(minutesFor(-4, HEIGHT)).equals(-15)
      expect(minutesFor(16, 0)).equals(0)
    })

    it('snaps a drag to 15 minutes, or 30 on practice hours', () => {
      expect(dragStep(5)).equals(15)
      expect(dragStep(30)).equals(30)
    })
  })

  describe('grab areas', () => {
    const block = { top: at('09:00'), bottom: at('17:00'), height: HEIGHT }

    it('gives an edge 6 points either side to a mouse, 12 to a finger', () => {
      const mouse = { ...block, area: POINTER_GRAB }
      const touch = { ...block, area: TOUCH_GRAB }
      expect(grabAt(block.top - 5, mouse)).equals('start')
      expect(grabAt(block.top - 7, mouse)).equals(undefined)
      expect(grabAt(block.top + 6, mouse)).equals('start')
      expect(grabAt(block.top + 7, mouse)).equals('middle')
      expect(grabAt(block.top - 11, touch)).equals('start')
      expect(grabAt(block.top - 13, touch)).equals(undefined)
      expect(grabAt(block.top + 13, touch)).equals('middle')
      expect(grabAt(block.bottom + 5, mouse)).equals('end')
      expect(grabAt(block.bottom + 7, mouse)).equals(undefined)
      expect(grabAt(block.bottom - 6, mouse)).equals('end')
      expect(grabAt(block.bottom + 11, touch)).equals('end')
      expect(grabAt(block.bottom + 13, touch)).equals(undefined)
      expect(grabAt((block.top + block.bottom) / 2, touch)).equals('middle')
    })

    it('splits a block shorter than its areas’ inside halves at its half', () => {
      // 30 minutes is 8 points: under a mouse's 12 and a finger's 24.
      const short = { top: at('09:00'), bottom: at('09:30'), height: HEIGHT }
      for (const area of [POINTER_GRAB, TOUCH_GRAB]) {
        expect(grabAt(short.top + 1, { ...short, area })).equals('start')
        expect(grabAt(short.top + 3.9, { ...short, area })).equals('start')
        expect(grabAt(short.top + 4, { ...short, area })).equals('end')
        expect(grabAt(short.bottom - 1, { ...short, area })).equals('end')
      }
      // An hour is 16 points: a middle for a mouse, none for a finger.
      const hour = { top: at('09:00'), bottom: at('10:00'), height: HEIGHT }
      expect(grabAt(hour.top + 8, { ...hour, area: POINTER_GRAB })).equals(
        'middle'
      )
      expect(grabAt(hour.top + 8, { ...hour, area: TOUCH_GRAB })).equals('end')
    })

    it('keeps the areas within the track', () => {
      const allDay = { top: 0, bottom: HEIGHT, height: HEIGHT }
      expect(grabAt(-1, { ...allDay, area: TOUCH_GRAB })).equals(undefined)
      expect(grabAt(0, { ...allDay, area: TOUCH_GRAB })).equals('start')
      expect(grabAt(HEIGHT, { ...allDay, area: TOUCH_GRAB })).equals('end')
      expect(grabAt(HEIGHT + 1, { ...allDay, area: TOUCH_GRAB })).equals(
        undefined
      )
    })
  })

  describe('a drag', () => {
    const from = { start: minutesOf('09:00'), end: minutesOf('17:00') }

    it('moves the start, the end, or both by the snapped travel', () => {
      expect(draggedSpan('start', from, 31, 15)).deep.equals({
        start: minutesOf('09:30'),
        end: from.end
      })
      expect(draggedSpan('end', from, -52, 15)).deep.equals({
        start: from.start,
        end: minutesOf('16:15')
      })
      expect(draggedSpan('middle', from, 68, 15)).deep.equals({
        start: minutesOf('10:15'),
        end: minutesOf('18:15')
      })
      expect(draggedSpan('middle', from, 50, 30)).deep.equals({
        start: minutesOf('10:00'),
        end: minutesOf('18:00')
      })
    })

    it('changes nothing until the travel reaches half a step', () => {
      const off = { start: minutesOf('09:05'), end: minutesOf('16:55') }
      expect(draggedSpan('start', off, 7, 15)).equals(off)
      expect(draggedSpan('end', off, -7, 15)).equals(off)
      expect(draggedSpan('start', off, 8, 15).start).equals(minutesOf('09:15'))
    })

    it('clamps to midnight at both ends', () => {
      expect(draggedSpan('start', from, -900, 15).start).equals(0)
      expect(draggedSpan('end', from, 900, 15).end).equals(DAY_MINUTES)
      expect(draggedSpan('middle', from, -900, 15)).deep.equals({
        start: 0,
        end: minutesOf('08:00')
      })
      expect(draggedSpan('middle', from, 900, 15)).deep.equals({
        start: minutesOf('16:00'),
        end: DAY_MINUTES
      })
    })

    it('keeps the block at least one snap long, on the snaps', () => {
      expect(draggedSpan('start', from, 900, 15)).deep.equals({
        start: minutesOf('16:45'),
        end: from.end
      })
      expect(draggedSpan('end', from, -900, 30)).deep.equals({
        start: from.start,
        end: minutesOf('09:30')
      })
      const off = { start: minutesOf('09:05'), end: minutesOf('10:05') }
      expect(draggedSpan('start', off, 300, 15).start).equals(
        minutesOf('09:45')
      )
      expect(draggedSpan('end', off, -300, 15).end).equals(minutesOf('09:30'))
    })

    it('moves a block whole by a step, within the day', () => {
      expect(shiftedSpan(from, 1, 15)).deep.equals({
        start: minutesOf('09:15'),
        end: minutesOf('17:15')
      })
      expect(shiftedSpan(from, -1, 30)).deep.equals({
        start: minutesOf('08:30'),
        end: minutesOf('16:30')
      })
      expect(shiftedSpan({ start: 0, end: 60 }, -1, 15)).deep.equals({
        start: 0,
        end: 60
      })
      expect(shiftedSpan({ start: 1380, end: DAY_MINUTES }, 1, 15)).deep.equals(
        { start: 1380, end: DAY_MINUTES }
      )
    })
  })

  describe('the web resize zones', () => {
    it('cover each edge’s mouse area, within the track', () => {
      expect(
        resizeZones({ top: 144, bottom: 272, height: HEIGHT })
      ).deep.equals({
        top: { top: 138, height: 12 },
        bottom: { top: 266, height: 12 }
      })
      expect(
        resizeZones({ top: 0, bottom: HEIGHT, height: HEIGHT })
      ).deep.equals({
        top: { top: 0, height: 6 },
        bottom: { top: HEIGHT - 6, height: 6 }
      })
    })

    it('meet at the half of a block with no middle', () => {
      expect(
        resizeZones({ top: 144, bottom: 152, height: HEIGHT })
      ).deep.equals({
        top: { top: 138, height: 10 },
        bottom: { top: 148, height: 10 }
      })
    })
  })
})
