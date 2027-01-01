import { runInNewContext } from 'node:vm'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { menuLeft, menuRemoved, menuSettled, menuStill } from './menuMotion'

interface FakeNode {
  contains: (other: FakeNode) => boolean
}

/** A node drawn inside `parent`, or at the page's top. */
function node(parent?: FakeNode): FakeNode {
  const self: FakeNode = {
    contains: other => other === self
  }
  if (parent != null) {
    const inParent = parent.contains
    parent.contains = other => other === self || inParent(other)
  }
  return self
}

/** `script` run against a page that holds `found` and plays `animations`. */
function run(
  script: string,
  found: FakeNode | null,
  animations: unknown[] = []
): boolean {
  const document = {
    querySelector: () => found,
    getAnimations: () => animations
  }
  return runInNewContext(script, { document }) as boolean
}

describe('menuStill', () => {
  const panel = node()
  const row = node(panel)
  const elsewhere = node()

  it('is false while nothing matches', () => {
    expect(run(menuStill('[aria-label="First"]'), null)).equals(false)
  })

  it('is true once nothing animates', () => {
    expect(run(menuStill('[aria-label="First"]'), row)).equals(true)
  })

  it('is false while the panel a row is drawn in still grows', () => {
    const growing = { effect: { target: panel }, playState: 'running' }
    expect(run(menuStill('x'), row, [growing])).equals(false)
  })

  it('is false while the panel has yet to start growing', () => {
    const pending = {
      effect: { target: panel },
      playState: 'finished',
      pending: true
    }
    expect(run(menuStill('x'), row, [pending])).equals(false)
  })

  it('is true once the panel has grown in, or its motion is cancelled', () => {
    expect(
      run(menuStill('x'), row, [
        { effect: { target: panel }, playState: 'finished' },
        { effect: { target: panel }, playState: 'idle' }
      ])
    ).equals(true)
  })

  it('is false while the look drawn inside a panel still grows', () => {
    const look = node(panel)
    const growing = { effect: { target: look }, playState: 'running' }
    expect(run(menuStill('x'), panel, [growing])).equals(false)
    expect(
      run(menuStill('x'), panel, [
        { effect: { target: look }, playState: 'finished' }
      ])
    ).equals(true)
  })

  it('ignores motion elsewhere, or with no target', () => {
    expect(
      run(menuStill('x'), row, [
        { effect: { target: elsewhere }, playState: 'running' },
        { effect: null, playState: 'running' }
      ])
    ).equals(true)
  })

  it('quotes the selector as a literal', () => {
    expect(menuStill('[aria-label="</script>"]')).includes('\\u003c')
  })
})

describe('menuRemoved', () => {
  it('is true only once nothing matches', () => {
    expect(run(menuRemoved('x'), null)).equals(true)
    expect(run(menuRemoved('x'), node())).equals(false)
  })
})

describe('menuSettled and menuLeft', () => {
  it('wait on the page for their scripts', async () => {
    const waited: Array<[string, unknown]> = []
    const page = {
      waitForFunction: async (script: string, options: unknown) => {
        waited.push([script, options])
        return undefined as never
      }
    }
    await menuSettled(page as never, 'a')
    await menuLeft(page as never, 'b', 500)
    expect(waited).deep.equals([
      [menuStill('a'), { timeout: 15000 }],
      [menuRemoved('b'), { timeout: 500 }]
    ])
  })
})
