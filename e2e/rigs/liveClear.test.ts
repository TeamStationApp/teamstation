import { expect } from 'chai'
import { describe, it } from 'mocha'

import { liveClear } from './liveClear'

describe("a text field's Clear button", function () {
  const bounds = { x: 330, y: 360, width: 24, height: 24 }
  const form = (clear: Record<string, unknown>): unknown => ({
    type: 'Root',
    bounds: { x: 0, y: 0, width: 393, height: 852 },
    children: [
      { type: 'TextField', id: 'E-mail address', text: 'E-mail address' },
      { type: 'Button', ...clear }
    ]
  })

  it('is not live while the field is empty: still mounted, but disabled', function () {
    const tree = form({
      id: 'Clear E-mail address',
      text: 'Clear E-mail address',
      bounds,
      enabled: false
    })
    expect(liveClear(tree, 'E-mail address')).to.equal(undefined)
  })

  it('is live once the field holds text', function () {
    const tree = form({
      id: 'Clear E-mail address',
      text: 'Clear E-mail address',
      bounds
    })
    expect(liveClear(tree, 'E-mail address')).to.deep.include({
      text: 'Clear E-mail address'
    })
  })

  it('is absent where the platform leaves the hidden one out of its tree', function () {
    expect(
      liveClear(form({ text: 'Sign in', bounds }), 'E-mail address')
    ).to.equal(undefined)
  })

  it('is not live without a size to tap', function () {
    const tree = form({
      text: 'Clear E-mail address',
      bounds: { x: 330, y: 360, width: 0, height: 0 }
    })
    expect(liveClear(tree, 'E-mail address')).to.equal(undefined)
  })

  it("is another field's Clear only by its own label", function () {
    const tree = form({ text: 'Clear Password', bounds })
    expect(liveClear(tree, 'E-mail address')).to.equal(undefined)
  })
})
