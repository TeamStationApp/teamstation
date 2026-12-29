import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import {
  expectWay,
  framesOf,
  heightByContent,
  layOutByContent,
  letsTapsBy,
  pass,
  strengthOf,
  topByContent,
  untilGone
} from '../../test/easedIn'
import { preferMotion } from '../../test/gameFormDom'
import { steadily } from '../../test/steadyClock'
import { ENTER_MS } from '../components/motionTokens'
import { BASES } from '../field/fieldModel'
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
    await untilGone('Safe drag target')
    expect(host.textContent).equals('')
  })

  it('fades the pair out at one base and in at the next, and offers the next at once', async function () {
    const offered = (x: number): ReturnType<typeof runnerDragView> =>
      runnerDragView(
        'r',
        1,
        x === 1 ? BASES[1] : BASES[2],
        point => ({ x: 200 + point.x * 4, y: 400 + point.z * 4 }),
        390,
        700
      )
    const chips = (): HTMLElement[] =>
      Array.from(
        host.querySelectorAll<HTMLElement>('[aria-label="Safe drag target"]')
      )
    const settle = async (ms: number): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, ms))
      })
    }
    const draw = async (view: ReturnType<typeof offered>): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <RunnerDragTargets view={view} />
          </ThemeProvider>
        )
      })
    }
    await render(<RunnerDragTargets view={null} />)
    const [first, second] = [offered(1), offered(2)]
    expect([first.to, second.to]).deep.equals([1, 2])
    await draw(first)
    await settle(ENTER_MS + 60)
    const was = chips()[0]
    await draw(second)
    // The pair of the next base is the one a reader finds first.
    expect(chips()).has.length(2)
    expect(chips()[0].style.left).equals(`${second.safe.x}px`)
    expect(chips()[0].getAttribute('aria-hidden')).equals(null)
    expect(chips()[1]).equals(was)
    expect(was.style.left).equals(`${first.safe.x}px`)
    expect(was.getAttribute('aria-hidden')).equals('true')
    // Back again on the way: the first pair comes back as itself.
    await draw(first)
    expect(chips()[0]).equals(was)
    expect(was.getAttribute('aria-hidden')).equals(null)
    await settle(ENTER_MS + 60)
    expect(chips()).deep.equals([was])
    expect(getComputedStyle(was).opacity).equals('1')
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
    await untilGone('Home run type: Home Run')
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
  it('cross-fades one message with the next, the one that goes read by nobody, and lets a touch between its buttons through', async function () {
    const setup = (
      <InstructionToast
        instruction="Select game rule choices"
        setup={{ onSetLineup: () => undefined, actionLabel: 'Select' }}
      />
    )
    await render(setup)
    const first = [...host.querySelectorAll('div')].find(
      node => node.textContent === 'Select game rule choices'
    )!
    expect(leaving(first)).equals(false)
    // The canvas under it takes a drag anywhere but on the button.
    for (
      let at = first.parentElement;
      at != null && at !== host;
      at = at.parentElement
    )
      expect(getComputedStyle(at).pointerEvents).equals('none')
    await render(<InstructionToast instruction="Assign a pitcher" />)
    expect(host.textContent).includes('Select game rule choices')
    expect(host.textContent).includes('Assign a pitcher')
    expect(leaving(first)).equals(true)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 400))
    })
    expect(host.textContent).equals('Assign a pitcher')
  })
  it('eases its height from one message to a taller one, and only fades with Reduce Motion on', async function () {
    for (const reduced of [false, true]) {
      const restoreMotion = preferMotion(reduced)
      let restoreLayout = layOutAll(40)
      try {
        await render(<InstructionToast instruction="Assign a pitcher" />)
        restoreLayout()
        restoreLayout = layOutAll(90)
        await render(
          <InstructionToast
            instruction="Select game rule choices"
            setup={{ onSetLineup: () => undefined, actionLabel: 'Select' }}
          />
        )
        const heights: number[] = []
        for (let turn = 0; turn < 12; turn++) {
          for (const node of host.querySelectorAll<HTMLElement>('div'))
            if (node.style.overflow === 'hidden' || node.style.height !== '')
              heights.push(parseFloat(node.style.height))
          await pass(20)
        }
        const between = heights.some(height => height > 40 && height < 90)
        expect(between, `on the way, Reduce Motion ${String(reduced)}`).equals(
          !reduced
        )
      } finally {
        restoreLayout()
        restoreMotion()
      }
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      host.remove()
    }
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
    await untilGone('Finish at-bat')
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
        instruction="Select game rule choices"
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
        instruction="Select game rule choices"
        setup={{ onSetLineup: () => undefined, actionLabel: 'Answer' }}
      />
    )
    expect(drawnFade(toast())).deep.include({ from: 0, to: 1, duration: 160 })
    expect(host.textContent).includes('Select game rule choices')
  })
})

describe('the prompt between its states', function () {
  const undo: Array<() => void> = []
  afterEach(() => {
    while (undo.length > 0) undo.pop()!()
  })
  /** A page laid out by its content, with motion on. */
  function begin(): void {
    undo.push(preferMotion(false), layOutByContent())
  }
  const box = (): HTMLElement =>
    host.querySelector<HTMLElement>('[data-testid="scoring-prompt"]')!
  const all = (label: string): HTMLElement[] => [
    ...host.querySelectorAll<HTMLElement>(`[aria-label="${label}"]`)
  ]
  const named = (label: string): HTMLElement => {
    const found = all(label)
    expect(found, label).has.length(1)
    return found[0]
  }
  /** Every element that draws these words. */
  const drawing = (words: string): HTMLElement[] =>
    [...host.querySelectorAll<HTMLElement>('*')].filter(
      node => node.children.length === 0 && node.textContent === words
    )
  const press = async (node: HTMLElement): Promise<void> => {
    await act(async () => {
      node.click()
    })
  }
  const pointer = (node: Element): string =>
    getComputedStyle(node).pointerEvents
  it(
    'fades out as it was last drawn, taking nothing, and comes back from where it is',
    steadily(async () => {
      begin()
      const done: string[] = []
      const shown = (
        <InstructionToast
          instruction="Insufficient batting lineup."
          setup={{
            message: 'Only one player in lineup',
            onSetLineup: () => done.push('set'),
            onAcceptLineup: () => done.push('accept')
          }}
          canFinish
          onFinish={() => done.push('finish')}
        />
      )
      await render(shown)
      // What it is first drawn with stands at once.
      expect(strengthOf(box())).equals(1)
      const words = box().textContent
      const height = heightByContent(box())
      const buttons = ['Set Lineup', 'Accept Lineup', 'Finish at-bat']

      await render(<InstructionToast />)
      const leaving = box()
      expect(leaving.getAttribute('aria-hidden')).equals('true')
      expect(strengthOf(leaving), 'first frame').greaterThan(0.9)
      for (const label of buttons) {
        expect(letsTapsBy(named(label)), label).equals(true)
        await press(named(label))
        // Disabled, and drawn no darker for it.
        expect(strengthOf(named(label)), label).equals(strengthOf(leaving))
      }
      expect(done).deep.equals([])
      await pass(32)
      const part = strengthOf(leaving)
      expect(part).within(0.01, 0.99)
      expect(leaving.textContent).equals(words)
      expect(heightByContent(leaving)).equals(height)

      await render(shown)
      expect(box(), 'the same prompt').equals(leaving)
      expect(strengthOf(box()), 'from where it is').closeTo(part, 0.05)
      expect(box().getAttribute('aria-hidden')).not.equals('true')
      for (const label of buttons) await press(named(label))
      expect(done).deep.equals(['set', 'accept', 'finish'])
      expectWay(await framesOf(() => strengthOf(box())), part, 1)

      await render(<InstructionToast />)
      const seen = await framesOf(() => (box() == null ? 0 : strengthOf(box())))
      expectWay(seen, 1, 0)
      expect(host.textContent).equals('')

      // And comes in from nothing.
      await render(shown)
      expect(strengthOf(box())).lessThan(0.1)
      expectWay(await framesOf(() => strengthOf(box())), 0, 1)
    })
  )

  it(
    "crosses to new words and grows for the lineup's message and buttons",
    steadily(async () => {
      begin()
      const done: string[] = []
      await render(<InstructionToast instruction="Assign a pitcher" />)
      const live = box().querySelector('[aria-live="polite"]')!
      const before = heightByContent(box())
      const warns = (message: string): React.ReactElement => (
        <InstructionToast
          instruction="Insufficient batting lineup."
          setup={{
            message,
            onSetLineup: () => done.push('set'),
            onAcceptLineup: () => done.push('accept')
          }}
        />
      )
      await render(warns('Only one player in lineup'))
      // Read out from the view that was there before them.
      expect(box().querySelector('[aria-live="polite"]')).equals(live)
      expect(live.textContent).includes('Insufficient batting lineup.')
      expect(heightByContent(box()), 'first frame').closeTo(before, 2)
      const old: number[] = []
      const fresh: number[] = []
      const heights = await framesOf(() => {
        const [leaving] = drawing('Assign a pitcher')
        old.push(leaving == null ? 0 : strengthOf(leaving))
        fresh.push(strengthOf(drawing('Insufficient batting lineup.')[0]))
        return heightByContent(box())
      })
      expectWay(old, 1, 0)
      expectWay(fresh, 0, 1)
      // The gap, the message, the gap between and the buttons.
      expectWay(heights, before, before + 10 + 20 + 10 + 44)
      expect(drawing('Assign a pitcher')).deep.equals([])
      await press(named('Set Lineup'))
      await press(named('Accept Lineup'))
      expect(done).deep.equals(['set', 'accept'])

      // Another count crosses, and the buttons on their way out do nothing.
      await render(warns('Only two players in lineup'))
      const [going, coming] = all('Set Lineup')
      await press(going)
      expect(done).has.length(2)
      await press(coming)
      expect(done).has.length(3)
      await pass(48)
      expect(
        strengthOf(drawing('Only one player in lineup')[0]),
        'part-way'
      ).within(0.01, 0.99)
      await pass(300)
      expect(drawing('Only one player in lineup')).deep.equals([])

      // The message goes as it was, its buttons doing nothing.
      await render(<InstructionToast instruction="Assign a pitcher" />)
      const last = named('Set Lineup')
      expect(letsTapsBy(last)).equals(true)
      await press(last)
      expect(done).has.length(3)
      expectWay(
        await framesOf(() => heightByContent(box())),
        heights.at(-1)!,
        before
      )
      expect(all('Set Lineup')).deep.equals([])
    })
  )

  it(
    'glides down and back as the log above it comes and goes, and opens where it belongs',
    steadily(async () => {
      begin()
      const view = (below: number, asks = true): React.ReactElement => (
        <InstructionToast
          instruction={asks ? 'Drag the runner' : undefined}
          below={below}
        />
      )
      const down = (): number =>
        Number(/translateY\((.*)px\)/.exec(box().style.transform)![1])
      await render(view(100))
      expect([box().style.top, down()]).deep.equals(['75px', 25])
      await render(view(0))
      expect(down(), 'first frame').closeTo(25, 1)
      expectWay(await framesOf(down), 25, 0)
      await render(view(100))
      expectWay(await framesOf(down), 0, 25)
      // It fades where it stands, though the log goes with it.
      await render(view(0, false))
      await pass(48)
      expect(down()).equals(25)
      await pass(400)
      await render(view(0))
      expect(down()).equals(0)
    })
  )

  it(
    'moves Done down as a detail comes above it',
    steadily(async () => {
      begin()
      for (const [compact, gap] of [
        [false, 10],
        [true, 6]
      ] as const) {
        const view = (detail?: string): React.ReactElement => (
          <InstructionToast
            compact={compact}
            instruction="Drag up and down for ball trajectory."
            detail={detail}
            canFinish
            onFinish={() => undefined}
          />
        )
        await render(view())
        const top = (): number => topByContent(named('Finish at-bat'), box())
        const padding = compact ? 8 : 12
        // At rest the parts stand the box's gap apart.
        expect(top()).equals(padding + 20 + gap)
        await render(view('45° Fly Ball'))
        expect(top(), 'first frame').closeTo(padding + 20 + gap, 1)
        expectWay(
          await framesOf(top),
          padding + 20 + gap,
          padding + 20 + gap + 20 + gap
        )
        await render(view())
        expectWay(
          await framesOf(top),
          padding + 20 + gap + 20 + gap,
          padding + 20 + gap
        )
        await act(async () => {
          root?.unmount()
        })
        root = undefined
        host.remove()
      }
    })
  )

  it(
    'grows a detail in, draws a new value in its place, and lets presses through all but its buttons',
    steadily(async () => {
      begin()
      const view = (detail?: string): React.ReactElement => (
        <InstructionToast
          instruction="Drag up and down for ball trajectory."
          detail={detail}
          setup={{
            message: 'No players in lineup',
            onSetLineup: () => undefined
          }}
          remainingMs={3000}
          canFinish
          onFinish={() => undefined}
        />
      )
      await render(view())
      const before = heightByContent(box())
      await render(view('45° Fly Ball'))
      const value = named('Ball trajectory: 45° Fly Ball')
      expect(strengthOf(value)).lessThan(0.1)
      expectWay(
        await framesOf(() => heightByContent(box())),
        before,
        before + 10 + 20
      )
      expect(strengthOf(value)).equals(1)

      await render(view('44° Fly Ball'))
      expect(named('Ball trajectory: 44° Fly Ball'), 'in place').equals(value)
      expect(strengthOf(value)).equals(1)
      expect(host.textContent).not.includes('45°')
      expect(heightByContent(box())).equals(before + 30)

      expect(
        pointer(drawing('Drag up and down for ball trajectory.')[0])
      ).equals('none')
      for (let node = value; node !== box(); node = node.parentElement!)
        expect(pointer(node), 'the detail').equals('none')
      expect(pointer(named('Time to edit play'))).equals('none')
      expect(pointer(named('Seconds to edit play'))).equals('none')
      // So is all they are in, up to the prompt itself.
      const done = named('Finish at-bat')
      const around: string[] = []
      for (
        let node = named('Time to edit play').parentElement!;
        node !== box().parentElement;
        node = node.parentElement!
      )
        around.push(pointer(node))
      expect(around).has.length.at.least(5)
      expect(new Set(around)).deep.equals(new Set(['none']))
      // And the lineup message with all it is in, but for its button.
      const message = [...host.querySelectorAll('*')].find(
        node =>
          node.children.length === 0 &&
          node.textContent === 'No players in lineup'
      )!
      for (const from of [message, named('Set Lineup').parentElement!])
        for (let node = from; node !== box(); node = node.parentElement!)
          expect(pointer(node), 'the lineup message').equals('none')
      for (const label of ['Finish at-bat', 'Set Lineup'])
        expect(pointer(named(label)), label).not.equals('none')

      // It goes with the value it had, taking no press.
      await render(view())
      expect(named('Ball trajectory: 44° Fly Ball')).equals(value)
      expect(value.closest('[aria-hidden="true"]')).not.equals(null)
      await pass(400)
      expect(value.isConnected).equals(false)
      expect(named('Finish at-bat')).equals(done)
      expect(heightByContent(box())).equals(before)
    })
  )

  it(
    'fades the countdown in and out beside a Done that stays the same button, and redraws no words for a tick',
    steadily(async () => {
      begin()
      let finished = 0
      let read = 0
      // Read each time the words are drawn.
      const setup = {
        get message(): undefined {
          read++
          return undefined
        }
      }
      const view = (
        remainingMs?: number,
        detail?: string
      ): React.ReactElement => (
        <InstructionToast
          instruction="Drag the next defender"
          detail={detail}
          setup={setup}
          remainingMs={remainingMs}
          canFinish
          onFinish={() => {
            finished++
          }}
        />
      )
      await render(view())
      const done = named('Finish at-bat')
      const height = heightByContent(box())
      const drawn = read
      expect(drawn).greaterThan(0)
      await render(view(5000))
      const line = named('Time to edit play')
      expect(strengthOf(line)).lessThan(0.1)
      expectWay(await framesOf(() => strengthOf(line)), 0, 1)
      await render(view(3900))
      expect(named('Seconds to edit play').textContent).equals('4')
      expect(named('Time to edit play')).equals(line)
      expect(read, 'the words are not drawn again').equals(drawn)
      // Nor for a drag, which changes the detail alone.
      await render(view(3900, '45° Fly Ball'))
      await render(view(3900, '44° Fly Ball'))
      expect(named('Ball trajectory: 44° Fly Ball')).not.equals(null)
      expect(read, 'nor for a new detail').equals(drawn)
      await render(view(3900))
      await pass(400)
      expect(named('Finish at-bat')).equals(done)
      expect(heightByContent(box())).equals(height)

      await render(view())
      expect(named('Seconds to edit play').textContent, 'as it was').equals('4')
      expect(line.closest('[aria-hidden="true"]')).not.equals(null)
      await press(done)
      expect(finished).equals(1)
      expectWay(
        await framesOf(() => (line.isConnected ? strengthOf(line) : 0)),
        1,
        0
      )
      expect(named('Finish at-bat')).equals(done)

      // The row goes with Done in it, which does nothing more.
      await render(<InstructionToast instruction="Drag the next defender" />)
      expect(letsTapsBy(done)).equals(true)
      await press(done)
      expect(finished).equals(1)
      await pass(400)
      expect(all('Finish at-bat')).deep.equals([])
    })
  )

  it(
    'eases Done between dark and lit, disabled at once',
    steadily(async () => {
      begin()
      let finished = 0
      const view = (canFinish: boolean): React.ReactElement => (
        <InstructionToast
          instruction="Drag the next defender"
          canFinish={canFinish}
          onFinish={() => {
            finished++
          }}
        />
      )
      await render(view(true))
      const done = named('Finish at-bat')
      expect(strengthOf(done)).equals(1)
      await render(view(false))
      expect(done.getAttribute('aria-disabled')).equals('true')
      await press(done)
      expect(finished).equals(0)
      expectWay(await framesOf(() => strengthOf(done)), 1, 0.5)
      await render(view(true))
      await press(done)
      expect(finished, 'in the first frame').equals(1)
      expectWay(await framesOf(() => strengthOf(done)), 0.5, 1)
    })
  )
})
