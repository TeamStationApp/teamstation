import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'

import { copyOf, leaves, standingText } from '../../test/fadingCopy'
import { mount, press, settle, text, unmount } from '../../test/gameFormDom'
import { MapFrame, type ReadyTimer } from './MapFrame'
import { SceneShownProvider } from './sceneShown'

const READY = { type: 'teamstation:mapFrameReady' }
const point = { latitude: 40.02, longitude: -75.22 }
/** A wait the frame can answer inside, once `mount` has settled. */
const LONG_ENOUGH_TO_MOUNT = 800

const frame = (): HTMLIFrameElement | null =>
  document.querySelector<HTMLIFrameElement>('iframe[data-testid="a-map"]')

const frames = (): HTMLIFrameElement[] => [
  ...document.querySelectorAll<HTMLIFrameElement>('iframe[data-testid="a-map"]')
]

/** The box of a map not started yet. */
const heldBox = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[data-testid="a-map-held"]')

/** Longer than a copy or the panel takes to fade out. */
const FADED = 300

/** A ready wait the case runs out itself, and none of the machine's time. */
function handTimer(): {
  readyTimer: ReadyTimer
  /** How long each wait asked for, in order, ended ones included. */
  asked: number[]
  /** Runs out the waits outstanding, and says what each asked for. */
  runOut: () => Promise<number[]>
} {
  const due = new Map<() => void, number>()
  const asked: number[] = []
  return {
    asked,
    readyTimer: {
      set: (run, ms) => {
        asked.push(ms)
        due.set(run, ms)
        return run
      },
      clear: handle => {
        due.delete(handle as () => void)
      }
    },
    runOut: async () => {
      const waits = [...due]
      due.clear()
      await act(async () => {
        for (const [run] of waits) run()
      })
      return waits.map(([, ms]) => ms)
    }
  }
}

/** A map whose scene and document a case changes. */
async function changing(
  first: { shown: boolean; html?: string },
  overrides: Partial<React.ComponentProps<typeof MapFrame>> = {}
): Promise<(next: { shown?: boolean; html?: string }) => Promise<void>> {
  let change: (next: { shown?: boolean; html?: string }) => void = () =>
    undefined
  function Changing(): React.ReactElement {
    const [now, setNow] = useState({ html: '<p>A map</p>', ...first })
    change = next => {
      setNow(was => ({ ...was, ...next }))
    }
    return (
      <SceneShownProvider value={now.shown}>
        <MapFrame
          html={now.html}
          title="A map"
          testID="a-map"
          point={point}
          {...overrides}
        />
      </SceneShownProvider>
    )
  }
  await mount(<Changing />)
  return async next => {
    await act(async () => {
      change(next)
    })
  }
}

/** Counts the page's `message` listeners added while `work` runs. */
async function listenersAdded(work: () => Promise<void>): Promise<number> {
  const add = window.addEventListener.bind(window)
  let added = 0
  window.addEventListener = ((type: string, listen: EventListener) => {
    if (type === 'message') added++
    add(type, listen)
  }) as typeof window.addEventListener
  try {
    await work()
  } finally {
    window.addEventListener = add
  }
  return added
}

/** A message from `source`, as the frame's window would post it. */
function post(source: unknown, data: unknown): void {
  const event = new window.Event('message')
  Object.defineProperties(event, {
    data: { value: data },
    source: { value: source }
  })
  window.dispatchEvent(event)
}

/** What the frame on screen is sent, from here on. */
function sentTo(iframe: HTMLIFrameElement): unknown[] {
  const sent: unknown[] = []
  iframe.contentWindow!.postMessage = ((data: unknown) => {
    sent.push(data)
  }) as Window['postMessage']
  return sent
}

const shown = async (
  overrides: Partial<React.ComponentProps<typeof MapFrame>> = {}
): Promise<void> => {
  await mount(
    <MapFrame
      html="<p>A map</p>"
      title="A map"
      testID="a-map"
      point={point}
      {...overrides}
    />
  )
}

/** A frame on show leaves being hidden to its scene: it names no style of its own. */
function onShow(iframe: HTMLIFrameElement): void {
  expect(iframe.style.visibility).equals('')
  expect(iframe.style.transition).equals('')
}

describe('the map frame', () => {
  afterEach(unmount)

  it('frames its own page in a sandbox with an opaque origin', async () => {
    await shown()
    const iframe = frame()!
    expect(iframe.getAttribute('src')).equals('/mapFrame.html')
    expect(iframe.getAttribute('srcdoc')).equals(null)
    const sandbox = iframe.getAttribute('sandbox')!.split(' ')
    expect(sandbox).includes('allow-scripts')
    expect(sandbox).not.includes('allow-same-origin')
    expect(iframe.getAttribute('title')).equals('A map')
  })

  it('sends the document when its own frame is ready, to nobody else', async () => {
    await shown()
    const iframe = frame()!
    const sent = sentTo(iframe)
    post(window, READY)
    post(null, READY)
    expect(sent).deep.equals([])
    post(iframe.contentWindow, READY)
    expect(sent).deep.equals([
      { type: 'teamstation:mapDocument', html: '<p>A map</p>' }
    ])
  })

  it('passes on what else its own frame posts, and nothing from elsewhere', async () => {
    const heard: unknown[] = []
    await shown({ onMessage: data => heard.push(data) })
    const iframe = frame()!
    post(window, { type: 'other' })
    post(iframe.contentWindow, { type: 'other' })
    post(iframe.contentWindow, 'text')
    post(iframe.contentWindow, null)
    expect(heard).deep.equals([{ type: 'other' }, 'text', null])
  })

  it('shows the panel when the frame never starts, and starts a new one on Retry', async () => {
    const { readyTimer, runOut } = handTimer()
    await shown({ readyMs: 10, readyTimer })
    const first = frame()
    expect(await runOut(), 'the first frame’s wait').deep.equals([10])
    expect(frame()!.style.visibility).equals('hidden')
    expect(text()).includes('The map couldn’t load')
    expect(text()).includes('40.02000, -75.22000')
    await press('Retry')
    expect(frame()).not.equals(first)
    onShow(frame()!)
    // The panel fades out, out of reach, and then is gone.
    expect(standingText()).not.includes('The map couldn’t load')
    await settle(FADED)
    expect(text()).not.includes('The map couldn’t load')
    expect(frames()).deep.equals([frame()])
    // The new frame has a wait of its own.
    expect(await runOut(), 'the new frame’s wait').deep.equals([10])
    expect(text()).includes('The map couldn’t load')
  })

  it('keeps a slow frame loading beneath the panel, and shows it when it starts', async () => {
    await shown({ readyMs: 10 })
    const iframe = frame()!
    const sent = sentTo(iframe)
    await settle(30)
    expect(text()).includes('The map couldn’t load')
    await act(async () => {
      post(iframe.contentWindow, READY)
    })
    expect(frame()).equals(iframe)
    onShow(iframe)
    expect(standingText()).not.includes('The map couldn’t load')
    await settle(FADED)
    expect(text()).not.includes('The map couldn’t load')
    expect(sent).deep.equals([
      { type: 'teamstation:mapDocument', html: '<p>A map</p>' }
    ])
  })

  it('ends its wait once the frame is ready', async () => {
    await shown({ readyMs: LONG_ENOUGH_TO_MOUNT })
    const iframe = frame()!
    sentTo(iframe)
    post(iframe.contentWindow, READY)
    await settle(LONG_ENOUGH_TO_MOUNT + 50)
    expect(frame()).equals(iframe)
    expect(text()).not.includes('The map couldn’t load')
  })

  it('starts a new frame when its own document asks to retry, with a new wait', async () => {
    await shown({ readyMs: LONG_ENOUGH_TO_MOUNT })
    const first = frame()!
    sentTo(first)
    post(first.contentWindow, READY)
    post(window, { type: 'teamstation:mapRetry' })
    await settle(0)
    expect(frame()).equals(first)
    post(first.contentWindow, { type: 'teamstation:mapRetry' })
    await settle(0)
    expect(frame()).not.equals(first)
    await settle(LONG_ENOUGH_TO_MOUNT + 50)
    expect(text()).includes('The map couldn’t load')
  })

  it('starts a new frame, with a new wait, for a new document', async () => {
    let change: (html: string) => void = () => undefined
    function Changing(): React.ReactElement {
      const [html, setHtml] = useState('<p>A map</p>')
      change = setHtml
      return (
        <MapFrame
          html={html}
          title="A map"
          testID="a-map"
          point={point}
          readyMs={LONG_ENOUGH_TO_MOUNT}
        />
      )
    }
    await mount(<Changing />)
    const first = frame()!
    sentTo(first)
    post(first.contentWindow, READY)
    await act(async () => {
      change('<p>Another</p>')
    })
    const second = frame()!
    expect(second).not.equals(first)
    const sent = sentTo(second)
    post(second.contentWindow, READY)
    expect(sent).deep.equals([
      { type: 'teamstation:mapDocument', html: '<p>Another</p>' }
    ])
    // From the panel too: a new document is a new start.
    await act(async () => {
      change('<p>A third</p>')
    })
    await settle(LONG_ENOUGH_TO_MOUNT + 50)
    expect(text()).includes('The map couldn’t load')
    await act(async () => {
      change('<p>A fourth</p>')
    })
    expect(standingText()).not.includes('The map couldn’t load')
    // Back on a document that stalled, it is tried again.
    await act(async () => {
      change('<p>A third</p>')
    })
    expect(standingText()).not.includes('The map couldn’t load')
  })

  it('held map: keeps its space beneath another screen, and starts nothing', async () => {
    const { readyTimer, asked } = handTimer()
    const added = await listenersAdded(async () => {
      await changing({ shown: false }, { readyMs: 10, readyTimer })
    })
    expect(frame()).equals(null)
    expect(getComputedStyle(heldBox()!).height).equals('260px')
    expect(asked).deep.equals([])
    expect(added).equals(0)
  })

  it('held map: starts in its own space when the screen is first shown, its wait from then', async () => {
    const { readyTimer, asked } = handTimer()
    const change = await changing({ shown: false }, { readyMs: 10, readyTimer })
    const box = heldBox()!
    await change({ shown: true })
    const iframe = frame()!
    expect(box.contains(iframe)).equals(true)
    expect(box.isConnected).equals(true)
    expect(heldBox()).equals(null)
    // It stands at once: the map draws itself in it.
    expect(copyOf(iframe).opacity).equals(1)
    expect(asked).deep.equals([10])
    const sent = sentTo(iframe)
    post(iframe.contentWindow, READY)
    expect(sent).deep.equals([
      { type: 'teamstation:mapDocument', html: '<p>A map</p>' }
    ])
  })

  it('held map: draws the document it has when it is first shown, and none before', async () => {
    const { readyTimer, asked } = handTimer()
    const change = await changing({ shown: false }, { readyTimer })
    await change({ html: '<p>Another</p>' })
    await change({ html: '<p>The last</p>' })
    expect(frame()).equals(null)
    expect(asked).deep.equals([])
    await change({ shown: true })
    expect(frames()).lengthOf(1)
    expect(asked).lengthOf(1)
    const sent = sentTo(frame()!)
    post(frame()!.contentWindow, READY)
    expect(sent).deep.equals([
      { type: 'teamstation:mapDocument', html: '<p>The last</p>' }
    ])
  })

  it('stays as it stood when its screen is covered again', async () => {
    const { readyTimer, asked } = handTimer()
    const change = await changing({ shown: true }, { readyTimer })
    const iframe = frame()!
    const sent = sentTo(iframe)
    post(iframe.contentWindow, READY)
    onShow(iframe)
    await change({ shown: false })
    expect(frame()).equals(iframe)
    expect(heldBox()).equals(null)
    onShow(iframe)
    await change({ shown: true })
    expect(frames()).deep.equals([iframe])
    expect(asked).lengthOf(1)
    expect(sent).lengthOf(1)
  })

  it('goes on starting while its screen is covered', async () => {
    const { readyTimer, runOut } = handTimer()
    const change = await changing({ shown: true }, { readyMs: 10, readyTimer })
    const iframe = frame()!
    const sent = sentTo(iframe)
    await change({ shown: false })
    expect(await runOut()).deep.equals([10])
    expect(text()).includes('The map couldn’t load')
    await act(async () => {
      post(iframe.contentWindow, READY)
    })
    expect(sent).lengthOf(1)
    onShow(iframe)
    expect(standingText()).not.includes('The map couldn’t load')
  })

  it('fades a frame loaded again in under the old one fading out', async () => {
    const heard: unknown[] = []
    const { readyTimer, asked, runOut } = handTimer()
    const change = await changing(
      { shown: true },
      { readyMs: 10, readyTimer, onMessage: data => heard.push(data) }
    )
    const first = frame()!
    const old = first.contentWindow
    sentTo(first)
    post(old, READY)
    /** The old frame leaves over the new one, which comes in, and is gone once faded. */
    const crosses = async (was: HTMLIFrameElement): Promise<void> => {
      const next = frames().filter(iframe => iframe !== was)
      expect(next).lengthOf(1)
      expect(leaves(was), 'the old frame leaves').equals(true)
      expect(leaves(next[0]), 'the new one stays').equals(false)
      expect(copyOf(next[0]).opacity).lessThan(1)
      await settle(FADED)
      expect(frames()).deep.equals(next)
      expect(copyOf(next[0]).opacity).equals(1)
    }
    await change({ html: '<p>Another</p>' })
    // The old frame's messages are nobody's now.
    post(old, { type: 'other' })
    post(old, READY)
    expect(heard).deep.equals([])
    await crosses(first)
    // The new one is still heard after the old has let go.
    const second = frame()!
    const sent = sentTo(second)
    post(second.contentWindow, READY)
    expect(sent).deep.equals([
      { type: 'teamstation:mapDocument', html: '<p>Another</p>' }
    ])
    expect(await runOut(), 'its wait has ended').deep.equals([])
    // Retry in the document's own panel makes the same change.
    await act(async () => {
      post(second.contentWindow, { type: 'teamstation:mapRetry' })
    })
    await crosses(second)
    expect(asked).deep.equals([10, 10, 10])
  })

  it('starts a third frame for a document that comes back while its old frame fades', async () => {
    const { readyTimer, asked } = handTimer()
    const change = await changing({ shown: true }, { readyTimer })
    const first = frame()!
    sentTo(first)
    post(first.contentWindow, READY)
    await change({ html: '<p>Another</p>' })
    await change({ html: '<p>A map</p>' })
    expect(leaves(first)).equals(true)
    const third = frame()!
    expect(third).not.equals(first)
    expect(asked).lengthOf(3)
    await settle(FADED)
    expect(frames()).deep.equals([third])
    const sent = sentTo(third)
    post(third.contentWindow, READY)
    expect(sent).deep.equals([
      { type: 'teamstation:mapDocument', html: '<p>A map</p>' }
    ])
  })

  it('takes its listener and its wait away when it goes', async () => {
    const added: unknown[] = []
    const removed: unknown[] = []
    const cleared: unknown[] = []
    const addListener = window.addEventListener.bind(window)
    const removeListener = window.removeEventListener.bind(window)
    const clear = globalThis.clearTimeout
    window.addEventListener = ((type: string, listen: EventListener) => {
      if (type === 'message') added.push(listen)
      addListener(type, listen)
    }) as typeof window.addEventListener
    window.removeEventListener = ((type: string, listen: EventListener) => {
      if (type === 'message') removed.push(listen)
      removeListener(type, listen)
    }) as typeof window.removeEventListener
    globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
      cleared.push(id)
      clear(id)
    }) as typeof clearTimeout
    try {
      await shown({ readyMs: 60000 })
      expect(added).lengthOf(1)
      cleared.length = 0
      await unmount()
      expect(removed).deep.equals(added)
      expect(cleared.length).greaterThan(0)
    } finally {
      window.addEventListener = addListener
      window.removeEventListener = removeListener
      globalThis.clearTimeout = clear
    }
  })
})
