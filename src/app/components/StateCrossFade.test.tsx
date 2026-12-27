import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform, Text } from 'react-native'

import { steadily } from '../../test/steadyClock'
import { ThemeProvider } from '../theme/ThemeContext'
import { FadeTogether, StateCrossFade } from './StateCrossFade'
import { REDUCED_MS } from './stateMotion'

let root: Root | undefined

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.innerHTML = ''
})

async function draw(node: React.ReactElement): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(<ThemeProvider>{node}</ThemeProvider>)
    await new Promise(resolve => setTimeout(resolve, 15))
  })
}

/** Lets the leaving layer finish and go. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, REDUCED_MS + 80))
  })
}

/** The layers drawn, by their test ids, in the order they are drawn. */
const layers = (): string[] =>
  [...document.querySelectorAll('[data-testid^="layer-"]')].map(n =>
    n.getAttribute('data-testid')!
  )

const layer = (id: string): HTMLElement =>
  document.querySelector(`[data-testid="layer-${id}"]`)!

/** How solid a layer is drawn. */
const solid = (id: string): number => {
  const { opacity } = layer(id).style
  return opacity === '' ? 1 : Number(opacity)
}

/** How solid a layer is, a look every 16 ms for `ms`. */
async function looks(id: string, ms: number): Promise<number[]> {
  const seen: number[] = []
  for (let passed = 0; passed < ms; passed += 16) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 16))
    })
    seen.push(solid(id))
  }
  return seen
}
const partWay = (opacity: number): boolean => opacity > 0.02 && opacity < 0.95

const view = (id: string, label: string, fill = false): React.ReactElement => (
  <StateCrossFade id={id} fill={fill} layerTestID={key => 'layer-' + key}>
    <Text>{label}</Text>
  </StateCrossFade>
)

describe('a view that cross-fades in place when what it shows changes', function () {
  it('draws one layer, in the flow, and keeps it the same view while its content changes', async function () {
    await draw(view('a', 'One'))
    expect(layers()).deep.eq(['layer-a'])
    const first = layer('a')
    expect(getComputedStyle(first).position).not.eq('absolute')
    await draw(view('a', 'One again'))
    expect(layer('a')).eq(first)
    expect(first.textContent).eq('One again')
  })

  it(
    'lays the old content over the new from the top, unseen by touch and by assistive tech, and lets it go after the fade',
    steadily(async function () {
      await draw(view('a', 'One'))
      const old = layer('a')
      await draw(view('b', 'Two'))
      // The old layer is the same view, kept where it was, now over the new.
      expect(layers()).deep.eq(['layer-a', 'layer-b'])
      expect(layer('a')).eq(old)
      expect(old.textContent).eq('One')
      const style = getComputedStyle(old)
      expect(style.position).eq('absolute')
      expect(style.top).eq('0px')
      expect(style.pointerEvents).eq('none')
      expect(old.getAttribute('aria-hidden')).eq('true')
      expect(getComputedStyle(layer('b')).position).not.eq('absolute')
      expect(layer('b').textContent).eq('Two')
      expect((await looks('a', 48)).some(partWay)).eq(true)
      await settle()
      expect(layers()).deep.eq(['layer-b'])
    })
  )

  it(
    'takes back a layer that is still leaving when its id returns, in its place',
    steadily(async function () {
      await draw(view('a', 'One'))
      const old = layer('a')
      await draw(view('b', 'Two'))
      await draw(view('a', 'One back'))
      // b, which never showed, may go at once; a is the same view again.
      expect(layers()[0]).eq('layer-a')
      expect(layer('a')).eq(old)
      expect(getComputedStyle(old).position).not.eq('absolute')
      expect(old.textContent).eq('One back')
      await settle()
      expect(layers()).deep.eq(['layer-a'])
    })
  )

  it(
    'fades a new layer in once its layout holds still, the first id too when it comes back after it went',
    steadily(async function () {
      await draw(view('a', 'One'))
      // What the screen first draws shows at once.
      expect(solid('a')).eq(1)
      await draw(view('b', 'Two'))
      // Not yet: it waits for its layout to hold still.
      expect(solid('b')).eq(0)
      expect((await looks('b', 400)).some(partWay)).eq(true)
      expect(solid('b')).eq(1)
      await draw(view('a', 'One again'))
      expect(solid('a')).eq(0)
      expect((await looks('a', 400)).some(partWay)).eq(true)
      expect(solid('a')).eq(1)
    })
  )

  it('on iOS, stands a page that fills it at once, under the old one fading out', async function () {
    const os = Platform.OS
    Platform.OS = 'ios'
    try {
      // Glass made in a page that is transparent is never drawn.
      await draw(view('loading', 'Loading…', true))
      await draw(view('page', 'Page', true))
      expect(layer('page').style.opacity).eq('1')
      expect(layer('loading').getAttribute('aria-hidden')).eq('true')
      expect(getComputedStyle(layer('loading')).zIndex).eq('1')
      await settle()
      await settle()
      expect(layers()).deep.eq(['layer-page'])
      expect(layer('page').style.opacity).eq('1')
      // What does not fill it still fades in.
      await draw(view('page', 'Words'))
      await draw(view('other', 'Other words'))
      expect(layer('other').style.opacity).eq('0')
    } finally {
      Platform.OS = os
    }
  })

  it('shows every fade part-way on a page whose frames are as slow as the fade is long', async function () {
    const shown = (id: string): number | undefined => {
      const node = document.querySelector<HTMLElement>(
        `[data-testid="layer-${id}"]`
      )
      return node == null ? undefined : Number(node.style.opacity)
    }
    await draw(view('a', 'One'))
    await settle()
    const seen: Record<string, number[]> = { a: [], b: [] }
    let sampling = true
    const sample = (): void => {
      if (!sampling) return
      for (const id of ['a', 'b']) {
        const now = shown(id)
        if (now != null && !Number.isNaN(now)) seen[id].push(now)
      }
      // The whole fade's time goes by before the next frame.
      const until = performance.now() + REDUCED_MS
      while (performance.now() < until);
      requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
    await draw(view('b', 'Two'))
    for (let tries = 0; tries < 40 && shown('b') !== 1; tries++) await settle()
    sampling = false
    expect(layers()).deep.eq(['layer-b'])
    expect(shown('b')).eq(1)
    const partWay = (n: number): boolean => n > 0.02 && n < 0.95
    expect(seen.a.some(partWay), 'the old faded: ' + seen.a.join()).eq(true)
    expect(seen.b.some(partWay), 'the new faded: ' + seen.b.join()).eq(true)
  })

  it(
    'with `sequential`, fades the old content out in the flow first, and only then draws the new',
    steadily(async function () {
      const step = (id: string, label: string): React.ReactElement => (
        <StateCrossFade id={id} sequential layerTestID={key => 'layer-' + key}>
          <Text>{label}</Text>
        </StateCrossFade>
      )
      await draw(step('a', 'One'))
      await draw(step('b', 'Two'))
      // Still the old content, as it was, in the flow, while it fades out.
      expect(layers()).deep.eq(['layer-a'])
      expect(layer('a').textContent).eq('One')
      expect(getComputedStyle(layer('a')).position).not.eq('absolute')
      expect(layer('a').getAttribute('aria-hidden')).eq('true')
      expect((await looks('a', 48)).some(partWay)).eq(true)
      await settle()
      expect(layers()).deep.eq(['layer-b'])
      expect(layer('b').textContent).eq('Two')
      // Once it has faded in, and then is asked back before it has gone: the
      // same layer fades back in.
      expect((await looks('b', 400)).some(partWay)).eq(true)
      expect(solid('b')).eq(1)
      await draw(step('c', 'Three'))
      const three = layer('b')
      await draw(step('b', 'Two again'))
      expect(layers()).deep.eq(['layer-b'])
      expect(layer('b')).eq(three)
      expect(layer('b').getAttribute('aria-hidden')).not.eq('true')
      // It had not gone, so it shows the new words at once.
      expect(layer('b').textContent).eq('Two again')
      await settle()
      await settle()
      expect(layers()).deep.eq(['layer-b'])
      expect(layer('b').textContent).eq('Two again')
      expect(solid('b')).eq(1)
    })
  )

  it(
    'with `sequential`, says which id its layer holds as each is drawn, the new one only once the old has faded out',
    steadily(async function () {
      const said: string[] = []
      const sequence = (id: string): React.ReactElement => (
        <StateCrossFade
          id={id}
          sequential
          onShown={drawn => {
            said.push(drawn)
          }}
        >
          <Text>{id}</Text>
        </StateCrossFade>
      )
      await draw(sequence('a'))
      expect(said).deep.eq(['a'])
      await draw(sequence('b'))
      expect(said).deep.eq(['a'])
      await settle()
      expect(said).deep.eq(['a', 'b'])
      // The same id again is nothing new.
      await draw(sequence('b'))
      await settle()
      expect(said).deep.eq(['a', 'b'])
    })
  )

  it(
    'with `sequential`, swaps its content in the layer that stays, so what the two share keeps its view and its focus',
    steadily(async function () {
      const list = (id: string, names: string[]): React.ReactElement => (
        <StateCrossFade id={id} sequential layerTestID={() => 'layer-only'}>
          <button id="heading">{id}</button>
          {names.map(name => (
            <Text key={name} testID={'row-' + name}>
              {name}
            </Text>
          ))}
        </StateCrossFade>
      )
      const row = (name: string): HTMLElement | null =>
        document.querySelector(`[data-testid="row-${name}"]`)
      const names = ['Ann', 'Bo', 'Cy']
      await draw(list('up', names))
      const only = layer('only')
      const rows = names.map(row)
      document.getElementById('heading')!.focus()
      await draw(list('down', [...names].reverse()))
      // Still the old order, fading out.
      expect(only.textContent).eq('upAnnBoCy')
      let least = 1
      let faded = false
      for (let tries = 0; tries < 40; tries++) {
        least = Math.min(least, Number(only.style.opacity))
        faded ||= partWay(Number(only.style.opacity))
        if (only.textContent === 'downCyBoAnn' && only.style.opacity === '1')
          break
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 20))
        })
      }
      expect(only.textContent).eq('downCyBoAnn')
      expect(only.style.opacity).eq('1')
      expect(least, 'it went unseen between the two').lessThan(0.05)
      expect(faded, 'it faded, rather than went at once').eq(true)
      expect(layer('only')).eq(only)
      expect(names.map(row)).deep.eq(rows)
      expect(document.activeElement?.id).eq('heading')
      // A search that leaves a row out drops that row alone.
      await draw(list('search', ['Bo']))
      await settle()
      await settle()
      expect(row('Bo')).eq(rows[1])
      expect(row('Ann')).eq(null)
    })
  )

  it(
    'with `sequential`, never switches off on a phone what leaves in its place: iOS would take the focus, and the keyboard, from a field in it',
    steadily(async function () {
      const os = Platform.OS
      try {
        for (const platform of ['web', 'ios', 'android'] as const) {
          Platform.OS = platform
          const step = (id: string): React.ReactElement => (
            <StateCrossFade
              key={platform}
              id={id}
              sequential
              layerTestID={() => 'layer-only'}
            >
              <Text>{id}</Text>
            </StateCrossFade>
          )
          await draw(step('address'))
          await draw(step('code'))
          const leaving = layer('only')
          expect(leaving.textContent).eq('address')
          expect(leaving.getAttribute('aria-hidden')).eq('true')
          expect(leaving.style.pointerEvents === 'none', platform).eq(
            platform === 'web'
          )
          await settle()
          await settle()
        }
      } finally {
        Platform.OS = os
      }
    })
  )

  it(
    'keeps a layer that leaves on top within itself, so a phone never moves a field beside it, and its keyboard stays',
    steadily(async function () {
      const os = Platform.OS
      try {
        for (const [platform, props] of [
          ['ios', { fill: true }],
          ['android', { fill: true }],
          ['ios', { glass: true }]
        ] as const) {
          Platform.OS = platform
          const list = (id: string): React.ReactElement => (
            <StateCrossFade
              key={platform + Object.keys(props)[0]}
              id={id}
              testID="layer-wrapper"
              layerTestID={key => 'layer-' + key}
              {...props}
            >
              <Text>{id}</Text>
            </StateCrossFade>
          )
          await draw(list('players'))
          await draw(list('none'))
          expect(layer('players').style.zIndex, platform).eq('1')
          expect(layer('wrapper').style.zIndex, platform).eq('0')
          await settle()
          await settle()
        }
      } finally {
        Platform.OS = os
      }
    })
  )

  it('in a `FadeTogether`, fades in what changed at once at once, whichever lays out last', async function () {
    const pair = (id: string): React.ReactElement => (
      <FadeTogether>
        {['head', 'rows'].map(part => (
          <StateCrossFade
            key={part}
            id={id}
            layerTestID={key => `layer-${part}-${key}`}
          >
            <Text>{part + ' ' + id}</Text>
          </StateCrossFade>
        ))}
      </FadeTogether>
    )
    const shown = (part: string): number =>
      Number(layer(part + '-b').style.opacity)
    await draw(pair('a'))
    await draw(pair('b'))
    // The rows keep laying out after the heading holds still.
    const node = layer('rows-b')
    const at = Object.keys(node).find(k => k.startsWith('__reactFiber'))!
    let fiber = (node as unknown as Record<string, any>)[at]
    while (fiber.memoizedProps?.onLayout === undefined) fiber = fiber.return
    const pairs: Array<[number, number]> = []
    for (let step = 0; step < 24; step++) {
      await act(async () => {
        if (step < 4)
          fiber.memoizedProps.onLayout({
            nativeEvent: { layout: { width: 10 + step, height: 10 } }
          })
        await new Promise(resolve => setTimeout(resolve, 20))
      })
      pairs.push([shown('head'), shown('rows')])
    }
    expect(pairs[0]).deep.eq([0, 0])
    // The test page times each frame callback apart, by less than a hundredth
    // of the fade; a frame apart would be a fifth or more.
    for (const [head, rows] of pairs) expect(head).closeTo(rows, 0.05)
    expect(pairs.at(-1)).deep.eq([1, 1])
  })

  for (const platform of ['ios', 'android', 'web'] as const)
    for (const glass of [true, false])
      it(`${glass ? 'with' : 'without'} \`glass\` on ${platform}, ${glass && platform === 'ios' ? 'shows the new layer at once, the old one fading out over it' : 'fades the new layer in as ever'}`, async function () {
        const previous = Platform.OS
        const page = (id: string): React.ReactElement => (
          <StateCrossFade id={id} glass={glass} layerTestID={k => 'layer-' + k}>
            <Text>{id}</Text>
          </StateCrossFade>
        )
        try {
          Platform.OS = platform
          await draw(page('a'))
          await draw(page('b'))
          const stands = glass && platform === 'ios'
          expect(Number(layer('b').style.opacity)).eq(stands ? 1 : 0)
          expect(layer('a').style.zIndex).eq(stands ? '1' : '')
          expect(getComputedStyle(layer('a')).position).eq('absolute')
          await settle()
          await settle()
          expect(layers()).deep.eq(['layer-b'])
          expect(Number(layer('b').style.opacity)).eq(1)
        } finally {
          Platform.OS = previous
        }
      })

  it('fills a flex body, the leaving layer covering it whole', async function () {
    await draw(view('a', 'One', true))
    expect(getComputedStyle(layer('a')).flexGrow).eq('1')
    await draw(view('b', 'Two', true))
    const style = getComputedStyle(layer('a'))
    expect(style.position).eq('absolute')
    expect(style.bottom).eq('0px')
    expect(getComputedStyle(layer('b')).flexGrow).eq('1')
  })
})
