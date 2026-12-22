import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform, Text } from 'react-native'

import { preferMotion } from '../../test/gameFormDom'
import { ChangeFade, type ChangeFadeProps } from './ChangeFade'

let root: Root | undefined
let host: HTMLElement
let restore: () => void = () => undefined

async function draw(
  words: string,
  props: Partial<ChangeFadeProps> = {}
): Promise<void> {
  if (root == null) {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <ChangeFade change={words} {...props}>
        <Text>{words}</Text>
      </ChangeFade>
    )
  })
}

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

/** Each layer as it is drawn, the one that stays first. */
function layers(): Array<{
  words: string | null
  opacity: number
  hidden: boolean
  position: string
}> {
  return [...host.firstElementChild!.children].map(node => {
    const style = getComputedStyle(node)
    return {
      words: node.textContent,
      opacity: style.opacity === '' ? 1 : Number(style.opacity),
      hidden: node.getAttribute('aria-hidden') === 'true',
      position: style.position
    }
  })
}

describe('ChangeFade', () => {
  beforeEach(() => {
    restore = preferMotion(false)
  })
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()
    restore()
  })

  it('lays the old words over the new, out of the layout and unread, fades each, and drops the old', async () => {
    await draw('Send request')
    expect(layers()).length(1)
    expect(layers()[0].opacity).equals(1)
    await draw('Done')
    const [now, old] = layers()
    expect([now.words, old.words]).deep.equals(['Done', 'Send request'])
    // A frame may have run since.
    expect(now.opacity).lessThan(0.5)
    expect(now.hidden).equals(false)
    expect(old.opacity).greaterThan(0.5)
    expect(old.hidden).equals(true)
    expect(old.position).equals('absolute')
    await wait(50)
    const [coming, going] = layers()
    expect(coming.opacity).greaterThan(0).and.lessThan(1)
    expect(going.opacity).greaterThan(0).and.lessThan(1)
    await wait(300)
    expect(layers()).length(1)
    expect(layers()[0]).includes({ words: 'Done', opacity: 1 })
  })

  it('draws the same words anew without a fade, and lets them go as last drawn', async () => {
    await draw('one', { change: 'a' })
    await draw('two', { change: 'a' })
    expect(layers().map(layer => layer.words)).deep.equals(['two'])
    await draw('three', { change: 'b' })
    expect(layers().map(layer => layer.words)).deep.equals(['three', 'two'])
  })

  it('fades out all that changed midway, each from where it stood', async () => {
    await draw('one')
    await draw('two')
    await wait(50)
    const before = layers()[0].opacity
    await draw('three')
    expect(layers().map(layer => layer.words)).deep.equals([
      'three',
      'two',
      'one'
    ])
    expect(Math.abs(layers()[1].opacity - before)).lessThan(0.35)
    expect(layers()[1].opacity).lessThan(1)
    await wait(350)
    expect(layers().map(layer => layer.words)).deep.equals(['three'])
  })

  it('steady, draws the new words whole from the first frame', async () => {
    await draw('one', { steady: true })
    await draw('two', { steady: true })
    const [now, old] = layers()
    expect(now.opacity).equals(1)
    expect(old.words).equals('one')
    await wait(50)
    expect(layers()[0].opacity).equals(1)
    expect(layers()[1].opacity).lessThan(1)
  })

  it('asked to hold, stands as tall as it was until the old have gone', async () => {
    const box = (): HTMLElement => host.firstElementChild as HTMLElement
    await draw('an article', { holds: true })
    expect(box().style.minHeight).equals('')
    // jsdom lays nothing out: the box is told its height as a browser would.
    await act(async () => {
      ;(
        box() as unknown as { __reactLayoutHandler: (event: unknown) => void }
      ).__reactLayoutHandler({
        nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 400 } }
      })
    })
    await draw('a wait', { holds: true })
    expect(box().style.minHeight).equals('400px')
    await wait(300)
    expect(layers()).length(1)
    expect(box().style.minHeight).equals('')
  })

  it('asked to fill, lays the old and the new both across the box', async () => {
    await draw('one', { align: 'fill' })
    await draw('two', { align: 'fill' })
    expect(layers().map(layer => layer.words)).deep.equals(['two', 'one'])
    for (const node of host.firstElementChild!.children) {
      const { position, top, right, bottom, left } = getComputedStyle(node)
      expect([position, top, right, bottom, left]).deep.equals([
        'absolute',
        '0px',
        '0px',
        '0px',
        '0px'
      ])
    }
  })

  it('asked to wait, on a phone fades the old out once what replaces them is up', async () => {
    const { OS } = Platform
    Platform.OS = 'ios'
    try {
      for (const waits of [false, true]) {
        await draw(`Loading ${waits}`, { align: 'fill', waits })
        await wait(400)
        await draw(`Playing ${waits}`, { align: 'fill', waits })
        // The thread is held for longer than the whole fade.
        const until = performance.now() + 200
        while (performance.now() < until);
        await wait(50)
        const [, old] = layers()
        if (waits) expect(old.opacity).greaterThan(0)
        else expect(old?.opacity ?? 0).equals(0)
        await wait(400)
        expect(layers()).length(1)
      }
    } finally {
      Platform.OS = OS
    }
  })

  it('with Reduce Motion on, fades all the same, and moves nothing', async () => {
    restore()
    restore = preferMotion(true)
    await draw('one', { align: 'center' })
    await draw('two', { align: 'center' })
    await wait(50)
    const [now, old] = layers()
    expect(now.opacity).greaterThan(0).and.lessThan(1)
    expect(old.opacity).lessThan(1)
    for (const node of host.firstElementChild!.children)
      expect(getComputedStyle(node).transform).oneOf(['', 'none'])
    await wait(300)
    expect(layers()).length(1)
  })
})
