import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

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
import { tapText } from '../../test/venueDom'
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

async function show(options: ScheduleOption[]): Promise<void> {
  const preview = previewOf(options)
  await mount(
    <SchedulePreviewScreen
      client={
        {
          schedulePreview: async () => preview
        } as unknown as TeamStationClient
      }
      leagueId="lea_a"
      previewId="spv_one"
      onOpenPreview={() => undefined}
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

  for (const reduced of [true, false])
    it(`stand in no fade that is not told of their glass, with Reduce Motion ${reduced ? 'on' : 'off'}`, async () => {
      undo = preferMotion(reduced)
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
      await tapText('Schedule')
      await settle(500)
      check('Schedule again', STRIPS)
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
      await tapText('Schedule')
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
  afterEach(unmount)

  it('change height by the frames drawn, on both tabs', async () => {
    await show([option()])
    const band = (): RevealProps | undefined =>
      propsAbove<RevealProps>(
        firstStanding('[aria-label="Preview sections"]')!,
        Reveal
      ).find(({ resizes }) => resizes === true)
    expect(band()?.waits).equals(true)
    await tapText('Fairness')
    await settle(500)
    expect(band()?.waits).equals(true)
  })
})
