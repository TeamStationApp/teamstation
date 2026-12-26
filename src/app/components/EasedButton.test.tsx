import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { pageStill } from '../../test/pageStill'
import { Button } from './Button'
import { EasedButton } from './EasedButton'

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

const pills = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('[role="button"]')
]
const fill = (node: Element): string => getComputedStyle(node).backgroundColor
const ink = (node: Element): string =>
  getComputedStyle(node.firstElementChild!).color
/** Every fill and label colour `node` is drawn in until the page is still. */
async function colours(
  node: Element
): Promise<{ fills: Set<string>; inks: Set<string> }> {
  const fills = new Set([fill(node)])
  const inks = new Set([ink(node)])
  // Told of every frame drawn: a timer can miss them on a busy machine.
  const watch = new window.MutationObserver(() => {
    fills.add(fill(node))
    inks.add(ink(node))
  })
  watch.observe(node, { attributes: true, subtree: true })
  await pageStill()
  watch.disconnect()
  return { fills, inks }
}

describe('a button whose kind eases', function () {
  const pressed: string[] = []
  const eased = (kind: 'primary' | 'secondary'): React.ReactElement => (
    <EasedButton
      label="History"
      kind={kind}
      onPress={() => {
        pressed.push(kind)
      }}
    />
  )

  it('looks at rest as a compact Button of its kind does', async function () {
    for (const kind of ['primary', 'secondary'] as const) {
      await draw(
        <>
          <Button compact label="History" kind={kind} onPress={() => {}} />
          {eased(kind)}
        </>
      )
      await pageStill()
      const [plain, own] = pills().map(node => ({
        role: node.getAttribute('role'),
        id: node.getAttribute('data-testid'),
        words: node.textContent,
        looks: [node, node.firstElementChild!].map(part => {
          const style = getComputedStyle(part)
          return [
            'background-color',
            'border-top-left-radius',
            'box-shadow',
            'color',
            'font-family',
            'font-size',
            'font-weight',
            'height',
            'min-height',
            'padding-left',
            'padding-right'
          ].map(name => `${name}: ${style.getPropertyValue(name)}`)
        })
      }))
      expect(own, kind).deep.equals(plain)
    }
  })

  it('eases its fill and its label from one kind to the other, as the same view', async function () {
    await draw(eased('secondary'))
    const [pill] = pills()
    const was = [fill(pill), ink(pill)]
    pill.focus()
    await draw(eased('primary'))
    const { fills, inks } = await colours(pill)
    for (const end of [was[0], fill(pill)]) fills.delete(end)
    for (const end of [was[1], ink(pill)]) inks.delete(end)
    expect(fills.size, 'fills on the way').above(0)
    expect(inks.size, 'label colours on the way').above(0)
    expect(pills()).deep.equals([pill])
    expect(document.activeElement).equals(pill)
    const now = [fill(pill), ink(pill)]
    expect(now[0]).not.equals(was[0])
    expect(now[1]).not.equals(was[1])
    await draw(eased('secondary'))
    await pageStill()
    expect([fill(pill), ink(pill)]).deep.equals(was)
  })

  it('takes a press while it eases', async function () {
    pressed.length = 0
    await draw(eased('secondary'))
    await draw(eased('primary'))
    await act(async () => {
      pills()[0].click()
    })
    expect(pressed).deep.equals(['primary'])
  })

  it('eases to its pressed fill and back', async function () {
    await draw(eased('secondary'))
    const [pill] = pills()
    const was = fill(pill)
    const send = async (type: string): Promise<void> => {
      await act(async () => {
        pill.dispatchEvent(
          new window.MouseEvent(type, { bubbles: true, button: 0 })
        )
        // A press shows a moment after the finger is down.
        await new Promise(resolve => setTimeout(resolve, 80))
      })
      await pageStill()
    }
    await send('mousedown')
    expect(fill(pill)).not.equals(was)
    await send('mouseup')
    expect(fill(pill)).equals(was)
  })
})
