import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { Platform } from 'react-native'

import type { RatingDefinition } from '../../common/assessmentRubric'
import {
  changeField,
  click,
  mountAssessment,
  nativeProp
} from '../../test/assessmentUiHarness'
import { AssessmentWheel } from './AssessmentWheel'

const integer: RatingDefinition = {
  id: 'arm',
  letter: 'A',
  name: 'Arm',
  description: 'Throwing accuracy',
  type: 'integer',
  minimum: -1,
  maximum: 3
}
let close: (() => Promise<void>) | undefined
let os: typeof Platform.OS
const view = (): HTMLElement =>
  document.querySelector<HTMLElement>('[aria-label="Arm for Ted"]')!
async function begin(
  rating = integer,
  start: number | null = null
): Promise<Array<number | null>> {
  os = Platform.OS
  const writes: Array<number | null> = []
  function Row(): React.ReactElement {
    const [value, setValue] = useState(start)
    return (
      <AssessmentWheel
        rating={rating}
        label="Arm for Ted"
        value={value}
        onCommit={n => {
          writes.push(n)
          setValue(n)
        }}
      />
    )
  }
  close = await mountAssessment(<Row />)
  return writes
}
const key = async (name: string): Promise<void> => {
  await act(async () => {
    view().dispatchEvent(
      new window.KeyboardEvent('keydown', { bubbles: true, key: name })
    )
  })
}
const event = async (
  name: string,
  body: Record<string, unknown>
): Promise<void> => {
  await act(async () => {
    nativeProp<(e: unknown) => void>(view(), name)({ nativeEvent: body })
  })
}
afterEach(async () => {
  await close?.()
  close = undefined
  Platform.OS = os
})

describe('editable rating wheel', () => {
  it('uses keyboard, bounds, N/A and numeric validation on the same editor', async () => {
    const writes = await begin()
    await key('ArrowRight')
    await key('End')
    await key('ArrowRight')
    await key('ArrowLeft')
    await key('Home')
    expect(writes).deep.eq([-1, 3, 2, null])
    await key('Enter')
    await changeField('Enter rating', '1.2')
    await click('Done')
    expect(document.body.textContent).contains('within the displayed range')
    await changeField('Enter rating', '3')
    await click('Cancel')
    expect(writes.at(-1)).eq(null)
    await key(' ')
    await changeField('Enter rating', '0')
    await click('Done')
    expect(writes.at(-1)).eq(0)
    await key('Enter')
    await changeField('Enter rating', '')
    await click('Done')
    expect(writes.at(-1)).eq(null)
  })
  it('supports assistive adjustment and direct activation, and rejects off-step decimals', async () => {
    const writes = await begin({
      ...integer,
      type: 'decimal',
      minimum: 0,
      maximum: 0.3
    })
    const action = async (actionName: string): Promise<void> => {
      await event('onAccessibilityAction', { actionName })
    }
    await action('increment')
    await action('increment')
    await action('decrement')
    await action('activate')
    await changeField('Enter rating', '0.15')
    await click('Done')
    await changeField('Enter rating', '.3')
    await click('Done')
    expect(writes).deep.eq([0, 0.1, 0, 0.3])
  })
  it('commits the last snapped value once and ignores cancelled and vertical gestures', async () => {
    const writes = await begin(integer, 0)
    const gesture = async (
      name: string,
      x: number,
      y: number
    ): Promise<void> => {
      await event(name, { pageX: x, pageY: y, locationX: 75 })
    }
    const grant = async (): Promise<void> => {
      await gesture('onResponderGrant', 100, 40)
    }
    await event('onLayout', { layout: { width: 150 } })
    await grant()
    await gesture('onResponderMove', 34, 40)
    expect(
      nativeProp<() => boolean>(view(), 'onResponderTerminationRequest')()
    ).eq(false)
    await gesture('onResponderRelease', 34, 40)
    expect(writes).deep.eq([2])
    await grant()
    await gesture('onResponderMove', 101, 84)
    expect(
      nativeProp<() => boolean>(view(), 'onResponderTerminationRequest')()
    ).eq(true)
    await gesture('onResponderRelease', 101, 84)
    await grant()
    await gesture('onResponderMove', 50, 40)
    await event('onResponderTerminate', {})
    await gesture('onResponderRelease', 50, 40)
    expect(writes).deep.eq([2])
    await grant()
    await new Promise(resolve => setTimeout(resolve, 110))
    await gesture('onResponderRelease', 100, 40)
    expect(document.querySelector('[aria-label="Enter rating"]')).not.eq(null)
  })
})
