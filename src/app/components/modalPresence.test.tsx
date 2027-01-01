import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useLayoutEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform, TextInput, View } from 'react-native'

import { endModalAnimations } from '../../test/heldSheets'
import { inertTakesNoFocus } from '../../test/inertFocus'
import { weekField } from '../../test/weekDom'
import { ThemeProvider } from '../theme/ThemeContext'
import { Modal, ModalHoldContext, useHoldVisible } from './Modal'
import {
  createModalPresence,
  ModalPresenceProvider,
  useModalMayOpen,
  useModalsOpen,
  useScreenClaimed
} from './modalPresence'
import { WeekScheduleBlocks } from './WeekScheduleBlocks'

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

  it('lets a modal open at once on Android, and elsewhere only when none is up', async function () {
    const previous = Platform.OS
    const presence = createModalPresence(30)
    let may = false
    function Reader(): React.ReactElement {
      may = useModalMayOpen()
      return <View />
    }
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const leave = presence.show()
    try {
      for (const [platform, expected] of [
        ['ios', false],
        ['web', false],
        ['android', true]
      ] as const) {
        Platform.OS = platform
        await act(async () => {
          root!.render(
            <ModalPresenceProvider key={platform} presence={presence}>
              <Reader />
            </ModalPresenceProvider>
          )
        })
        expect(may, platform).eq(expected)
      }
      Platform.OS = 'ios'
      await act(async () => {
        leave()
        root!.render(
          <ModalPresenceProvider key="free" presence={presence}>
            <Reader />
          </ModalPresenceProvider>
        )
      })
      expect(may).eq(true)
    } finally {
      Platform.OS = previous
    }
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

  it('lets go of the focus and the page at once in a modal that draws its own way out, and counts until it goes', async function () {
    const presence = createModalPresence(30)
    const opener = button('opener')
    root = createRoot(document.body.appendChild(document.createElement('div')))
    const show = async (visible: boolean, leaving: boolean): Promise<void> => {
      await act(async () => {
        root!.render(
          <ModalPresenceProvider presence={presence}>
            <Modal
              transparent
              animationType="none"
              visible={visible}
              leaving={leaving}
            >
              <View tabIndex={0} testID="inside" />
            </Modal>
          </ModalPresenceProvider>
        )
      })
    }
    opener.focus()
    await show(true, false)
    const inside = document.querySelector('[data-testid="inside"]')!
    const trap = inside.closest<HTMLElement>('[aria-modal]')!.parentElement!
    expect(document.activeElement).equals(inside)
    await show(true, true)
    expect(inside.isConnected).equals(true)
    expect(document.activeElement).equals(opener)
    expect(trap.inert).equals(true)
    expect(trap.parentElement!.style.pointerEvents).equals('none')
    expect(presence.open(), 'still drawn').equals(1)
    // Opened again before it has gone, it takes both back.
    await show(true, false)
    expect(document.activeElement).equals(inside)
    expect(trap.inert).equals(false)
    expect(trap.parentElement!.style.pointerEvents).equals('')
    await show(true, true)
    await show(false, true)
    await wait(60)
    expect(inside.isConnected).equals(false)
    expect(document.activeElement).equals(opener)
    expect(presence.open()).equals(0)
  })

  it('has the opener hear that it has the focus again, as the modal hides and as it is unmounted', async function () {
    root = createRoot(document.body.appendChild(document.createElement('div')))
    const heard: string[] = []
    const show = async (visible: boolean, drawn = true): Promise<void> => {
      await act(async () => {
        root!.render(
          <>
            <TextInput
              testID="opener"
              onFocus={() => heard.push('focus')}
              onBlur={() => heard.push('blur')}
            />
            {drawn && (
              <Modal transparent animationType="fade" visible={visible}>
                <View tabIndex={0} testID="inside" />
              </Modal>
            )}
          </>
        )
      })
    }
    await show(false)
    const opener = document.querySelector<HTMLElement>(
      '[data-testid="opener"]'
    )!
    await act(async () => {
      opener.focus()
    })
    for (const drawn of [true, false]) {
      heard.length = 0
      await show(true)
      expect(heard).deep.equals(['blur'])
      await show(false, drawn)
      expect(document.activeElement).equals(opener)
      expect(heard).deep.equals(['blur', 'focus'])
    }
  })

  it('leaves the focus with what took it as a modal was unmounted', async function () {
    const [opener, other] = [button('opener'), button('other')]
    root = createRoot(document.body.appendChild(document.createElement('div')))
    opener.focus()
    await act(async () => {
      root!.render(
        <Modal transparent visible>
          <View tabIndex={0} testID="inside" />
        </Modal>
      )
    })
    function Taking(): null {
      useLayoutEffect(() => {
        other.focus()
      }, [])
      return null
    }
    await act(async () => {
      root!.render(<Taking />)
    })
    expect(document.activeElement).equals(other)
  })

  it('takes a modal that opens as another closes for that one’s own opener', async function () {
    const opener = button('opener')
    root = createRoot(document.body.appendChild(document.createElement('div')))
    const show = async (which: 'first' | 'second' | ''): Promise<void> => {
      await act(async () => {
        root!.render(
          <>
            <Modal
              transparent
              animationType="fade"
              visible={which === 'second'}
            >
              <View tabIndex={0} testID="second" />
            </Modal>
            <Modal transparent animationType="fade" visible={which === 'first'}>
              <View tabIndex={0} testID="first" />
            </Modal>
          </>
        )
      })
    }
    opener.focus()
    await show('first')
    await show('second')
    expect(document.activeElement).not.equals(opener)
    await show('')
    expect(document.activeElement).equals(opener)
  })

  it('gives a week’s field the focus so that what is typed after is kept', async function () {
    root = createRoot(document.body.appendChild(document.createElement('div')))
    const show = async (visible: boolean): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <WeekScheduleBlocks
              label="Hours"
              value={[{ weekday: 6, start: '08:00', end: '18:00' }]}
              onChange={() => undefined}
            />
            <Modal transparent animationType="fade" visible={visible}>
              <View tabIndex={0} testID="inside" />
            </Modal>
          </ThemeProvider>
        )
      })
      // Past the select-all a tick after focus.
      await wait(10)
    }
    await show(false)
    const field = weekField('Hours', 'Saturday', 'starts')
    await act(async () => {
      field.focus()
    })
    await show(true)
    expect(document.activeElement).not.equals(field)
    await show(false)
    expect(document.activeElement).equals(field)
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value'
      )!.set!.call(field, '9:30 am')
      field.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    expect(field.value).equals('9:30 am')
  })

  it('lets go of what was in a modal once it has gone', async function () {
    const host = document.body.appendChild(document.createElement('div'))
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
    const inside = document.querySelector('[data-testid="inside"]')!
    const trap = inside.closest('[aria-modal]')!.parentElement!
    expect(refsOf(host, Modal)).includes(trap)
    await played(inside)
    await show(false)
    await played(inside)
    expect(trap.isConnected).equals(false)
    expect(refsOf(host, Modal)).not.includes(trap)
  })

  /** What the refs of each `type` drawn in `host` hold. */
  function refsOf(host: Element, type: unknown): unknown[] {
    interface Hook {
      memoizedState: unknown
      next: Hook | null
    }
    interface Fiber {
      elementType: unknown
      memoizedState: Hook | null
      child: Fiber | null
      sibling: Fiber | null
    }
    const key = Object.keys(host).find(name =>
      name.startsWith('__reactContainer')
    )!
    const held: unknown[] = []
    const stack = [
      (host as unknown as Record<string, { stateNode: { current: Fiber } }>)[
        key
      ].stateNode.current
    ]
    while (stack.length > 0) {
      const { elementType, memoizedState, child, sibling } = stack.pop()!
      if (elementType === type)
        for (let hook = memoizedState; hook != null; hook = hook.next) {
          const state = hook.memoizedState as { current?: unknown } | null
          if (state != null && typeof state === 'object' && 'current' in state)
            held.push(state.current)
        }
      if (sibling != null) stack.push(sibling)
      if (child != null) stack.push(child)
    }
    return held
  }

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

  it('dismisses a modal closed with the ones over it after them on iOS, and at once elsewhere', async function () {
    const previous = Platform.OS
    const marked = (name: string): Element | null =>
      document.querySelector(`[data-testid="${name}"]`)
    // Only the top modal has a way out to wait for: the ones under it are
    // taken away as soon as they are told to go.
    const stack = (visible: boolean): React.ReactElement => (
      <Modal transparent visible={visible}>
        <View testID="bottom" />
        <Modal transparent visible={visible}>
          <View testID="middle" />
          <Modal transparent visible={visible} animationType="slide">
            <View testID="top" />
          </Modal>
        </Modal>
      </Modal>
    )
    try {
      for (const platform of ['ios', 'web'] as const) {
        Platform.OS = platform
        const presence = createModalPresence(30)
        const draw = async (visible: boolean): Promise<void> => {
          await act(async () => {
            root!.render(
              <ModalPresenceProvider key={platform} presence={presence}>
                {stack(visible)}
              </ModalPresenceProvider>
            )
          })
        }
        const host = document.createElement('div')
        document.body.append(host)
        root = createRoot(host)
        await draw(true)
        expect(marked('top'), platform).not.equals(null)
        await draw(false)
        const waits = platform === 'ios'
        expect(marked('bottom') != null, `${platform} bottom`).equals(waits)
        expect(marked('middle') != null, `${platform} middle`).equals(waits)
        await wait(400)
        expect(marked('bottom'), `${platform} bottom, after`).equals(null)
        expect(marked('middle'), `${platform} middle, after`).equals(null)
        expect(presence.open(), platform).equals(0)
        // Nothing of that closing holds up the next opening.
        await draw(true)
        expect(marked('bottom'), `${platform} again`).not.equals(null)
        await act(async () => root?.unmount())
        root = undefined
      }
    } finally {
      Platform.OS = previous
    }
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

  it('is on show only while both it and what holds it are, tells both once it has gone, and holds none inside it', async function () {
    const presence = createModalPresence(1000)
    const told: string[] = []
    const inside: boolean[] = []
    const around: boolean[] = []
    const onDismiss = (): void => {
      told.push('holder')
    }
    function Reader(props: { seen: boolean[] }): null {
      props.seen.push(useHoldVisible())
      return null
    }
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const draw = async (
      held: boolean | undefined,
      own: boolean
    ): Promise<void> => {
      await act(async () => {
        root!.render(
          <ModalPresenceProvider presence={presence}>
            <ModalHoldContext.Provider
              value={held == null ? undefined : { visible: held, onDismiss }}
            >
              <Reader seen={around} />
              <Modal
                transparent
                animationType="fade"
                visible={own}
                onDismiss={() => {
                  told.push('own')
                }}
              >
                <View testID="held" />
                <Reader seen={inside} />
              </Modal>
            </ModalHoldContext.Provider>
          </ModalPresenceProvider>
        )
      })
    }
    const drawn = (): Element | null =>
      document.querySelector('[data-testid="held"]')
    await draw(false, true)
    expect(drawn(), 'its holder is off').equals(null)
    await draw(true, false)
    expect(drawn(), 'it is off itself').equals(null)
    await draw(true, true)
    expect(drawn()).not.equals(null)
    expect(presence.open()).equals(1)
    await draw(false, true)
    expect(drawn(), 'on its way out').not.equals(null)
    expect(around.at(-1)).equals(false)
    expect(inside.at(-1), 'nothing inside is held').equals(true)
    expect(told).deep.equals([])
    await act(async () => {
      endModalAnimations()
    })
    expect(drawn()).equals(null)
    expect(told).deep.equals(['own', 'holder'])
    expect(presence.open()).equals(0)
    // With nothing holding it, its own `visible` alone decides.
    await draw(undefined, true)
    expect(drawn()).not.equals(null)
    expect(around.at(-1)).equals(true)
  })
})
