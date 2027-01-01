import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Pressable, Text } from 'react-native'

import { layOutAll } from '../../test/easedIn'
import { onSteadyClock } from '../../test/steadyClock'
import {
  createModalPresence,
  DISMISS_MS,
  ModalPresenceProvider
} from '../components/modalPresence'
import { GROW_OUT_MS } from '../components/presenceMotion'
import { EXIT_MS } from '../components/stateMotion'
import { SharedMotionPreference } from '../components/useMotionPreference'
import type { BaseProjection } from '../field/fieldTypes'
import { ThemeProvider } from '../theme/ThemeContext'
import { EasedMessage } from './EasedMessage'
import { FIELD_SCALE, FieldMotion, FieldMotions } from './FieldMotion'
import { InstructionToast } from './InstructionToast'
import { settledTop } from './scoringMenuAnchor'
import { contains, MenuPanel, rowAt } from './ScoringMenuPanel'
import { ScoringSheet } from './ScoringSheet'
import { SwitchHitterHint } from './SwitchHitterHint'
import { TagBaseLabels } from './TagBaseLabels'
import { HeldSheet, HeldSheets } from './useHeldSheet'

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
  onSteadyClock()
  it('take a press in their first frame, and none from the first frame of their exit, then go', async function () {
    let presses = 0
    const view = (open: boolean, text: string): React.ReactElement => (
      <FieldMotion open={open} from={FIELD_SCALE} origin={[0, 0]} testID="done">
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
      <SwitchHitterHint shown={open} onDismiss={() => dismissed++} />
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
  onSteadyClock()
  const panelRef = createRef<HTMLDivElement>()
  const menu = (open: boolean): React.ReactElement => (
    <MenuPanel
      shown={open}
      label="More"
      panel={panelRef}
      style={{ left: open ? 10 : 90, bottom: 20 }}
      origin="0% 100%"
    >
      <button data-more="Balk">Balk</button>
    </MenuPanel>
  )

  it('rests where it opened as it goes back into its button, and takes no press', async function () {
    await draw(menu(true))
    const panel = find('[role="menu"]')!
    expect(panelRef.current).equals(panel)
    expect(panel.style.left).equals('10px')
    expect(panel.style.pointerEvents).equals('')
    await draw(menu(false))
    expect(find('[role="menu"]')).equals(null)
    expect(panelRef.current).equals(panel)
    expect(panel.style.left).equals('10px')
    expectLeaving(panel, 'More')
    await wait(GROW_OUT_MS + 40)
    expect(panel.isConnected).equals(false)
  })

  it('finds the row under a drag by where it rests, scrolled or not, and none beside the panel', function () {
    const panel = document.createElement('div')
    const look = document.createElement('div')
    const rows = [0, 1, 2].map(index => {
      const row = document.createElement('button')
      row.dataset.more = String(index)
      for (const [name, value] of Object.entries({
        offsetTop: 1 + index * 40,
        offsetHeight: 40,
        offsetParent: look
      }))
        Object.defineProperty(row, name, { value })
      look.append(row)
      return row
    })
    Object.defineProperty(look, 'clientTop', { value: 1 })
    panel.append(look)
    panel.getBoundingClientRect = () => new window.DOMRect(100, 200, 100, 122)
    // The look inside may be drawn at any size: only the layout counts.
    for (const row of rows)
      row.getBoundingClientRect = () => new window.DOMRect(100, 320, 1, 1)
    expect(settledTop(rows[1])).equals(242)
    const at = (x: number, y: number): string | undefined =>
      contains(panel.getBoundingClientRect(), { x, y })
        ? rowAt(panel, { x, y }, '[data-more]')?.dataset.more
        : undefined
    expect(rowAt(undefined, { x: 150, y: 210 }, '[data-more]')).equals(
      undefined
    )
    expect(at(150, 210)).equals('0')
    expect(at(150, 250)).equals('1')
    expect(at(50, 250)).equals(undefined)
    expect(at(150, 400)).equals(undefined)
    expect(at(100, 200)).equals(undefined)
    look.scrollTop = 40
    expect(at(150, 210)).equals('1')
  })
})

describe('the sheets of the scoring screen', function () {
  onSteadyClock()
  const sheet = (title: string): React.ReactElement => (
    <ScoringSheet key={title} title={title} onClose={() => undefined}>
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
      <HeldSheet>
        {of != null && (
          <ScoringSheet
            title={of}
            onClose={() => {
              closed++
            }}
          >
            <Field />
          </ScoringSheet>
        )}
      </HeldSheet>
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
    // jsdom keeps `inert` as a property alone.
    let inert = false
    for (
      let node = id('Scoring sheet');
      node != null;
      node = node.parentElement
    )
      inert ||= node.inert
    expect(inert, 'takes no focus').equals(true)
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
      <HeldSheets>
        <HeldSheet>{of != null && sheet(of)}</HeldSheet>
      </HeldSheets>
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

  it('open and collapse an error line with its last words', async function () {
    const line = (message: string | undefined): React.ReactElement => (
      <SharedMotionPreference.Provider value={false}>
        <EasedMessage message={message} gapBefore={8} />
      </SharedMotionPreference.Provider>
    )
    const restoreLayout = layOutAll()
    try {
      await draw(line(undefined))
      expect(text()).equals('')
      await draw(line('No connection'))
      expect(text()).equals('No connection')
      await draw(line(undefined))
      expect(text()).equals('No connection')
      await wait(EXIT_MS + 300)
      expect(text()).equals('')
    } finally {
      restoreLayout()
    }
  })
})
