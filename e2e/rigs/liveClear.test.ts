import { expect } from 'chai'
import { describe, it } from 'mocha'

import { flattenPublicHierarchy } from './chat2Maestro'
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
  const live = (tree: unknown): unknown =>
    liveClear(flattenPublicHierarchy(tree), 'E-mail address')

  it('is not live while the field is empty: still mounted, but disabled', function () {
    expect(
      live(
        form({
          id: 'Clear E-mail address',
          text: 'Clear E-mail address',
          bounds,
          enabled: false
        })
      )
    ).to.equal(undefined)
  })

  it('is live once the field holds text', function () {
    expect(
      live(
        form({
          id: 'Clear E-mail address',
          text: 'Clear E-mail address',
          bounds
        })
      )
    ).to.deep.include({ text: 'Clear E-mail address' })
  })

  it("is found in maestro-d's normalized { nodes } shape, with string bounds", function () {
    expect(
      live({
        nodes: [
          { text: 'E-mail address', bounds: '[0,340][393,404]' },
          { label: 'Clear E-mail address', bounds: '[330,360][354,384]' }
        ]
      })
    ).to.deep.include({ text: 'Clear E-mail address' })
  })

  it("is not live through a disabled button's inner node that carries its name", function () {
    expect(
      live(
        form({
          text: 'Clear E-mail address',
          bounds,
          enabled: false,
          children: [{ text: 'Clear E-mail address', bounds }]
        })
      )
    ).to.equal(undefined)
  })

  it('is absent where the platform leaves the hidden one out of its tree', function () {
    expect(live(form({ text: 'Sign in', bounds }))).to.equal(undefined)
  })

  it('is not live without a size to tap', function () {
    expect(
      live(
        form({
          text: 'Clear E-mail address',
          bounds: { x: 330, y: 360, width: 0, height: 0 }
        })
      )
    ).to.equal(undefined)
  })

  it("is another field's Clear only by its own label", function () {
    expect(live(form({ text: 'Clear Password', bounds }))).to.equal(undefined)
  })
})
