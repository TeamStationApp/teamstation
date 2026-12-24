import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import { HeldWidth, HeldWidths } from './HeldWidth'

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

const pill = (held: boolean, name = 'accept'): React.ReactElement => (
  <HeldWidth name={name} held={held}>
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

  it('keeps it while what holds it is mounted anew, each by its name', async function () {
    const row = (held: boolean, key: string): React.ReactElement => (
      <HeldWidths>
        <React.Fragment key={key}>{pill(held)}</React.Fragment>
      </HeldWidths>
    )
    await draw(row(false, 'plain'))
    layOut('Accept', 88)
    const was = around('Accept')
    await draw(row(true, 'easing'))
    expect(around('busy')).not.equals(was)
    expect(around('busy').style.minWidth).equals('88px')
    await draw(<HeldWidths>{pill(true, 'reject')}</HeldWidths>)
    expect(around('busy').style.minWidth).equals('')
  })
})
