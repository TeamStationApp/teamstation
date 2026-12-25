import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'
import { Text } from 'react-native'

import { mount, text, unmount } from '../../test/gameFormDom'
import { changeTextSize } from '../../test/textSize'
import { useTextRem } from './useTextRem'

let draws = 0
function Lengths(): React.ReactElement {
  const textRem = useTextRem()
  draws++
  return <Text>{[0.5, 4].map(textRem).join(' ')}</Text>
}

describe('a length that holds text', () => {
  afterEach(unmount)

  it('follows the phone’s text size over the normal one, and nothing else', async () => {
    draws = 0
    await mount(<Lengths />)
    expect(text()).equals('8 64')
    // A window made wider draws nothing again.
    await (
      await changeTextSize(1)
    )()
    expect(draws).equals(1)
    const larger = await changeTextSize(1.5)
    expect(text()).equals('12 96')
    await larger()
    // In whole pixels.
    const between = await changeTextSize(1.35)
    expect(text()).equals('11 86')
    await between()
    expect(text()).equals('8 64')
    // Room is kept for the words of a smaller one.
    const smaller = await changeTextSize(0.8)
    expect(text()).equals('8 64')
    await smaller()
  })
})
