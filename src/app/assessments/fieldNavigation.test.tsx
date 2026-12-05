import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Text } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import { fieldExample } from '../../test/assessmentExamples'
import {
  click,
  mountAssessment,
  nativeProp
} from '../../test/assessmentUiHarness'
import { LeagueDraftScreen } from '../drafts/LeagueDraftScreen'
import { AssessmentEntry } from './AssessmentEntry'
import { AssessmentTable } from './AssessmentTable'

describe('league field navigation', () => {
  let close: (() => Promise<void>) | undefined
  afterEach(async () => {
    await close?.()
    close = undefined
  })
  it('opens a listed draft by identity', async () => {
    const client = {
      drafts: {
        list: async () => ({
          drafts: [{ id: 'winter', name: 'Winter draft', state: 'setup' }]
        })
      }
    } as unknown as TeamStationClient
    let id: string | undefined
    close = await mountAssessment(
      <LeagueDraftScreen
        client={client}
        leagueId="league"
        userId="manager"
        onAssessment={() => {}}
        onOpen={value => {
          id = value
        }}
        onBack={() => {}}
      />
    )
    await click('Winter draft')
    expect(id).eq('winter')
  })
  it('scrolls the header with the score columns while the player number stays fixed', async () => {
    close = await mountAssessment(
      <AssessmentTable
        fixedHeading={<Text>Number</Text>}
        headings={<Text testID="table-heading">Skill</Text>}
        fixedRows={<Text>10</Text>}
        rows={<Text testID="score-column">4</Text>}
      />
    )
    const cell = document.querySelector<HTMLElement>(
      '[data-testid="assessment-column-data"]'
    )!
    const heading = document.querySelector<HTMLElement>(
      '[data-testid="assessment-column-headings"]'
    )!
    // jsdom's scroll method is a no-op. Record the scroll requested by RN Web.
    Object.defineProperty(heading, 'scroll', {
      configurable: true,
      value: (to: ScrollToOptions) => {
        heading.scrollLeft = to.left ?? 0
      }
    })
    await act(async () => {
      cell.scrollLeft = 120
      cell.dispatchEvent(new window.Event('scroll'))
      await new Promise(resolve => setTimeout(resolve, 150))
    })
    expect(heading.scrollLeft).eq(120)
  })
  it('dismisses an interrupted station drag and reopens the menu through its accessible action', async () => {
    const data = fieldExample()
    close = await mountAssessment(
      <AssessmentEntry
        data={data}
        userId="cal"
        onBack={() => {}}
        onWrite={async () => ({ version: 2 })}
      />
    )
    const station = document.querySelector(
      '[aria-label="Rating station, Throwing"]'
    )!
    await act(async () => {
      nativeProp<() => void>(station, 'onResponderTerminate')()
    })
    await act(async () => {
      nativeProp<() => void>(station, 'onAccessibilityTap')()
    })
    await click('Fielding')
    expect(
      document.querySelector('[aria-label="Rating station, Fielding"]')
    ).not.eq(null)
  })
})
