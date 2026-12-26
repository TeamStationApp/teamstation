import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import { TeamStationClient } from '../../common/api'
import { asPublicGroup } from '../../common/publicGroups'
import {
  find,
  mount,
  press,
  redraw,
  text,
  unmount
} from '../../test/gameFormDom'
import { isLeaving, motionSettled } from '../../test/motionTesting'
import {
  DivisionParticipations,
  participationExplanation
} from './DivisionParticipations'

const divisions = ['Winter Weekends', 'Spring Playoffs'].map((name, i) =>
  asPublicGroup({
    kind: 'division',
    id: `division-${i}`,
    name,
    imageUrl: null,
    locality: null
  })
)
describe('confirmed division participation departure', () => {
  afterEach(unmount)
  const client = (): TeamStationClient =>
    new TeamStationClient({ baseUrl: '/api/v1' })
  it('hides an empty list and respects a disabled parent form', async () => {
    const api = client()
    await mount(
      <DivisionParticipations
        client={api}
        teamId="canonical"
        divisions={[]}
        onLeft={() => {}}
      />
    )
    expect(text()).not.includes('DIVISION PARTICIPATIONS')
    await unmount()
    await mount(
      <DivisionParticipations
        client={api}
        teamId="canonical"
        divisions={divisions}
        disabled
        onLeft={() => {}}
      />
    )
    expect(
      find('Leave division Winter Weekends')?.getAttribute('aria-disabled')
    ).equals('true')
    await press('Leave division Winter Weekends')
    expect(document.querySelector('[aria-label="Leave division"]')).equals(null)
  })
  it('keeps a division that leaves drawn, out of reach, and closes with its last', async () => {
    const api = client()
    const draw = (shown: typeof divisions): React.ReactElement => (
      <DivisionParticipations
        client={api}
        teamId="canonical"
        divisions={shown}
        onLeft={() => {}}
      />
    )
    await mount(draw(divisions))
    await redraw(draw(divisions.slice(1)))
    expect(isLeaving(find('Leave division Winter Weekends'))).equals(true)
    expect(isLeaving(find('Leave division Spring Playoffs'))).equals(false)
    await motionSettled()
    expect(find('Leave division Winter Weekends')).equals(undefined)
    await redraw(draw([]))
    expect(text()).includes('DIVISION PARTICIPATIONS')
    expect(isLeaving(find('Leave division Spring Playoffs'))).equals(true)
    await motionSettled()
    expect(text()).equals('')
  })
  it('keeps the explanation outside one card and dismisses without a write', async () => {
    const api = client()
    let writes = 0
    api.endParticipation = async () => {
      writes++
    }
    await mount(
      <DivisionParticipations
        client={api}
        teamId="canonical"
        divisions={divisions}
        onLeft={() => {}}
      />
    )
    const card = document.querySelector(
      '[data-testid="division-participations-card"]'
    )!
    expect(card.textContent)
      .includes('Winter Weekends')
      .and.includes('Spring Playoffs')
    expect(card.textContent).not.includes(participationExplanation)
    expect(text().split(participationExplanation)).length(2)
    await press('Leave division Winter Weekends')
    expect(text()).includes('Leave Winter Weekends?')
    await press('Cancel')
    await motionSettled()
    expect(document.querySelector('[aria-label="Leave division"]')).equals(null)
    await press('Leave division Spring Playoffs')
    await press('Cancel division departure')
    expect(writes).equals(0)
  })
  it('retries a rejected write and refreshes only the selected division/team once', async () => {
    const api = client()
    let attempts = 0
    let refreshed = 0
    api.endParticipation = async (division, team) => {
      expect([division, team]).deep.equals(['division-1', 'canonical'])
      if (++attempts === 1) throw new Error('Division unavailable')
    }
    await mount(
      <DivisionParticipations
        client={api}
        teamId="canonical"
        divisions={divisions}
        onLeft={() => {
          refreshed++
        }}
      />
    )
    await press('Leave division Spring Playoffs')
    await press('Leave Spring Playoffs')
    expect(text()).includes('Division unavailable')
    expect(refreshed).equals(0)
    await press('Leave Spring Playoffs')
    expect(refreshed).equals(1)
    await motionSettled()
    expect(document.querySelector('[aria-label="Leave division"]')).equals(null)
  })
  it('guards duplicate taps, busy dismissal and a completion after unmount', async () => {
    const api = client()
    let finish!: () => void
    let writes = 0
    let refreshed = 0
    api.endParticipation = async () => {
      writes++
      await new Promise<void>(resolve => {
        finish = resolve
      })
    }
    await mount(
      <DivisionParticipations
        client={api}
        teamId="canonical"
        divisions={divisions}
        onLeft={() => {
          refreshed++
        }}
      />
    )
    await press('Leave division Winter Weekends')
    await act(async () => {
      const button = find('Leave Winter Weekends')!
      button.click()
      button.click()
    })
    expect(writes).equals(1)
    expect(find('Cancel')?.getAttribute('aria-disabled')).equals('true')
    await press('Cancel division departure')
    expect(document.querySelector('[aria-label="Leave division"]')).not.equals(
      null
    )
    await unmount()
    await act(async () => {
      finish()
    })
    expect(refreshed).equals(0)
  })
  it('shows a retryable fallback for non-Error rejections', async () => {
    const api = client()
    api.endParticipation = async () => {
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- Exercise the unknown-rejection fallback.
      await Promise.reject({ offline: true })
    }
    await mount(
      <DivisionParticipations
        client={api}
        teamId="canonical"
        divisions={divisions}
        onLeft={() => {}}
      />
    )
    await press('Leave division Winter Weekends')
    await press('Leave Winter Weekends')
    expect(text()).includes('Participation could not end. Retry.')
    await press('Cancel')
  })
})
