import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform, View } from 'react-native'

import { Modal } from './Modal'
import {
  createModalPresence,
  ModalPresenceProvider,
  useModalMayOpen,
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
})
