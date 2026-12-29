import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, Profiler } from 'react'
import { View } from 'react-native'

import { crossed, reads } from '../../../test/crossFadeDom'
import {
  animationsEnd,
  find,
  mount,
  press,
  settle,
  unmount
} from '../../../test/gameFormDom'
import { inertTakesNoFocus } from '../../../test/inertFocus'
import { SettingChoiceRow } from './SettingChoiceRow'
import { SettingSegmentRow } from './SettingSegmentRow'
import { SettingStepperRow } from './SettingStepperRow'
import { SettingToggleRow } from './SettingToggleRow'

const LEAGUES = [
  { id: 'lea_a', label: 'Demo League A' },
  { id: 'lea_b', label: 'Demo League B' }
]

let hold: (held: boolean) => void = () => undefined
let choose: (id: string) => void = () => undefined

/** The four rows, held and let go together by `hold`. */
function Rows({ held }: { held: boolean }): React.ReactElement {
  const [disabled, setDisabled] = React.useState(held)
  const [selected, setSelected] = React.useState('lea_a')
  hold = setDisabled
  choose = setSelected
  return (
    <View testID="rows">
      <SettingToggleRow
        label="Toggle"
        value
        disabled={disabled}
        onChange={() => undefined}
      />
      <SettingSegmentRow
        label="Segment"
        options={LEAGUES}
        selected="lea_a"
        disabled={disabled}
        onSelect={() => undefined}
      />
      <SettingStepperRow
        label="Stepper"
        steps={[1, 2, 3]}
        value={2}
        disabled={disabled}
        onChange={() => undefined}
      />
      <SettingChoiceRow
        label="Choice"
        options={LEAGUES}
        selected={selected}
        disabled={disabled}
        onSelect={setSelected}
      />
    </View>
  )
}

/** Each row's own view, which says whether it is held. */
const rows = (): Element[] => [
  ...document.querySelector('[data-testid="rows"]')!.children
]
const opacities = (): number[] =>
  rows().map(row => Number(getComputedStyle(row).opacity))
const heldRows = (): boolean[] =>
  rows().map(row => row.getAttribute('aria-disabled') === 'true')

describe('the setting rows', () => {
  afterEach(unmount)

  it('stand faint when first drawn held', async () => {
    await mount(<Rows held />)
    expect(heldRows()).deep.equals([true, true, true, true])
    expect(opacities()).deep.equals([0.4, 0.4, 0.4, 0.4])
  })

  it('ease to faint and back together, their controls held at once', async () => {
    await mount(<Rows held={false} />)
    expect(opacities()).deep.equals([1, 1, 1, 1])
    await act(async () => {
      hold(true)
    })
    expect(heldRows()).deep.equals([true, true, true, true])
    expect(
      document.querySelector<HTMLInputElement>('input[aria-label="Toggle"]')!
        .disabled
    ).equals(true)
    expect(find('Choice')!.getAttribute('aria-disabled')).equals('true')
    await settle(50)
    for (const opacity of opacities()) expect(opacity).within(0.41, 0.99)
    await settle(250)
    for (const opacity of opacities()) expect(opacity).closeTo(0.4, 0.001)
    await act(async () => {
      hold(false)
    })
    expect(heldRows()).deep.equals([false, false, false, false])
    await settle(250)
    for (const opacity of opacities()) expect(opacity).closeTo(1, 0.001)
  })

  it('closes the choices along the path they came by, and opens them again', async () => {
    await mount(<Rows held={false} />)
    const other = (): HTMLElement | undefined => find('Demo League B')
    expect(other()).equals(undefined)
    await press('Choice')
    expect(other()).not.equals(undefined)
    await press('Demo League B')
    // Chosen at once, its sheet still leaving.
    expect(find('Choice, Demo League B')).not.equals(undefined)
    await animationsEnd()
    expect(other()).equals(undefined)
    await press('Choice, Demo League B')
    expect(find('Demo League A')).not.equals(undefined)
  })

  it('gives its row the focus back once another choice is made', async () => {
    await mount(<Rows held={false} />)
    const row = find('Choice, Demo League A')!
    row.focus()
    await press('Choice, Demo League A')
    expect(document.activeElement).not.equals(row)
    const undo = inertTakesNoFocus()
    try {
      await press('Demo League B')
      expect(find('Choice, Demo League B')).equals(row)
      expect(document.activeElement).equals(row)
      // Known by one id under either name, so its new name is no swap of the
      // row.
      expect(row.getAttribute('data-testid')).equals('setting-choice')
      await animationsEnd()
      expect(document.activeElement).equals(row)
    } finally {
      undo()
    }
  })

  it('makes one commit of its host’s draw while its choice stands', async () => {
    let commits = 0
    let draw: () => void = () => undefined
    function Host(): React.ReactElement {
      const [, redraw] = React.useState(0)
      draw = () => {
        redraw(count => count + 1)
      }
      return (
        <Profiler
          id="choice"
          onRender={() => {
            commits++
          }}
        >
          <SettingChoiceRow
            label="Choice"
            options={LEAGUES}
            selected="lea_a"
            onSelect={() => undefined}
          />
        </Profiler>
      )
    }
    await mount(<Host />)
    commits = 0
    await act(async () => {
      draw()
    })
    expect(commits).equals(1)
  })

  it('crosses a stepper’s new value with the old one, which nobody hears', async () => {
    const run = (value: string): React.ReactElement => (
      <SettingStepperRow
        label="Stepper"
        steps={['12', 'Unlimited']}
        value={value}
        onChange={() => undefined}
      />
    )
    let step: (value: string) => void = () => undefined
    function Host(): React.ReactElement {
      const [value, setValue] = React.useState('Unlimited')
      step = setValue
      return run(value)
    }
    await mount(<Host />)
    expect(
      await crossed(
        async () => {
          await act(async () => {
            step('12')
          })
          const old = document.querySelector(
            '[aria-label="Stepper: Unlimited"]'
          )
          expect(old?.closest('[aria-hidden="true"]')).not.equals(null)
        },
        reads('Unlimited'),
        reads('12')
      )
    ).equals(true)
    await settle(400)
    expect(document.querySelector('[aria-label="Stepper: Unlimited"]')).equals(
      null
    )
    expect(document.querySelector('[aria-label="Stepper: 12"]')).not.equals(
      null
    )
  })

  it('crosses a new choice with the old one', async () => {
    await mount(<Rows held={false} />)
    expect(
      await crossed(
        async () => {
          await act(async () => {
            choose('lea_b')
          })
        },
        reads('Demo League A'),
        reads('Demo League B')
      )
    ).equals(true)
    expect(find('Choice, Demo League B')).not.equals(undefined)
  })
})
