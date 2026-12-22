import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text, View } from 'react-native'

import { drawExits, preferMotion } from '../../test/gameFormDom'
import { PictureCover, PictureState } from './PictureState'

let root: Root
let host: HTMLElement
let restores: Array<() => void> = []

async function draw(view: React.ReactElement): Promise<void> {
  await act(async () => {
    root.render(<View>{view}</View>)
  })
}
async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}
const node = (id: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
/** How far in the layer something is drawn in has faded. */
const opacityOf = (id: string): number => {
  const { opacity } = node(id)!.parentElement!.style
  return opacity === '' ? 1 : Number(opacity)
}
const picture = (
  state: string | undefined,
  covered: boolean
): React.ReactElement => (
  <>
    <PictureCover shown={covered} testID="cover" />
    <PictureState state={state} testID={state}>
      <Text>{state}</Text>
    </PictureState>
  </>
)

describe('What stands in a picture’s place', () => {
  beforeEach(() => {
    restores = [drawExits(), preferMotion(false)]
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    document.body.replaceChildren()
    for (const restore of restores) restore()
  })

  it('fades out as the next fades in, and out over the picture', async () => {
    await draw(picture('waiting', true))
    await draw(picture('unavailable', true))
    await wait(50)
    for (const id of ['waiting', 'unavailable'])
      expect(opacityOf(id), id).greaterThan(0).and.lessThan(1)
    expect(node('waiting')!.closest('[aria-hidden="true"]')).not.equals(null)
    await wait(300)
    expect(node('waiting')).equals(null)
    expect(opacityOf('unavailable')).equals(1)
    await draw(picture(undefined, false))
    await wait(50)
    for (const id of ['cover', 'unavailable'])
      expect(opacityOf(id), id).greaterThan(0).and.lessThan(1)
    await wait(300)
    expect(host.textContent).equals('')
    expect(node('cover')).equals(null)
  })

  it('leaves nothing behind as its page is taken away', async () => {
    await draw(picture('waiting', true))
    await draw(<Text>The next page</Text>)
    await wait(0)
    expect(host.textContent).equals('The next page')
    expect(node('cover')).equals(null)
  })
})
