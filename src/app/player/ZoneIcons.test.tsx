import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { type SharedValue, useSharedValue } from 'react-native-reanimated'

import { preferMotion } from '../../test/gameFormDom'
import { ThemeProvider } from '../theme/ThemeContext'
import { placeIcons } from './pressGrid'
import { ZoneIcons } from './ZoneIcons'

let root: Root | undefined

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.replaceChildren()
})

async function draw(element: React.ReactElement): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
  })
}

/** An icon's circle, as its style places it. */
function circle(name: string): { x: number; y: number; w: number } {
  const node = document.querySelector<HTMLElement>(
    `[data-testid="zoneIcon-${name}"]`
  )!
  return {
    x: Number.parseFloat(node.style.left),
    y: Number.parseFloat(node.style.top),
    w: Number.parseFloat(node.style.width)
  }
}

describe("the press grid's icons, drawn", function () {
  const BOX = { x: 0, y: 0, w: 800, h: 400 }

  it('draw each placed icon as what it does now', async function () {
    const icons = placeIcons(BOX, 48, [], 4, true, { x: 40, y: 40 })
    await draw(
      <ZoneIcons
        icons={icons}
        visible
        playing
        soundOff={false}
        corner="fullscreen"
      />
    )
    const sound = circle('volume_up')
    // The sound and full screen in the top corners.
    expect(sound.x + sound.w / 2).equals(40)
    expect(sound.y + sound.w / 2).equals(40)
    expect(circle('pause').x + circle('pause').w / 2).equals(400)
    expect(circle('fullscreen').x + circle('fullscreen').w / 2).equals(760)
    expect(circle('fullscreen').y + circle('fullscreen').w / 2).equals(40)
    expect(circle('replay_10').y + circle('replay_10').w / 2).equals(200)
    expect(circle('forward_10').y + circle('forward_10').w / 2).equals(200)
  })

  it('show the sound off and play while paused, and nothing in the corner without its icon', async function () {
    const icons = placeIcons(BOX, 48, [], 4, true, { x: 40, y: 40 })
    await draw(
      <ZoneIcons icons={icons} visible={false} playing={false} soundOff />
    )
    expect(circle('volume_off').w).equals(48)
    expect(circle('play_arrow').w).equals(48)
    expect(
      document.querySelector('[data-testid="zoneIcon-fullscreen"]')
    ).equals(null)
  })

  it('are drawn again only when one of them, or whether they show, changes', async function () {
    const icons = placeIcons(BOX, 48, [], 4, true, { x: 40, y: 40 })
    let draws = 0
    const counted = new Proxy(icons, {
      get: (target, key) => {
        if (key === 'map') draws += 1
        return Reflect.get(target, key) as unknown
      }
    })
    const view = (playing: boolean): React.ReactElement => (
      <ZoneIcons icons={counted} visible playing={playing} soundOff />
    )
    await draw(view(false))
    const first = draws
    await draw(view(false))
    expect(draws).equals(first)
    await draw(view(true))
    expect(draws).greaterThan(first)
  })

  describe('given how far the controls have faded', function () {
    const icons = placeIcons(BOX, 48, [], 4, true, { x: 40, y: 40 })
    let shade: SharedValue<number>
    function Shaded(props: { playing: boolean }): React.ReactElement {
      shade = useSharedValue(1)
      return (
        <ZoneIcons
          icons={icons}
          visible
          playing={props.playing}
          soundOff
          shade={shade}
        />
      )
    }
    const wait = async (ms: number): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, ms))
      })
    }
    const at = (name: string): HTMLElement | null =>
      document.querySelector<HTMLElement>(`[data-testid="zoneIcon-${name}"]`)
    let restore: () => void = () => undefined
    afterEach(function () {
      restore()
    })

    it('stand as far in as that, and turn into one another in a circle that stays', async function () {
      restore = preferMotion(false)
      await draw(<Shaded playing={false} />)
      const play = at('play_arrow')!
      const layer = play.parentElement!
      await act(async () => {
        shade.value = 0.4
      })
      await wait(40)
      expect(Number(layer.style.opacity)).closeTo(0.4, 0.01)
      await draw(<Shaded playing />)
      // The same circle, named for the new icon at once.
      expect(at('pause')).equals(play)
      expect(at('play_arrow')).equals(null)
      const drawn = (): Element[] => [...play.firstElementChild!.children]
      expect(drawn()).length(2)
      expect(drawn()[1].getAttribute('aria-hidden')).equals('true')
      await wait(300)
      expect(drawn()).length(1)
    })

    it('swap at once without it', async function () {
      restore = preferMotion(false)
      const view = (playing: boolean): React.ReactElement => (
        <ZoneIcons icons={icons} visible playing={playing} soundOff />
      )
      await draw(view(false))
      const count = (): number =>
        document.querySelectorAll('[data-testid^="zoneIcon-"] *').length
      const before = count()
      const layer = at('play_arrow')!.parentElement!
      expect(layer.style.opacity).equals('1')
      await draw(view(true))
      expect(at('pause')).not.equals(null)
      expect(count()).equals(before)
    })
  })
})
