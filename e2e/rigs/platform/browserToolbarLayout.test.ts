import { expect } from 'chai'

import { chosenLayout, type LayoutNode } from './browserToolbarLayout'

const IOS = ['compact', 'bottom', 'top'] as const

describe('chosenLayout', () => {
  it('reads the selected Safari Tabs option', () => {
    const root: LayoutNode = {
      children: [
        { text: 'Compact', selected: false },
        { text: 'Bottom', selected: true },
        { text: 'Top' }
      ]
    }
    expect(chosenLayout(root, 'ios', [...IOS])).equals('bottom')
  })

  it('reads a checkmark under the option and an accessibility value', () => {
    const root: LayoutNode[] = [
      { text: 'Compact', children: [{ id: 'checkmark', value: '1' }] },
      { attributes: { label: 'Top', value: '0' } }
    ]
    expect(chosenLayout(root, 'ios', [...IOS])).equals('compact')
  })

  it('reads Chrome’s checked address bar radio', () => {
    const root: LayoutNode = {
      children: [
        { attributes: { text: 'Top address bar', checked: 'false' } },
        { attributes: { text: 'Bottom address bar', checked: 'true' } }
      ]
    }
    expect(chosenLayout(root, 'android', ['top', 'bottom'])).equals('bottom')
  })

  it('reads nothing when none or several read as chosen', () => {
    expect(chosenLayout(undefined, 'ios', [...IOS])).equals(undefined)
    expect(
      chosenLayout(
        [
          { text: 'Compact', checked: true },
          { text: 'Top', checked: true }
        ],
        'ios',
        [...IOS]
      )
    ).equals(undefined)
    expect(
      chosenLayout([{ text: 'Topology', selected: true }], 'ios', [...IOS])
    ).equals(undefined)
  })
})
