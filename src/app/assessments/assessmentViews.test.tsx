import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { PixelRatio, Platform } from 'react-native'
import Animated from 'react-native-reanimated'

import { conflict } from '../../common/errors'
import { fieldExample } from '../../test/assessmentExamples'
import {
  button,
  changeField,
  click,
  type Fiber,
  fiberPath,
  mountAssessment,
  nativeProp
} from '../../test/assessmentUiHarness'
import {
  NO_SECURE_SOURCE_MESSAGE,
  refusingSource,
  withSecureSource
} from '../../test/secureSource'
import { steadily } from '../../test/steadyClock'
import { Expanding, MOST_EASED } from '../components/Expanding'
import { ListCard } from '../components/ListCard'
import { SettingToggleRow } from '../components/settings/SettingToggleRow'
import { StateCrossFade } from '../components/StateCrossFade'
import { ENTER_MS, EXIT_MS, REDUCED_MS } from '../components/stateMotion'
import { getTheme } from '../theme/ThemeContext'
import { AssessmentEntry } from './AssessmentEntry'
import { AssessmentResultsView, SWAPPED_MS } from './AssessmentResultsView'
import {
  AssessmentTable,
  fourDigitsWidth,
  tableWindow
} from './AssessmentTable'
import { AssessorSheet } from './AssessorSheet'
import type { EntryCell } from './entryQueue'
import { RubricEditor } from './RubricEditor'

let close: (() => Promise<void>) | undefined
afterEach(async () => {
  await close?.()
  close = undefined
})
const page = (): string => document.body.textContent ?? ''
const wait = async (n: number): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, n))
  })
}
/**
 * Lets the entry list fade out, take up what the controls now ask for, and
 * fade back in: it swaps its rows only once it is unseen, and takes up the
 * next change once it shows again.
 */
const listed = async (): Promise<void> => {
  const shown = (): boolean => {
    const fade = document.querySelector<HTMLElement>(
      '[data-testid="assessment-entry-list-fade"]'
    )
    const opacity = fade == null ? '' : fade.style.opacity
    return opacity === '' || Number(opacity) >= 0.999
  }
  // The fade starts on the next frame; then it shows again, and stays shown
  // long enough that no change it held back is fading in turn.
  await wait(EXIT_MS)
  for (let tries = 0, calm = 0; calm < 3; tries++) {
    if (tries > 100) throw Error('The entry list never settled')
    await wait(40)
    calm = shown() ? calm + 1 : 0
  }
}
/** Lets a `StateCrossFade`'s old layer finish leaving, with motion on or reduced. */
const faded = async (): Promise<void> => {
  await wait(Math.max(EXIT_MS, REDUCED_MS) + 80)
}
/** Chooses a `SegmentedPill` region, by its label. */
const tab = async (label: string): Promise<void> => {
  const node = document.querySelector<HTMLElement>(
    '[role="tab"][aria-label="' + label + '"]'
  )
  if (node == null) throw Error('Missing tab ' + label)
  await act(async () => {
    node.click()
  })
}
/** A button whose icon is drawn ahead of its label. */
const iconButton = (label: string): HTMLElement => {
  const node = [
    ...document.querySelectorAll<HTMLElement>('[role="button"]')
  ].find(n => n.textContent?.trim().endsWith(label) === true)
  if (node == null) throw Error('Missing button ' + label)
  return node
}
/** A row's green check, shown once its save lands. */
const savedMark = (): boolean =>
  document.querySelector('[aria-label="Saved"]') != null
/** Whether any control is labelled, or reads, `label`. */
const hasButton = (label: string): boolean => {
  try {
    button(label)
    return true
  } catch {
    return false
  }
}
/** A colour as the browser reports it. */
const colour = (value: string): string => {
  const probe = document.createElement('div')
  probe.style.color = value
  return probe.style.color
}

describe('league field entry and review', () => {
  for (const platform of ['android', 'web'] as const) {
    for (const page of ['entry', 'results'] as const) {
      it(`keeps the ${page} search focused while filtering on ${platform}`, async () => {
        const previous = Platform.OS
        try {
          Platform.OS = platform
          const data = fieldExample()
          close = await mountAssessment(
            page === 'entry' ? (
              <AssessmentEntry
                data={data}
                userId="cal"
                onWrite={async () => ({ version: 1 })}
              />
            ) : (
              <AssessmentResultsView
                data={data}
                userId="cal"
                onInclude={async () => {}}
                onExport={async () => {}}
              />
            )
          )
          const input = document.querySelector<HTMLInputElement>(
            'input[aria-label="Find by number or name"]'
          )!
          const dock = input.closest('[data-testid="search-dock"]')
          const clearance = document.querySelector<HTMLElement>(
            '[data-testid="search-field-clearance"]'
          )
          if (platform === 'android') {
            expect(dock).not.eq(null)
            expect(clearance).not.eq(null)
            const initial = clearance!.style.height
            const measure = nativeProp<(height: number) => void>(
              dock!,
              'onHeight'
            )
            await act(async () => {
              measure(120)
            })
            expect(clearance!.style.height).not.eq(initial)
            expect(dock!.contains(clearance)).eq(false)
          } else {
            expect(dock).eq(null)
            expect(clearance).eq(null)
          }
          input.focus()
          await changeField('Find by number or name', 'Frank')
          await listed()
          expect(document.activeElement).eq(input)
          const label =
            page === 'entry' ? 'Throwing for Ted Williams' : 'View Ted Williams'
          expect(document.querySelector('[aria-label="' + label + '"]')).eq(
            null
          )
          await click('Clear search')
          await listed()
          expect(document.querySelector('[aria-label="' + label + '"]')).not.eq(
            null
          )
          expect(input.value).eq('')
        } finally {
          Platform.OS = previous
        }
      })
    }
  }
  it('restores the last rated player once the list has measured their row', async () => {
    const data = fieldExample()
    data.assessment.lastPlayerId = 'ted'
    close = await mountAssessment(
      <AssessmentEntry
        data={data}
        userId="cal"
        onWrite={async () => ({ version: 1 })}
      />
    )
    type Node = HTMLElement & {
      __reactLayoutHandler?: (event: unknown) => void
      getScrollResponder?: () => unknown
    }
    const nodes = (label: string): Node[] => {
      const ancestors: Node[] = []
      for (
        let node: Node | null = button(label);
        node != null;
        node = node.parentElement
      )
        ancestors.push(node)
      return ancestors
    }
    // The list's cell around the player's row, which it measures.
    const cell = (name: string): Node =>
      nodes('Edit Observation for ' + name).find(
        node => node.__reactLayoutHandler != null
      )!
    const scroller = nodes('Edit Observation for Ted Williams').find(
      node => node.getScrollResponder != null
    )!
    const layout = async (name: string, y: number): Promise<void> => {
      await act(async () => {
        cell(name).__reactLayoutHandler!({
          nativeEvent: { layout: { x: 0, y, width: 300, height: 80 } }
        })
      })
    }
    const sized = async (): Promise<void> => {
      await act(async () => {
        nativeProp<(width: number, height: number) => void>(
          cell('Ted Williams'),
          'onContentSizeChange'
        )(300, 400)
      })
    }
    // Only the first row measured: the list jumps to where Ted's row
    // should be, by the rows' average height, and tries again.
    await layout('Frank Thomas', 0)
    await sized()
    expect(scroller.scrollTop).eq(80)
    await layout('Ted Williams', 155)
    await sized()
    expect(scroller.scrollTop).eq(155)
    // Once only: a later change of size leaves the assessor's own scroll.
    scroller.scrollTop = 65
    await layout('Ted Williams', 170)
    await sized()
    expect(scroller.scrollTop).eq(65)
  })
  it('mounts about a screen of wheel rows and keeps two screens either side', async () => {
    close = await mountAssessment(
      <AssessmentEntry
        data={fieldExample()}
        userId="cal"
        onWrite={async () => ({ version: 1 })}
      />
    )
    const row = button('Edit Observation for Ted Williams')
    expect(nativeProp<number>(row, 'initialNumToRender')).eq(8)
    expect(nativeProp<number>(row, 'maxToRenderPerBatch')).eq(5)
    expect(nativeProp<number>(row, 'windowSize')).eq(5)
  })
  it('keeps the authored two-line note keyed to its original player across sorting and navigation', async () => {
    const data = fieldExample()
    const writes: EntryCell[] = []
    const back = 0
    close = await mountAssessment(
      <AssessmentEntry
        data={data}
        userId="cal"
        onWrite={async cell => {
          writes.push({ ...cell })
          return { version: 2 }
        }}
      />
    )
    await click('Player name')
    await listed()
    await click('Player name ascending')
    await listed()
    await click('Edit Observation for Ted Williams')
    await changeField('Observation note', 'Charged the ball\nQuick transfer')
    await click('Done')
    await click('Player number')
    await wait(225)
    expect(
      writes.map(c => [c.playerId, c.ratingId, c.value, c.version])
    ).deep.eq([['ted', 'note', 'Charged the ball\nQuick transfer', 1]])
    expect(savedMark()).eq(true)
    // The entry page has no Back of its own.
    expect(hasButton('Back')).eq(false)
    expect(back).eq(0)
  })
  it('keeps two players of one name in one order, whichever way the names are sorted', async () => {
    const data = fieldExample()
    data.players = ['b', 'c', 'a'].map((userId, at) => ({
      ...data.players[0],
      userId,
      name: userId === 'c' ? 'Ernie Banks' : 'Babe Ruth',
      number: 30 + at
    }))
    close = await mountAssessment(
      <AssessmentEntry
        data={data}
        userId="cal"
        onWrite={async () => ({ version: 1 })}
      />
    )
    const numbers = (): string[] =>
      (document.body.textContent ?? '').match(/3[012](?!\d)/g) ?? []
    expect(numbers()).deep.eq(['30', '31', '32'])
    await click('Player name')
    await listed()
    expect(numbers()).deep.eq(['32', '30', '31'])
    await click('Player name ascending')
    await listed()
    expect(numbers()).deep.eq(['31', '32', '30'])
  })
  it('dismisses an unchanged note without enqueuing an edit and saves a deliberate clear', async () => {
    const writes: EntryCell[] = []
    close = await mountAssessment(
      <AssessmentEntry
        data={fieldExample()}
        userId="cal"
        onWrite={async cell => {
          writes.push({ ...cell })
          return { version: cell.version + 1 }
        }}
      />
    )
    await click('Edit Observation for Frank Thomas')
    await click('Done')
    await click('Edit Observation for Ted Williams')
    await click('Done')
    await wait(225)
    expect(writes).deep.eq([])
    await click('Edit Observation for Ted Williams')
    await changeField('Observation note', '')
    await click('Done')
    await wait(225)
    await click('Edit Observation for Ted Williams')
    await click('Done')
    await wait(225)
    expect(
      writes.map(w => [w.playerId, w.ratingId, w.value, w.version])
    ).deep.eq([['ted', 'note', null, 1]])
  })
  it('recovers a failed note after leaving and reapplies it only after the assessor reviews the other saved value', async () => {
    const data = fieldExample()
    const owner = {}
    const attempts: Array<[number, EntryCell['value']]> = []
    let rejectSave: (e: Error) => void = () => {}
    const write = async (cell: EntryCell): Promise<{ version: number }> => {
      attempts.push([cell.version, cell.value])
      if (attempts.length === 1)
        return await new Promise((_resolve, reject) => {
          rejectSave = reject
        })
      return { version: cell.version + 1 }
    }
    const open = async (userId: string): Promise<() => Promise<void>> =>
      await mountAssessment(
        <AssessmentEntry
          data={data}
          userId={userId}
          queueOwner={owner}
          onWrite={write}
        />
      )
    close = await open('cal')
    await click('Edit Observation for Ted Williams')
    await changeField('Observation note', 'Quick transfer')
    await click('Done')
    await close()
    close = undefined
    rejectSave(
      conflict('Another edit was saved.', {
        reason: 'entryVersion',
        value: 'Other note',
        version: 3
      })
    )
    await wait(0)
    close = await open('other')
    expect(page()).not.contains('Other note')
    await close()
    close = await open('cal')
    expect(page()).contains('Current saved value · Other note')
    expect(attempts).deep.eq([[1, 'Quick transfer']])
    await click('Apply my edit')
    expect(attempts).deep.eq([
      [1, 'Quick transfer'],
      [3, 'Quick transfer']
    ])
    expect(savedMark()).eq(true)
    // The failure collapses under its row, then is gone.
    await wait(REDUCED_MS + 100)
    expect(page()).not.contains('Apply my edit')
  })
  it('shows the personal empty state when only another assessor has ratings', async () => {
    const data = fieldExample()
    close = await mountAssessment(
      <AssessmentResultsView
        data={data}
        userId="new-assessor"
        onInclude={async () => {}}
        onExport={async () => {}}
      />
    )
    expect(page()).not.contains('No ratings yet')
    await tab('My ratings')
    expect(page()).contains('2 players · 0 complete · 0 partial · 2 unrated')
    // It opens once the table's old body has faded out and the new is in.
    await faded()
    await wait(SWAPPED_MS)
    expect(page()).contains('No ratings yet')
    await tab('Combined ratings')
    // It collapses once the old body has gone, then is gone.
    for (
      let tries = 0;
      tries < 60 && page().includes('No ratings yet');
      tries++
    )
      await wait(50)
    expect(page()).not.contains('No ratings yet')
  })
  it('shows the saved value after a version conflict and reapplies the queued reading only when asked', async () => {
    const data = fieldExample()
    const writes: EntryCell[] = []
    close = await mountAssessment(
      <AssessmentEntry
        data={data}
        userId="cal"
        onWrite={async cell => {
          writes.push({ ...cell })
          if (writes.length === 1)
            throw conflict('This has changed. Refresh and try again.', {
              reason: 'entryVersion',
              version: 1,
              value: 2
            })
          return { version: 2 }
        }}
      />
    )
    const wheel = document.querySelector(
      '[aria-label="Throwing for Ted Williams"]'
    )!
    await act(async () => {
      wheel.dispatchEvent(
        new window.KeyboardEvent('keydown', {
          key: 'ArrowRight',
          bubbles: true
        })
      )
    })
    await wait(200)
    expect(writes).length(1)
    expect(page()).includes('Current saved value · 2')
    expect(Object.keys(writes[0])).not.includes('reviewedDefinition')
    await click('Apply my edit')
    expect(writes).length(2)
    expect(writes[1]).includes({ value: writes[0].value, version: 1 })
    expect(Object.keys(writes[1])).not.includes('reviewedDefinition')
  })
  it('lets an assessor scroll both axes from the keyboard and dismiss the sheet without changing inclusion', async () => {
    const data = fieldExample()
    let dismissed = 0
    let writes = 0
    close = await mountAssessment(
      <AssessorSheet
        assessment={data.assessment}
        player={data.players[0]}
        onClose={() => {
          dismissed++
        }}
        onInclude={async () => {
          writes++
        }}
      />
    )
    const rows = document.querySelector<HTMLElement>(
      '[data-testid="assessment-assessor-rows"]'
    )!
    Object.defineProperty(rows, 'scrollHeight', {
      configurable: true,
      value: 1200
    })
    const key = async (key: string): Promise<boolean> => {
      const event = new window.KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        key
      })
      await act(async () => {
        rows.dispatchEvent(event)
      })
      return event.defaultPrevented
    }
    expect(await key('ArrowDown')).eq(true)
    expect(rows.scrollTop).eq(46)
    expect(await key('End')).eq(true)
    expect(rows.scrollTop).eq(1200)
    expect(await key('Home')).eq(true)
    expect(rows.scrollTop).eq(0)
    let horizontal: HTMLElement | null = rows.parentElement
    while (horizontal !== null && !('scrollToEnd' in horizontal))
      horizontal = horizontal.parentElement
    expect(horizontal).not.eq(null)
    const scrolled: Array<{ x: number; animated: boolean }> = []
    Object.defineProperty(horizontal!, 'scrollTo', {
      configurable: true,
      value: (options: { x: number; animated: boolean }) =>
        scrolled.push(options)
    })
    expect(await key('ArrowRight')).eq(true)
    expect(await key('ArrowLeft')).eq(true)
    expect(scrolled).deep.eq([
      { x: 90, animated: false },
      { x: 0, animated: false }
    ])
    expect(await key('Tab')).eq(false)
    expect(await key('Escape')).eq(true)
    expect([dismissed, writes]).deep.eq([1, 0])
  })

  it('shows per-author observations and exports only the selected columns in displayed sort order', async () => {
    const data = fieldExample()
    let output: unknown
    close = await mountAssessment(
      <AssessmentResultsView
        data={data}
        userId="cal"
        onInclude={async () => {}}
        onExport={async (q, columns) => {
          output = { q, columns }
        }}
      />
    )
    expect(page()).contains('2 players · 1 complete · 0 partial · 1 unrated')
    expect(page()).contains('Cal Ripken: Clean throw')
    await click('Throwing')
    await faded()
    await click('Throwing ascending')
    await tab('My ratings')
    await click('Columns')
    const observed = document.querySelector<HTMLInputElement>(
      'input[role="switch"][aria-label="Show Skills observed"]'
    )!
    await act(async () => {
      observed.click()
    })
    expect(observed.checked).eq(false)
    await click('Done')
    await act(async () => {
      iconButton('Export CSV').click()
    })
    const sent = output as { q: Record<string, unknown>; columns: string[] }
    expect(sent.q).deep.include({
      sort: 'rating/arm',
      mine: 'cal',
      descending: true
    })
    expect(sent.columns).not.include('observed')
    await click('Assessor ratings for Ted Williams')
    expect(page()).contains('Ozzie Smith')
    expect(page()).contains('Clean throw')
    await click('Done')
    await tab('Combined ratings')
  })
  it('explains a zero divisor in an original and only in an included combined result', async () => {
    const data = fieldExample()
    const player = data.players[0]
    player.observations[0].scores.average = { value: null, reason: 'zero' }
    player.combined.average = { value: null, contributors: 0 }
    for (const included of [false, true]) {
      player.observations[0].included = included
      close = await mountAssessment(
        <AssessorSheet
          assessment={data.assessment}
          player={player}
          onClose={() => {}}
          onInclude={async () => {}}
        />
      )
      expect(page().match(/N\/A · divisor is zero/g)).length(included ? 2 : 1)
      await close()
      close = undefined
    }
  })
  it('retains the old inclusion on failure and retries the same player and assessor', async () => {
    const data = fieldExample()
    const calls: unknown[][] = []
    close = await mountAssessment(
      <AssessorSheet
        assessment={data.assessment}
        player={data.players[0]}
        onClose={() => {}}
        onInclude={async (...args) => {
          calls.push(args)
          if (calls.length === 1) throw Error('Try again')
        }}
      />
    )
    expect(page()).contains('Combined ratings')
    expect(page()).contains('2 contributors')
    expect(page()).contains('1 contributor')
    const toggle = document.querySelector(
      '[aria-label="Included rating for Cal Ripken"]'
    )!
    await act(async () => {
      nativeProp<(v: boolean) => void>(toggle, 'onValueChange')(false)
    })
    expect(page()).contains('Try again')
    await click('Retry')
    expect(calls).deep.eq([
      ['ted', 'cal', false, 0],
      ['ted', 'cal', false, 0]
    ])
  })
  it('disables inclusion controls for a coach and after permanent close', async () => {
    for (const state of ['open', 'closed'] as const) {
      const data = fieldExample()
      close = await mountAssessment(
        <AssessorSheet
          assessment={{
            ...data.assessment,
            canAdmin: state === 'closed',
            state
          }}
          player={data.players[0]}
          onClose={() => {}}
          onInclude={async () => {
            throw Error('unexpected write')
          }}
        />
      )
      const toggle = document.querySelector(
        '[aria-label="Included rating for Cal Ripken"]'
      )!
      expect(nativeProp<boolean>(toggle, 'disabled')).eq(true)
      await close()
      close = undefined
    }
  })
  it('blocks competing text columns, invalid formulas and deleting referenced numeric ratings', async () => {
    const data = fieldExample()
    let saved: unknown
    let returns = 0
    close = await mountAssessment(
      <RubricEditor
        assessment={data.assessment}
        onBack={() => {
          returns++
        }}
        onSave={async ratings => {
          saved = ratings
        }}
      />
    )
    await click('Remove rating A')
    expect(page()).contains('reference to A')
    await click('A type Integer')
    await click('Text')
    expect(page()).contains('already uses Text')
    await changeField('C formula', '=Z')
    await click('Save ratings')
    expect(saved).eq(undefined)
    await changeField('C formula', '=(A+B)/2')
    await click('Save ratings')
    expect(saved).to.have.length(4)
    expect(returns).eq(1)
  })
})

/** The cell a rating grid key test reads: its own test id. */
const cellOf = (id: string): HTMLElement =>
  document.querySelector<HTMLElement>('[data-testid="rubric-' + id + '"]')!
const focusedCell = (): string | null =>
  document.activeElement?.getAttribute('data-testid') ?? null
/** Presses a key in a cell; answers whether the grid took it from the browser. */
async function key(id: string, name: string, shift = false): Promise<boolean> {
  const event = new window.KeyboardEvent('keydown', {
    key: name,
    shiftKey: shift,
    bubbles: true,
    cancelable: true
  })
  await act(async () => {
    cellOf(id).dispatchEvent(event)
  })
  await wait(40)
  return event.defaultPrevented
}
/** The style function of the Pressable that drew a host node. */
function pressStyle(node: Element): (state: { pressed: boolean }) => unknown[] {
  const key = Object.keys(node).find(k => k.startsWith('__reactFiber'))!
  let fiber = (node as unknown as Record<string, any>)[key]
  while (fiber != null && typeof fiber.memoizedProps?.style !== 'function')
    fiber = fiber.return
  if (fiber == null) throw Error('Missing a style function')
  return fiber.memoizedProps.style
}

describe('defining ratings from the keyboard and saving them directly', () => {
  const editor = async (
    assessment = fieldExample().assessment,
    onSave: (r: unknown) => Promise<void> = async () => {},
    onBack: () => void = () => {}
  ): Promise<void> => {
    close = await mountAssessment(
      <RubricEditor assessment={assessment} onSave={onSave} onBack={onBack} />
    )
  }

  it('tabs right across a row, then to the next row’s first cell, and back (R1)', async () => {
    await editor()
    cellOf('A-name').focus()
    const order = ['A-name']
    for (let i = 0; i < 5; i++) {
      expect(await key(order.at(-1)!, 'Tab'), order.at(-1)).eq(true)
      order.push(focusedCell()!.replace('rubric-', ''))
    }
    expect(order).deep.eq([
      'A-name',
      'A-description',
      'A-type',
      'A-minimum',
      'A-maximum',
      'B-name'
    ])
    for (const at of [...order].reverse().slice(0, -1)) {
      cellOf(at).focus()
      expect(await key(at, 'Tab', true)).eq(true)
      expect(focusedCell()).eq('rubric-' + order[order.indexOf(at) - 1])
    }
    // The move is immediate: a key typed straight after Tab, with no frame
    // in between, already reaches the next cell.
    cellOf('B-name').focus()
    const tab = new window.KeyboardEvent('keydown', {
      key: 'Tab',
      bubbles: true,
      cancelable: true
    })
    act(() => {
      cellOf('B-name').dispatchEvent(tab)
    })
    expect(focusedCell()).eq('rubric-B-description')
    // The grid's last cell, D's Type, and A Name leave the key to the browser.
    cellOf('D-type').focus()
    expect(await key('D-type', 'Tab')).eq(false)
    expect(focusedCell()).eq('rubric-D-type')
    cellOf('A-name').focus()
    expect(await key('A-name', 'Tab', true)).eq(false)
    expect(focusedCell()).eq('rubric-A-name')
  })

  it('moves Enter down to the same field in the next row (R2)', async () => {
    await editor()
    cellOf('A-minimum').focus()
    expect(await key('A-minimum', 'Enter')).eq(true)
    expect(focusedCell()).eq('rubric-B-minimum')
  })

  it('makes the whole Type cell a link-blue press target at the value size (R3)', async () => {
    await editor()
    const type = cellOf('A-type')
    expect(type.getAttribute('role')).eq('button')
    expect(type.getAttribute('aria-label')).eq('A type Integer')
    expect(getComputedStyle(type).width).eq('85px')
    // Drawn with UmpireCell's own cell, compact and divided styles, as the
    // Description cell's UmpireCell beside it is, and no UmpireCell around it.
    const cell = cellOf('A-description').parentElement!
    for (const side of [
      'paddingLeft',
      'paddingTop',
      'borderRightWidth',
      'borderRightColor',
      'borderBottomWidth',
      'justifyContent'
    ] as const)
      expect(getComputedStyle(type)[side], side).eq(
        getComputedStyle(cell)[side]
      )
    expect(type.parentElement!.children.length).gt(1)
    const style = pressStyle(type)
    const flat = (pressed: boolean): Record<string, unknown> =>
      Object.assign({}, ...style({ pressed }).flat().filter(Boolean))
    expect(flat(false).width).eq(85)
    expect(flat(true).opacity).eq(0.6)
    expect(flat(false).opacity).eq(undefined)
    const value = [...type.querySelectorAll<HTMLElement>('*')].find(
      n => n.childElementCount === 0 && n.textContent === 'Integer'
    )!
    const probe = document.createElement('div')
    probe.style.color = getTheme().linkTextColor
    expect(getComputedStyle(value).color).eq(probe.style.color)
    // The Name cell's own value size (s.text), not the grid's smaller one:
    // react-native-web gives both the one atomic font-size class.
    const size = (node: Element): string | undefined =>
      /r-fontSize-\S+/.exec(node.className)?.[0]
    expect(size(value)).not.eq(undefined)
    expect(size(value)).eq(size(cellOf('A-name')))
    await click('A type Integer')
    expect(page()).contains('Rating type')
    await click('Decimal')
    expect(cellOf('A-type').getAttribute('aria-label')).eq('A type Decimal')
    // The sheet has slid away, and its modal with it.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, EXIT_MS + 30))
    })
    expect(page()).not.contains('Rating type')
    cellOf('A-type').focus()
    expect(await key('A-type', 'Tab')).eq(true)
    expect(focusedCell()).eq('rubric-A-minimum')
    cellOf('B-type').focus()
    expect(await key('B-type', 'Enter')).eq(true)
    expect(page()).contains('Rating type')
  })

  it('saves directly with Save ratings, with no review step (R4)', async () => {
    const saved: unknown[] = []
    let backs = 0
    await editor(
      fieldExample().assessment,
      async r => {
        saved.push(r)
      },
      () => {
        backs++
      }
    )
    for (const gone of ['Review ratings', 'Validate ratings', 'Sample player'])
      expect(page()).not.contains(gone)
    await click('Save ratings')
    expect(saved).length(1)
    expect((saved[0] as Array<{ letter: string }>).map(r => r.letter)).deep.eq([
      'A',
      'B',
      'C',
      'D'
    ])
    expect(backs).eq(1)
  })

  it('saves nothing with problems, lists them once inline and focuses the first (R5)', async () => {
    const saved: unknown[] = []
    await editor(fieldExample().assessment, async r => {
      saved.push(r)
    })
    await changeField('B minimum', '9')
    await click('Save ratings')
    expect(saved).length(0)
    await wait(40)
    expect(focusedCell()).eq('rubric-B-maximum')
    const problems = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].filter(n => n.textContent?.startsWith('B · ') === true)
    expect(problems.length).gte(1)
    expect(new Set(problems.map(n => n.textContent)).size).eq(problems.length)
    cellOf('A-name').focus()
    // At once, with no frame in between: the cell is already drawn.
    act(() => {
      problems[0].click()
    })
    expect(focusedCell()).eq('rubric-B-maximum')
    await close!()
    close = undefined
    // A rubric with no numeric rating saves: starting is where that is checked.
    const notes = fieldExample().assessment
    notes.rubric = notes.rubric.filter(r => r.type === 'text')
    await editor(notes, async r => {
      saved.push(r)
    })
    await click('Save ratings')
    expect(saved).length(1)
  })

  it('has no Save ratings and no focusable Type cell when read-only (R6)', async () => {
    await editor({ ...fieldExample().assessment, rubricLocked: true })
    expect(page()).not.contains('Save ratings')
    const type = cellOf('A-type')
    expect(type.getAttribute('tabindex')).not.eq('0')
    expect(type.getAttribute('aria-disabled')).eq('true')
    cellOf('A-name').focus()
    expect(await key('A-name', 'Tab')).eq(false)
  })
  it('grows and collapses rows and problem lines, cross-fades type cells, and moves what is below (Q3)', async () => {
    /** The nearest component above a node that was given a prop. */
    const motionOf = (node: Element, name: string): string => {
      const at = Object.keys(node).find(k => k.startsWith('__reactFiber'))!
      let fiber = (node as unknown as Record<string, any>)[at]
      while (fiber != null && fiber.memoizedProps?.[name] === undefined)
        fiber = fiber.return
      if (fiber == null) throw Error('Missing ' + name)
      return (fiber.memoizedProps[name].constructor.name as string).replace(
        /^_/,
        ''
      )
    }
    /** The `Expanding` a node is drawn in: whether it is open, and grew in. */
    const expandingOf = (
      node: Element
    ): { open: boolean; appear?: boolean } => {
      const at = Object.keys(node).find(k => k.startsWith('__reactFiber'))!
      let fiber = (node as unknown as Record<string, any>)[at]
      while (fiber != null && fiber.type !== Expanding) fiber = fiber.return
      if (fiber == null) throw Error('Not in an Expanding')
      return fiber.memoizedProps
    }
    await editor()
    // Both halves of a row grow and collapse, each in its own Expanding,
    // and what the screen first drew does not grow in.
    for (const cell of ['A-name', 'A-description']) {
      expect(expandingOf(cellOf(cell)).open, cell).eq(true)
      expect(expandingOf(cellOf(cell)).appear, cell).eq(false)
    }
    // Min and Max sit in one slot that cross-fades with the Formula cell.
    const slot = (cell: string): Element =>
      cellOf(cell).closest('[data-testid]')!.parentElement!.parentElement!
    expect(slot('A-minimum')).eq(slot('A-maximum'))
    expect(slot('A-minimum').contains(cellOf('A-description'))).eq(false)
    expect(motionOf(cellOf('A-minimum'), 'entering')).eq('FadeIn')
    expect(motionOf(cellOf('A-minimum'), 'exiting')).eq('FadeOut')
    // A problem line grows in under the rows.
    await changeField('B minimum', '9')
    const line = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].find(n => n.textContent?.startsWith('B · ') === true)!
    expect(expandingOf(line).open).eq(true)
    expect(expandingOf(line).appear).eq(true)
    // Add rating grows a row in; Remove collapses it, still drawn until it
    // has gone.
    await click('Add rating')
    expect(cellOf('E-name')).not.eq(null)
    expect(expandingOf(cellOf('E-name')).appear).eq(true)
    await click('Remove rating E')
    expect(cellOf('E-name')).not.eq(null)
    expect(expandingOf(cellOf('E-name')).open).eq(false)
    expect(expandingOf(cellOf('E-description')).open).eq(false)
    await wait(EXIT_MS + 120)
    expect(document.querySelector('[data-testid="rubric-E-name"]')).eq(null)
  })

  it('says when every rating letter is in use, and adds no more (Q36)', async () => {
    await editor()
    for (let added = 0; !page().includes('All 26 rating letters'); added++) {
      expect(added, 'rows added').lt(26)
      await click('Add rating')
    }
    expect(cellOf('Z-name')).not.eq(null)
    expect(button('Add rating').getAttribute('aria-disabled')).eq('true')
    // Removing one frees its letter, and the line collapses.
    await click('Remove rating Z')
    await wait(EXIT_MS + 120)
    expect(page()).not.contains('All 26 rating letters')
  })
})

describe('field station selection and save recovery', () => {
  it('selects stations from the sheet and the keyboard, then retries the original decimal cell', async () => {
    const data = fieldExample()
    const writes: EntryCell[] = []
    data.assessment.lastRatingId = 'field'
    close = await mountAssessment(
      <AssessmentEntry
        data={data}
        userId="cal"
        onWrite={async c => {
          writes.push({ ...c })
          if (writes.length === 1) throw Error('Connection interrupted')
          return { version: c.version + 1 }
        }}
      />
    )
    const selector = (): Element =>
      document.querySelector('[aria-label^="Rating station, "]')!
    const key = async (node: Element, key: string): Promise<void> => {
      await act(async () => {
        node.dispatchEvent(
          new window.KeyboardEvent('keydown', { bubbles: true, key })
        )
      })
    }
    const sheet = (): Element | null =>
      document.querySelector('[data-testid="assessment-station-sheet"]')
    expect(selector().getAttribute('aria-label')).eq('Rating station, Fielding')
    await key(selector(), 'ArrowUp')
    await listed()
    expect(selector().getAttribute('aria-label')).eq('Rating station, Throwing')
    await key(selector(), 'ArrowUp')
    await listed()
    expect(selector().getAttribute('aria-label')).eq('Rating station, Throwing')
    // A second key mid-fade is taken up when the fade ends.
    await key(selector(), 'ArrowDown')
    await key(selector(), 'ArrowDown')
    await listed()
    await listed()
    expect(selector().getAttribute('aria-label')).eq('Rating station, Fielding')
    await click('Rating station, Fielding')
    expect(selector().getAttribute('aria-expanded')).eq('true')
    await click('Throwing')
    await listed()
    expect(sheet()).eq(null)
    expect(selector().getAttribute('aria-label')).eq('Rating station, Throwing')
    await click('Rating station, Throwing')
    await act(async () => {
      document.dispatchEvent(
        new window.KeyboardEvent('keyup', { bubbles: true, key: 'Escape' })
      )
    })
    expect(sheet()).eq(null)
    expect(selector().getAttribute('aria-label')).eq('Rating station, Throwing')
    await key(selector(), 'ArrowDown')
    await listed()
    await key(
      document.querySelector('[aria-label="Fielding for Ted Williams"]')!,
      'ArrowRight'
    )
    await wait(210)
    expect(page()).contains('Connection interrupted')
    await click('Player name')
    await click('Retry save')
    expect(
      writes.map(c => [c.playerId, c.ratingId, c.value, c.version])
    ).deep.eq([
      ['ted', 'field', 3.6, 0],
      ['ted', 'field', 3.6, 0]
    ])
    expect(savedMark()).eq(true)
    await changeField('Find by number or name', 'unmatched')
    await listed()
    expect(page()).contains('No matching players.')
    await changeField('Find by number or name', '10')
    await listed()
    expect(page()).contains('Ted Williams')
    expect(page()).not.contains('Frank Thomas')
  })
  it('keeps all 26 stations inside the bounded scroll area of the sheet and selects the last one', async () => {
    const data = fieldExample()
    data.assessment.rubric = Array.from({ length: 26 }, (_, index) => {
      const letter = String.fromCharCode(65 + index)
      return {
        id: letter,
        letter,
        name: 'Station ' + letter,
        type: 'integer',
        description: '',
        minimum: 0,
        maximum: 5
      }
    })
    const height = Object.getOwnPropertyDescriptor(
      document.documentElement,
      'clientHeight'
    )
    Object.defineProperty(document.documentElement, 'clientHeight', {
      configurable: true,
      get: () => 800
    })
    window.dispatchEvent(new window.Event('resize'))
    try {
      close = await mountAssessment(
        <AssessmentEntry
          data={data}
          userId="cal"
          onWrite={async () => ({ version: 1 })}
        />
      )
      await click('Rating station, Station A')
      const list = document.querySelector<HTMLElement>(
        '[data-testid="assessment-station-sheet-body"]'
      )!
      expect(list.style.maxHeight).equals('560px')
      expect(list.contains(button('Station Z'))).equals(true)
      await click('Station Z')
      await listed()
      expect(
        button('Rating station, Station Z').getAttribute('aria-label')
      ).equals('Rating station, Station Z')
      expect(
        document.querySelector('[data-testid="assessment-station-sheet"]')
      ).equals(null)
    } finally {
      if (height != null)
        Object.defineProperty(document.documentElement, 'clientHeight', height)
      else
        delete (document.documentElement as unknown as Record<string, unknown>)
          .clientHeight
      window.dispatchEvent(new window.Event('resize'))
    }
  })
  it('omits numeric entry for a rubric without numeric stations and removes the pencil when notes are absent', async () => {
    const data = fieldExample()
    data.assessment.rubric = data.assessment.rubric.filter(
      r => r.type === 'text'
    )
    close = await mountAssessment(
      <AssessmentEntry
        data={data}
        userId="cal"
        onWrite={async () => ({ version: 1 })}
      />
    )
    expect(page()).contains('No numeric ratings are defined.')
    await close()
    const numeric = fieldExample()
    numeric.assessment.rubric = numeric.assessment.rubric.filter(
      r => r.type !== 'text'
    )
    numeric.players[0].number = null
    close = await mountAssessment(
      <AssessmentEntry
        data={numeric}
        userId="cal"
        onWrite={async () => ({ version: 1 })}
      />
    )
    await click('Player number ascending')
    await listed()
    expect(page().indexOf('Frank Thomas')).lessThan(
      page().indexOf('Ted Williams')
    )
    expect(document.querySelector('[aria-label^="Edit Observation"]')).eq(null)
  })
})

describe('assessment rubric corrections and result filters', () => {
  it('links a validation problem to its field and locks the definitions after the first saved reading', async () => {
    const data = fieldExample()
    const saved: unknown[] = []
    close = await mountAssessment(
      <RubricEditor
        assessment={data.assessment}
        onSave={async r => {
          saved.push(r)
        }}
        onBack={() => {}}
      />
    )
    await withSecureSource(refusingSource, async () => {
      await click('Add rating')
    })
    expect(page()).contains(NO_SECURE_SOURCE_MESSAGE)
    expect(document.querySelector('[data-testid="rubric-E-name"]')).eq(null)
    await click('Add rating')
    await changeField('E name', 'Speed')
    await changeField('E minimum', '6')
    const issue = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].find(n => n.textContent?.startsWith('E · ') === true)!
    await act(async () => {
      issue.click()
    })
    expect(page()).contains('Define ratings')
    await changeField('E minimum', '0')
    await click('E type Integer')
    await click('Decimal')
    await click('Remove rating D')
    await click('A type Integer')
    await click('Text')
    expect(page()).contains('Correct the reference to A')
    await click('Remove rating E')
    // Gone once it has collapsed.
    await wait(EXIT_MS + 120)
    expect(document.querySelector('[aria-label="E name"]')).eq(null)
    await click('Save ratings')
    expect(saved).length(1)
    await close()
    close = await mountAssessment(
      <RubricEditor
        assessment={{ ...data.assessment, rubricLocked: true }}
        onSave={async () => {
          throw Error('locked')
        }}
        onBack={() => {}}
      />
    )
    expect(page()).contains('definitions are locked')
    expect(
      document.querySelector('[aria-label="A name"]')?.hasAttribute('readonly')
    ).eq(true)
    expect(page()).not.contains('Save ratings')
  })
  it('edits each rating cell in the umpire schedule’s boxed cell, red when invalid, with a red Remove', async () => {
    const data = fieldExample()
    close = await mountAssessment(
      <RubricEditor
        assessment={data.assessment}
        onSave={async () => {}}
        onBack={() => {}}
      />
    )
    const cell = (label: string): HTMLElement =>
      document.querySelector<HTMLElement>('[aria-label="' + label + '"]')!
    const colour = (value: string): string => {
      const probe = document.createElement('div')
      probe.style.color = value
      return probe.style.color
    }
    const border = (label: string): CSSStyleDeclaration =>
      getComputedStyle(cell(label))
    for (const label of ['A name', 'A description', 'A minimum', 'C formula'])
      expect(border(label).borderTopWidth, label).eq('1px')
    // At rest the box keeps its room, unseen; the cell being edited shows it,
    // all round, with no underline.
    expect(border('A name').borderTopColor).not.eq(colour('#1565C0'))
    await act(async () => {
      cell('A name').focus()
    })
    const focused = border('A name')
    expect(focused.borderTopColor).eq(colour('#1565C0'))
    expect(focused.borderBottomColor).eq(colour('#1565C0'))
    expect(focused.borderBottomWidth).eq('1px')
    expect(focused.paddingTop).eq('8px')
    expect(focused.minHeight).eq('48px')
    await act(async () => {
      cell('A name').blur()
    })
    expect(border('A name').borderTopColor).not.eq(colour('#1565C0'))
    await changeField('A minimum', 'x')
    const danger = colour(getTheme().dangerColor)
    expect(border('A minimum').borderTopColor).eq(danger)
    expect(border('A minimum').borderBottomWidth).eq('1px')
    expect(border('A maximum').borderTopColor).not.eq(danger)
    expect(nativeProp<string>(button('Remove rating B'), 'textColor')).eq(
      getTheme().dangerColor
    )
  })
  it('retains search and coverage on closing player details and reports a failed export', async () => {
    const data = fieldExample()
    close = await mountAssessment(
      <AssessmentResultsView
        data={data}
        userId="cal"
        onInclude={async () => {}}
        onExport={async () => {
          throw Error('Export unavailable')
        }}
      />
    )
    await click('Coverage · all')
    await click('Unrated')
    await faded()
    expect(document.querySelector('[aria-label="View Frank Thomas"]')).not.eq(
      null
    )
    expect(document.querySelector('[aria-label="View Ted Williams"]')).eq(null)
    await changeField('Find by number or name', 'Frank')
    await faded()
    await click('View Frank Thomas')
    await click('Done')
    expect(page()).contains('Coverage · unrated')
    await changeField('Find by number or name', 'missing')
    await faded()
    // The line opens once the old rows have gone, and shuts with the search.
    expect(page()).not.contains('No matching players.')
    await wait(SWAPPED_MS + 100)
    expect(page()).contains('No matching players.')
    await act(async () => {
      iconButton('Export CSV').click()
    })
    expect(page()).contains('Export unavailable')
  })
})
describe('the Draft3 assessment screens', () => {
  /** Sizes the window, as `useWindowDimensions` reads it, until undone. */
  function windowSize(width: number, height: number): () => void {
    const element = document.documentElement
    const old = ['clientWidth', 'clientHeight'].map(
      key => [key, Object.getOwnPropertyDescriptor(element, key)] as const
    )
    for (const [key, value] of [
      ['clientWidth', width],
      ['clientHeight', height]
    ] as const)
      Object.defineProperty(element, key, {
        configurable: true,
        get: () => value
      })
    window.dispatchEvent(new window.Event('resize'))
    return () => {
      for (const [key, descriptor] of old)
        if (descriptor != null) Object.defineProperty(element, key, descriptor)
        else Reflect.deleteProperty(element, key)
      window.dispatchEvent(new window.Event('resize'))
    }
  }
  const results = async (
    onExport: () => Promise<void> = async () => {}
  ): Promise<void> => {
    close = await mountAssessment(
      <AssessmentResultsView
        data={fieldExample()}
        userId="cal"
        onInclude={async () => {}}
        onExport={onExport}
      />
    )
  }
  const entry = async (
    onWrite: (cell: EntryCell) => Promise<{ version: number }> = async () => ({
      version: 1
    })
  ): Promise<void> => {
    close = await mountAssessment(
      <AssessmentEntry data={fieldExample()} userId="cal" onWrite={onWrite} />
    )
  }
  /** The heading's own text node, inside its sort button. */
  const headingText = (label: string): HTMLElement =>
    [...button(label).querySelectorAll<HTMLElement>('[dir="auto"]')].at(-1)!

  it('heads the results’ number column “#”, its sort arrow on the same line, and keeps each row’s height across a sort by number', async () => {
    await results()
    const rowHeights = (): string[] =>
      [...document.querySelectorAll<HTMLElement>('[aria-label^="View "]')].map(
        row => row.style.height
      )
    const before = rowHeights()
    expect(before.length).greaterThan(0)
    expect(new Set(before)).deep.eq(new Set(['54px']))
    // Sorted by number from the start: “#” and its arrow, one line.
    expect(headingText('Player number ascending').textContent).eq('# ↑')
    expect(
      getComputedStyle(headingText('Player number ascending')).whiteSpace
    ).eq('nowrap')
    await click('Player number ascending')
    await faded()
    expect(headingText('Player number descending').textContent).eq('# ↓')
    expect(
      getComputedStyle(headingText('Player number descending')).whiteSpace
    ).eq('nowrap')
    expect(rowHeights()).deep.eq(before)
    // The entry table's heading is the same “#”, spoken as the number.
    await close!()
    close = undefined
    await entry()
    expect(headingText('Player number ascending').textContent).eq('# ↑')
    await click('Player number ascending')
    await listed()
    expect(headingText('Player number descending').textContent).eq('# ↓')
  })

  it('keeps each entry row on one line on a narrow phone, the name ending in an ellipsis and the wheel at its right', async () => {
    const restore = windowSize(320, 640)
    try {
      await entry()
      const wheel = document.querySelector<HTMLElement>(
        '[aria-label="Throwing for Ted Williams"]'
      )!
      const note = button('Edit Observation for Ted Williams')
      // The row that holds both the player and the wheel.
      let row = wheel.parentElement
      while (row != null && !row.contains(note)) row = row.parentElement
      expect(row).not.eq(null)
      expect(getComputedStyle(row!).flexDirection).eq('row')
      const name = [...row!.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
        node => node.textContent === 'Ted Williams'
      )!
      expect(getComputedStyle(name).whiteSpace).eq('nowrap')
      expect(getComputedStyle(name).textOverflow).eq('ellipsis')
      // Number, name, then the wheel.
      expect(
        name.compareDocumentPosition(wheel) & Node.DOCUMENT_POSITION_FOLLOWING
      ).not.eq(0)
    } finally {
      restore()
    }
  })

  it(
    'turns the number into a spinner while a rating saves, then a green check, then fades the number back',
    steadily(async () => {
      let finish: (version: { version: number }) => void = () => {}
      await entry(
        async () =>
          await new Promise<{ version: number }>(resolve => {
            finish = resolve
          })
      )
      const status = (): HTMLElement =>
        [
          ...document.querySelectorAll<HTMLElement>(
            '[data-testid="assessment-save-status"]'
          )
        ].find(
          node =>
            node.parentElement?.textContent?.includes('Ted Williams') === true
        )!
      const number = (): HTMLElement =>
        [...status().querySelectorAll<HTMLElement>('[dir="auto"]')].find(
          node => node.textContent === '10'
        )!
      const shown = (): number => {
        const opacity = number().style.opacity
        return Number(opacity === '' ? '1' : opacity)
      }
      /** How solid the number is, a look every 16 ms for `ms`. */
      const looks = async (ms: number): Promise<number[]> => {
        const seen: number[] = []
        for (let passed = 0; passed < ms; passed += 16) {
          await wait(16)
          seen.push(shown())
        }
        return seen
      }
      const partWay = (opacity: number): boolean =>
        opacity > 0.01 && opacity < 0.99
      expect(shown()).eq(1)
      expect(status().querySelector('[aria-label="Saving"]')).eq(null)
      await act(async () => {
        document
          .querySelector('[aria-label="Throwing for Ted Williams"]')!
          .dispatchEvent(
            new window.KeyboardEvent('keydown', {
              key: 'ArrowRight',
              bubbles: true
            })
          )
      })
      const going = await looks(200)
      // Saving: a spinner in the number's place, which fades out under it.
      expect(status().querySelector('[aria-label="Saving"]')).not.eq(null)
      going.push(...(await looks(400)))
      expect(going.some(partWay), going.join()).eq(true)
      expect(shown()).eq(0)
      await act(async () => {
        finish({ version: 2 })
      })
      await wait(50)
      // Saved: the spinner fades out as the green check fades in over it.
      expect(status().querySelector('[aria-label="Saving"]')).not.eq(null)
      const check = status().querySelector<HTMLElement>('[aria-label="Saved"]')
      expect(check).not.eq(null)
      expect(check!.childElementCount).greaterThan(0)
      expect(shown()).eq(0)
      await wait(300)
      expect(status().querySelector('[aria-label="Saving"]')).eq(null)
      expect(status().querySelector('[aria-label="Saved"]')).not.eq(null)
      // Two seconds on the check fades, and the number fades back in.
      const back = await looks(2000 + 300 + 400)
      expect(status().querySelector('[aria-label="Saved"]')).eq(null)
      // The number has faded back in, on its own 300 ms.
      expect(back.some(partWay), back.join()).eq(true)
      expect(shown()).eq(1)
      // The column kept its width throughout.
      expect(status().style.width).eq(fourDigitsWidth(getTheme().rem(1)) + 'px')
    })
  )

  it('shows Combined and My ratings as one SegmentedPill', async () => {
    await results()
    const pill = document.querySelector<HTMLElement>(
      '[role="tablist"][aria-label="Ratings shown"]'
    )!
    expect(pill).not.eq(null)
    const tabs = [...pill.querySelectorAll<HTMLElement>('[role="tab"]')]
    expect(tabs.map(t => t.getAttribute('aria-label'))).deep.eq([
      'Combined ratings',
      'My ratings'
    ])
    expect(tabs.map(t => t.getAttribute('aria-selected'))).deep.eq([
      'true',
      'false'
    ])
    // Neither is a button of its own any more.
    expect(
      [...document.querySelectorAll('[role="button"]')].filter(n =>
        ['Combined ratings', 'My ratings'].includes(n.textContent ?? '')
      )
    ).length(0)
    await tab('My ratings')
    expect(tabs.map(t => t.getAttribute('aria-selected'))).deep.eq([
      'false',
      'true'
    ])
  })

  it('draws the AssessorSheet’s green Done at the foot on a phone and at the top right on the web', async () => {
    const data = fieldExample()
    const green = colour(getTheme().primaryButtonColor)
    const previous = Platform.OS
    try {
      for (const platform of ['web', 'ios'] as const) {
        Platform.OS = platform
        let dismissed = 0
        close = await mountAssessment(
          <AssessorSheet
            assessment={data.assessment}
            player={data.players[0]}
            onClose={() => {
              dismissed++
            }}
            onInclude={async () => {}}
          />
        )
        const done = [
          ...document.querySelectorAll<HTMLElement>('[role="button"]')
        ].filter(n => n.textContent === 'Done')
        expect(done, platform).length(1)
        expect(getComputedStyle(done[0]).backgroundColor, platform).eq(green)
        const rows = document.querySelector(
          '[data-testid="assessment-assessor-rows"]'
        )!
        const after =
          rows.compareDocumentPosition(done[0]) &
          Node.DOCUMENT_POSITION_FOLLOWING
        if (platform === 'web') {
          // Above the rows, the last thing in the title's row.
          expect(after, platform).eq(0)
          expect(done[0].parentElement!.textContent).contains(
            data.assessment.name
          )
          expect(done[0].parentElement!.lastElementChild).eq(done[0])
        } else {
          // Below the rows, at the sheet's foot.
          expect(after, platform).not.eq(0)
        }
        await act(async () => {
          done[0].click()
        })
        expect(dismissed, platform).eq(1)
        await close()
        close = undefined
      }
    } finally {
      Platform.OS = previous
    }
  })

  it('draws Export CSV as a secondary pill with the share_windows icon', async () => {
    let exported = 0
    await results(async () => {
      exported++
    })
    const exportButton = iconButton('Export CSV')
    // The web draws the icon by its name, ahead of the label.
    expect(exportButton.textContent).contains('share_windows')
    expect(nativeProp<string>(exportButton, 'kind')).eq('secondary')
    expect(getComputedStyle(exportButton).backgroundColor).eq(
      colour(getTheme().secondaryButtonColor)
    )
    await act(async () => {
      exportButton.click()
    })
    expect(exported).eq(1)
  })

  it('has no Back on Results, Define ratings or entry', async () => {
    let backs = 0
    const onBack = (): void => {
      backs++
    }
    const data = fieldExample()
    for (const screen of [
      <AssessmentResultsView
        key="results"
        data={data}
        userId="cal"
        onInclude={async () => {}}
        onExport={async () => {}}
      />,
      <RubricEditor
        key="rubric"
        assessment={data.assessment}
        onSave={async () => {}}
        onBack={onBack}
      />,
      <AssessmentEntry
        key="entry"
        data={data}
        userId="cal"
        onWrite={async () => ({ version: 1 })}
      />
    ]) {
      close = await mountAssessment(screen)
      expect(page()).contains(
        screen.key === 'rubric' ? 'Define ratings' : data.assessment.name
      )
      expect(hasButton('Back'), String(screen.key)).eq(false)
      await close()
      close = undefined
    }
    expect(backs).eq(0)
  })

  it('opens Visible columns as a bottom Sheet at most ¾ of the screen high, every column’s Switch on', async () => {
    const restore = windowSize(390, 800)
    try {
      await results()
      const sheet = (): HTMLElement | null =>
        document.querySelector<HTMLElement>(
          '[data-testid="assessment-columns-sheet"]'
        )
      expect(sheet()).eq(null)
      await click('Columns')
      expect(sheet()).not.eq(null)
      expect(sheet()!.textContent).contains('Visible columns')
      // From the bottom of the screen, no higher than three quarters of it.
      expect(getComputedStyle(sheet()!.parentElement!).justifyContent).eq(
        'flex-end'
      )
      expect(sheet()!.style.maxHeight).eq('75%')
      const switches = [
        ...sheet()!.querySelectorAll<HTMLInputElement>('input[role="switch"]')
      ]
      expect(switches.length).greaterThan(1)
      expect(switches.every(s => s.checked)).eq(true)
      const labels = switches.map(s => s.getAttribute('aria-label') ?? '')
      expect(labels.every(label => label.startsWith('Show '))).eq(true)
      expect(labels).includes('Show Skills observed')
      // A row names its column beside its switch.
      for (const label of labels)
        expect(sheet()!.textContent).contains(label.slice('Show '.length))
      // Off, then on again.
      const observed = switches[labels.indexOf('Show Skills observed')]
      await act(async () => {
        observed.click()
      })
      expect(observed.checked).eq(false)
      await act(async () => {
        observed.click()
      })
      expect(observed.checked).eq(true)
      await click('Done')
      await wait(EXIT_MS + 120)
      expect(sheet()).eq(null)
    } finally {
      restore()
    }
  })
})

describe('the assessment screens’ shared components and motion', () => {
  /** The nearest component of `type` above a node, or null. */
  const above = (node: Element, type: unknown): Fiber | null => {
    return fiberPath(node).findLast(fiber => fiber.type === type) ?? null
  }
  /** Every fiber under `root`, `root` first. */
  const under = (root: Fiber): Fiber[] => {
    const all: Fiber[] = []
    const visit = (fiber: Fiber | null): void => {
      for (let one = fiber; one != null; one = one.sibling) {
        all.push(one)
        visit(one.child)
      }
    }
    all.push(root)
    visit(root.child)
    return all
  }
  const testNode = (id: string): HTMLElement =>
    document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
  const table = (): Fiber =>
    above(testNode('assessment-column-headings'), AssessmentTable)!
  /** The table's own cross-fades: its rows' by `bodyKey`, its headings' by theirs. */
  const slots = (): Fiber[] => {
    const root = table()
    const { bodyKey, headingsKey } = root.memoizedProps!
    return under(root).filter(
      fiber =>
        fiber.type === StateCrossFade &&
        [bodyKey, headingsKey].includes(fiber.memoizedProps?.id)
    )
  }
  const results = async (): Promise<void> => {
    close = await mountAssessment(
      <AssessmentResultsView
        data={fieldExample()}
        userId="cal"
        onInclude={async () => {}}
        onExport={async () => {}}
      />
    )
  }
  const entry = async (): Promise<void> => {
    close = await mountAssessment(
      <AssessmentEntry
        data={fieldExample()}
        userId="cal"
        onWrite={async () => ({ version: 1 })}
      />
    )
  }
  /** The players' names, in the order the page draws them. */
  const order = (): string[] =>
    [...document.querySelectorAll('[aria-label^="Throwing for "]')].map(n =>
      (n.getAttribute('aria-label') ?? '').slice('Throwing for '.length)
    )

  it('draws the Visible columns rows as SettingToggleRows in one ListCard, each “Show <label>” and on', async () => {
    await results()
    await click('Columns')
    const sheet = testNode('assessment-columns-sheet')
    const switches = [
      ...sheet.querySelectorAll<HTMLInputElement>('input[role="switch"]')
    ]
    expect(switches.length).greaterThan(1)
    // One card holds them all.
    const card = above(switches[0], ListCard)
    expect(card).not.eq(null)
    for (const one of switches) {
      const row = above(one, SettingToggleRow)
      expect(row, one.getAttribute('aria-label') ?? '').not.eq(null)
      expect(one.getAttribute('aria-label')).eq(
        'Show ' + (row!.memoizedProps!.label as string)
      )
      expect(one.checked).eq(true)
      const holder = above(one, ListCard)!
      expect([holder, holder.alternate]).includes(card)
    }
  })

  it('fits a long entry name through useFittedText: 80% on the web before the ellipsis, the fit props on a phone', async () => {
    const proto = HTMLElement.prototype
    // The page lays nothing out: each box is 100 wide, each text 200.
    Object.defineProperty(proto, 'clientWidth', {
      configurable: true,
      get: () => 100
    })
    Object.defineProperty(proto, 'scrollWidth', {
      configurable: true,
      get: () => 200
    })
    const nameOf = (): HTMLElement =>
      [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
        node => node.textContent === 'Ted Williams'
      )!
    const previous = Platform.OS
    try {
      await entry()
      const full = getTheme().rem(1)
      expect(getComputedStyle(nameOf()).fontSize).eq(full * 0.8 + 'px')
      expect(getComputedStyle(nameOf()).textOverflow).eq('ellipsis')
      // The web fits it itself, so the phone's fit props are not passed.
      expect(() => nativeProp(nameOf(), 'adjustsFontSizeToFit')).throws()
      await close!()
      close = undefined
      Platform.OS = 'ios'
      await entry()
      expect(nativeProp<boolean>(nameOf(), 'adjustsFontSizeToFit')).eq(true)
      expect(nativeProp<number>(nameOf(), 'minimumFontScale')).eq(0.8)
    } finally {
      Platform.OS = previous
      Reflect.deleteProperty(proto, 'clientWidth')
      Reflect.deleteProperty(proto, 'scrollWidth')
    }
  })

  it('cross-fades the results table’s four parts by bodyKey inside scrollers that stay mounted', async () => {
    await results()
    const scrollers = (): HTMLElement[] =>
      [
        'assessment-table-scroller',
        'assessment-column-headings',
        'assessment-column-data'
      ].map(testNode)
    const before = scrollers()
    const keys: string[] = []
    const check = (change: string): void => {
      const key = table().memoizedProps!.bodyKey as string
      expect(keys, change).not.includes(key)
      keys.push(key)
      // Four parts, each a cross-fade keyed by it.
      expect(slots(), change).length(4)
      // The scrollers are the same nodes: nothing remounted them.
      const now = scrollers()
      now.forEach((node, at) => {
        expect(node, change).eq(before[at])
        expect(node.isConnected, change).eq(true)
      })
      // No row moves on its own.
      expect(
        under(table()).filter(fiber => fiber.memoizedProps?.layout != null),
        change
      ).length(0)
    }
    check('first draw')
    await click('Player number ascending')
    await faded()
    check('a sort')
    await click('Columns')
    await act(async () => {
      document
        .querySelector<HTMLElement>('input[aria-label="Show Skills observed"]')!
        .click()
    })
    await faded()
    check('a Visible columns switch')
    await changeField('Find by number or name', 'Frank')
    await faded()
    check('a search')
    expect(table().memoizedProps!.bodyKey).contains('frank')
    await tab('My ratings')
    await faded()
    check('Combined to My ratings')
  })

  it('draws only the rows of a long results table near the screen, blank above and below, and follows a scroll', async () => {
    const data = fieldExample()
    const [one] = data.players
    data.players = Array.from({ length: 1670 }, (_, i) => ({
      ...one,
      userId: 'player' + i,
      name: 'Player ' + i,
      number: i
    }))
    close = await mountAssessment(
      <AssessmentResultsView
        data={data}
        userId="cal"
        onInclude={async () => {}}
        onExport={async () => {}}
      />
    )
    const drawn = (): number[] =>
      [...document.querySelectorAll('[aria-label^="View Player "]')].map(n =>
        Number(n.getAttribute('aria-label')!.slice('View Player '.length))
      )
    const first = drawn()
    expect(first[0]).eq(0)
    expect(first.length).within(10, 100)
    const scroller = testNode('assessment-table-scroller')
    await act(async () => {
      Object.defineProperty(scroller, 'scrollTop', {
        configurable: true,
        value: 1000 * 54
      })
      scroller.dispatchEvent(new window.Event('scroll'))
    })
    const later = drawn()
    expect(later).includes(1000).and.not.includes(0)
    expect(later.length).within(10, 100)
    // The number column draws the same rows, so the halves stay in line.
    expect(
      document.querySelectorAll('[aria-label^="Assessor ratings for Player "]')
    ).length(later.length)
    // What is not drawn keeps its room.
    const column = document.querySelector(
      '[aria-label="View Player 1000"]'
    )!.parentElement!
    const room = [column.firstElementChild, column.lastElementChild].map(n =>
      parseFloat((n as HTMLElement).style.height)
    )
    expect(room[0] + room[1] + later.length * 54).eq(1670 * 54)
    expect(room[0]).eq(later[0] * 54)
  })

  it('works out the rows a table draws past its end as at its end', () => {
    expect(tableWindow(5, 54, 0, 800)).deep.eq({
      from: 0,
      to: 5,
      above: 0,
      below: 0
    })
    const end = tableWindow(200, 54, 200 * 54 - 800, 800)
    expect(end.to).eq(200)
    expect(tableWindow(200, 54, 99999, 800)).deep.eq(end)
    expect(tableWindow(0, 54, 300, 800)).deep.eq({
      from: 0,
      to: 0,
      above: 0,
      below: 0
    })
  })

  it('fades the results’ rows when a read reorders them, and only the changed cells when it does not', async () => {
    const data = fieldExample()
    let show: (next: typeof data) => void = () => {}
    function Page(): React.ReactElement {
      const [held, setHeld] = React.useState(data)
      show = setHeld
      return (
        <AssessmentResultsView
          data={held}
          userId="cal"
          onInclude={async () => {}}
          onExport={async () => {}}
        />
      )
    }
    close = await mountAssessment(<Page />)
    const keys = (): unknown[] => {
      const { bodyKey, headingsKey } = table().memoizedProps!
      return [bodyKey, headingsKey]
    }
    /** The words fading out in the table. */
    const leaving = (): string[] =>
      under(table())
        .filter(fiber => typeof fiber.memoizedProps?.from === 'string')
        .map(fiber => fiber.memoizedProps!.from as string)
    const [body, headings] = keys()
    const [first, ...rest] = data.players
    await act(async () => {
      show({
        ...data,
        players: [{ ...first, observed: first.observed + 5 }, ...rest]
      })
    })
    expect(keys()).deep.eq([body, headings])
    expect(leaving()).includes(String(first.observed)).and.has.length.below(3)
    // A new tryout number moves the player: the rows fade as a sort's do.
    await act(async () => {
      show({
        ...data,
        players: [{ ...first, number: first.number === 0 ? 999 : 0 }, ...rest]
      })
    })
    expect(keys()[0]).not.eq(body)
    expect(keys()[1]).eq(headings)
    await faded()
  })

  it(
    'fades the rows as one when a read changes many of them, and draws again only the rows that a read or a scroll touches',
    steadily(async () => {
      const data = fieldExample()
      const [one] = data.players
      data.players = Array.from({ length: 200 }, (_, i) => ({
        ...one,
        userId: 'player' + i,
        name: 'Player ' + i,
        number: i
      }))
      const observed = (count: number, value: number): typeof data => ({
        ...data,
        players: data.players.map((p, i) =>
          i < count ? { ...p, observed: value } : p
        )
      })
      let show: (next: typeof data) => void = () => {}
      function Page(): React.ReactElement {
        const [held, setHeld] = React.useState(data)
        show = setHeld
        return (
          <AssessmentResultsView
            data={held}
            userId="cal"
            onInclude={async () => {}}
            onExport={async () => {}}
          />
        )
      }
      close = await mountAssessment(<Page />)
      const keys = (): unknown[] => {
        const { bodyKey, headingsKey } = table().memoizedProps!
        return [bodyKey, headingsKey]
      }
      const half = (i: number, start = 'View'): Element | null =>
        document.querySelector(`[aria-label="${start} Player ${i}"]`)
      /** What each half of a row last drew: another object once drawn again. */
      const drew = (i: number): unknown[] =>
        ['View', 'Assessor ratings for'].map(
          start =>
            fiberPath(half(i, start)!).findLast(
              fiber => fiber.memoizedProps?.onOpen != null
            )!.child!.memoizedProps
        )
      /** How many cells fade on their own. */
      const easing = (): number =>
        under(table()).filter(
          fiber => typeof fiber.memoizedProps?.from === 'string'
        ).length
      const [body, headings] = keys()
      const before = [0, 1, 5].map(drew)
      const view = half(0)

      // The same words read again draw no row again.
      await act(async () => {
        show(structuredClone(data))
      })
      ;[0, 1, 5].forEach((i, at) => {
        drew(i).forEach((props, side) => {
          expect(props, `row ${i}`).eq(before[at][side])
        })
      })
      // A few changed: their cells fade, and only they are drawn again.
      await act(async () => {
        show(observed(2, 7))
      })
      expect(easing()).eq(2)
      expect(keys()).deep.eq([body, headings])
      expect(drew(1)[0]).not.eq(before[1][0])
      expect(drew(1)[1], 'its number').eq(before[1][1])
      expect(drew(5)[0]).eq(before[2][0])
      await wait(ENTER_MS + 1100)

      // Many changed: no cell fades by itself, the rows do as one and stay.
      await act(async () => {
        show(observed(MOST_EASED + 1, 8))
      })
      expect(easing()).eq(0)
      expect(keys()[0]).not.eq(body)
      expect(keys()[1]).eq(headings)
      await faded()
      expect(easing()).eq(0)
      expect(half(0)).eq(view)
      expect(half(0)!.textContent).contains('8')

      // A scroll brings rows in: no change of words, and the rows that stay
      // are not drawn again.
      const [many] = keys()
      const stays = 15
      const held = drew(stays)
      expect(half(190)).eq(null)
      const scroller = testNode('assessment-table-scroller')
      const last = Math.max(
        ...[...document.querySelectorAll('[aria-label^="View Player "]')].map(
          n =>
            Number(n.getAttribute('aria-label')!.slice('View Player '.length))
        )
      )
      await act(async () => {
        Object.defineProperty(scroller, 'scrollTop', {
          configurable: true,
          value: 12 * 54
        })
        scroller.dispatchEvent(new window.Event('scroll'))
      })
      expect(half(last + 1)).not.eq(null)
      expect(keys()[0]).eq(many)
      drew(stays).forEach((props, side) => {
        expect(props).eq(held[side])
      })
    })
  )

  it('sorts, filters and switches a column of the results table in place: the rows that stay, and the focused heading, keep their views', async () => {
    await results()
    const row = (name: string): Element | null =>
      document.querySelector(`[aria-label="View ${name}"]`)
    const settled = async (): Promise<void> => {
      await faded()
      await wait(ENTER_MS + 100)
    }
    const kept = ['Ted Williams', 'Frank Thomas'].map(row)
    expect(kept).not.include(null)
    // The browser does not scroll after a row that a sort has moved.
    expect(testNode('assessment-table-scroller').style.overflowAnchor).eq(
      'none'
    )
    const heading = document.querySelector<HTMLElement>(
      '[aria-label="First name"]'
    )!
    heading.focus()
    await act(async () => {
      heading.click()
    })
    await settled()
    expect(document.activeElement).eq(heading)
    expect(heading.getAttribute('aria-label')).eq('First name ascending')
    expect(['Ted Williams', 'Frank Thomas'].map(row)).deep.eq(kept)
    await act(async () => {
      heading.click()
    })
    await settled()
    expect(heading.getAttribute('aria-label')).eq('First name descending')
    await changeField('Find by number or name', 'Ted')
    await settled()
    expect(row('Frank Thomas')).eq(null)
    expect(row('Ted Williams')).eq(kept[0])
    // A space or a capital alone, which the filter does not read, fades
    // nothing.
    const key = table().memoizedProps!.bodyKey
    await changeField('Find by number or name', ' TED ')
    expect(table().memoizedProps!.bodyKey).eq(key)
    await settled()
    expect(row('Ted Williams')).eq(kept[0])
  })

  it('fits four digits in the number columns, larger with the phone’s text', async () => {
    const scale = Object.getOwnPropertyDescriptor(PixelRatio, 'getFontScale')!
    const at = (of: number): number => {
      Object.defineProperty(PixelRatio, 'getFontScale', {
        configurable: true,
        writable: true,
        value: () => of
      })
      return fourDigitsWidth(16)
    }
    try {
      // Space Grotesk's widest digit, 0, is 0.641 em.
      expect(at(1)).within(4 * 0.641 * 16, 4 * 0.641 * 16 + 1.5)
      expect(at(1.35)).within(4 * 0.641 * 21.6, 4 * 0.641 * 21.6 + 1.5)
      expect(at(0.8)).eq(at(1))
    } finally {
      Object.defineProperty(PixelRatio, 'getFontScale', scale)
    }
    await entry()
    const column = testNode('assessment-save-status')
    expect(Number.parseFloat(getComputedStyle(column).width)).gte(
      4 * 0.641 * 16
    )
  })

  it('shows the number of a player rated earlier when their row is drawn again, the check only for a save it saw, and rests as a plain text', async () => {
    await entry()
    const status = (): HTMLElement =>
      document
        .querySelector('[aria-label$=" for Ted Williams"]')!
        .closest('[data-testid]')!
        .ownerDocument.querySelectorAll<HTMLElement>(
          '[data-testid="assessment-save-status"]'
        )[order().indexOf('Ted Williams')]
    const check = (): Element | null =>
      status().querySelector('[aria-label="Saved"]')
    const number = (): HTMLElement =>
      [...status().querySelectorAll<HTMLElement>('[dir="auto"]')].find(
        node => node.textContent === '10'
      )!
    const animated = (): boolean => above(number(), Animated.Text) != null
    // At rest nothing of it is animated.
    expect(animated(), 'at first').eq(false)
    await act(async () => {
      document
        .querySelector('[aria-label="Throwing for Ted Williams"]')!
        .dispatchEvent(
          new window.KeyboardEvent('keydown', {
            key: 'ArrowRight',
            bubbles: true
          })
        )
    })
    await wait(300)
    // The save just made shows its check in the number's place.
    expect(check()).not.eq(null)
    expect(animated(), 'saving').eq(true)
    const station = async (key: string): Promise<void> => {
      await act(async () => {
        testNode('assessment-station-card').dispatchEvent(
          new window.KeyboardEvent('keydown', { bubbles: true, key })
        )
      })
      await listed()
    }
    await station('ArrowDown')
    await station('ArrowUp')
    // Back on the station: his number, not the check of a save long over.
    expect(check()).eq(null)
    expect(animated(), 'back on the station').eq(false)
    // Another save there shows its own check, and the number returns.
    await act(async () => {
      document
        .querySelector('[aria-label="Throwing for Ted Williams"]')!
        .dispatchEvent(
          new window.KeyboardEvent('keydown', {
            key: 'ArrowRight',
            bubbles: true
          })
        )
    })
    await wait(300)
    expect(check()).not.eq(null)
    for (let tries = 0; tries < 60 && animated(); tries++) await wait(100)
    expect(check()).eq(null)
    expect(animated(), 'once it has faded back').eq(false)
  }).timeout(20000)

  it('keeps one entry list across a sort, a station and a search, swapping its rows only once it has faded out', async () => {
    await entry()
    const list = testNode('assessment-entry-list')
    const fade = testNode('assessment-entry-list-fade')
    // The heading row and the list fade as one view.
    expect(fade.contains(list)).eq(true)
    expect(fade.contains(button('Player number ascending'))).eq(true)
    expect(order()).deep.eq(['Frank Thomas', 'Ted Williams'])
    await click('Player number ascending')
    // Not yet: the list is still fading out.
    expect(order()).deep.eq(['Frank Thomas', 'Ted Williams'])
    await listed()
    expect(order()).deep.eq(['Ted Williams', 'Frank Thomas'])
    expect(testNode('assessment-entry-list')).eq(list)
    // A station change: the rows' wheels and the card's name follow together.
    await act(async () => {
      testNode('assessment-station-card').dispatchEvent(
        new window.KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown' })
      )
    })
    expect(
      document.querySelector('[aria-label="Throwing for Ted Williams"]')
    ).not.eq(null)
    expect(testNode('assessment-station-card').getAttribute('aria-label')).eq(
      'Rating station, Throwing'
    )
    await listed()
    expect(
      document.querySelector('[aria-label="Fielding for Ted Williams"]')
    ).not.eq(null)
    expect(testNode('assessment-station-card').getAttribute('aria-label')).eq(
      'Rating station, Fielding'
    )
    expect(testNode('assessment-entry-list')).eq(list)
    // A search: the query reaches the rows only after the fade.
    await changeField('Find by number or name', 'Frank')
    expect(page()).contains('Ted Williams')
    await listed()
    expect(document.querySelector('[aria-label^="Fielding for Ted"]')).eq(null)
    expect(
      document.querySelector('[aria-label="Fielding for Frank Thomas"]')
    ).not.eq(null)
    expect(testNode('assessment-entry-list')).eq(list)
    expect(fade.isConnected).eq(true)
    // No row carries its own motion.
    const rows = under(above(list, AssessmentEntry)!)
    expect(rows.filter(fiber => fiber.memoizedProps?.layout != null)).length(0)
  })

  it('grows a failed save under its row and collapses it on retry', async () => {
    let fail = true
    close = await mountAssessment(
      <AssessmentEntry
        data={fieldExample()}
        userId="cal"
        onWrite={async c => {
          if (fail) throw Error('Connection interrupted')
          return { version: c.version + 1 }
        }}
      />
    )
    expect(
      document.querySelector('[data-testid="assessment-save-failure"]')
    ).eq(null)
    await act(async () => {
      document
        .querySelector('[aria-label="Throwing for Ted Williams"]')!
        .dispatchEvent(
          new window.KeyboardEvent('keydown', {
            key: 'ArrowRight',
            bubbles: true
          })
        )
    })
    await wait(210)
    const failure = testNode('assessment-save-failure')
    expect(failure.textContent).contains('Connection interrupted')
    expect(above(failure, Expanding)!.memoizedProps!.open).eq(true)
    fail = false
    await click('Retry save')
    expect(above(failure, Expanding)!.memoizedProps!.open).eq(false)
    await wait(REDUCED_MS + 100)
    expect(
      document.querySelector('[data-testid="assessment-save-failure"]')
    ).eq(null)
  })

  it('gives Define ratings’ table no bodyKey, so no part is wrapped or fades in, and its rows still grow', async () => {
    close = await mountAssessment(
      <RubricEditor
        assessment={fieldExample().assessment}
        onSave={async () => {}}
        onBack={() => {}}
      />
    )
    const root = table()
    expect(root.memoizedProps!.bodyKey).eq(undefined)
    const fibers = under(root)
    for (const name of ['fixedHeading', 'headings', 'fixedRows', 'rows']) {
      const given = root.memoizedProps![name] as unknown
      const first = (Array.isArray(given) ? given[0] : given) as {
        props: unknown
      }
      const drawn = fibers.find(
        fiber =>
          fiber.memoizedProps === first.props ||
          fiber.alternate?.memoizedProps === first.props
      )
      expect(drawn, name).not.eq(undefined)
      // Nothing between the table and the part fades it.
      for (let at = drawn!.return; at != null && at !== root; at = at.return)
        expect(at.memoizedProps?.entering, name).eq(undefined)
    }
    // Its rows still sit in their own Expanding.
    const cell = document.querySelector('[data-testid="rubric-A-name"]')!
    expect(above(cell, Expanding)).not.eq(null)
  })
})
