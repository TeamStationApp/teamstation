import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { View } from 'react-native'

import {
  allByTestId,
  type Box,
  byLabel,
  byTestId,
  click,
  endModalMotion,
  type MotionStage,
  motionStage,
  render,
  rerender,
  unmount,
  windowSize
} from '../../test/tessTestKit'
import { RICH_PREVIEW_HEIGHT, RichBlock } from './RichBlock'
import { RICH_POLICY } from './richDocument'
import {
  TessOverlayHost,
  TessOverlayProvider,
  type TessOverlaySlot,
  useTessOverlay
} from './TessOverlay'

const TABLE = '<table><tr><th>Team</th></tr><tr><td>Comets</td></tr></table>'

function frames(): HTMLIFrameElement[] {
  return [...document.body.querySelectorAll('iframe')]
}

/** A layer over the pane, part of the way or there, in the window. */
interface Layer {
  box: Box
  opacity: number
}

const px = (value: string): number => parseFloat(value)

/** The layers over the pane, in the order they are drawn. */
function layers(): Layer[] {
  return allByTestId('Tess overlay frame').map(({ style }) => ({
    box: {
      x: px(style.left),
      y: px(style.top),
      width: px(style.width),
      height: px(style.height)
    },
    opacity: Number(style.opacity)
  }))
}

/** Checks that a layer is between its control and the pane. */
function between(layer: Layer, control: Box, pane: Box): void {
  for (const side of ['x', 'y', 'width', 'height'] as const) {
    const [low, high] = [control[side], pane[side]].sort((a, b) => a - b)
    expect(layer.box[side], side).greaterThan(low).and.lessThan(high)
  }
  expect(layer.opacity).greaterThan(0).and.lessThan(1)
}

describe('RichBlock', function () {
  let stage: MotionStage | undefined

  afterEach(async () => {
    await unmount()
    stage?.restore()
    stage = undefined
  })

  it('previews the HTML in a sandboxed frame without scripts, under the policy', async function () {
    await render(<RichBlock html={TABLE} />)
    const card = byTestId('Tess rich block')!
    expect(getComputedStyle(card).height).equals(`${RICH_PREVIEW_HEIGHT}px`)
    const [frame] = frames()
    expect(frame.getAttribute('sandbox')).equals('')
    expect(frame.getAttribute('sandbox')).not.includes('allow-scripts')
    expect(frame.style.pointerEvents).equals('none')
    expect(frame.getAttribute('tabindex')).equals('-1')
    const source = frame.getAttribute('srcdoc')!
    expect(source).includes(`content="${RICH_POLICY}"`)
    expect(source).includes('<td>Comets</td>')
  })

  it('opens full screen on a tap, scrollable, and the X closes it', async function () {
    await render(<RichBlock html={TABLE} />)
    await click(byLabel('Open full screen'))
    const viewer = byTestId('Tess rich viewer')!
    expect(viewer).not.equals(null)
    const full = frames().find(frame => viewer.contains(frame))!
    expect(full.style.pointerEvents).equals('auto')
    expect(full.getAttribute('tabindex')).equals('0')
    expect(full.getAttribute('sandbox')).equals('')
    await click(byLabel('Close'))
    // It fades out with its page, which takes no more touches.
    expect(byTestId('Tess rich viewer')).equals(viewer)
    expect(full.style.pointerEvents).equals('none')
    expect(full.getAttribute('srcdoc')).includes('<td>Comets</td>')
    await endModalMotion()
    expect(byTestId('Tess rich viewer')).equals(null)
    expect(frames().length).equals(1)
    // Its card opens it again.
    await click(byLabel('Open full screen'))
    expect(byTestId('Tess rich viewer')).not.equals(null)
  })

  it('opens over the pane, into the overlay host, when the Shell provides one', async function () {
    stage = await motionStage()
    await render(
      <TessOverlayProvider>
        <View testID="chat">
          <RichBlock html={TABLE} />
        </View>
        <View testID="pane">
          <TessOverlayHost />
        </View>
      </TessOverlayProvider>
    )
    expect(byTestId('Tess overlay')).equals(null)
    await click(byLabel('Open full screen'))
    const overlay = byTestId('Tess overlay')!
    // Portalled into the body, a fixed layer on the pane's frame, so it is
    // above the multi-angle view, the body's other fixed layer.
    expect(overlay.parentElement).equals(document.body)
    expect(byTestId('pane')!.contains(overlay)).equals(false)
    const style = getComputedStyle(overlay)
    expect(style.position).equals('fixed')
    expect(Number(style.zIndex)).greaterThan(100)
    expect(
      overlay.querySelector('[data-testid="Tess rich viewer"]')
    ).not.equals(null)
    expect(
      byTestId('chat')!.querySelector('[data-testid="Tess rich viewer"]')
    ).equals(null)
    // The chat stays usable: its card can still be pressed.
    expect(
      byTestId('chat')!.querySelector('[aria-label="Open full screen"]')
    ).not.equals(null)
    await click(byLabel('Close'))
    await stage.advance(300)
    expect(byTestId('Tess overlay')).equals(null)
  })

  it('takes the layer down when the block leaves, and only its own', async function () {
    stage = await motionStage()
    let show = true
    const view = (): React.ReactElement => (
      <TessOverlayProvider>
        {show && <RichBlock html={TABLE} />}
        <RichBlock html="<svg></svg>" />
        <TessOverlayHost />
      </TessOverlayProvider>
    )
    await render(view())
    const [first, second] = [
      ...document.body.querySelectorAll<HTMLElement>(
        '[aria-label="Open full screen"]'
      )
    ]
    await click(first)
    await click(second)
    await stage.advance(300)
    const overlay = byTestId('Tess overlay')!
    expect(overlay.querySelector('iframe')!.getAttribute('srcdoc')).includes(
      '<svg></svg>'
    )
    show = false
    await rerender(view())
    expect(
      byTestId('Tess overlay')!.querySelector('iframe')!.getAttribute('srcdoc')
    ).includes('<svg></svg>')
  })

  it('closes the open viewer through its card when the slot is dismissed', async function () {
    stage = await motionStage()
    let slot: TessOverlaySlot | null = null
    const Reader = (): null => {
      slot = useTessOverlay()
      return null
    }
    await render(
      <TessOverlayProvider>
        <Reader />
        <RichBlock html={TABLE} />
        <TessOverlayHost />
      </TessOverlayProvider>
    )
    // Nothing open: nothing to close.
    await act(async () => {
      slot!.dismiss()
    })
    expect(byTestId('Tess overlay')).equals(null)
    await click(byLabel('Open full screen'))
    expect(byTestId('Tess overlay')).not.equals(null)
    await act(async () => {
      slot!.dismiss()
    })
    await stage.advance(300)
    expect(byTestId('Tess overlay')).equals(null)
    // The card knows it closed, so a tap opens it again.
    await click(byLabel('Open full screen'))
    expect(byTestId('Tess rich viewer')).not.equals(null)
  })
})

describe('the expanded view, as it opens and closes', function () {
  let stage: MotionStage | undefined
  let size: { restore: () => Promise<void> } | undefined
  let slot: TessOverlaySlot | null = null

  afterEach(async () => {
    await unmount()
    await size?.restore()
    size = undefined
    stage?.restore()
    stage = undefined
  })

  const PANE: Box = { x: 0, y: 0, width: 1000, height: 900 }
  const OTHER = '<table><tr><td>Demo Hawks</td></tr></table>'
  const places = new Map<string, Box>()
  /** The cards' places, by what is in them. */
  const layout = (node: HTMLElement): Box | undefined => {
    if (node.dataset.testid !== 'Tess rich block') return
    const page = node.querySelector('iframe')?.getAttribute('srcdoc') ?? ''
    for (const [words, box] of places) if (page.includes(words)) return box
  }
  const FIRST: Box = { x: 1100, y: 200, width: 280, height: 220 }
  const SECOND: Box = { x: 1100, y: 500, width: 280, height: 220 }

  const Reader = (): null => {
    slot = useTessOverlay()
    return null
  }
  const page = (
    tables: string[] = [TABLE],
    active = true
  ): React.ReactElement => (
    <TessOverlayProvider active={active}>
      <Reader />
      {tables.map((html, at) => (
        <RichBlock key={at} html={html} />
      ))}
      <TessOverlayHost />
    </TessOverlayProvider>
  )
  const open = async (at = 0): Promise<void> => {
    await click(
      document.body.querySelectorAll<HTMLElement>(
        '[aria-label="Open full screen"]'
      )[at]
    )
  }
  const start = async (reduced = false): Promise<MotionStage> => {
    places.clear()
    places.set('Comets', FIRST)
    places.set('Demo Hawks', SECOND)
    stage = await motionStage({ reduced, layout })
    size = await windowSize(PANE.width, PANE.height)
    return stage
  }
  const whole = (): void => {
    expect(layers()).deep.equals([{ box: PANE, opacity: 1 }])
  }

  it('grows from its card over the pane, and shrinks back to it on the X and on dismiss', async function () {
    const { advance } = await start()
    await render(page())
    for (const close of [
      async () => {
        await click(byLabel('Close'))
      },
      async () => {
        await act(async () => {
          slot!.dismiss()
        })
      }
    ]) {
      await open()
      await advance(48)
      between(layers()[0], FIRST, PANE)
      const layer = byTestId('Tess overlay frame')!
      expect(layer.style.pointerEvents).equals('auto')
      // The page is laid out at the pane's size from the first.
      expect((layer.firstElementChild as HTMLElement).style.width).equals(
        '1000px'
      )
      await advance(300)
      whole()
      await close()
      await advance(48)
      between(layers()[0], FIRST, PANE)
      // It takes no touches as it goes, so the page under it can.
      expect(layer.style.pointerEvents).equals('none')
      expect(layer.getAttribute('aria-hidden')).equals('true')
      await advance(300)
      expect(byTestId('Tess overlay')).equals(null)
    }
  })

  it('closes to where its card is by then, or last was once that has gone', async function () {
    const { advance } = await start()
    await render(page())
    await open()
    await advance(300)
    const moved: Box = { ...FIRST, y: 20 }
    places.set('Comets', moved)
    await click(byLabel('Close'))
    await advance(150)
    expect(layers()[0].box.y).lessThan(moved.y).and.greaterThan(0)
    await advance(300)
    await open()
    await advance(300)
    // The reply goes, and its card with it.
    await rerender(page([]))
    await advance(48)
    between(layers()[0], moved, PANE)
    await advance(300)
    expect(byTestId('Tess overlay')).equals(null)
  })

  it('turns back from where it is when opened again as it goes', async function () {
    const { advance } = await start()
    await render(page())
    await open()
    await advance(300)
    await click(byLabel('Close'))
    await advance(64)
    const going = layers()[0]
    await open()
    expect(layers()).length(1)
    await advance(16)
    const back = layers()[0]
    expect(back.box.width).greaterThan(FIRST.width).and.lessThan(PANE.width)
    expect(Math.abs(back.box.width - going.box.width)).lessThan(
      PANE.width - FIRST.width
    )
    await advance(300)
    whole()
  })

  it('draws a changed table in the same layer, moving nothing', async function () {
    const { advance } = await start()
    await render(page())
    await open()
    await advance(300)
    const layer = byTestId('Tess overlay frame')
    await rerender(page([TABLE.replace('Team', 'Side')]))
    await advance(48)
    whole()
    expect(byTestId('Tess overlay frame')).equals(layer)
    expect(layer!.querySelector('iframe')!.getAttribute('srcdoc')).includes(
      '<th>Side</th>'
    )
  })

  it('grows a second table from its own card over the first, which shrinks to its own', async function () {
    const { advance } = await start()
    await render(page([TABLE, OTHER]))
    await open(0)
    await advance(300)
    await open(1)
    await advance(48)
    const shown = allByTestId('Tess overlay').map(node => ({
      words: node.querySelector('iframe')!.getAttribute('srcdoc')!,
      above: Number(node.style.zIndex)
    }))
    const [first, second] = ['Comets', 'Demo Hawks'].map(words =>
      shown.findIndex(layer => layer.words.includes(words))
    )
    expect(layers()).length(2)
    between(layers()[first], FIRST, PANE)
    between(layers()[second], SECOND, PANE)
    expect(shown[second].above).greaterThan(shown[first].above)
    await advance(300)
    whole()
    expect(
      byTestId('Tess overlay')!.querySelector('iframe')!.getAttribute('srcdoc')
    ).includes('Demo Hawks')
    // The first knows that it closed, so its card opens it again.
    await open(0)
    await advance(300)
    whole()
    expect(
      byTestId('Tess overlay')!.querySelector('iframe')!.getAttribute('srcdoc')
    ).includes('Comets')
  })

  it('only fades where it stands with Reduce Motion on', async function () {
    const { advance } = await start(true)
    await render(page())
    const fading = (): void => {
      const [{ box, opacity }] = layers()
      expect(box).deep.equals(PANE)
      expect(opacity).greaterThan(0).and.lessThan(1)
    }
    await open()
    await advance(48)
    fading()
    await advance(300)
    await click(byLabel('Close'))
    await advance(48)
    fading()
    await advance(300)
    expect(byTestId('Tess overlay')).equals(null)
  })

  it('goes on full screen when the pane goes, and fades out from there', async function () {
    const { advance } = await start()
    await render(page())
    await open()
    await advance(300)
    await rerender(page([TABLE], false))
    await advance(300)
    expect(byTestId('Tess overlay')).equals(null)
    expect(byTestId('Tess rich viewer')).not.equals(null)
    await endModalMotion()
    await click(byLabel('Close'))
    expect(byTestId('Tess rich viewer')).not.equals(null)
    await endModalMotion()
    expect(byTestId('Tess rich viewer')).equals(null)
  })
})
