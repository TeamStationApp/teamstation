import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import {
  mount,
  preferMotion,
  redraw,
  settle,
  unmount
} from '../../test/gameFormDom'
import { onSteadyClock } from '../../test/steadyClock'
import { Button } from './Button'
import { DisabledFade } from './DisabledFade'

let setDisabled: (disabled: boolean) => void

function Save(props: { disabled: boolean }): React.ReactElement {
  const [disabled, set] = React.useState(props.disabled)
  setDisabled = set
  return (
    <DisabledFade disabled={disabled}>
      <Button
        label="Save"
        accessibilityLabel="Save"
        disabled={disabled}
        style={{ opacity: 1 }}
        onPress={() => undefined}
      />
    </DisabledFade>
  )
}

const button = (): HTMLElement => document.querySelector('[aria-label="Save"]')!
const opacity = (): number => Number(button().parentElement!.style.opacity)

describe('disabled fade', function () {
  onSteadyClock()
  let restore: () => void
  afterEach(async function () {
    await unmount()
    restore()
  })

  it('eases down from lit as it mounts, for glass that must not be made dimmed', async function () {
    restore = preferMotion(false)
    await mount(<></>)
    await redraw(
      <DisabledFade disabled fromLit>
        <Button
          label="Save"
          accessibilityLabel="Save"
          onPress={() => undefined}
        />
      </DisabledFade>
    )
    expect(opacity()).greaterThan(0.5)
    await settle(200)
    expect(opacity()).equals(0.5)
  })

  for (const reduced of [false, true])
    it(`eases a button between dark and lit, its one opacity${reduced ? ', with Reduce Motion too' : ''}`, async function () {
      restore = preferMotion(reduced)
      await mount(<Save disabled />)
      expect(opacity()).equals(0.5)
      expect(window.getComputedStyle(button()).opacity).equals('1')
      await act(async () => {
        setDisabled(false)
      })
      await settle(50)
      expect(opacity()).greaterThan(0.5).and.lessThan(1)
      await settle(200)
      expect(opacity()).equals(1)
      await act(async () => {
        setDisabled(true)
      })
      await settle(30)
      expect(opacity()).greaterThan(0.5).and.lessThan(1)
      await settle(200)
      expect(opacity()).equals(0.5)
      expect(window.getComputedStyle(button()).opacity).equals('1')
    })
})
