import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { TextInput, View } from 'react-native'

import { Modal } from './Modal'
import {
  createModalPresence,
  ModalPresenceProvider,
  useModalsOpen,
  useScreenClaimed
} from './modalPresence'

let root: Root | undefined

const wait = async (ms: number): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

describe('the count of modals on show', function () {
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = undefined
    document.body.innerHTML = ''
  })

  it('re-renders the screen that opens a modal and what reads the count, never the shell', async function () {
    const presence = createModalPresence(30)
    const renders = { shell: 0, sibling: 0, reader: 0, claimReader: 0 }
    const read: number[] = []
    let open!: (shown: boolean) => void
    function Screen(): React.ReactElement {
      const [shown, setShown] = useState(false)
      open = setShown
      return (
        <>
          {shown && (
            <Modal transparent visible>
              <View />
            </Modal>
          )}
        </>
      )
    }
    function Sibling(): React.ReactElement {
      renders.sibling++
      return <View />
    }
    function Reader(): React.ReactElement {
      renders.reader++
      read.push(useModalsOpen())
      return <View />
    }
    function ClaimReader(): React.ReactElement {
      renders.claimReader++
      useScreenClaimed()
      return <View />
    }
    function Shell(): React.ReactElement {
      renders.shell++
      return (
        <ModalPresenceProvider presence={presence}>
          <Screen />
          <Sibling />
          <Reader />
          <ClaimReader />
        </ModalPresenceProvider>
      )
    }
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(<Shell />)
    })
    const before = { ...renders }
    await act(async () => {
      open(true)
    })
    expect(presence.open()).equals(1)
    expect(read.at(-1), 'the reader sees it').equals(1)
    expect(renders.shell, 'the shell').equals(before.shell)
    expect(renders.sibling, 'a screen beside it').equals(before.sibling)
    expect(renders.claimReader, 'nothing claimed').equals(before.claimReader)
    await act(async () => {
      open(false)
    })
    expect(presence.open(), 'gone, still dismissing').equals(1)
    await wait(60)
    expect(presence.open()).equals(0)
    expect(read.at(-1)).equals(0)
    expect(renders.shell).equals(before.shell)
    expect(renders.sibling).equals(before.sibling)
  })

  it('holds the others while one claims the screen, until it has finished going', async function () {
    const presence = createModalPresence(30)
    let set!: (next: { claim: boolean; other: boolean }) => void
    function Screens(): React.ReactElement {
      const [shown, setShown] = useState({ claim: true, other: false })
      set = setShown
      return (
        <>
          {shown.claim && (
            <Modal transparent visible claims testID="claiming">
              <View />
            </Modal>
          )}
          {shown.other && (
            <Modal transparent visible>
              <View testID="other" />
            </Modal>
          )}
        </>
      )
    }
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ModalPresenceProvider presence={presence}>
          <Screens />
        </ModalPresenceProvider>
      )
    })
    const other = (): Element | null =>
      document.querySelector('[data-testid="other"]')
    await act(async () => {
      set({ claim: true, other: true })
    })
    expect(presence.claimed()).equals(true)
    expect(other(), 'waits for the claim').equals(null)
    expect(presence.open(), 'not counted meanwhile').equals(0)
    await act(async () => {
      set({ claim: false, other: true })
    })
    expect(presence.claimed(), 'still going').equals(true)
    expect(other()).equals(null)
    await wait(60)
    expect(presence.claimed()).equals(false)
    expect(other()).not.equals(null)
    expect(presence.open()).equals(1)
  })

  let undoFocus: () => void
  beforeEach(() => {
    undoFocus = inertTakesNoFocus()
  })
  afterEach(() => {
    undoFocus()
  })
  /** Nothing inert takes the focus, as in a browser; jsdom lets it. */
  function inertTakesNoFocus(): () => void {
    const own = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'focus')!
    HTMLElement.prototype.focus = function (this: HTMLElement, options) {
      const inert = (node: HTMLElement | null): boolean =>
        node != null && (node.inert || inert(node.parentElement))
      if (!inert(this)) (own.value as typeof this.focus).call(this, options)
    }
    return () => {
      Object.defineProperty(HTMLElement.prototype, 'focus', own)
    }
  }

  it('gives the focus back as a modal starts to leave, without scrolling to it', async function () {
    const host = document.createElement('div')
    const opener = document.createElement('button')
    document.body.append(opener, host)
    const given: unknown[] = []
    const focus = opener.focus.bind(opener)
    opener.focus = options => {
      given.push(options)
      focus(options)
    }
    focus()
    root = createRoot(host)
    const show = async (visible: boolean): Promise<void> => {
      await act(async () => {
        root!.render(
          <Modal transparent animationType="fade" visible={visible}>
            <View tabIndex={0} testID="inside" />
          </Modal>
        )
      })
    }
    await show(true)
    await act(async () => {
      document.querySelector<HTMLElement>('[data-testid="inside"]')!.focus()
    })
    expect(document.activeElement).not.equals(opener)
    expect(given).deep.equals([])
    await show(false)
    const inside = document.querySelector('[data-testid="inside"]')!
    expect(given).deep.equals([{ preventScroll: true }])
    expect(document.activeElement).equals(opener)
    // Leaving, it can't take the focus back.
    const leaving = inside.closest<HTMLElement>('[aria-modal]')!.parentElement!
    expect(leaving.inert).equals(true)
    // What is pressed meanwhile keeps the focus once the modal has gone.
    const pressed = document.createElement('button')
    document.body.append(pressed)
    pressed.focus()
    await act(async () => {
      // React listens for the second where the page has no AnimationEvent.
      for (const type of ['animationend', 'webkitAnimationEnd'])
        leaving.parentElement!.dispatchEvent(
          new document.defaultView!.Event(type, { bubbles: true })
        )
    })
    expect(document.querySelector('[data-testid="inside"]')).equals(null)
    expect(given).deep.equals([{ preventScroll: true }])
    expect(document.activeElement).equals(pressed)
    // Only that once: the opener takes the focus again after it.
    opener.focus()
    expect(document.activeElement).equals(opener)
  })

  it('takes a modal shown again before it has gone, and gives the focus back at an unmount', async function () {
    const host = document.createElement('div')
    const opener = document.createElement('button')
    document.body.append(opener, host)
    opener.focus()
    root = createRoot(host)
    const show = async (visible: boolean): Promise<void> => {
      await act(async () => {
        root!.render(
          <Modal transparent animationType="fade" visible={visible}>
            <View tabIndex={0} testID="inside" />
          </Modal>
        )
      })
    }
    await show(true)
    await show(false)
    await show(true)
    const inside = document.querySelector<HTMLElement>(
      '[data-testid="inside"]'
    )!
    expect(
      inside.closest<HTMLElement>('[aria-modal]')!.parentElement!.inert
    ).equals(false)
    inside.focus()
    await act(async () => {
      root!.render(null)
    })
    expect(document.activeElement).equals(opener)
    opener.blur()
    opener.focus()
    expect(document.activeElement).equals(opener)
  })

  /** The animation of the modal around `node`, in or out, ends. */
  async function played(node: Element): Promise<void> {
    const box = node.closest('[aria-modal]')!.parentElement!.parentElement!
    await act(async () => {
      for (const type of ['animationend', 'webkitAnimationEnd'])
        box.dispatchEvent(new window.Event(type, { bubbles: true }))
    })
  }
  const button = (name: string): HTMLButtonElement => {
    const node = document.createElement('button')
    node.textContent = name
    document.body.append(node)
    return node
  }

  it('takes the focus into a modal shown again from another opener before it has gone, and gives it back to that one', async function () {
    const [first, second, host] = [
      button('first'),
      button('second'),
      document.body.appendChild(document.createElement('div'))
    ]
    root = createRoot(host)
    const show = async (visible: boolean): Promise<void> => {
      await act(async () => {
        root!.render(
          <Modal transparent animationType="fade" visible={visible}>
            <View tabIndex={0} testID="inside" />
          </Modal>
        )
      })
    }
    const inside = (): Element =>
      document.querySelector('[data-testid="inside"]')!
    first.focus()
    await show(true)
    await played(inside())
    expect(document.activeElement).equals(inside())
    await show(false)
    expect(document.activeElement).equals(first)
    second.focus()
    expect(document.activeElement).equals(second)
    await show(true)
    expect(document.activeElement).equals(inside())
    await played(inside())
    await show(false)
    expect(document.activeElement).equals(second)
    await played(inside())
    expect(document.querySelector('[data-testid="inside"]')).equals(null)
    expect(document.activeElement).equals(second)
  })

  it('leaves the focus in a modal opened over another, and gives it back to the control that opened it', async function () {
    root = createRoot(document.body.appendChild(document.createElement('div')))
    const show = async (over: boolean): Promise<void> => {
      await act(async () => {
        root!.render(
          <>
            <Modal transparent animationType="fade" visible>
              <View tabIndex={0} testID="under-first" />
              <View tabIndex={0} testID="opener" />
            </Modal>
            <Modal transparent animationType="fade" visible={over}>
              <View tabIndex={0} testID="over" />
            </Modal>
          </>
        )
      })
    }
    const node = (id: string): HTMLElement =>
      document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
    await show(false)
    await played(node('opener'))
    node('opener').focus()
    await show(true)
    // Not back in the one under it while this one still opens.
    expect(
      node('opener').closest('[aria-modal]')!.contains(document.activeElement)
    ).equals(false)
    await played(node('over'))
    expect(document.activeElement).equals(node('over'))
    await show(false)
    expect(document.activeElement).equals(node('opener'))
    await played(node('over'))
    expect(node('over')).equals(null)
    expect(document.activeElement).equals(node('opener'))
  })

  it('leaves the focus to a field that took it as the modal was drawn', async function () {
    const opener = button('opener')
    opener.focus()
    root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () => {
      root!.render(
        <Modal transparent visible>
          <TextInput autoFocus testID="field" />
        </Modal>
      )
    })
    expect(document.activeElement).equals(
      document.querySelector('[data-testid="field"]')
    )
  })

  it('counts nothing outside the shell', async function () {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const read: number[] = []
    function Reader(): React.ReactElement {
      read.push(useModalsOpen())
      return (
        <Modal transparent visible>
          <View testID="alone" />
        </Modal>
      )
    }
    await act(async () => {
      root!.render(<Reader />)
    })
    expect(document.querySelector('[data-testid="alone"]')).not.equals(null)
    expect(read.at(-1)).equals(0)
  })
})
