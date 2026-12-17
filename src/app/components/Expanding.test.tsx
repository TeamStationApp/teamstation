import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import { ThemeProvider } from '../theme/ThemeContext'
import { Expanding, useKept, useKeptChildren } from './Expanding'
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

/** Lets a collapse, or a grow, run to its end. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, REDUCED_MS + 80))
  })
}

/** The node drawn with `testID`, or null. */
const drawn = (id: string): HTMLElement | null =>
  document.querySelector(`[data-testid="${id}"]`)

/** Whether the node drawn with `testID` clips what it holds. */
const clip = (id: string): string => getComputedStyle(drawn(id)!).overflowY

/** The props a node's nearest component with `name` was given. */
function propsWith(node: Element, name: string): Record<string, unknown> {
  const at = Object.keys(node).find(k => k.startsWith('__reactFiber'))!
  let fiber = (node as unknown as Record<string, any>)[at]
  while (fiber != null && fiber.memoizedProps?.[name] === undefined)
    fiber = fiber.return
  return fiber.memoizedProps
}

describe('a view that grows open and collapses shut', function () {
  it('draws what the screen first shows at once, and keeps it drawn while it collapses', async function () {
    const view = (open: boolean, label: string): React.ReactElement => (
      <Expanding testID="grows" open={open} gap={10}>
        <Text>{label}</Text>
      </Expanding>
    )
    await draw(view(true, 'First'))
    expect(drawn('grows')?.textContent).eq('First')
    // Not clipped while open: a drag inside it is never cut off.
    expect(clip('grows')).not.eq('hidden')
    // It measures what it holds, to collapse from that height.
    const inner = drawn('grows')!.firstElementChild!
    const onLayout = propsWith(inner, 'onLayout').onLayout as (event: {
      nativeEvent: { layout: { height: number } }
    }) => void
    act(() => {
      onLayout({ nativeEvent: { layout: { height: 40 } } })
    })
    // Shut, it shows what it last showed while it collapses, then nothing.
    await draw(view(false, 'Second'))
    expect(drawn('grows')?.textContent).eq('First')
    expect(clip('grows')).eq('hidden')
    await settle()
    expect(drawn('grows')).eq(null)
    // Opened again, it grows in, clipped until it is open.
    await draw(view(true, 'Third'))
    expect(drawn('grows')?.textContent).eq('Third')
    expect(clip('grows')).eq('hidden')
    await settle()
    expect(clip('grows')).not.eq('hidden')
  })

  it('grows in when it is added open to what is on screen', async function () {
    await draw(
      <Expanding testID="added" open appear>
        <Text>Added</Text>
      </Expanding>
    )
    expect(clip('added')).eq('hidden')
    await settle()
    expect(clip('added')).not.eq('hidden')
  })

  it('draws nothing when it starts shut', async function () {
    await draw(
      <Expanding testID="shut" open={false}>
        <Text>Hidden</Text>
      </Expanding>
    )
    expect(drawn('shut')).eq(null)
  })
})

describe('a list that keeps what it lost while it collapses', function () {
  let seen: Array<{ key: string; open: boolean; appear: boolean }> = []
  function Listed({ items }: { items: string[] }): null {
    seen = useKept(items, item => item).map(({ key, open, appear }) => ({
      key,
      open,
      appear
    }))
    return null
  }
  const keys = (): string[] =>
    seen.map(one => one.key + (one.open ? '' : ' (leaving)'))

  it('keeps a removed item in its place, shut, until it has collapsed', async function () {
    await draw(<Listed items={['a', 'b', 'c']} />)
    expect(keys()).deep.eq(['a', 'b', 'c'])
    expect(seen.every(one => !one.appear)).eq(true)
    await draw(<Listed items={['a', 'c']} />)
    expect(keys()).deep.eq(['a', 'b (leaving)', 'c'])
    await settle()
    expect(keys()).deep.eq(['a', 'c'])
    // One added later grows in; the first taken away leaves from the top.
    await draw(<Listed items={['c', 'd']} />)
    expect(keys()).deep.eq(['a (leaving)', 'c', 'd'])
    expect(seen.find(one => one.key === 'd')?.appear).eq(true)
    // Back before it has gone, it opens again where the list puts it.
    await draw(<Listed items={['a', 'c', 'd']} />)
    expect(keys()).deep.eq(['a', 'c', 'd'])
    await settle()
    expect(keys()).deep.eq(['a', 'c', 'd'])
  })

  it('keys children by their own keys, or by place', async function () {
    let rows: string[] = []
    function Children({ children }: { children: React.ReactNode }): null {
      rows = useKeptChildren(children).map(one => one.key)
      return null
    }
    await draw(
      <Children>
        <Text key="one">One</Text>
        loose
      </Children>
    )
    expect(rows).length(2)
    expect(rows[0]).contains('one')
    expect(rows[1]).eq('1')
  })
})
