import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import {
  endModalAnimations,
  onPlatform,
  preferMotion,
  restoreMotion
} from '../../test/heldSheets'
import { onSteadyClock } from '../../test/steadyClock'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { useMotionPreference } from '../components/useMotionPreference'
import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import {
  type DecisionContent,
  DecisionOption,
  ScoringDecisionSheet
} from './ScoringDecisionSheet'
import { ScoringSheet } from './ScoringSheet'
import { HeldSheet } from './useHeldSheet'

let root: Root | undefined
let putBack: (() => void) | undefined
let presence = createModalPresence()

function Settling(): null {
  useMotionPreference()
  return null
}

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

async function draw(view: React.ReactNode, ms = 1000): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    presence = createModalPresence(ms)
    await act(async () => {
      root!.render(<Settling />)
    })
    await wait(0)
  }
  await act(async () => {
    root!.render(
      <ModalPresenceProvider presence={presence}>
        <ThemeProvider>{view}</ThemeProvider>
      </ModalPresenceProvider>
    )
  })
}

const node = (label: string): HTMLElement | null =>
  document.querySelector(`[aria-label="${label}"]`)
const css = (element: Element): CSSStyleDeclaration =>
  window.getComputedStyle(element)
const sheet = (): HTMLElement =>
  document.querySelector('[data-testid="Scoring sheet"]')!

async function press(label: string): Promise<void> {
  expect(node(label), label).not.equals(null)
  await act(async () => {
    node(label)!.click()
  })
}

const chosen: string[] = []

function question(key: string, options: string[]): DecisionContent {
  return {
    key,
    title: `Question ${key}`,
    onClose: () => {
      chosen.push('close')
    },
    children: options.map(option => (
      <DecisionOption
        key={option}
        label={option}
        onPress={() => {
          chosen.push(option)
        }}
      />
    ))
  }
}

afterEach(async function () {
  await act(async () => root?.unmount())
  root = undefined
  putBack?.()
  putBack = undefined
  restoreMotion()
  chosen.length = 0
  document.body.innerHTML = ''
})

describe('the decision sheet', function () {
  beforeEach(function () {
    preferMotion(false)
  })

  it('stands its options a rem apart, in at most 80% of the screen', async function () {
    await draw(<ScoringDecisionSheet content={question('one', ['A', 'B'])} />)
    expect(css(sheet()).maxHeight).equals('80%')
    expect(css(node('A')!.parentElement!).gap).equals('16px')
    expect(node('B')!.parentElement).equals(node('A')!.parentElement)
    expect(document.body.textContent).includes('Question one')
    await press('A')
    await press('Cancel')
    await press('Dismiss sheet')
    expect(chosen).deep.equals(['A', 'close', 'close'])
  })

  it('swaps the options and the title of a new question in the open sheet', async function () {
    await draw(<ScoringDecisionSheet content={question('one', ['A'])} />)
    const open = sheet()
    await draw(<ScoringDecisionSheet content={question('two', ['B'])} />)
    expect(sheet(), 'the same sheet').equals(open)
    // The first question fades out over the second, answering nothing.
    const layer = (label: string): HTMLElement => node(label)!.parentElement!
    expect(layer('A').style.position).equals('absolute')
    expect(css(layer('A')).pointerEvents).equals('none')
    expect(Number(layer('B').style.opacity)).lessThan(1)
    await press('A')
    expect(chosen).deep.equals([])
    await press('B')
    expect(chosen).deep.equals(['B'])
    await wait(300)
    expect(Number(layer('B').style.opacity)).equals(1)
    expect(node('A')).equals(null)
    expect(open.textContent).includes('Question two')
    expect(open.textContent).not.includes('Question one')
  })

  it('shows why a choice was refused above the options, and takes it away', async function () {
    const content = question('one', ['A'])
    await draw(<ScoringDecisionSheet content={content} />)
    await draw(<ScoringDecisionSheet content={content} problem="Try again" />)
    const alert = sheet().querySelector('[role="alert"]')!
    expect(alert.textContent).equals('Try again')
    expect(
      alert.compareDocumentPosition(node('A')!) &
        window.Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    await draw(<ScoringDecisionSheet content={content} />)
    await wait(350)
    expect(sheet().querySelector('[role="alert"]')).equals(null)
  })

  it('leaves drawn as it was, taking no taps, and is then gone', async function () {
    await draw(<ScoringDecisionSheet content={question('one', ['A'])} />)
    await draw(<ScoringDecisionSheet content={null} />)
    expect(node('A'), 'on its way out').not.equals(null)
    await press('A')
    await press('Cancel')
    await press('Dismiss sheet')
    expect(chosen).deep.equals([])
    await act(async () => {
      endModalAnimations()
    })
    expect(node('A')).equals(null)
    expect(sheet()).equals(null)
  })

  it('slides', async function () {
    preferMotion(false)
    await draw(<ScoringDecisionSheet content={question('one', ['A'])} />)
    let over: HTMLElement | null = sheet()
    const looks: string[] = []
    while (over != null) {
      looks.push(css(over).transform)
      over = over.parentElement
    }
    expect(looks.some(look => look.includes('translateY(0%)'))).equals(true)
  })
})

describe('a decision option', function () {
  beforeEach(function () {
    preferMotion(false)
  })

  const GRAY = 'rgb(102, 102, 102)'
  const HELD = 'rgb(82, 82, 82)'
  const fill = (): string => css(node('Steal')!).backgroundColor

  it('is a gray pill with white words clear of its round ends', async function () {
    await draw(<DecisionOption label="Steal" onPress={() => undefined} />)
    const pill = css(node('Steal')!)
    expect(pill.backgroundColor).equals(GRAY)
    expect(pill.minHeight).equals('48px')
    expect(parseFloat(pill.paddingLeft)).at.least(24)
    expect(parseFloat(pill.paddingRight)).at.least(24)
    expect(pill.borderTopLeftRadius).equals(`${tsBallpark.radiusPill}px`)
    expect(css(node('Steal')!.querySelector('[dir]')!).color).equals(
      'rgb(255, 255, 255)'
    )
  })

  it('draws a second line, a chevron and other words, and dims while disabled', async function () {
    let presses = 0
    await draw(
      <>
        <DecisionOption
          label="Putout by Player 2, catch 1"
          text="Player 2"
          detail="Catch 1"
          onPress={() => undefined}
        />
        <DecisionOption
          label="Place runner on base"
          chevron
          onPress={() => undefined}
        />
        <DecisionOption
          label="YES"
          disabled
          onPress={() => {
            presses++
          }}
        />
      </>
    )
    const putout = node('Putout by Player 2, catch 1')!
    expect(putout.textContent).equals('Player 2Catch 1')
    expect(css(putout.lastElementChild!).color).equals('rgb(255, 255, 255)')
    expect(node('Place runner on base')!.childElementCount).equals(2)
    expect(css(node('YES')!).opacity).equals('0.4')
    await press('YES')
    expect(presses).equals(0)
  })

  it('eases darker while the pointer is over it, and back', async function () {
    await draw(<DecisionOption label="Steal" onPress={() => undefined} />)
    const over = (type: string): void => {
      const event = new window.MouseEvent(type, { bubbles: true })
      Object.defineProperty(event, 'pointerType', { value: 'mouse' })
      node('Steal')!.dispatchEvent(event)
    }
    await act(async () => {
      over('pointerenter')
      over('mouseenter')
    })
    await wait(220)
    expect(fill()).equals(HELD)
    await act(async () => {
      over('pointerleave')
      over('mouseleave')
    })
    await wait(220)
    expect(fill()).equals(GRAY)
  })

  it('eases darker while pressed and while the keyboard has it', async function () {
    await draw(<DecisionOption label="Steal" onPress={() => undefined} />)
    const send = async (type: string): Promise<void> => {
      await act(async () => {
        node('Steal')!.dispatchEvent(
          new window.MouseEvent(type, { bubbles: true, button: 0 })
        )
      })
    }
    await send('mousedown')
    await wait(300)
    expect(fill()).equals(HELD)
    await send('mouseup')
    await wait(300)
    expect(fill()).equals(GRAY)
    // Off the web only a keyboard gives a button focus.
    putBack = onPlatform('ios')
    await act(async () => {
      node('Steal')!.focus()
    })
    await wait(220)
    expect(fill()).equals(HELD)
    await act(async () => {
      node('Steal')!.blur()
    })
    await wait(220)
    expect(fill()).equals(GRAY)
  })
})

describe('the scoring sheet’s pull', function () {
  onSteadyClock()
  const pulled = (): number =>
    Number(/translateY\(([-\d.]+)px\)/.exec(sheet().style.transform)?.[1] ?? 0)

  type Handler = (event: object) => void
  /** Pulls the sheet down by its handle, as Gesture Handler reports it. */
  async function pull(by: number): Promise<void> {
    interface Fiber {
      return: Fiber | null
      memoizedProps: { gesture?: { config: Record<string, Handler> } } | null
    }
    const handle = node('Pull down to close')!
    const key = Object.keys(handle).find(k => k.startsWith('__reactFiber'))!
    let fiber: Fiber | null = (handle as unknown as Record<string, Fiber>)[key]
    while (fiber != null && fiber.memoizedProps?.gesture == null)
      fiber = fiber.return
    const { config } = fiber!.memoizedProps!.gesture!
    for (let step = 1; step <= 4; step++)
      await act(async () => {
        config.onUpdate({ translationY: (by * step) / 4 })
        await new Promise(resolve => setTimeout(resolve, 20))
      })
    await wait(40)
    expect(pulled(), 'it follows the finger').closeTo(by, 1)
    await act(async () => {
      config.onDeactivate({ translationY: by, velocityY: 0, canceled: false })
    })
  }

  function view(visible: boolean, onClose: () => void): React.ReactElement {
    return (
      <ScoringSheet
        title="Settings"
        visible={visible}
        swipeToDismiss
        onClose={onClose}
      >
        <Text>Sound</Text>
      </ScoringSheet>
    )
  }

  it('eases back from a short pull, never past its place', async function () {
    preferMotion(false)
    let closed = 0
    await draw(
      view(true, () => {
        closed++
      })
    )
    expect(css(sheet()).maxHeight).equals('92%')
    await pull(60)
    const seen: number[] = []
    for (let i = 0; i < 10; i++) {
      await wait(40)
      seen.push(pulled())
    }
    expect(closed).equals(0)
    expect(Math.min(...seen)).equals(0)
    expect(seen.at(-1)).equals(0)
  })

  it('stays under a finger that pulls it soon after it opens', async function () {
    preferMotion(false)
    // Held, it is drawn once before it is shown. Dismissals that are never
    // reported are taken as over after 80 ms here, in the middle of the pull.
    await draw(<HeldSheet>{view(true, () => undefined)}</HeldSheet>, 20)
    await pull(60)
  })

  it('leaves from where it was let go, and the next opens at its full height', async function () {
    preferMotion(false)
    let visible = true
    await draw(
      view(visible, () => {
        visible = false
      })
    )
    await pull(200)
    expect(visible).equals(false)
    await draw(view(false, () => undefined))
    await wait(60)
    expect(pulled()).closeTo(200, 1)
    await act(async () => {
      endModalAnimations()
    })
    await draw(view(true, () => undefined))
    await wait(30)
    expect(pulled()).equals(0)
  })

  it('goes back up when its owner keeps it open', async function () {
    preferMotion(false)
    await draw(view(true, () => undefined))
    await pull(200)
    await wait(400)
    expect(pulled()).equals(0)
  })
})
