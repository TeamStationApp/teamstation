import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  type ViewStyle
} from 'react-native'

import { layOutEach } from '../../test/revealDom'
import { getTheme, ThemeProvider } from '../theme/ThemeContext'
import {
  DIALOG_ROOM_REM,
  type KeptDialog,
  PickerDialog,
  useKeptDialog
} from './PickerDialog'
import { EXIT_MS, stateMotion } from './stateMotion'

let root: Root | undefined

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.innerHTML = ''
})

interface Fiber {
  type: unknown
  memoizedProps: Record<string, unknown> | null
  child: Fiber | null
  sibling: Fiber | null
  return: Fiber | null
}

/** Every component React drew under the root, by its props. */
function drawn(): Fiber[] {
  const node = document.querySelector('[data-testid="picked"]')!
  const key = Object.keys(node).find(one => one.startsWith('__reactFiber'))!
  let fiber = (node as unknown as Record<string, unknown>)[key] as Fiber
  while (fiber.return != null) fiber = fiber.return
  const all: Fiber[] = []
  const visit = (one: Fiber | null): void => {
    for (let child = one; child != null; child = child.sibling) {
      all.push(child)
      visit(child.child)
    }
  }
  visit(fiber)
  return all
}

/** The dialog, open until it is asked to close. */
function Opened(props: { maxWidthRem?: number }): React.ReactElement | null {
  const [open, setOpen] = useState(true)
  if (!open) return <Text>Closed</Text>
  return (
    <PickerDialog
      maxWidthRem={props.maxWidthRem}
      onClose={() => {
        setOpen(false)
      }}
    >
      <Text testID="picked">A calendar</Text>
    </PickerDialog>
  )
}

/** The widest the dialog is drawn, from the style it was given. */
function widest(fibers: Fiber[]): number | undefined {
  const dialog = fibers.find(
    one => one.memoizedProps?.accessibilityViewIsModal === true
  )
  const style = Object.assign(
    {},
    ...(dialog?.memoizedProps?.style as object[])
  ) as { maxWidth?: number }
  return style.maxWidth
}

async function open(maxWidthRem?: number): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <Opened maxWidthRem={maxWidthRem} />
      </ThemeProvider>
    )
    await new Promise(resolve => setTimeout(resolve, 15))
  })
}

async function close(fibers: Fiber[]): Promise<void> {
  const modal = fibers.find(
    one => typeof one.memoizedProps?.onRequestClose === 'function'
  )
  await act(async () => {
    ;(modal!.memoizedProps!.onRequestClose as () => void)()
    await new Promise(resolve => setTimeout(resolve, 15))
  })
}

describe('a dialog kept as it leaves', function () {
  it('opens once at a double tap, and afresh after a close, even one just asked', async function () {
    let dialog: KeptDialog | undefined
    const shown: Array<[number, boolean]> = []
    function Host(): null {
      dialog = useKeptDialog()
      shown.push([dialog.opening, dialog.visible])
      return null
    }
    root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () => {
      root!.render(<Host />)
    })
    const does = async (
      ...steps: Array<'handleOpen' | 'handleClose'>
    ): Promise<[number, boolean]> => {
      await act(async () => {
        for (const step of steps) dialog![step]()
      })
      return shown.at(-1)!
    }
    expect(shown.at(-1)).deep.equals([0, false])
    expect(await does('handleOpen', 'handleOpen')).deep.equals([1, true])
    expect(await does('handleOpen')).deep.equals([1, true])
    expect(await does('handleClose')).deep.equals([1, false])
    expect(await does('handleOpen')).deep.equals([2, true])
    expect(await does('handleClose', 'handleOpen')).deep.equals([3, true])
  })
})

describe('the picker dialog', function () {
  it('leaves from where it stands, though what is in it grew since it was last drawn', async function () {
    let tall = 200
    const putBack = layOutEach(() => tall)
    try {
      root = createRoot(
        document.body.appendChild(document.createElement('div'))
      )
      const render = async (visible: boolean): Promise<void> => {
        await act(async () => {
          root!.render(
            <ThemeProvider>
              <PickerDialog visible={visible} onClose={() => undefined}>
                <Text testID="picked">A calendar</Text>
              </PickerDialog>
            </ThemeProvider>
          )
        })
      }
      await render(true)
      tall = 330
      await render(false)
      const heights: string[] = []
      for (
        let at = document.querySelector<HTMLElement>('[data-testid="picked"]');
        at != null;
        at = at.parentElement
      )
        if (at.style.height !== '') heights.push(at.style.height)
      expect(heights).deep.equals(['330px'])
    } finally {
      putBack()
    }
  })

  it('rises above the keyboard, and a tap while it is up reaches what it lands on', async function () {
    await open(24)
    expect(document.body.textContent).contains('A calendar')
    const fibers = drawn()
    expect(fibers.some(one => one.type === KeyboardAvoidingView)).equals(true)
    const scroll = fibers.find(one => one.type === ScrollView)
    expect(scroll?.memoizedProps?.keyboardShouldPersistTaps).equals('handled')
    // As wide as asked, at most.
    expect(widest(fibers)).equals(getTheme().rem(24))
    // Android's Back, or Escape on the web, asks it to close.
    await close(fibers)
    expect(document.body.textContent).contains('Closed')
  })

  it('pads above the keyboard on iOS and shrinks to it on Android, whose modal window stays full height', async function () {
    const platform = Platform as { OS: string }
    const previous = platform.OS
    try {
      for (const [os, behavior] of [
        ['ios', 'padding'],
        ['android', 'height'],
        ['web', undefined]
      ] as const) {
        platform.OS = os
        await open()
        const fibers = drawn()
        const avoiding = fibers.find(one => one.type === KeyboardAvoidingView)
        expect(avoiding?.memoizedProps?.behavior, os).equals(behavior)
        await close(fibers)
        await act(async () => {
          root?.unmount()
        })
        root = undefined
        document.body.innerHTML = ''
      }
    } finally {
      platform.OS = previous
    }
  })

  it('is 28 rem wide at most unless asked otherwise', async function () {
    await open()
    const fibers = drawn()
    expect(widest(fibers)).equals(getTheme().rem(28))
    await close(fibers)
  })

  it('keeps its room inside its scroller, whose edge is the dialog’s, so no shadow is cut', async function () {
    const theme = getTheme()
    const flat = (style: unknown): Record<string, unknown> =>
      StyleSheet.flatten(style as ViewStyle) ?? {}
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    const show = async (
      props: Partial<React.ComponentProps<typeof PickerDialog>>
    ): Promise<{
      dialog: Record<string, unknown>
      scroller: Fiber | undefined
    }> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <PickerDialog
              key={JSON.stringify(props)}
              onClose={() => {}}
              {...props}
            >
              <Text testID="picked">A calendar</Text>
            </PickerDialog>
          </ThemeProvider>
        )
        await new Promise(resolve => setTimeout(resolve, 15))
      })
      const fibers = drawn()
      const dialog = fibers.find(
        one => one.memoizedProps?.accessibilityViewIsModal === true
      )
      return {
        dialog: flat(dialog?.memoizedProps?.style),
        scroller: fibers.find(one => one.type === ScrollView)
      }
    }
    const room = theme.rem(DIALOG_ROOM_REM)
    // Fading, scaling, and standing in the swap of what it holds.
    for (const props of [
      {},
      { visible: true },
      { visible: true, fades: true },
      { holds: 'one' },
      { holds: 'two' }
    ]) {
      const told = JSON.stringify(props)
      const { dialog, scroller } = await show(props)
      expect(dialog.padding, told).equals(undefined)
      expect(
        flat(scroller?.memoizedProps?.contentContainerStyle).padding,
        told
      ).equals(room)
      expect(flat(scroller?.memoizedProps?.style).flexShrink, told).equals(1)
      // The round corners cut the scroller, its scrollbar with it.
      expect(dialog.overflow, told).equals('hidden')
      expect(dialog.borderRadius, told).equals(theme.rem(theme.radiusRem))
    }
    // One that scrolls only what is in it keeps the room itself.
    for (const props of [{}, { visible: true }]) {
      const { dialog, scroller } = await show({ ...props, scrollable: false })
      expect(dialog.padding).equals(room)
      expect(dialog.overflow).equals(undefined)
      expect(scroller).equals(undefined)
    }
  })

  it('scales from its centre over a fading backdrop, and stays drawn while it leaves', async function () {
    let shut: () => void = () => undefined
    function Kept(): React.ReactElement {
      const [open, setOpen] = useState(true)
      shut = () => {
        setOpen(false)
      }
      return (
        <PickerDialog
          visible={open}
          onClose={() => {
            setOpen(false)
          }}
        >
          <Text testID="picked">A calendar</Text>
        </PickerDialog>
      )
    }
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <Kept />
        </ThemeProvider>
      )
      await new Promise(resolve => setTimeout(resolve, 15))
    })
    const dialog = drawn().find(
      one => one.memoizedProps?.accessibilityViewIsModal === true
    )
    // The body scales in and out; under Reduce Motion, which the test page
    // prefers, it fades instead.
    const name = (one: unknown): string =>
      (one as { constructor: { name: string } }).constructor.name.replace(
        /^_/,
        ''
      )
    expect(name(dialog?.memoizedProps?.entering)).equals('FadeIn')
    expect(name(dialog?.memoizedProps?.exiting)).equals('FadeOut')
    expect(name(stateMotion(false).zoomIn)).equals('ZoomIn')
    expect(name(stateMotion(false).zoomOut)).equals('ZoomOut')
    // Closing takes the body away at the tap, and the modal under it once
    // the body has had its exit.
    await act(async () => {
      shut()
      await new Promise(resolve => setTimeout(resolve, 15))
    })
    const modal = (): Fiber | undefined => {
      const found: Fiber[] = []
      const visit = (one: Fiber | null): void => {
        for (let child = one; child != null; child = child.sibling) {
          found.push(child)
          visit(child.child)
        }
      }
      const key = Object.keys(host).find(one =>
        one.startsWith('__reactContainer')
      )!
      visit((host as unknown as Record<string, Fiber>)[key])
      return found.find(
        one => typeof one.memoizedProps?.onRequestClose === 'function'
      )
    }
    expect(modal()?.memoizedProps?.visible).equals(true)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, EXIT_MS + 30))
    })
    expect(modal()?.memoizedProps?.visible).equals(false)
    expect(document.body.textContent).not.contains('A calendar')
  })
})
