import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { mount, press, unmount } from '../../test/gameFormDom'
import { StepHeader, stepNumbers } from './StepHeader'

const title = (text: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
    node => node.textContent === text
  )

describe('a step’s header', function () {
  afterEach(unmount)

  it('reads its number and its title as written', async function () {
    await mount(<StepHeader step={2} title="Select division constraints" />)
    const drawn = title('Step 2: Select division constraints')
    expect(drawn).not.equals(undefined)
    expect(getComputedStyle(drawn!).letterSpacing).equals('0px')
  })

  it('reads its title alone with no number', async function () {
    await mount(<StepHeader title="Other constraints" />)
    expect(title('Other constraints')).not.equals(undefined)
    expect(document.body.textContent).equals('Other constraints')
  })

  it('keeps its section’s count, actions and title lines', async function () {
    const pressed: string[] = []
    const action = (label: string): { label: string; onPress: () => void } => ({
      label,
      onPress: () => {
        pressed.push(label)
      }
    })
    await mount(
      <StepHeader
        step={1}
        title="Fields"
        titleLines={2}
        note="3"
        noteActions={[action('Copy')]}
        actions={[
          { ...action('Add'), accessibilityLabel: 'Add field', testID: 'add' }
        ]}
      />
    )
    expect(
      document.querySelector('[data-testid="settings-pill-count"]')?.textContent
    ).equals('3')
    await press('Copy')
    await press('Add field')
    expect(pressed).deep.equals(['Copy', 'Add'])
    expect(document.querySelector('[data-testid="add"]')).not.equals(null)
    expect(
      getComputedStyle(title('Step 1: Fields')!).getPropertyValue(
        '-webkit-line-clamp'
      )
    ).equals('2')
  })
})

describe('the numbers of a screen’s steps', function () {
  it('counts from 1 in the order given, closing up after one left out', function () {
    expect(stepNumbers(['fields', 'windows', 'blackouts'])).deep.equals({
      fields: 1,
      windows: 2,
      blackouts: 3
    })
    const some: ReadonlyArray<'fields' | 'windows' | 'blackouts'> = [
      'fields',
      'blackouts'
    ]
    const numbers = stepNumbers(some)
    expect(numbers.blackouts).equals(2)
    expect(numbers.windows).equals(undefined)
    expect(stepNumbers([])).deep.equals({})
  })
})
