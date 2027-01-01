import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React from 'react'
import { Platform } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { ScheduleOption } from '../../common/autoScheduler/types'
import type { SchedulePreview } from '../../common/schedulePreviews'
import { firstStanding, standing } from '../../test/fadingCopy'
import { propsAbove } from '../../test/fiberProps'
import {
  mount,
  preferMotion,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { onSteadyClock } from '../../test/steadyClock'
import { tapLabel, tapText } from '../../test/venueDom'
import { fakeWindowSize } from '../../test/windowSize'
import { InPlaceFade } from '../components/InPlaceFade'
import { Reveal, type RevealProps } from '../components/Reveal'
import { SchedulePreviewScreen } from './SchedulePreviewScreen'

const option = (reasons: string[] = []): ScheduleOption => ({
  games: [
    {
      key: 'g1',
      divisionId: 'div_a',
      homeTeamId: 'tem_hawks',
      awayTeamId: 'tem_owls',
      exhibition: false,
      fieldId: 'fld_one',
      size: '50/70',
      startAt: '2027-04-17T12:00:00.000Z',
      endAt: '2027-04-17T13:30:00.000Z'
    }
  ],
  fairness: [],
  reasons,
  unmet: [],
  score: [0]
})

const division = (
  id: string,
  name: string
): SchedulePreview['divisions'][number] => ({
  id,
  name,
  timezone: 'America/New_York',
  gameMinutes: 90,
  startsOn: '2027-03-01',
  participants: id === 'div_a' ? ['tem_hawks', 'tem_owls'] : []
})

const previewOf = (options: ScheduleOption[]): SchedulePreview => ({
  id: 'spv_one',
  leagueId: 'lea_a',
  mode: 'full',
  existing: 'replace',
  status: 'open',
  createdAt: '2026-10-22T12:00:00.000Z',
  options,
  blocking: null,
  provenOptimal: true,
  edits: { option: 0, rejectedGameKeys: [], addedGames: [] },
  replacing: 0,
  publishedOption: null,
  publishedAt: null,
  published: [],
  teams: [
    { id: 'tem_hawks', name: 'Demo Hawks' },
    { id: 'tem_owls', name: 'Demo Owls' }
  ],
  divisions: [division('div_a', 'Majors'), division('div_b', 'Minors')],
  fields: [
    {
      id: 'fld_one',
      name: 'Field 1',
      venueName: 'Example Park',
      byVenue: false,
      sizes: ['50/70'],
      timezone: 'America/New_York'
    }
  ]
})

async function show(
  options: ScheduleOption[],
  answers: Partial<TeamStationClient> = {}
): Promise<void> {
  const preview = previewOf(options)
  await mount(
    <SchedulePreviewScreen
      client={
        {
          schedulePreview: async () => preview,
          ...answers
        } as unknown as TeamStationClient
      }
      leagueId="lea_a"
      previewId="spv_one"
      onOpenPreview={() => undefined}
      onNotice={() => undefined}
    />
  )
  await settle(50)
}

/** What a view that may fade in was told of what it holds. */
type Told = Pick<RevealProps, 'appear' | 'shown' | 'glass'>

/** What is told so of the fades `node` stands in, nearest first. */
const fadesAround = (node: Element): Told[] => [
  ...propsAbove<Told>(node, InPlaceFade),
  ...propsAbove<Told>(node, Reveal).filter(
    ({ appear, shown }) => appear === true || shown != null
  )
]

const STRIPS = ['Preview sections', 'Divisions', 'Teams', 'Fields', 'Options']

describe('the tab strips of a schedule preview', () => {
  let undo: () => void = () => undefined
  afterEach(async () => {
    await unmount()
    undo()
    undo = () => undefined
  })

  it('stand in no fade that is not told of their glass', async () => {
    undo = preferMotion(false)
    await show([option(), option(['Demo Hawks plays on Saturdays'])])
    const check = (when: string, strips: string[]): void => {
      for (const label of strips) {
        const strip = firstStanding(`[aria-label="${label}"]`)
        expect(strip, `${when}: ${label}`).not.equals(null)
        const fades = fadesAround(strip!)
        expect(fades.length, `${when}: ${label}`).greaterThan(0)
        expect(
          fades.every(({ glass }) => glass === true),
          `${when}: ${label}`
        ).equals(true)
      }
    }
    check('opened', STRIPS)
    await tapText('Majors')
    await settle(400)
    check('another division', STRIPS)
    await tapText('Option 2')
    await settle(400)
    check('another option', STRIPS)
    await tapText('Fairness')
    await settle(500)
    check('Fairness', ['Preview sections', 'Fairness divisions', 'Options'])
    await tapText('All Events')
    await settle(500)
    check('All Events again', STRIPS)
  })

  it('leave the page that has none its fade', async () => {
    await show([option()])
    expect(firstStanding('[aria-label="Options"]')).equals(null)
    const week = firstStanding('[data-testid="preview-week"]')!
    expect(fadesAround(week).some(({ glass }) => glass === true)).equals(false)
  })
})

describe('what stands under a schedule preview’s weeks', () => {
  afterEach(unmount)

  it('comes with them, once the calendar has its size', async () => {
    const own = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'offsetWidth'
    )!
    let width: number | undefined
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get: () => width
    })
    try {
      await show([option()])
      expect(firstStanding('[aria-label="Teams"]')).not.equals(null)
      expect(standing('[data-testid="preview-week"]')).length(0)
      expect(text()).not.includes('Add game')
      expect(text()).not.includes('Publish this option')
      // Fairness has no calendar to wait for.
      await tapText('Fairness')
      await settle(500)
      expect(text()).includes('Publish this option')
      width = 1400
      await tapText('All Events')
      await settle(500)
      expect(standing('[data-testid="preview-week"]')).length(1)
      expect(text()).includes('Add game')
      expect(text()).includes('Publish this option')
    } finally {
      Object.defineProperty(HTMLElement.prototype, 'offsetWidth', own)
    }
  })
})

describe('the pinned rows of a schedule preview', () => {
  const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
  afterEach(async () => {
    await unmount()
    Object.defineProperty(Platform, 'OS', os)
  })

  it('change height by the frames drawn from the first, waiting for none, on both tabs of a phone', async () => {
    Object.defineProperty(Platform, 'OS', { ...os, value: 'ios' })
    await show([option()])
    const band = (): RevealProps | undefined =>
      propsAbove<RevealProps>(
        firstStanding('[aria-label="Preview sections"]')!,
        Reveal
      ).find(({ resizes }) => resizes === true)
    expect(band()?.paced).equals(true)
    expect(band()?.waits).equals(undefined)
    await tapLabel('Fairness')
    await settle(500)
    expect(band()?.paced).equals(true)
    expect(band()?.waits).equals(undefined)
  })
})

describe('the weeks of a schedule preview turned back to', () => {
  // The rest is drawn on a timer: a machine that stalls would draw it early.
  onSteadyClock()
  const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
  const offset = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'offsetWidth'
  )!
  let restoreWindow: () => void = () => undefined
  beforeEach(() => {
    restoreWindow = fakeWindowSize({ width: 390, height: 844 })
  })
  afterEach(async () => {
    await unmount()
    restoreWindow()
    Object.defineProperty(Platform, 'OS', os)
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', offset)
  })

  /** A game on each of 14 Saturdays, more weeks than fill the window. */
  const long = (): ScheduleOption => {
    const [game] = option().games
    const start = Date.parse(game.startAt)
    const later = (index: number, minutes: number): string =>
      new Date(start + index * 7 * 86_400_000 + minutes * 60_000).toISOString()
    return {
      ...option(),
      games: Array.from({ length: 14 }, (_, index) => ({
        ...game,
        key: `g${index}`,
        startAt: later(index, 0),
        endAt: later(index, 90)
      }))
    }
  }
  const heads = (): number =>
    standing('[data-testid="preview-week-head"]').length
  const rows = (): number => standing('[data-testid="preview-week-row"]').length

  for (const platform of ['ios', 'android', 'web'] as const)
    it(`${platform === 'web' ? 'are all drawn with the turn' : 'fill the screen first, the rest drawn once the page has turned,'} on ${platform}`, async () => {
      Object.defineProperty(Platform, 'OS', { ...os, value: platform })
      Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
        configurable: true,
        get: () => 1400
      })
      await show([long()])
      expect(rows(), 'opened').equals(14)
      await tapLabel('Fairness')
      await settle(500)
      expect(rows(), 'Fairness').equals(0)
      await tapLabel('All Events')
      expect(heads(), 'turning').equals(14)
      // Four weeks, each a head and a row of 80 with the gaps between, are the
      // most that 844 has room for.
      expect(rows(), 'turning').equals(platform === 'web' ? 14 : 4)
      await settle(600)
      expect(rows(), 'turned').equals(14)
      // Another filter draws those in sight and half a screen more, and the
      // rest once the pills have settled: each of two chosen one after another.
      const few = platform === 'web' ? 14 : 7
      const shown = (): number =>
        standing('[data-testid="preview-calendar"]')
          .at(0)!
          .querySelectorAll('[data-testid="preview-week-row"]').length
      await tapLabel('Majors')
      expect(shown(), 'filtered').equals(few)
      // Not as the heights come to rest: the pinned rows, pulled down with the
      // page, would wait for it.
      await settle(300)
      expect(shown(), 'heights at rest').equals(few)
      await settle(300)
      expect(rows(), 'filtered and settled').equals(14)
      await tapLabel('All divisions')
      expect(shown(), 'back').equals(few)
      await settle(60)
      await tapLabel('Majors')
      await settle(60)
      await tapLabel('All divisions')
      await settle(900)
      expect(heads(), 'changed during a change').equals(14)
      expect(rows(), 'changed during a change').equals(14)
    })
})

describe('what comes and goes as a schedule preview is published', () => {
  const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
  afterEach(async () => {
    await unmount()
    Object.defineProperty(Platform, 'OS', os)
  })

  for (const platform of ['ios', 'android', 'web'] as const)
    it(`${platform === 'web' ? 'keeps to the page’s own time' : 'keeps time by the frames drawn, all of it alike,'} on ${platform}`, async () => {
      Object.defineProperty(Platform, 'OS', { ...os, value: platform })
      const options = [option(), option(['Demo Hawks plays Saturdays'])]
      await show(options, {
        publishSchedulePreview: async () => ({
          preview: {
            ...previewOf(options),
            status: 'published',
            publishedOption: 0,
            publishedAt: '2026-10-22T13:00:00.000Z',
            published: [{ gameKey: 'g1', gameId: 'gam_1', state: 'scheduled' }]
          },
          scheduled: 1,
          awaiting: 0,
          removed: 0
        })
      })
      /** What the view that shows or hides `node` was given. */
      const around = (node: Element | null | undefined): RevealProps => {
        expect(node).not.equals(undefined)
        expect(node).not.equals(null)
        return propsAbove<RevealProps>(node!, Reveal).find(
          ({ shown }) => shown != null
        )!
      }
      const strip = around(firstStanding('[aria-label="Options"]'))
      const publish = around(
        standing('[role="button"]').find(
          node => node.textContent === 'Publish this option'
        )
      )
      await tapText('Publish this option')
      await settle(50)
      const notice = around(
        standing('[dir="auto"]').find(
          node => node.textContent?.startsWith('1 game scheduled') === true
        )
      )
      expect([strip.holdsPage, publish.holdsPage]).deep.equals([true, true])
      for (const { paced } of [strip, publish, notice])
        expect(paced).equals(platform !== 'web')
    })
})
