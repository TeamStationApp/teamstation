import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React from 'react'
import { Platform, Text } from 'react-native'

import {
  mount,
  preferMotion,
  redraw,
  settle,
  unmount
} from '../../test/gameFormDom'
import { onSteadyClock } from '../../test/steadyClock'
import { EXIT_MS } from '../components/stateMotion'
import { type DraftCommand, DraftCommandRow } from './DraftCommandRow'

const row = (...keys: string[]): React.ReactElement => (
  <DraftCommandRow
    commands={keys.map((key): DraftCommand => ({
      key,
      slides: key !== 'undo',
      button: <Text>{key}</Text>
    }))}
  />
)

/** The view a command is drawn in, or undefined. */
const viewOf = (key: string): HTMLElement | undefined =>
  [...document.body.querySelectorAll('*')].find(
    node => node.children.length === 0 && node.textContent === key
  )?.parentElement ?? undefined

const drawnAs = (key: string): Record<string, unknown> => {
  const view = viewOf(key)
  if (view == null) throw Error('Missing ' + key)
  const { position, left, top, width } = getComputedStyle(view)
  return {
    position,
    left,
    top,
    width,
    inert: view.hasAttribute('inert'),
    hidden: view.getAttribute('aria-hidden')
  }
}

const opacityOf = (key: string): number =>
  Number(getComputedStyle(viewOf(key)!).opacity)

/** Lays a command's view out where the row draws it. */
function standsAt(
  key: string,
  place: { left: number; top: number; width: number }
): void {
  const view = viewOf(key)!
  Object.defineProperty(view, 'offsetLeft', { value: place.left })
  Object.defineProperty(view, 'offsetTop', { value: place.top })
  view.getBoundingClientRect = () =>
    ({ width: place.width }) as unknown as DOMRect
}

describe('the commands of a started draft', function () {
  onSteadyClock()
  let restore: () => void
  const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
  beforeEach(function () {
    restore = preferMotion(false)
  })
  afterEach(async function () {
    await unmount()
    Object.defineProperty(Platform, 'OS', os)
    restore()
  })

  it('fades one that goes where it stands in the row, out of the flow and of reach', async function () {
    await mount(row('undo', 'pause', 'finish'))
    standsAt('pause', { left: 176, top: 0, width: 136.03 })
    standsAt('finish', { left: 0, top: 44, width: 135.13 })
    await redraw(row('undo', 'review'))
    const leaving = { position: 'absolute', inert: true, hidden: 'true' }
    expect(drawnAs('pause')).deep.eq({
      ...leaving,
      left: '176px',
      top: '0px',
      width: '136.03px'
    })
    expect(drawnAs('finish')).deep.eq({
      ...leaving,
      left: '0px',
      top: '44px',
      width: '135.13px'
    })
    expect(drawnAs('undo').position).not.eq('absolute')
    await settle(60)
    expect(opacityOf('finish')).within(0.05, 0.95)
    // Drawn again while it fades, it stays where it stood.
    standsAt('undo', { left: 9, top: 9, width: 9 })
    await redraw(row('undo', 'review'))
    expect(drawnAs('finish').top).eq('44px')
    await settle(EXIT_MS + 100)
    expect(viewOf('pause')).eq(undefined)
    expect(viewOf('finish')).eq(undefined)
    expect(opacityOf('review')).eq(1)
  })

  it('fades in one that comes, and draws at once those it was first drawn with', async function () {
    await mount(row('pause'))
    expect(opacityOf('pause')).eq(1)
    await redraw(row('undo', 'pause'))
    expect(opacityOf('undo')).lt(0.5)
    expect(opacityOf('pause')).eq(1)
    await settle()
    expect(opacityOf('undo')).eq(1)
  })

  it('takes one that comes back while it fades into the flow again', async function () {
    await mount(row('undo', 'pause'))
    await redraw(row('pause'))
    await settle(60)
    expect(drawnAs('undo').position).eq('absolute')
    await redraw(row('undo', 'pause'))
    expect(drawnAs('undo')).deep.include({ inert: false, hidden: null })
    expect(drawnAs('undo').position).not.eq('absolute')
    await settle()
    expect(opacityOf('undo')).eq(1)
  })

  it('draws one that comes back after it has faded', async function () {
    await mount(row('undo', 'pause'))
    await redraw(row('pause'))
    await settle(EXIT_MS + 100)
    expect(viewOf('undo')).eq(undefined)
    await redraw(row('undo', 'pause'))
    await settle()
    expect(opacityOf('undo')).eq(1)
  })

  it('leaves a phone’s to Reanimated, which knows where they stand', async function () {
    Object.defineProperty(Platform, 'OS', { ...os, value: 'ios' })
    await mount(row('undo', 'pause'))
    await redraw(row('pause'))
    const undo = viewOf('undo')
    expect(undo?.hasAttribute('inert') ?? false).eq(false)
    expect(viewOf('pause')).not.eq(undefined)
  })
})
