import { expect } from 'chai'
import { describe, it } from 'mocha'

import { lowestButton, type TreeNode } from './lowestButton'

/** The iPhone's sign-in screen, cut down from a recorded run. */
const SIGN_IN: TreeNode = {
  type: 'Application',
  bounds: { x: 0, y: 0, width: 393, height: 852 },
  children: [
    {
      type: 'StaticText',
      text: 'Sign in',
      bounds: { x: 60, y: 71, width: 59, height: 24 }
    },
    {
      type: 'Other',
      children: [
        {
          type: 'Button',
          text: 'Sign in',
          bounds: { x: 33, y: 480, width: 327, height: 49 }
        },
        {
          type: 'Button',
          text: 'Go',
          bounds: { x: 320, y: 507, width: 52, height: 38 }
        }
      ]
    }
  ]
}

describe('lowestButton', function () {
  it("is the form's button, not the header's title of the same name", function () {
    expect(lowestButton(SIGN_IN, 'Sign in')).equals('197,505')
  })

  it('takes the lowest of several buttons, by label too', function () {
    const tree: TreeNode = {
      children: [
        {
          type: 'Button',
          accessibilityText: 'Next',
          bounds: { x: 0, y: 100, width: 100, height: 40 }
        },
        {
          type: 'XCUIElementTypeButton',
          accessibilityText: 'Next',
          bounds: { x: 0, y: 600, width: 100, height: 40 }
        }
      ]
    }
    expect(lowestButton(tree, 'Next')).equals('50,620')
  })

  it('is undefined with no such button, or one with no size', function () {
    expect(lowestButton(SIGN_IN, 'Continue')).equals(undefined)
    expect(
      lowestButton(
        {
          type: 'Button',
          text: 'Sign in',
          bounds: { x: 0, y: 0, width: 0, height: 0 }
        },
        'Sign in'
      )
    ).equals(undefined)
    expect(lowestButton(undefined, 'Sign in')).equals(undefined)
  })
})
