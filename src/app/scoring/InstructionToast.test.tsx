import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { drawnFade, fadeDone, fadingIn, leaving } from '../../test/drawnFade'
import { changeTheme, ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { tsDark } from '../theme/tsDark'
import { CORRECTION_INSTRUCTION, InstructionToast } from './InstructionToast'
import { runnerDragView } from './runnerDrag'
import { RunnerDragTargets } from './RunnerDragTargets'
import { CORRECTION_WINDOW_MS } from './scoringTypes'
import { SwitchHitterHint } from './SwitchHitterHint'
let root: Root | undefined
let host: HTMLDivElement
async function render(element: React.ReactElement): Promise<void> {
  if (root == null) {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
  })
}
afterEach(async () => {
  await act(async () => {
    root?.unmount()
    changeTheme(tsBallpark)
  })
  root = undefined
  host?.remove()
})
describe('runner drag targets', function () {
  it('shows only two plain targets with idle and hover colors', async function () {
    const view = runnerDragView(
      'r',
      1,
      { x: 0, z: -40 },
      () => ({ x: 200, y: 300 }),
      390,
      700
    )
    for (const hovered of [undefined, 'safe', 'out'] as const) {
      await render(<RunnerDragTargets view={{ ...view, hovered }} />)
      expect(host.textContent).equals('SafeOut')
      const safe = host.querySelector<HTMLElement>(
        '[aria-label="Safe drag target"]'
      )!
      expect(safe.style.backgroundColor).equals(
        hovered === 'safe' ? 'rgb(36, 113, 61)' : 'rgb(169, 215, 181)'
      )
      expect((host.firstChild as HTMLElement).style.backgroundColor).equals('')
    }
    await render(<RunnerDragTargets view={null} />)
    expect(host.textContent).equals('')
  })
})
describe('scoring instruction and completion toast', function () {
  it('separates trajectory detail and defensive completion from the countdown', async function () {
    let finished = 0
    await render(
      <InstructionToast
        instruction="Drag up and down for ball trajectory."
        detail="45° Fly Ball"
        status="Home Run"
      />
    )
    expect(host.textContent).includes('45° Fly Ball')
    const status = host.querySelector<HTMLElement>(
      '[aria-label="Home run type: Home Run"]'
    )!
    const trajectory = host.querySelector<HTMLElement>(
      '[aria-label="Ball trajectory: 45° Fly Ball"]'
    )!
    expect(status.style.marginTop).equals('16px')
    expect(status.style.backgroundColor).equals('')
    expect(status.style.borderRadius).equals('')
    expect(trajectory.style.backgroundColor).equals(
      status.style.backgroundColor
    )
    expect((trajectory.firstChild as HTMLElement).style.color).equals(
      'rgb(241, 207, 85)'
    )
    expect((trajectory.firstChild as HTMLElement).style.fontWeight).equals(
      '700'
    )
    expect(trajectory.querySelector('[aria-hidden="true"]')).not.equals(null)
    expect(host.querySelector('[role="progressbar"]')).equals(null)
    await render(
      <InstructionToast
        instruction="Drag the next defender"
        finishLabel="Finish defensive play"
        canFinish
        onFinish={() => {
          finished++
        }}
      />
    )
    const done = host.querySelector<HTMLElement>(
      '[aria-label="Finish defensive play"]'
    )!
    expect(done.style.backgroundColor).equals('rgb(36, 113, 61)')
    expect(host.querySelector('[aria-label="Finish at-bat"]')).equals(null)
    await act(async () => {
      done.click()
    })
    expect(finished).equals(1)
  })
  it('cross-fades the home-run kind when the landing changes it, while the trajectory changes in place', async function () {
    const frame = async (): Promise<void> => {
      // Reanimated starts a fade in the frame after the commit.
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 20))
      })
    }
    const toast = (status: string, detail: string): React.ReactElement => (
      <InstructionToast
        instruction="Drag where the ball was hit"
        status={status}
        detail={detail}
      />
    )
    const kind = (): HTMLElement | null =>
      host.querySelector<HTMLElement>('[data-testid="Home run type value"]')
    const trajectory = (): HTMLElement | null =>
      host.querySelector<HTMLElement>('[data-testid="Ball trajectory value"]')
    await render(toast('In-the-park Home Run', '45° Fly Ball'))
    await frame()
    expect(fadingIn(kind())).equals(false)
    const before = kind()
    const angle = trajectory()
    await render(toast('Home Run', '50° Fly Ball'))
    await frame()
    // The new kind, named and drawn anew, fades in over the old.
    expect(kind()).not.equals(before)
    expect(kind()?.textContent).equals('Home Run')
    expect(
      host.querySelector('[aria-label="Home run type: Home Run"]')
    ).not.equals(null)
    expect(fadingIn(kind())).equals(true)
    // The trajectory follows the drag in the node it has.
    expect(trajectory()).equals(angle)
    expect(trajectory()?.textContent).equals('50° Fly Ball')
    expect(fadingIn(trajectory())).equals(false)
  })
  it('uses one clock for the numeric countdown and left-anchored shrinking line', async function () {
    let finished = 0
    const view = (ms: number, enabled = true): React.ReactElement => (
      <InstructionToast
        remainingMs={ms}
        canFinish={enabled}
        onFinish={() => {
          finished++
        }}
      />
    )
    await render(view(CORRECTION_WINDOW_MS))
    expect(host.textContent).includes(CORRECTION_INSTRUCTION)
    const progress = (): HTMLElement =>
      host.querySelector('[role="progressbar"]')!
    expect(progress().getAttribute('aria-valuemax')).equals('5')
    expect(progress().getAttribute('aria-valuenow')).equals('5')
    expect((progress().firstChild as HTMLElement).style.width).equals('100%')
    await render(view(4201, false))
    expect(progress().getAttribute('aria-valuenow')).equals('5')
    expect((progress().firstChild as HTMLElement).style.width).equals(
      `${(4201 / CORRECTION_WINDOW_MS) * 100}%`
    )
    await act(async () => {
      host.querySelector<HTMLElement>('[aria-label="Finish at-bat"]')!.click()
    })
    expect(finished).equals(0)
    await render(view(4201))
    await act(async () => {
      host.querySelector<HTMLElement>('[aria-label="Finish at-bat"]')!.click()
    })
    expect(finished).equals(1)
    await render(<InstructionToast />)
    await fadeDone()
    expect(host.textContent).equals('')
  })
  it('renders phase guidance with theme colors, projected bounds and no countdown', async function () {
    for (const theme of [tsBallpark, tsDark]) {
      await act(async () => {
        changeTheme(theme)
      })
      await render(
        <InstructionToast
          instruction="Drag the fielder"
          bounds={{ x: 20, y: 100, width: 340, height: 90 }}
        />
      )
      expect(host.textContent).equals('Drag the fielder')
      expect(host.querySelector('[role="progressbar"]')).equals(null)
      const panel = host.firstChild as HTMLElement
      expect(panel.style.left).equals('20px')
      expect(panel.style.top).equals('100px')
      expect(panel.style.width).equals('340px')
      expect(
        (panel.firstElementChild as HTMLElement).style.backgroundColor
      ).equals('rgb(102, 80, 22)')
    }
  })
  it('starts no higher than it is told, to stay clear of the menu button', async function () {
    await render(
      <InstructionToast
        instruction="Tap or drag a player"
        bounds={{ x: 20, y: 70, width: 340, height: 90 }}
      />
    )
    // The web's ☰ ends at 56, so 62 there.
    expect((host.firstChild as HTMLElement).style.top).equals('70px')
    await render(
      <InstructionToast
        instruction="Tap or drag a player"
        bounds={{ x: 20, y: 70, width: 340, height: 90 }}
        minTop={101}
      />
    )
    expect((host.firstChild as HTMLElement).style.top).equals('101px')
  })
  it('draws a compact toast above the controls row it lies over', async function () {
    // At 874×292 the compact toast covers the controls' top row, where the
    // dictation mic sits under its Finish button.
    await render(
      <InstructionToast
        instruction={CORRECTION_INSTRUCTION}
        remainingMs={CORRECTION_WINDOW_MS}
        onFinish={() => undefined}
        bounds={{ x: 64, y: 8, width: 744, height: 48 }}
        compact
      />
    )
    const toast = host.firstChild as HTMLElement
    expect(toast.style.zIndex).equals('1')
    // Only what the toast draws takes a tap: its boxes, the one that fades
    // it and the card under the words, pass a tap through to what lies under
    // them (the lower Done pill at 874×292).
    expect(getComputedStyle(toast).pointerEvents).equals('none')
    expect(
      getComputedStyle(toast.firstElementChild as HTMLElement).pointerEvents
    ).equals('none')
    await render(
      <InstructionToast
        instruction={CORRECTION_INSTRUCTION}
        remainingMs={CORRECTION_WINDOW_MS}
        onFinish={() => undefined}
        bounds={{ x: 20, y: 70, width: 340, height: 90 }}
      />
    )
    expect((host.firstChild as HTMLElement).style.zIndex).equals('')
  })
  it("keeps a switch hitter's hint, and its OK, above a compact toast", async function () {
    // Both start at the scoreboard's top; the hint is drawn after the toast,
    // so at an equal or higher zIndex the scorer can always reach its OK.
    const bounds = { x: 64, y: 8, width: 744, height: 48 }
    await render(
      <>
        <InstructionToast
          instruction={CORRECTION_INSTRUCTION}
          remainingMs={CORRECTION_WINDOW_MS}
          onFinish={() => undefined}
          bounds={bounds}
          compact
        />
        <SwitchHitterHint bounds={bounds} onDismiss={() => undefined} />
      </>
    )
    const [toast, hint] = Array.from(host.children) as HTMLElement[]
    const z = (element: HTMLElement): number =>
      Number(element.style.zIndex === '' ? 0 : element.style.zIndex)
    expect(z(toast)).equals(1)
    expect(z(hint)).at.least(z(toast))
  })
  it("lets a press through a switch hitter's hint to the buttons behind it, but not through its card", async function () {
    const draw = async (shown: boolean): Promise<HTMLElement> => {
      await render(
        <SwitchHitterHint shown={shown} onDismiss={() => undefined} />
      )
      return host.firstElementChild as HTMLElement
    }
    const box = await draw(true)
    const card = box.firstElementChild!
    expect(getComputedStyle(box).pointerEvents).equals('none')
    expect(getComputedStyle(card).pointerEvents).equals('auto')
    // Fading out, the card takes none either.
    await draw(false)
    expect(getComputedStyle(box).pointerEvents).equals('none')
    expect(getComputedStyle(card).pointerEvents).not.equals('auto')
  })

  it('draws a setup toast’s own action label on its filled button, and Set Lineup without one', async function () {
    const taps: string[] = []
    await render(
      <InstructionToast
        instruction="Answer the game's rule choices"
        setup={{
          onSetLineup: () => taps.push('answer'),
          actionLabel: 'Answer'
        }}
      />
    )
    expect(host.querySelector('[aria-label="Set Lineup"]')).equals(null)
    const answer = host.querySelector<HTMLElement>('[aria-label="Answer"]')!
    expect(answer.textContent).equals('Answer')
    expect(answer.style.backgroundColor).not.equals('')
    await act(async () => {
      answer.click()
    })
    expect(taps).deep.equals(['answer'])
    await render(
      <InstructionToast
        instruction="Insufficient batting lineup."
        setup={{ onSetLineup: () => taps.push('lineup') }}
      />
    )
    expect(host.querySelector('[aria-label="Set Lineup"]')?.textContent).equals(
      'Set Lineup'
    )
  })
  it('fades in where it stands as it comes and out as it goes, drawn as it last was and untouched while it goes; drawn with the screen, it stands at once', async function () {
    const toast = (): HTMLElement => host.firstChild as HTMLElement
    await render(<InstructionToast instruction="Drag the fielder" />)
    expect(drawnFade(toast()), 'drawn with the screen').equals(null)
    await render(<InstructionToast />)
    expect(host.textContent).equals('Drag the fielder')
    expect(leaving(toast().firstElementChild)).equals(true)
    expect(getComputedStyle(toast()).pointerEvents).equals('none')
    expect(drawnFade(toast())).deep.include({ from: 1, to: 0, duration: 120 })
    await drawnFade(toast())!.end()
    expect(host.textContent).equals('')
    await render(
      <InstructionToast
        instruction="Answer the game's rule choices"
        setup={{ onSetLineup: () => undefined, actionLabel: 'Answer' }}
      />
    )
    expect(drawnFade(toast())).deep.include({ from: 0, to: 1, duration: 160 })
    expect(host.textContent).includes("Answer the game's rule choices")
  })
})
