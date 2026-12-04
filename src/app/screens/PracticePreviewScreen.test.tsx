import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { TeamStationClient } from '../../common/api'
import type { PracticePreview } from '../../common/practicePreviews'
import { mount, press, settle, text, unmount } from '../../test/gameFormDom'
import { PracticePreviewScreen } from './PracticePreviewScreen'

const open: PracticePreview = {
  id: 'preview',
  leagueId: 'league',
  status: 'open',
  seasonNames: { s: 'Spring' },
  teamNames: { a: 'Hawks', b: 'Bears' },
  fieldNames: { f: 'North diamond' },
  timezones: { s: 'America/New_York' },
  practices: [
    {
      key: '1',
      seasonId: 's',
      teamId: 'a',
      fieldId: 'f',
      startAt: '2027-03-08T00:00:00.000Z',
      endAt: '2027-03-08T01:30:00.000Z'
    },
    {
      key: '2',
      seasonId: 's',
      teamId: 'b',
      fieldId: 'f',
      startAt: '2027-03-03T21:00:00.000Z',
      endAt: '2027-03-03T22:30:00.000Z'
    },
    {
      key: '3',
      seasonId: 's',
      teamId: 'b',
      fieldId: 'f',
      startAt: '2027-03-08T21:00:00.000Z',
      endAt: '2027-03-08T22:30:00.000Z'
    }
  ],
  shortfalls: [
    {
      teamId: 'a',
      seasonId: 's',
      weekOf: '2027-03-01',
      part: 'weekdays',
      wanted: 2,
      placed: 1,
      cause: 'noFieldTime'
    }
  ]
}
async function show(
  overrides: Partial<TeamStationClient> = {},
  onDiscarded = (): void => {}
): Promise<void> {
  const client = Object.assign(new TeamStationClient({ baseUrl: '/api/v1' }), {
    practicePreview: async () => open,
    ...overrides
  })
  await mount(
    <PracticePreviewScreen
      client={client}
      previewId="preview"
      onDiscarded={onDiscarded}
    />
  )
  await settle(5)
}
describe('practice preview screen', () => {
  afterEach(unmount)
  it('lists practices by season-local week and team, with times, fields and named shortfalls', async () => {
    await show()
    const page = text()
    for (const label of [
      '3 practices',
      'SHORTFALLS',
      '1 of 2 weekday practices (no field time)',
      'WEEK OF MAR 1',
      'WEEK OF MAR 8',
      'Sunday, March 7',
      'EST · North diamond',
      'North diamond',
      'Hawks',
      'Bears'
    ])
      expect(page).includes(label)
    expect(page.indexOf('WEEK OF MAR 8')).greaterThan(
      page.indexOf('Sunday, March 7')
    )
  })
  it('publishes and displays the saved status without offering to publish it again', async () => {
    const writes: string[] = []
    await show({
      publishPracticePreview: async id => {
        writes.push(id)
        return { ...open, status: 'published' }
      }
    })
    await press('Publish practices')
    expect(writes).deep.equals(['preview'])
    expect(text()).includes('3 practices published')
    expect(text()).not.includes('Discard preview')
  })
  it('reports a publication conflict and still lets the administrator discard the open preview', async () => {
    let closed = 0
    const discarded: string[] = []
    await show(
      {
        publishPracticePreview: async () => {
          throw new Error('The practice schedule has changed.')
        },
        discardPracticePreview: async id => {
          discarded.push(id)
        }
      },
      () => {
        closed++
      }
    )
    await press('Publish practices')
    expect(text()).includes('The practice schedule has changed.')
    await press('Discard preview')
    expect(discarded).deep.equals(['preview'])
    expect(closed).equals(1)
  })
  it('can retry after a failed load and shows an empty build', async () => {
    let attempts = 0
    await show({
      practicePreview: async () => {
        if (attempts++ === 0) throw new Error('Unable to open the preview.')
        return { ...open, practices: [], shortfalls: [] }
      }
    })
    expect(text()).includes('Unable to open the preview.')
    await press('Retry')
    expect(text()).includes('0 practices')
  })
})
