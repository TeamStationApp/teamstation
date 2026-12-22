import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { copyOf } from '../../test/fadingCopy'
import { mount, press, unmount } from '../../test/gameFormDom'
import { ThemeProvider } from '../theme/ThemeContext'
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

describe('a step’s header that changes', function () {
  let root: Root | undefined
  let host: HTMLDivElement
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host?.remove()
  })

  it('crosses its title and its count to the new ones, and stands otherwise', async function () {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    const render = async (step?: number, note = '1'): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <StepHeader step={step} title="Fields" note={note} />
          </ThemeProvider>
        )
      })
    }
    /** Whether the copy reading this is on its way in. */
    const entering = (words: string): boolean =>
      copyOf(title(words)!).opacity < 0.5
    await render()
    expect(entering('Fields')).equals(false)
    expect(entering('1')).equals(false)
    await render(1)
    expect(entering('Step 1: Fields')).equals(true)
    expect(copyOf(title('Fields')!).leaving).equals(true)
    expect(entering('1')).equals(false)
    await render(1, '1 · 1 pending')
    expect(entering('1 · 1 pending')).equals(true)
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
