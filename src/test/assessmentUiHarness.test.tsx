import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, memo, useState } from 'react'

import { Button } from '../app/components/Button'
import { button, mountAssessment, nativeProp } from './assessmentUiHarness'

describe('reading a prop off a mounted screen', () => {
  let close: (() => Promise<void>) | undefined
  afterEach(async () => {
    await close?.()
    close = undefined
  })

  it('reads what was drawn last, however many commits elsewhere have skipped the node since', async () => {
    let disable!: (on: boolean) => void
    let redraw!: (count: number) => void
    const Form = memo(function Form(): React.ReactElement {
      const [disabled, setDisabled] = useState(false)
      disable = setDisabled
      return <Button label="Cancel" disabled={disabled} onPress={() => {}} />
    })
    function Beside(): React.ReactElement {
      const [count, setCount] = useState(0)
      redraw = setCount
      return <span>{count}</span>
    }
    close = await mountAssessment(
      <>
        <Form />
        <Beside />
      </>
    )
    let count = 0
    for (const on of [true, false, true, false]) {
      act(() => {
        disable(on)
      })
      for (let commits = 0; commits < 3; commits++) {
        expect(
          nativeProp<boolean>(button('Cancel'), 'disabled'),
          `${on} after ${commits} commits beside it`
        ).eq(on)
        act(() => {
          redraw(++count)
        })
      }
    }
  })
})
