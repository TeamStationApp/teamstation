import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Platform } from 'react-native'

import { conflict } from '../../common/errors'
import { fieldExample } from '../../test/assessmentExamples'
import {
  button,
  changeField,
  click,
  mountAssessment,
  nativeProp
} from '../../test/assessmentUiHarness'
import { Expanding } from '../components/Expanding'
import { EXIT_MS } from '../components/stateMotion'
import { getTheme } from '../theme/ThemeContext'
import { AssessmentEntry } from './AssessmentEntry'
import { AssessmentResultsView } from './AssessmentResultsView'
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
                onBack={() => {}}
              />
            ) : (
              <AssessmentResultsView
                data={data}
                userId="cal"
                onBack={() => {}}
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
          expect(document.activeElement).eq(input)
          const label =
            page === 'entry' ? 'Throwing for Ted Williams' : 'View Ted Williams'
          expect(document.querySelector('[aria-label="' + label + '"]')).eq(
            null
          )
          await click('Clear search')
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
        onBack={() => {}}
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
        onBack={() => {}}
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
    let back = 0
    close = await mountAssessment(
      <AssessmentEntry
        data={data}
        userId="cal"
        onBack={() => {
          back++
        }}
        onWrite={async cell => {
          writes.push({ ...cell })
          return { version: 2 }
        }}
      />
    )
    await click('Player name')
    await click('Player name ascending')
    await click('Edit Observation for Ted Williams')
    await changeField('Observation note', 'Charged the ball\nQuick transfer')
    await click('Done')
    await click('Player #')
    await wait(225)
    expect(
      writes.map(c => [c.playerId, c.ratingId, c.value, c.version])
    ).deep.eq([['ted', 'note', 'Charged the ball\nQuick transfer', 1]])
    expect(page()).contains('Saved')
    await click('Back')
    expect(back).eq(1)
  })
  it('dismisses an unchanged note without enqueuing an edit and saves a deliberate clear', async () => {
    const writes: EntryCell[] = []
    close = await mountAssessment(
      <AssessmentEntry
        data={fieldExample()}
        userId="cal"
        onBack={() => {}}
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
          onBack={() => {}}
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
    expect(page()).contains('Saved')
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
        onBack={() => {}}
      />
    )
    expect(page()).not.contains('No ratings yet')
    await click('My ratings')
    expect(page()).contains('2 players · 0 complete · 0 partial · 2 unrated')
    expect(page()).contains('No ratings yet')
    await click('Combined ratings')
    expect(page()).not.contains('No ratings yet')
  })
  it('shows the saved value after a version conflict and reapplies the queued reading only when asked', async () => {
    const data = fieldExample()
    const writes: EntryCell[] = []
    close = await mountAssessment(
      <AssessmentEntry
        data={data}
        userId="cal"
        onBack={() => {}}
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
        onBack={() => {}}
      />
    )
    expect(page()).contains('2 players · 1 complete · 0 partial · 1 unrated')
    expect(page()).contains('Cal Ripken: Clean throw')
    await click('Throwing')
    await click('Throwing ascending')
    await click('My ratings')
    await click('Columns')
    const observed = [
      ...document.querySelectorAll<HTMLElement>('[role="checkbox"]')
    ].find(c => c.textContent?.includes('Skills observed') === true)!
    await act(async () => {
      observed.click()
    })
    await click('Done')
    await click('Export CSV')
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
    await click('Combined ratings')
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
        onBack={() => {}}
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
    expect(selector().getAttribute('aria-label')).eq('Rating station, Throwing')
    await key(selector(), 'ArrowUp')
    expect(selector().getAttribute('aria-label')).eq('Rating station, Throwing')
    await key(selector(), 'ArrowDown')
    await key(selector(), 'ArrowDown')
    expect(selector().getAttribute('aria-label')).eq('Rating station, Fielding')
    await click('Rating station, Fielding')
    expect(selector().getAttribute('aria-expanded')).eq('true')
    await click('Throwing')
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
    expect(page()).contains('Saved')
    await changeField('Find by number or name', 'unmatched')
    expect(page()).contains('No matching players.')
    await changeField('Find by number or name', '10')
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
          onBack={() => {}}
        />
      )
      await click('Rating station, Station A')
      const list = document.querySelector<HTMLElement>(
        '[data-testid="assessment-station-sheet-body"]'
      )!
      expect(list.style.maxHeight).equals('560px')
      expect(list.contains(button('Station Z'))).equals(true)
      await click('Station Z')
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
        onBack={() => {}}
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
        onBack={() => {}}
      />
    )
    await click('Player # ascending')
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
        onBack={() => {}}
      />
    )
    await click('Coverage · all')
    await click('Unrated')
    expect(document.querySelector('[aria-label="View Frank Thomas"]')).not.eq(
      null
    )
    expect(document.querySelector('[aria-label="View Ted Williams"]')).eq(null)
    await changeField('Find by number or name', 'Frank')
    await click('View Frank Thomas')
    await click('Done')
    expect(page()).contains('Coverage · unrated')
    await changeField('Find by number or name', 'missing')
    expect(page()).contains('No matching players.')
    await click('Export CSV')
    expect(page()).contains('Export unavailable')
  })
})
