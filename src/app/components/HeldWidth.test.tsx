import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import { HeldWidth } from './HeldWidth'

let root: Root | undefined

afterEach(async function () {
  await act(async () => root?.unmount())
  root = undefined
  document.body.replaceChildren()
})

async function draw(node: React.ReactElement): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(node)
  })
}

/** The view around the label `text`. */
const around = (text: string): HTMLElement =>
  [...document.querySelectorAll<HTMLElement>('div')].find(
    node =>
      node.textContent === text && (node as any).__reactLayoutHandler != null
  )!

/** Tells the view around `text` how wide it is; jsdom lays nothing out. */
const layOut = (text: string, width: number): void => {
  act(() => {
    ;(around(text) as any).__reactLayoutHandler({
      nativeEvent: { layout: { x: 0, y: 0, width, height: 36 } }
    })
  })
}

const pill = (held: boolean): React.ReactElement => (
  <HeldWidth held={held}>
    <Text>{held ? 'busy' : 'Accept'}</Text>
  </HeldWidth>
)

describe('a button held at its width', function () {
  it('is no narrower than it was at rest while held, and lets go after', async function () {
    await draw(pill(false))
    expect(around('Accept').style.minWidth).equals('')
    layOut('Accept', 88)
    await draw(pill(true))
    expect(around('busy').style.minWidth).equals('88px')
    // Its width while held is not what it keeps.
    layOut('busy', 104)
    await draw(pill(false))
    expect(around('Accept').style.minWidth).equals('')
    await draw(pill(true))
    expect(around('busy').style.minWidth).equals('88px')
  })

  it('has no width to keep before it has been laid out', async function () {
    await draw(pill(true))
    expect(around('busy').style.minWidth).equals('')
  })
})
