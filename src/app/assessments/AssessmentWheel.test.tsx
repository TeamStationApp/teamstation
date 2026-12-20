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
  it('commits the value a drag comes to rest on once and ignores cancelled and vertical gestures', async () => {
    const writes = await begin(integer, 0)
    const pan = async (
      name: string,
      x: number,
      y: number,
      canceled = false
    ): Promise<void> => {
      const { config } = nativeProp<{
        config: Record<string, (e: unknown) => void>
      }>(view(), 'gesture')
      await act(async () => {
        config[name]({ x, y, velocityX: 0, canceled })
      })
    }
    const rest = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 400))
      })
    }
    // Past two 20 pt steps left of where the touch began, toward the
    // maximum, settling back onto the second: the numbers sit at half the
    // wheel's pitch, a number to each 20 pt.
    await pan('onBegin', 100, 40)
    await pan('onActivate', 90, 40)
    await pan('onUpdate', 55, 40)
    await pan('onDeactivate', 55, 40)
    await pan('onFinalize', 55, 40)
    expect(writes).deep.eq([])
    await rest()
    expect(writes).deep.eq([2])
    await pan('onBegin', 100, 40)
    await pan('onFinalize', 101, 84, true)
    await pan('onBegin', 100, 40)
    await pan('onUpdate', 50, 40)
    await pan('onDeactivate', 50, 40, true)
    await pan('onFinalize', 50, 40, true)
    await rest()
    expect(writes).deep.eq([2])
    // A hold on the centre number, the middle of the five-number wheel,
    // opens entry.
    expect(view().style.width).eq('100px')
    await pan('onBegin', 50, 40)
    await new Promise(resolve => setTimeout(resolve, 110))
    await pan('onFinalize', 50, 40, true)
    expect(document.querySelector('[aria-label="Enter rating"]')).not.eq(null)
  })
})
