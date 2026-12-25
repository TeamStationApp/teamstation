import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Pressable, Text } from 'react-native'

import {
  createModalPresence,
  DISMISS_MS,
  ModalPresenceProvider
} from '../components/modalPresence'
import { EXIT_MS } from '../components/stateMotion'
import type { BaseProjection } from '../field/fieldTypes'
import { ThemeProvider } from '../theme/ThemeContext'
import { FIELD_SCALE, FieldMotion, FieldMotions } from './FieldMotion'
import { InstructionToast } from './InstructionToast'
import { restingRect, rowAt, ScoringMenuPanel } from './ScoringMenuPanel'
import {
  KeptWhileLeaving,
  ScoringError,
  ScoringSheet,
  SheetTurns
} from './ScoringSheet'
import { SwitchHitterHint } from './SwitchHitterHint'
import { TagBaseLabels } from './TagBaseLabels'

let root: Root | undefined
/**
 * jsdom never says a modal's slide has ended, so the count lets go of one at
 * four of these, which has to come before its sheet is taken away.
 */
let presence = createModalPresence(150)

async function draw(node: React.ReactNode): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    presence = createModalPresence(150)
  }
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <ModalPresenceProvider presence={presence}>
          {node}
        </ModalPresenceProvider>
      </ThemeProvider>
    )
  })
}
async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}
const find = (css: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(css)
const id = (name: string): HTMLElement | null => find(`[data-testid="${name}"]`)
/** Takes no press, and assistive technology passes it by. */
function expectLeaving(node: HTMLElement | null, what: string): void {
  expect(node, what).not.equals(null)
  const out = node!.closest('[aria-hidden="true"]')
  expect(out, `${what} hidden`).not.equals(null)
  expect(getComputedStyle(out!).pointerEvents, what).equals('none')
}

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.innerHTML = ''
})

describe('views over the field of the scoring screen', function () {
  it('take a press in their first frame, and none from the first frame of their exit, then go', async function () {
    let presses = 0
    const view = (open: boolean, text: string): React.ReactElement => (
      <FieldMotion open={open} from={FIELD_SCALE} origin="0% 0%" testID="done">
        <Pressable accessibilityLabel="Done" onPress={() => presses++}>
          <Text>{text}</Text>
        </Pressable>
      </FieldMotion>
    )
    await draw(view(true, 'Done'))
    expect(id('done')!.getAttribute('aria-hidden')).equals(null)
    find('[aria-label="Done"]')!.click()
    expect(presses).equals(1)
    // Closed, it shows what it last showed.
    await draw(view(false, 'Changed'))
    expect(id('done')!.textContent).equals('Done')
    expectLeaving(id('done'), 'Done')
    await wait(EXIT_MS + 40)
    expect(id('done')).equals(null)
    // It comes back as it is asked for now.
    await draw(view(true, 'Again'))
    expect(id('done')!.textContent).equals('Again')
    expect(id('done')!.getAttribute('aria-hidden')).equals(null)
  })

  it('come back whole when they are asked for again as they leave', async function () {
    const view = (open: boolean): React.ReactElement => (
      <FieldMotion open={open} appear={false} testID="view">
        <Text>Shown</Text>
      </FieldMotion>
    )
    await draw(view(true))
    expect(getComputedStyle(id('view')!).opacity).equals('1')
    await draw(view(false))
    await draw(view(true))
    await wait(EXIT_MS + 40)
    expect(id('view')).not.equals(null)
    expect(id('view')!.getAttribute('aria-hidden')).equals(null)
  })

  it('come and go one by one, and one that goes moves no other', async function () {
    const views = (keys: string[]): React.ReactElement => (
      <FieldMotions
        views={keys.map(key => ({
          key,
          testID: key,
          style: { position: 'absolute' as const, top: key.length },
          children: <Text>{key}</Text>
        }))}
      />
    )
    await draw(views(['one', 'three']))
    const kept = id('three')!
    const place = kept.getAttribute('style')
    await draw(views(['three']))
    expectLeaving(id('one'), 'one')
    expect(id('three')).equals(kept)
    expect(getComputedStyle(kept).top).equals('5px')
    expect(place).not.equals(null)
    await wait(EXIT_MS + 40)
    expect(id('one')).equals(null)
    expect(id('three')).equals(kept)
  })

  it('name the bases to tag, and fade them out in place', async function () {
    const point = { x: 200, y: 100 }
    const projection = {
      bases: [point, point, point, point],
      width: 400
    } as unknown as BaseProjection
    await draw(<TagBaseLabels bases={[1, 2, 3]} />)
    expect(id('tag-base-label-1')).equals(null)
    await draw(<TagBaseLabels projection={projection} bases={[1, 2, 3]} />)
    for (const base of [1, 2, 3])
      expect(id(`tag-base-label-${base}`), String(base)).not.equals(null)
    await draw(<TagBaseLabels projection={projection} bases={[2]} />)
    expectLeaving(id('tag-base-label-1'), 'Tag 1st')
    expect(id('tag-base-label-2')!.getAttribute('aria-hidden')).equals(null)
    await wait(EXIT_MS + 40)
    expect(id('tag-base-label-1')).equals(null)
  })

  it('fade the switch hitter’s hint in place', async function () {
    let dismissed = 0
    const hint = (open: boolean): React.ReactElement => (
      <SwitchHitterHint open={open} onDismiss={() => dismissed++} />
    )
    await draw(hint(true))
    find('[role="button"]')!.click()
    expect(dismissed).equals(1)
    await draw(hint(false))
    expectLeaving(find('[role="button"]'), 'the hint')
    await wait(EXIT_MS + 40)
    expect(find('[role="button"]')).equals(null)
  })

  it('cross-fade a changed instruction while Done keeps its place and takes a press throughout', async function () {
    let finished = 0
    const toast = (instruction: string | undefined): React.ReactElement => (
      <InstructionToast
        instruction={instruction}
        canFinish
        finishLabel="Done"
        onFinish={
          instruction == null
            ? undefined
            : () => {
                finished++
              }
        }
      />
    )
    await draw(toast('Drag the runner'))
    const done = find('[aria-label="Done"]')!
    done.click()
    expect(finished).equals(1)
    await draw(toast('Tap the fielder'))
    // Both instructions are drawn, the old one on its way out.
    expect(document.body.textContent).includes('Drag the runner')
    expect(document.body.textContent).includes('Tap the fielder')
    expect(find('[aria-label="Done"]')).equals(done)
    expect(done.closest('[aria-hidden="true"]')).equals(null)
    done.click()
    expect(finished).equals(2)
    await wait(EXIT_MS + 200)
    expect(document.body.textContent).not.includes('Drag the runner')
    await draw(toast(undefined))
    expectLeaving(find('[aria-label="Done"]'), 'the toast')
    await wait(EXIT_MS + 40)
    expect(find('[aria-label="Done"]')).equals(null)
  })
})

describe('a menu of the scoring screen', function () {
  const panelRef = createRef<HTMLDivElement>()
  const menu = (open: boolean): React.ReactElement => (
    <ScoringMenuPanel
      open={open}
      label="More"
      frame={{ left: open ? 10 : 90, bottom: 20 }}
      origin="0% 100%"
      panelRef={panelRef}
    >
      <button data-more="Balk">Balk</button>
    </ScoringMenuPanel>
  )

  it('rests where it opened as it goes back into its button, and is not there for a drag', async function () {
    await draw(menu(true))
    const panel = find('[role="menu"]')!
    expect(panelRef.current).equals(panel)
    expect(panel.style.left).equals('10px')
    expect(panel.style.pointerEvents).equals('auto')
    await draw(menu(false))
    expect(panelRef.current).equals(null)
    expect(find('[role="menu"]')).equals(panel)
    expect(panel.style.left).equals('10px')
    expectLeaving(panel, 'More')
    await wait(EXIT_MS + 40)
    expect(find('[role="menu"]')).equals(null)
  })

  it('finds the row under a drag by where it rests, scrolled or not, and none beside the panel', function () {
    const frame = document.createElement('div')
    const scroller = document.createElement('div')
    const rows = [0, 1, 2].map(index => {
      const row = document.createElement('button')
      row.dataset.more = String(index)
      for (const [name, value] of Object.entries({
        offsetLeft: 1,
        offsetTop: 1 + index * 40,
        offsetWidth: 98,
        offsetHeight: 40,
        offsetParent: scroller
      }))
        Object.defineProperty(row, name, { value })
      scroller.append(row)
      return row
    })
    for (const [name, value] of Object.entries({
      offsetLeft: 0,
      offsetTop: 0,
      clientLeft: 1,
      clientTop: 1,
      offsetParent: frame
    }))
      Object.defineProperty(scroller, name, { value })
    frame.append(scroller)
    frame.getBoundingClientRect = () => new window.DOMRect(100, 200, 100, 122)
    // The panel inside may be drawn at any size: only the layout counts.
    for (const row of rows)
      row.getBoundingClientRect = () => new window.DOMRect(100, 320, 1, 1)
    expect(restingRect(rows[1], frame)).deep.equals({
      left: 102,
      top: 242,
      right: 200,
      bottom: 282
    })
    const at = (x: number, y: number): string | undefined =>
      rowAt([null, frame], '[data-more]', x, y)?.dataset.more
    expect(at(150, 210)).equals('0')
    expect(at(150, 250)).equals('1')
    expect(at(50, 250)).equals(undefined)
    expect(at(150, 400)).equals(undefined)
    expect(at(100, 200)).equals(undefined)
    scroller.scrollTop = 40
    expect(at(150, 210)).equals('1')
  })
})

describe('the sheets of the scoring screen', function () {
  const sheet = (
    title: string,
    visible: boolean,
    onClose: () => void = () => undefined
  ): React.ReactElement => (
    <ScoringSheet title={title} visible={visible} onClose={onClose}>
      <Text>{`About ${title}`}</Text>
    </ScoringSheet>
  )
  const text = (): string => String(document.body.textContent)

  it('slide out with what they showed, taking no press and closing nothing twice, and open fresh', async function () {
    let closed = 0
    let mounts = 0
    function Field(): React.ReactElement {
      React.useEffect(() => {
        mounts++
      }, [])
      return <Text>Field</Text>
    }
    const kept = (of: string | undefined): React.ReactElement => (
      <KeptWhileLeaving of={of}>
        {(title, visible) => (
          <ScoringSheet
            title={title}
            visible={visible}
            onClose={() => {
              closed++
            }}
          >
            <Field />
          </ScoringSheet>
        )}
      </KeptWhileLeaving>
    )
    await draw(kept(undefined))
    expect(text()).equals('')
    await draw(kept('Settings'))
    await act(async () => {
      find('[aria-label="Dismiss sheet"]')!.click()
    })
    expect(closed).equals(1)
    await draw(kept(undefined))
    expect(text()).includes('Settings')
    const out = id('Scoring sheet')!.closest<HTMLElement>('[inert], .inert')
    const body = document.querySelector<HTMLElement & { inert?: boolean }>(
      '[aria-modal="true"]'
    )!
    const inert = [...body.querySelectorAll<HTMLElement>('*')].some(
      node => (node as { inert?: boolean }).inert === true
    )
    expect(out != null || inert, 'takes no focus').equals(true)
    await act(async () => {
      find('[aria-label="Dismiss sheet"]')!.click()
    })
    expect(closed).equals(1)
    await wait(DISMISS_MS + 60)
    expect(text()).equals('')
    await draw(kept('Settings'))
    expect(mounts).equals(2)
  })

  it('take turns: the next one opens once the one before has gone', async function () {
    const turns = (of: string | undefined): React.ReactElement => (
      <SheetTurns of={of} keyOf={title => title}>
        {(title, visible) => sheet(title, visible)}
      </SheetTurns>
    )
    await draw(turns('Settings'))
    expect(text()).includes('About Settings')
    await draw(turns('Overrides'))
    // One modal at a time: the first is still on its way out.
    expect(text()).includes('About Settings')
    expect(text()).not.includes('About Overrides')
    await wait(DISMISS_MS + 100)
    expect(text()).includes('About Overrides')
    expect(text()).not.includes('About Settings')
    await draw(turns(undefined))
    expect(text()).includes('About Overrides')
    await wait(DISMISS_MS + 60)
    expect(text()).equals('')
  })

  it('cross-fade their content in place when it changes', async function () {
    const shown = (contentId: string): React.ReactElement => (
      <ScoringSheet
        title={contentId}
        contentId={contentId}
        onClose={() => undefined}
      >
        <Text>{`Step ${contentId}`}</Text>
      </ScoringSheet>
    )
    await draw(shown('one'))
    const modal = find('[aria-modal="true"]')
    await draw(shown('two'))
    expect(find('[aria-modal="true"]')).equals(modal)
    await wait(EXIT_MS + 200)
    expect(text()).includes('Step two')
    expect(text()).not.includes('Step one')
  })

  it('open and collapse an error line with its last words', async function () {
    await draw(<ScoringError message={undefined} />)
    expect(text()).equals('')
    await draw(<ScoringError message="No connection" gap={8} />)
    expect(text()).equals('No connection')
    await draw(<ScoringError message={undefined} gap={8} />)
    expect(text()).equals('No connection')
    await wait(EXIT_MS + 120)
    expect(text()).equals('')
  })
})
