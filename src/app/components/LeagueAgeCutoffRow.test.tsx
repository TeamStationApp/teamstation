import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import { click, mountAssessment } from '../../test/assessmentUiHarness'
import { LeagueAgeCutoffRow } from './LeagueAgeCutoffRow'

let close: (() => Promise<void>) | undefined
afterEach(async () => {
  await close?.()
  close = undefined
})

const page = (): string => document.body.textContent ?? ''

/** A prop of the first component drawn with it, wherever it is. */
function anyProp<T>(name: string): T {
  for (const node of document.querySelectorAll('*')) {
    const at = Object.keys(node).find(k => k.startsWith('__reactFiber'))
    if (at == null) continue
    let fiber = (node as unknown as Record<string, any>)[at]
    while (fiber != null) {
      if (fiber.memoizedProps?.[name] !== undefined)
        return fiber.memoizedProps[name] as T
      fiber = fiber.return
    }
  }
  throw Error('Missing ' + name)
}

const pressRow = async (testID: string): Promise<void> => {
  await act(async () => {
    document.querySelector<HTMLElement>(`[data-testid="${testID}"]`)!.click()
  })
}

describe('the league age cutoff row', function () {
  it('chooses a date on the calendar, or leaves it, then saves; a refusal shows', async function () {
    const saved: Array<string | null> = []
    let refuse = true
    close = await mountAssessment(
      <LeagueAgeCutoffRow
        value={null}
        suggestedYear={2027}
        eased
        onSave={async value => {
          if (refuse) {
            refuse = false
            throw Error('The league changed.')
          }
          saved.push(value)
        }}
      />
    )
    await pressRow('league-age-cutoff-row')
    expect(page()).contains('This date sets league age')
    // The calendar, left without a choice, goes back to the form.
    await pressRow('league-age-cutoff-date')
    // Its calendar eases the day chosen, and the day left.
    expect(anyProp<boolean>('eased')).equals(true)
    await act(async () => {
      anyProp<() => void>('onCancel')()
    })
    expect(page()).contains('This date sets league age')
    // A day chosen on it is the form's choice.
    await pressRow('league-age-cutoff-date')
    await act(async () => {
      anyProp<(date: string) => void>('onChoose')('2027-04-30')
    })
    expect(page()).contains('2027-04-30')
    // The suggestion, then Clear, then the suggestion again.
    await pressRow('league-age-cutoff-suggest')
    expect(page()).contains('2027-08-31')
    await pressRow('league-age-cutoff-clear')
    // The cleared date fades out over Not set.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 500))
    })
    expect(page()).not.contains('2027-08-31')
    await pressRow('league-age-cutoff-suggest')
    await click('Save')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(page()).contains('The league changed.')
    await click('Save')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(saved).deep.eq(['2027-08-31'])
  })
})
