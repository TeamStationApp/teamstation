import { inflateSync } from 'node:zlib'

import { expect } from 'chai'
import { JSDOM } from 'jsdom'
import { describe, it } from 'mocha'

import { clockLabel, parseClock } from '../../../src/common/clockText'
import * as world from '../../../src/server/dev/fixtures/autoSchedulerDivision'
import { isWaitTimeout } from '../../core/masonPage'
import { BlockedError } from '../../core/result'
import type { HarnessContext } from '../../core/spec'
import { framed } from '../mapFrame.test'
import { scriptLiteral } from '../pageScript'
import {
  fakeWeb,
  here,
  type MeshSession,
  meshSession
} from '../umpires/web.test'
import {
  apiScript,
  at,
  atRest,
  blockTimes,
  boxTexts,
  BUTTON_ROLES,
  byLabel,
  calendarOpen,
  calendarTo,
  centerScript,
  chooseDate,
  chooseRange,
  containing,
  COVERED,
  cssString,
  datesRow,
  disabled,
  DIVISION_A_SETTINGS,
  DIVISION_A_WINDOWS,
  DIVISION_ENDS_ON,
  DIVISION_STARTS_ON,
  eachFrame,
  element,
  FIELD_ONE_HOURS,
  fill,
  firstRejectLabel,
  gone,
  holds,
  lastSegment,
  LEAVE_FIELD_SCRIPT,
  leaveWeek,
  literal,
  loadEngine,
  markScript,
  monthsToOctober2026,
  OPACITY,
  overlapsOn,
  pageApi,
  pageApiOk,
  pageText,
  pickTime,
  pillChosen,
  pinMapSettled,
  prepareAndBuild,
  readAnswer,
  readerOf,
  scrollTo,
  setDay,
  setNumber,
  shown,
  signedIn,
  solidPng,
  type Sql,
  sqlOf,
  storedPreview,
  tapLabel,
  tapLast,
  tapLastLabel,
  tapTarget,
  tapText,
  tapUncovered,
  toPageEnd,
  typeTime,
  until,
  visit,
  WEEK_BUSY,
  weekKey,
  weekSaved,
  wheel,
  wheelScript,
  wheelTo,
  WORLD,
  worldNames
} from './schedulerSteps'

type Call = [string, unknown]

/** A maestro-d device that records its commands; scripts answer `answers` in turn. */
function device(answers: unknown[] = []): {
  m: any
  calls: Call[]
} {
  const calls: Call[] = []
  const record =
    (name: string) =>
    async (args: unknown): Promise<unknown> => {
      calls.push([name, args])
      return undefined
    }
  return {
    calls,
    m: {
      tapOn: record('tapOn'),
      inputText: record('inputText'),
      pressKey: record('pressKey'),
      scrollAt: record('scrollAt'),
      openLink: record('openLink'),
      evalBrowserScript: async (args: { script: string }) => {
        calls.push(['evalBrowserScript', args.script])
        return { data: answers.length > 1 ? answers.shift() : answers[0] }
      }
    }
  }
}

/** A page whose evaluations answer `answers` in turn, the last one forever. */
function page(answers: unknown[], url = 'https://app.test/'): any {
  const seen: string[] = []
  return {
    seen,
    url: () => url,
    evaluate: async (script: string) => {
      seen.push(script)
      return answers.length > 1 ? answers.shift() : answers[0]
    }
  }
}

/** A page made of `html`, evaluating scripts in it; innerText as textContent. */
function domPage(html: string, url = 'https://app.test/'): any {
  const dom = new JSDOM(`<body>${html}</body>`, { runScripts: 'outside-only' })
  Object.defineProperty(dom.window.HTMLElement.prototype, 'innerText', {
    get() {
      return (this as HTMLElement).textContent
    }
  })
  dom.window.HTMLElement.prototype.scrollIntoView = function () {}
  dom.window.scrollBy = () => undefined
  return {
    dom,
    url: () => url,
    evaluate: async (script: string) => dom.window.eval(script),
    /** Runs a maestro-d script, a function body, in the page. */
    run: (script: string) => dom.window.eval(`(() => {${script}})()`)
  }
}

const WEEK_DAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday'
]

/**
 * A week of schedule blocks labelled `label` inside a `host`, and a
 * maestro-d device that presses and types on it as the week does: a day
 * button turns a day on all day; a field's text is selected when it takes
 * the focus and read when it loses it, a time kept only before the day's
 * end (or after its start); Tab moves on from a field the week kept; and
 * focus leaving the week sends its burst, which its host answers shortly.
 * Days missing from `days` are off; a null one is off too.
 */
function weekPage(
  days: Record<string, [string, string] | null>,
  label = 'Hours'
): {
  m: any
  page: any
  dom: any
  calls: Call[]
  readonly saves: number
  busy: () => boolean
  focused: () => string
  blockName: (key: string) => string | null
} {
  const times = new Map<string, [string, string]>()
  const columns = WEEK_DAYS.map(day => {
    const set = days[day] ?? null
    times.set(day, set ?? ['00:00', '24:00'])
    const [start, end] = times.get(day)!
    const key = day.slice(0, 3).toLowerCase()
    return `<div role="switch" aria-label="${label}: ${day}" aria-checked="${String(set !== null)}"></div>
      <input aria-label="${label}: ${day} starts" value="${clockLabel(start)}">
      <input aria-label="${label}: ${day} ends" value="${clockLabel(end)}">
      <div data-testid="week-block-${key}" role="img" aria-label="${label}: ${day}, ${clockLabel(start)} to ${clockLabel(end)}"></div>`
  })
  const week = domPage(
    `<div data-testid="host"><div data-testid="week-schedule-blocks" aria-busy="false">${columns.join('')}</div></div>`
  )
  const document: Document = week.dom.window.document
  const root = document.querySelector('[data-testid="week-schedule-blocks"]')!
  const calls: Call[] = []
  const state = { saves: 0, pending: false }
  const fieldOf = (node: Element): { day: string; role: 'start' | 'end' } => {
    const name = String(node.getAttribute('aria-label')).slice(label.length + 2)
    const [day, which] = name.split(' ')
    return { day, role: which === 'starts' ? 'start' : 'end' }
  }
  const show = (day: string): void => {
    const [start, end] = times.get(day)!
    document
      .querySelector(
        `[data-testid="week-block-${day.slice(0, 3).toLowerCase()}"]`
      )!
      .setAttribute(
        'aria-label',
        `${label}: ${day}, ${clockLabel(start)} to ${clockLabel(end)}`
      )
  }
  const minutes = (time: string): number =>
    Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
  /** Reads a field as leaving it does; false when the week keeps nothing. */
  const read = (node: HTMLInputElement): boolean => {
    const { day, role } = fieldOf(node)
    const time = parseClock(node.value, { role, minuteStep: 5 })
    if (time === null) return false
    const [start, end] = times.get(day)!
    const next: [string, string] =
      role === 'start' ? [time, end] : [start, time]
    if (minutes(next[0]) >= minutes(next[1])) return false
    times.set(day, next)
    node.value = clockLabel(time)
    show(day)
    state.pending = true
    root.setAttribute('aria-busy', 'true')
    return true
  }
  for (const input of document.querySelectorAll('input'))
    input.addEventListener('focusout', () => {
      read(input)
    })
  const focusOn = (node: HTMLInputElement): void => {
    node.focus()
    node.select()
  }
  const record =
    (name: string, act: (args: any) => void) =>
    async (args: any): Promise<unknown> => {
      calls.push([name, args])
      act(args)
      return undefined
    }
  const m = {
    tapOn: record('tapOn', ({ css }: { css: string }) => {
      const node = document.querySelector(css)
      if (node === null) throw new Error(`no ${css}`)
      if (node.getAttribute('role') === 'switch') {
        const day = String(node.getAttribute('aria-label')).slice(
          label.length + 2
        )
        node.setAttribute('aria-checked', 'true')
        times.set(day, ['00:00', '24:00'])
        show(day)
      } else focusOn(node as HTMLInputElement)
    }),
    inputText: record('inputText', ({ text }: { text: string }) => {
      ;(document.activeElement as HTMLInputElement).value = text
    }),
    pressKey: record('pressKey', () => {
      const from = document.activeElement as HTMLInputElement
      if (!read(from)) return
      const inputs = [...document.querySelectorAll('input')]
      focusOn(inputs[inputs.indexOf(from) + 1])
    }),
    evalBrowserScript: async (args: { script: string }) => {
      calls.push(['evalBrowserScript', args.script])
      const data = week.run(args.script)
      if (state.pending && document.activeElement === document.body) {
        state.pending = false
        state.saves++
        setTimeout(() => {
          root.setAttribute('aria-busy', 'false')
        }, 50)
      }
      return { data }
    }
  }
  return {
    m,
    page: week,
    dom: week,
    calls,
    get saves() {
      return state.saves
    },
    busy: () => root.getAttribute('aria-busy') === 'true',
    focused: () =>
      document.activeElement === document.body
        ? ''
        : String(document.activeElement?.getAttribute('aria-label')),
    blockName: (key: string) =>
      document
        .querySelector(`[data-testid="week-block-${key}"]`)!
        .getAttribute('aria-label')
  }
}

/** What a poll out of time tells of a last read that failed. */
const WENT = '; the last read failed: Error: the document went'

/** A read that fails `times` times, then answers `value`. */
function failsFirst<T>(times: number, value: T): () => Promise<T> {
  let reads = 0
  return async () => {
    if (reads++ < times) throw new Error('the document went')
    return value
  }
}

describe('scheduler steps: the world', function () {
  it('names what the world names, from its nonce', function () {
    const ours = worldNames('1a2b3c4d')
    const theirs = world.names('1a2b3c4d')
    for (const stage of world.STAGES)
      expect(ours.league(stage)).equals(theirs.league(stage))
    expect(ours.league('base')).equals('Base League 1a2b3c4d')
    for (const key of [
      'neighbour',
      'regular',
      'playoffs',
      'park',
      'harbor'
    ] as const)
      expect(ours[key]).equals(theirs[key])
    expect(ours.team('Hawks')).equals(theirs.team('Hawks'))
    expect(WORLD).equals(world.WORLD)
  })

  it('holds the world’s field hours and division settings', function () {
    expect(FIELD_ONE_HOURS).deep.equals(world.FIELD_ONE_HOURS)
    expect(DIVISION_A_WINDOWS).deep.equals(world.DIVISION_A_WINDOWS)
    expect(DIVISION_A_SETTINGS).deep.equals(world.DIVISION_A_SETTINGS)
    expect([DIVISION_STARTS_ON, DIVISION_ENDS_ON]).deep.equals([
      world.DIVISION_STARTS_ON,
      world.DIVISION_ENDS_ON
    ])
  })
})

describe('scheduler steps: selectors', function () {
  it('quotes text for maestro-d regexes and CSS strings', function () {
    expect(literal('Field 1 (50/70) $5.')).equals('Field 1 \\(50/70\\) \\$5\\.')
    expect(containing('a.b')).deep.equals({ text: '.*a\\.b.*', timeout: 15000 })
    expect(containing('x', 5)).deep.equals({ text: '.*x.*', timeout: 5 })
    expect(cssString('say "hi" \\')).equals('say \\"hi\\" \\\\')
    expect(byLabel('Open "A"')).equals('[aria-label="Open \\"A\\""]')
  })

  it('marks the first or last match, by text and enabled, and counts them', function () {
    const web = domPage(`
      <div role="button" id="a">Save</div>
      <div role="button" id="b" aria-disabled="true">Save</div>
      <div role="tab" id="c">Save</div>
      <div role="button" id="d">Other</div>`)
    const document = web.dom.window.document as Document
    const marked = (): string | null =>
      document.querySelector('[data-e2e-tap]')?.id ?? null
    expect(
      web.run(markScript({ css: '[role="button"]', text: 'Save' }, 'x'))
    ).equals('2')
    expect(marked()).equals('a')
    expect(
      web.run(
        markScript({ css: '[role="button"]', text: 'Save', last: true }, 'y')
      )
    ).equals('2')
    expect(marked()).equals('b')
    expect(document.querySelectorAll('[data-e2e-tap]')).lengthOf(1)
    expect(
      web.run(
        markScript(
          { css: BUTTON_ROLES, text: 'Save', enabled: true, last: true },
          'z'
        )
      )
    ).equals('2')
    expect(marked()).equals('c')
    expect(web.run(markScript({ css: '[role="link"]' }, 'w'))).equals('0')
    expect(marked()).equals(null)
  })

  it('taps the mark once there is one, and gives up after its time', async function () {
    const { m, calls } = device(['0', '1'])
    await tapTarget(m, { css: 'div' }, 5000, 1)
    expect(calls.filter(([name]) => name === 'evalBrowserScript')).lengthOf(2)
    const [name, args] = calls.at(-1)!
    expect(name).equals('tapOn')
    expect((args as { css: string }).css).matches(/^\[data-e2e-tap="t\w+"\]$/)
    const none = device(['0'])
    let message = ''
    await tapTarget(none.m, { css: 'p' }, 0, 1).catch((error: unknown) => {
      message = (error as Error).message
    })
    expect(message).equals('Nothing to tap: {"css":"p"}')
    // A failed read is not yet; the last one's error is told.
    const failing = {
      ...none.m,
      evalBrowserScript: failsFirst(2, { data: '1' })
    }
    await tapTarget(failing, { css: 'div' }, 5000, 1)
    failing.evalBrowserScript = failsFirst(Infinity, { data: '1' })
    await tapTarget(failing, { css: 'p' }, 0, 1).catch((error: unknown) => {
      message = (error as Error).message
    })
    expect(message).equals(`Nothing to tap: {"css":"p"}${WENT}`)
  })

  it('taps by label, the last button, enabled text and the last label', async function () {
    const { m, calls } = device(['1'])
    await tapLabel(m, 'Hour 08')
    expect(calls[0]).deep.equals([
      'tapOn',
      { css: '[aria-label="Hour 08"]', timeout: 15000 }
    ])
    await tapLast(m, 'Leave')
    await tapText(m, 'Use time')
    await tapText(m, 'Fairness', '[role="tab"]')
    await tapLastLabel(m, 'Hawks 1')
    const scripts = calls
      .filter(([name]) => name === 'evalBrowserScript')
      .map(([, script]) => String(script))
    expect(scripts[0]).includes('"text":"Leave","last":true')
    expect(scripts[1]).includes('"enabled":true')
    expect(scripts[2]).includes('"css":"[role=\\"tab\\"]"')
    expect(scripts[3]).includes('[aria-label=\\"Hawks 1\\"]')
  })
})

describe('scheduler steps: a covered control', function () {
  it('centres a control the tab bar covers, and taps it again', async function () {
    const calls: Call[] = []
    let refusals = 1
    const m = {
      tapOn: async (args: unknown) => {
        calls.push(['tapOn', args])
        if (refusals-- > 0)
          throw new Error(
            'Click on css="[aria-label="Field"]" blocked by overlay (<div> "Schedule")'
          )
      },
      evalBrowserScript: async (args: { script: string }) => {
        calls.push(['evalBrowserScript', args.script])
        return { data: 'centered' }
      }
    }
    await tapUncovered(m, '[aria-label="Field"]', 5000, 0)
    expect(calls.map(([name]) => name)).deep.equals([
      'tapOn',
      'evalBrowserScript',
      'tapOn'
    ])
    expect(calls[2][1]).deep.equals({
      css: '[aria-label="Field"]',
      timeout: 5000
    })
    expect(String(calls[1][1])).includes('[aria-label=\\"Field\\"]')
  })

  it('passes any other refusal on, untouched', async function () {
    const calls: string[] = []
    const m = {
      tapOn: async () => {
        calls.push('tapOn')
        throw new Error('element not found')
      },
      evalBrowserScript: async () => {
        calls.push('evalBrowserScript')
        return { data: '' }
      }
    }
    let message = ''
    await tapUncovered(m, 'p', 5000, 0).catch((error: unknown) => {
      message = (error as Error).message
    })
    expect(message).equals('element not found')
    expect(calls).deep.equals(['tapOn'])
  })

  it('brings the first match to the middle, or says there is none', function () {
    const web = domPage('<div id="a" class="x"></div><div class="x"></div>')
    const window = web.dom.window
    const centred: string[] = []
    window.HTMLElement.prototype.scrollIntoView = function (
      this: HTMLElement,
      options: ScrollIntoViewOptions
    ) {
      centred.push(`${this.id}:${options.block}:${options.inline}`)
    }
    expect(web.run(centerScript('.x'))).equals('centered')
    expect(centred).deep.equals(['a:center:nearest'])
    expect(web.run(centerScript('.none'))).equals('none')
    expect('Click blocked by overlay (<div>)').includes(COVERED)
  })
})

describe('scheduler steps: reading the page', function () {
  it('waits until an expression is true, or says what never was', async function () {
    const reader = page([false, false, true])
    await until(reader, 'x', 5000, 'x', 1)
    expect(reader.seen).lengthOf(3)
    let message = ''
    await until(page([false]), 'y', 0, 'the y', 1).catch((error: unknown) => {
      message = (error as Error).message
    })
    expect(message).equals('Never true: the y')
    await until(
      { ...page([]), evaluate: failsFirst(2, true) },
      'x',
      5000,
      'x',
      1
    )
    const gone = { ...page([]), evaluate: failsFirst(Infinity, true) }
    await until(gone, 'y', 0, 'the y', 1).catch((error: unknown) => {
      message = (error as Error).message
    })
    expect(message).equals(`Never true: the y${WENT}`)
  })

  it('waits until a control stops moving, or says it never did', async function () {
    const reader = page([null, 40, 80, 80])
    await atRest(reader, 'p', 5000, 1)
    expect(reader.seen).lengthOf(4)
    let message = ''
    await atRest(page([null]), 'p', 0, 1).catch((error: unknown) => {
      message = (error as Error).message
    })
    expect(message).equals('Never at rest: p')
    // A failed read between two equal ones is not rest.
    const tops: unknown[] = [80, new Error('the document went'), 80, 80]
    let reads = 0
    const evaluate = async (): Promise<unknown> => {
      const top = tops[reads++]
      if (top instanceof Error) throw top
      return top
    }
    await atRest({ ...page([]), evaluate }, 'p', 5000, 1)
    expect(reads).equals(4)
    const gone = { ...page([]), evaluate: failsFirst(Infinity, 80) }
    await atRest(gone, 'p', 0, 1).catch((error: unknown) => {
      message = (error as Error).message
    })
    expect(message).equals(`Never at rest: p${WENT}`)
  })

  it('reads texts, elements, buttons, boxes and labels from the page', async function () {
    const web = domPage(`
      <div role="button" aria-disabled="true">Recalculate</div>
      <div role="button">Build schedule</div>
      <div data-testid="preview-game">Hawks at Owls</div>
      <div data-testid="preview-game">Bears at Comets</div>
      <div aria-hidden="true"><div data-testid="preview-game">Otters at Bears</div></div>
      <div aria-label="Teams">
        <div role="tab" aria-selected="false">All teams</div>
        <div role="tab" aria-selected="true">Bears</div>
      </div>
      <div aria-label="Reject Hawks at Owls">✕</div>
      <p>Claim pending</p>`)
    await shown(web, 'Claim pending')
    await gone(web, 'Option 1')
    expect(await holds(web, 'Claim pending')).equals(true)
    expect(await holds(web, 'Unclaimed')).equals(false)
    await element(web, '[data-testid="preview-game"]')
    await element(web, '[data-testid="preview-week"]', true)
    expect(await pageText(web)).includes('Bears at Comets')
    expect(await disabled(web, 'Recalculate')).equals(true)
    expect(await disabled(web, 'Build schedule')).equals(false)
    expect(await boxTexts(web)).deep.equals([
      'Hawks at Owls',
      'Bears at Comets'
    ])
    await pillChosen(web, 'Teams', 'Bears')
    let message = ''
    await pillChosen(web, 'Teams', 'All teams', 0).catch((error: unknown) => {
      message = (error as Error).message
    })
    expect(message).equals('Never true: All teams chosen in Teams')
    expect(await firstRejectLabel(web)).equals('Reject Hawks at Owls')
    expect(await firstRejectLabel(domPage('<p>none</p>'))).equals('')
  })

  it('waits for the address bar, and reads its last segment', async function () {
    expect(
      await at(
        page([], 'https://app.test/venues/ven_1?tab=a'),
        /^\/venues\/ven_/
      )
    ).equals('/venues/ven_1')
    let message = ''
    await at(page([], 'https://app.test/home'), /\/scheduler$/, 0, 1).catch(
      (error: unknown) => {
        message = (error as Error).message
      }
    )
    expect(message).equals('Never at /\\/scheduler$/: at /home')
    // A read that fails is not yet there; the last one's error is told.
    let reads = 0
    const replaced = {
      ...page([]),
      url: async () => {
        reads++
        if (reads < 3) throw new Error('the document went')
        return 'https://app.test/scheduler'
      }
    }
    expect(await at(replaced, /\/scheduler$/, 5000, 1)).equals('/scheduler')
    expect(reads).equals(3)
    reads = -Infinity
    await at(replaced, /\/scheduler$/, 0, 1).catch((error: unknown) => {
      message = (error as Error).message
    })
    expect(message).equals(`Never at /\\/scheduler$/${WENT}`)
    expect(lastSegment('/a/previews/sp%3A1')).equals('sp:1')
  })
})

describe('scheduler steps: scrolling', function () {
  it('scrolls a text or an element into view, under the header at start', async function () {
    const web = domPage(
      '<div id="outer" style="height:10px"><span>FIELD SIZES</span></div><i id="x"></i>'
    )
    const { m, calls } = device(['scrolled'])
    await scrollTo(m, { text: 'FIELD SIZES' }, 'start', 0)
    await scrollTo(m, { css: '#x' }, 'center', 0)
    await scrollTo(m, { text: 'Nowhere' }, 'center', 0)
    const scripts = calls.map(([, script]) => String(script))
    expect(web.run(scripts[0])).equals('scrolled')
    expect(web.run(scripts[1])).equals('scrolled')
    expect(web.run(scripts[2])).equals('none')
  })

  it('turns the wheel over the scroller under the pointer, or the page', async function () {
    const { m, calls } = device(['0'])
    await wheel(m, 300, 0)
    await wheel(m, -5000, 0)
    const scripts = calls.map(([, script]) => String(script))
    expect(scripts[0]).includes('deltaY: 300')
    expect(scripts[1]).includes('scrollBy(0, -5000)')
    expect(wheelScript(30)).includes('scrollBy(0, 30)')
    const web = domPage(
      '<div id="list" style="overflow-y: auto"><p>a</p></div>'
    )
    const window = web.dom.window
    const list = window.document.getElementById('list')
    const scrolled: string[] = []
    window.Element.prototype.scrollBy = function (this: Element) {
      scrolled.push(this.id === '' ? this.tagName : this.id)
    }
    Object.defineProperty(list, 'scrollHeight', { value: 500 })
    Object.defineProperty(list, 'clientHeight', { value: 100 })
    window.document.elementFromPoint = () => list!.firstElementChild
    expect(web.run(wheelScript(30))).equals('0')
    window.document.elementFromPoint = () => window.document.body
    web.run(wheelScript(30))
    expect(scrolled).deep.equals(['list', 'HTML'])
  })

  it('wheels down a list until its row is drawn, or the turns run out', async function () {
    const { m, calls } = device(['0'])
    // A failed read is not yet.
    const failing = { ...page([]), evaluate: failsFirst(1, 'Hawks') }
    await wheelTo(m, failing, 'Hawks', 15, 0)
    expect(calls).length(1)
    await wheelTo(m, page(['x Hawks y']), 'Hawks', 15, 0)
    expect(calls).length(1)
    await wheelTo(m, page(['', 'Jays', 'Hawks']), 'Hawks', 15, 0)
    expect(calls).length(3)
    await wheelTo(m, page(['Jays']), 'Hawks', 4, 0)
    expect(calls).length(7)
    expect(String(calls[6][1])).includes('scrollBy(0, 700)')
  })
})

describe('scheduler steps: a Mason browser’s page', function () {
  // A mesh session's `page` getter throws, so a read of it fails a case.
  const venue = (html = ''): MeshSession =>
    meshSession(fakeWeb(html, 'https://app.test/venues/ven_1?tab=a'))

  it('evaluates an expression, and fails with the script’s own error', async function () {
    const reader = readerOf(venue('<p>Claim pending</p>'))
    expect(await reader.evaluate('1 + 1')).equals(2)
    expect(await reader.evaluate('undefined')).equals(null)
    expect(await pageText(reader)).equals('Claim pending')
    let error: unknown
    await reader
      .evaluate(`(() => { throw new Error('the page broke') })()`)
      .catch((thrown: unknown) => {
        error = thrown
      })
    expect(String(error)).contains('the page broke')
  })

  it('waits for an expression and for the address bar', async function () {
    const web = venue('<p id="a"></p>')
    const reader = readerOf(web)
    const node = web.dom.window.document.getElementById('a')!
    setTimeout(() => {
      node.textContent = 'Saved'
    }, 20)
    await until(reader, `document.body.textContent === 'Saved'`, 5000, 'x', 5)
    expect(await at(reader, /^\/venues\/ven_/)).equals('/venues/ven_1')
    let message = ''
    await at(reader, /\/scheduler$/, 0, 1).catch((error: unknown) => {
      message = (error as Error).message
    })
    expect(message).equals('Never at /\\/scheduler$/: at /venues/ven_1')
    await until(reader, 'false', 0, 'the save', 1).catch((error: unknown) => {
      message = (error as Error).message
    })
    expect(message).equals('Never true: the save')
  })

  it('samples each frame', async function () {
    const web = venue('<p>1</p>')
    const frames: Array<() => void> = []
    Object.assign(web.dom.window, {
      requestAnimationFrame: (run: () => void) => frames.push(run)
    })
    const node = web.dom.window.document.querySelector('p')!
    const seen = await eachFrame<string>(
      readerOf(web),
      `() => document.querySelector('p').textContent`,
      async () => {
        frames.shift()!()
        node.textContent = '2'
        frames.shift()!()
      }
    )
    expect(seen).deep.equals(['1', '2'])
  })

  it('chooses a range by its two days', async function () {
    const web = venue(`<div aria-label="Previous month"></div>
      <div aria-label="Next month"></div>
      <div id="days"><div aria-label="2027-06-01"></div></div>
      <div role="button">Use this range</div>`)
    const { document } = web.dom.window
    const taps: string[] = []
    web.m.tapOn = async ({ css }: { css: string }) => {
      const node = document.querySelector(css)!
      const name = node.getAttribute('aria-label') ?? String(node.textContent)
      taps.push(name)
      if (name === 'Previous month')
        document.getElementById('days')!.innerHTML =
          '<div aria-label="2027-05-01"></div><div aria-label="2027-05-09"></div>'
    }
    await chooseRange(web.m, readerOf(web), '2027-05-01', '2027-05-09')
    expect(taps).deep.equals([
      'Previous month',
      '2027-05-01',
      '2027-05-09',
      'Use this range'
    ])
  })

  /** A page whose list scrolls, 100 px of its 500 in view, `top` px down at the end of a wheel. */
  const listAt = (top: number, page = venue): MeshSession => {
    const web = page('<div id="list" style="overflow-y: auto"><p>a</p></div>')
    const { window } = web.dom
    const list = window.document.getElementById('list')!
    Object.defineProperty(list, 'scrollHeight', { value: 500 })
    Object.defineProperty(list, 'clientHeight', { value: 100 })
    window.document.elementFromPoint = () => list.firstElementChild
    window.Element.prototype.scrollBy = function (this: Element) {
      this.scrollTop = top
    }
    web.m.waitForAnimationToEnd = async () => {
      web.calls.push(['waitForAnimationToEnd', undefined])
    }
    return web
  }

  it('wheels to the page’s end, then lets it settle', async function () {
    const web = listAt(400)
    await toPageEnd(web)
    expect(web.clock.now).equals(0)
    expect(web.calls.at(-1)?.[0]).equals('waitForAnimationToEnd')
    // Its page function, run here.
    await toPageEnd(listAt(400, html => meshSession(here(fakeWeb(html!)))))
  })

  it('fails when the page never gets to its end', async function () {
    const web = listAt(200)
    let error: unknown
    await toPageEnd(web).catch((thrown: unknown) => {
      error = thrown
    })
    expect(isWaitTimeout(error)).equals(true)
    expect(error).to.have.property('lastError', undefined)
    expect(web.clock.now).equals(15000)
    expect(web.calls.at(-1)?.[0]).equals('evalBrowserScript')
  })
})

describe('scheduler steps: the API from the page', function () {
  it('fetches as the page, with or without a body', async function () {
    const sent: Array<[string, RequestInit]> = []
    const fetch = async (
      url: string,
      init: RequestInit
    ): Promise<{ status: number; text: () => Promise<string> }> => {
      sent.push([url, init])
      return { status: 201, text: async () => '{"id":"x"}' }
    }
    const run = async (script: string): Promise<string> =>
      // The script runs as maestro-d runs it: a function body, in the page.
      // eslint-disable-next-line no-new-func, @typescript-eslint/no-implied-eval
      await new Function('fetch', `return (async () => {${script}})()`)(fetch)
    expect(
      JSON.parse(await run(apiScript('POST', '/venues', { a: 1 })))
    ).deep.equals({ status: 201, text: '{"id":"x"}' })
    await run(apiScript('GET', '/me'))
    expect(sent[0][0]).equals('/api/v1/venues')
    expect(sent[0][1]).include({ method: 'POST', body: '{"a":1}' })
    expect(sent[1][1].body).equals(undefined)
  })

  it('reads an answer, JSON or not', function () {
    expect(readAnswer('{"status":200,"text":"{\\"a\\":1}"}')).deep.equals({
      status: 200,
      text: '{"a":1}',
      json: { a: 1 }
    })
    expect(readAnswer('{"status":204,"text":""}').json).equals(null)
    expect(readAnswer('{"status":500,"text":"oops"}').json).equals(null)
  })

  it('calls through maestro-d, and fails on an answer that is not 2xx', async function () {
    const ok = device([JSON.stringify({ status: 200, text: '{"b":2}' })])
    expect(await pageApi(ok.m, 'GET', '/x')).deep.equals({
      status: 200,
      text: '{"b":2}',
      json: { b: 2 }
    })
    expect(await pageApiOk(ok.m, 'GET', '/x')).deep.equals({ b: 2 })
    const refused = device([JSON.stringify({ status: 409, text: 'no' })])
    let message = ''
    await pageApiOk(refused.m, 'POST', '/y', {}).catch((error: unknown) => {
      message = (error as Error).message
    })
    expect(message).equals('POST /y: 409 no')
  })

  it('prepares, builds with the engine and completes, as a device does', async function () {
    const engine = {
      buildSchedule: async (request: { input: unknown }) => ({
        built: request.input
      }),
      engineResult: (build: unknown) => ({ result: build }),
      loadAddon: () => undefined
    }
    const answers = [
      JSON.stringify({
        status: 201,
        text: JSON.stringify({ id: 'sp_1', input: 'in', solverLimitMs: 5 })
      }),
      JSON.stringify({ status: 200, text: '{"id":"sp_1","options":[]}' })
    ]
    const ok = device(answers)
    const done = await prepareAndBuild(ok.m, engine, 'lea_1', { mode: 'full' })
    expect(done.status).equals(201)
    expect(done.json).deep.equals({ id: 'sp_1', options: [] })
    // The preparation says it is the current app's build.
    expect(String(ok.calls[0][1])).includes('supportsRunInput')
    // The URL as the page script spells it: a literal with '/' escaped.
    expect(String(ok.calls[1][1])).includes(
      scriptLiteral('/api/v1/schedule-previews/sp_1/result')
    )
    expect(String(ok.calls[1][1])).includes('result')
    const refused = device([JSON.stringify({ status: 409, text: 'existing' })])
    expect(
      (await prepareAndBuild(refused.m, engine, 'lea_1', {})).status
    ).equals(409)
    const failed = device([
      JSON.stringify({ status: 201, text: '{"id":"sp_2","input":1}' }),
      JSON.stringify({ status: 400, text: 'bad' })
    ])
    expect(
      (await prepareAndBuild(failed.m, engine, 'lea_1', {})).status
    ).equals(400)
  })

  it('loads the engine, or blocks naming how to build its addon', async function () {
    const engine = {
      buildSchedule: async () => null,
      engineResult: () => null,
      loadAddon: () => undefined
    }
    expect(await loadEngine(async () => engine)).equals(engine)
    let caught: unknown
    await loadEngine(async () => ({
      ...engine,
      loadAddon: () => {
        throw new Error('The scheduler addon is missing')
      }
    })).catch((error: unknown) => {
      caught = error
    })
    expect(caught).instanceOf(BlockedError)
    expect((caught as Error).message).includes('schedulerBuild.mjs node')
    let thrown: unknown
    await loadEngine(async () => {
      // eslint-disable-next-line @typescript-eslint/only-throw-error
      throw 'no module'
    }).catch((error: unknown) => {
      thrown = error
    })
    expect((thrown as Error).message).includes('no module')
  })
})

describe('scheduler steps: forms and pickers', function () {
  it('sets a grid cell: tap, type over the selection, Enter', async function () {
    const { m, calls } = device()
    await setNumber(m, page([true]), 'Regular 1 Exhibition games: 0', '1')
    expect(calls.map(([name]) => name)).deep.equals([
      'tapOn',
      'inputText',
      'pressKey'
    ])
    expect(calls[0][1]).deep.equals({
      css: '[aria-label="Regular 1 Exhibition games: 0"]',
      timeout: 15000
    })
  })

  it('picks a time on the twelve-hour picker', async function () {
    const evening = device(['1'])
    await pickTime(evening.m, '17:30')
    const midnight = device(['1'])
    await pickTime(midnight.m, '00:00')
    const labels = (calls: Call[]): string[] =>
      calls
        .filter(([name]) => name === 'tapOn')
        .map(([, args]) => (args as { css: string }).css)
    expect(labels(evening.calls).slice(0, 3)).deep.equals([
      '[aria-label="Hour 05"]',
      '[aria-label="Minute 30"]',
      '[aria-label="Period PM"]'
    ])
    expect(labels(midnight.calls).slice(0, 3)).deep.equals([
      '[aria-label="Hour 12"]',
      '[aria-label="Minute 00"]',
      '[aria-label="Period AM"]'
    ])
  })

  it('turns an off day on with its day button, types its times and waits for the save', async function () {
    const week = weekPage({ Monday: null }, 'Windows')
    await setDay(week.m, week.page, 'Windows', 'Monday', '17:30', '21:00')
    expect(week.calls.map(([name]) => name)).deep.equals([
      'tapOn',
      'tapOn',
      'inputText',
      'pressKey',
      'inputText',
      'evalBrowserScript'
    ])
    expect(week.calls[0][1]).deep.equals({
      css: '[aria-label="Windows: Monday"]:not([aria-hidden="true"] *)',
      timeout: 15000
    })
    expect(week.calls[1][1]).deep.equals({
      css: 'input[aria-label="Windows: Monday starts"]:not([aria-hidden="true"] *)',
      timeout: 15000
    })
    expect(week.calls[2][1]).deep.equals({ text: '17:30' })
    expect(week.calls[3][1]).deep.equals({ key: 'Tab' })
    expect(week.calls[4][1]).deep.equals({ text: '21:00' })
    expect(week.blockName('mon')).equals('Windows: Monday, 5:30 PM to 9:00 PM')
    expect(week.saves).equals(1)
    expect(week.busy()).equals(false)
  })

  it('leaves an on day on, and types the end first past the day’s end', async function () {
    const later = weekPage({ Saturday: ['08:00', '12:00'] })
    await setDay(later.m, later.page, 'Hours', 'Saturday', '13:00', '18:00')
    expect(later.calls.map(([name, args]) => [name, args])).deep.equals([
      [
        'tapOn',
        {
          css: 'input[aria-label="Hours: Saturday ends"]:not([aria-hidden="true"] *)',
          timeout: 15000
        }
      ],
      ['inputText', { text: '18:00' }],
      [
        'tapOn',
        {
          css: 'input[aria-label="Hours: Saturday starts"]:not([aria-hidden="true"] *)',
          timeout: 15000
        }
      ],
      ['inputText', { text: '13:00' }],
      ['evalBrowserScript', LEAVE_FIELD_SCRIPT]
    ])
    expect(later.blockName('sat')).equals('Hours: Saturday, 1:00 PM to 6:00 PM')
    const earlier = weekPage({ Saturday: ['08:00', '18:00'] })
    await setDay(earlier.m, earlier.page, 'Hours', 'Saturday', '09:00', '24:00')
    expect(earlier.calls[0][0]).equals('tapOn')
    expect((earlier.calls[0][1] as { css: string }).css).includes(
      'Saturday starts'
    )
    expect(earlier.calls[2]).deep.equals(['pressKey', { key: 'Tab' }])
    expect(earlier.blockName('sat')).equals(
      'Hours: Saturday, 9:00 AM to 12:00 AM'
    )
  })

  it('holds a day to one week where weeks share a label', async function () {
    const week = weekPage({ Friday: ['00:00', '24:00'] })
    await setDay(
      week.m,
      week.page,
      'Hours',
      'Friday',
      '16:00',
      '19:00',
      '[data-testid="host"]'
    )
    expect((week.calls[0][1] as { css: string }).css).equals(
      '[data-testid="host"] input[aria-label="Hours: Friday starts"]:not([aria-hidden="true"] *)'
    )
    expect(week.blockName('fri')).equals('Hours: Friday, 4:00 PM to 7:00 PM')
  })

  it('fails when the typed time is not what the week keeps', async function () {
    const week = weekPage({ Monday: ['00:00', '24:00'] })
    let caught: unknown
    await setDay(
      week.m,
      week.page,
      'Hours',
      'Monday',
      'soon',
      '21:00',
      '',
      300
    ).catch((error: unknown) => {
      caught = error
    })
    expect(String(caught)).includes('Never true')
  })

  it('reads a day’s times from its block’s name', function () {
    expect(blockTimes('Hours: Monday, 9:00 AM to 5:30 PM')).deep.equals({
      start: '09:00',
      end: '17:30'
    })
    expect(blockTimes('Hours: Sunday, 12:00 AM to 12:00 AM')).deep.equals({
      start: '00:00',
      end: '24:00'
    })
    expect(blockTimes('Hours: Sunday, 12:00 PM to 11:30 PM')).deep.equals({
      start: '12:00',
      end: '23:30'
    })
    expect(blockTimes('Hours: Monday')).equals(null)
    expect(weekKey('Wednesday')).equals('wed')
  })

  it('waits until no week reads busy', async function () {
    const busy = page([false, false, true])
    await weekSaved(busy, 5000)
    expect(busy.seen).length(3)
    expect(busy.seen[0]).equals(
      `document.querySelector(${scriptLiteral(WEEK_BUSY)}) === null`
    )
    let caught: unknown
    await weekSaved(page([false]), 300).catch((error: unknown) => {
      caught = error
    })
    expect(String(caught)).includes('every week of schedule blocks saved')
    const dom = domPage(
      '<div data-testid="week-schedule-blocks" aria-busy="false"></div>'
    )
    await weekSaved(dom, 300)
  })

  it('types a time by Tab, and takes the focus off only a focused field', async function () {
    const week = weekPage({ Tuesday: ['09:00', '17:00'] })
    await week.m.tapOn({
      css: 'input[aria-label="Hours: Tuesday starts"]',
      timeout: 15000
    })
    await typeTime(week.m, week.page, 'Hours: Tuesday ends', '6pm', 'tab')
    expect(week.focused()).equals('Hours: Tuesday ends')
    await leaveWeek(week.m)
    expect(week.focused()).equals('')
    expect(week.blockName('tue')).equals('Hours: Tuesday, 9:00 AM to 6:00 PM')
    expect(week.dom.run(LEAVE_FIELD_SCRIPT)).equals('none')
  })

  it('fills a field on the top scene, clearing what it held first', async function () {
    const empty = device()
    await fill(empty.m, page([true, true]), 'Year', '2027')
    expect(empty.calls.map(([name]) => name)).deep.equals([
      'tapOn',
      'inputText'
    ])
    expect((empty.calls[0][1] as { css: string }).css).equals(
      '[data-scene-role="top"] [aria-label="Year"]:is(input, textarea)'
    )
    const held = device()
    await fill(held.m, page([false, false, true]), 'Field name', 'Field 1')
    expect(held.calls.map(([name]) => name)).deep.equals([
      'tapOn',
      'tapOn',
      'tapOn',
      'inputText'
    ])
    expect(held.calls[1][1]).deep.equals({
      text: 'Clear Field name',
      role: 'button',
      timeout: 15000
    })
    // A search field's button has a name of its own.
    const search = device()
    await fill(search.m, page([false, false, false, true]), 'Search venues', '')
    expect(search.calls[1][1]).deep.equals({
      text: 'Clear search',
      role: 'button',
      timeout: 15000
    })
  })

  it('chooses a date: year, month, day, Use date', async function () {
    const { m, calls } = device(['1'])
    await chooseDate(m, page([true]), '2027-06-01')
    const css = calls
      .filter(([name]) => name === 'tapOn')
      .map(([, args]) => (args as { css: string }).css)
    expect(css).includes('[aria-label="June"]')
    expect(css).includes('[aria-label="Choose 2027-06-01"]')
  })

  it('moves a calendar month by month to a date, or says it never showed', async function () {
    const { m, calls } = device()
    await calendarTo(m, page([false, false, true]), '2026-10-01', true)
    expect(calls.map(([, args]) => (args as { css: string }).css)).deep.equals([
      '[aria-label="Previous month"]',
      '[aria-label="Previous month"]'
    ])
    let message = ''
    await calendarTo(device().m, page([false]), '2027-09-30', false, 2).catch(
      (error: unknown) => {
        message = (error as Error).message
      }
    )
    expect(message).equals('The calendar never showed 2027-09-30')
    expect(monthsToOctober2026(new Date(2026, 11, 1))).equals(-2)
    expect(monthsToOctober2026(new Date(2026, 0, 15))).equals(9)
  })

  it('chooses a range by its two days, from whichever month is open', async function () {
    const taps = (calls: Call[]): unknown[] =>
      calls
        .filter(([name]) => name === 'tapOn')
        .map(([, args]) => (args as { css: string }).css)
        .map(css => (css.startsWith('[data-e2e-tap=') ? 'Use this range' : css))
    const { m, calls } = device(['1'])
    await chooseRange(
      m,
      // The calendar is open on June; March is three months back, and the
      // last day a month on from the first.
      page([
        true,
        '2027-06-01',
        false,
        false,
        false,
        true,
        '2027-03-01',
        false,
        true
      ]),
      '2027-03-08',
      '2027-04-03'
    )
    expect(taps(calls)).deep.equals([
      ...Array(3).fill('[aria-label="Previous month"]'),
      '[aria-label="2027-03-08"]',
      '[aria-label="Next month"]',
      '[aria-label="2027-04-03"]',
      'Use this range'
    ])
    // With no last day, only the first is tapped.
    const open = device(['1'])
    await chooseRange(open.m, page([true, '2027-06-01', true]), '2027-06-01')
    expect(taps(open.calls)).deep.equals(['[aria-label="2027-06-01"]'])
  })

  it('waits for a closing calendar to go before it uses the new one', async function () {
    const shows = domPage(
      `<div id="closing" inert><button aria-label="Next month"></button></div>
       <button aria-label="Next month"></button>`
    )
    let open = false
    const opened = calendarOpen(shows).then(() => {
      open = true
    })
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(open).equals(false)
    await shows.evaluate(`document.getElementById('closing').remove()`)
    await opened
    expect(open).equals(true)
  })

  it('reads the first day a calendar shows, and finds a window’s Dates row', async function () {
    const shows = domPage(
      `<button aria-label="Next month"></button>
       <button aria-label="2027-06-01"></button>
       <button aria-label="2027-06-02"></button>
       <div id="row" aria-label="Dates of Windows from Monday, March 1, 2027: Mar 1, 2027 – May 31, 2027"></div>`
    )
    const { m, calls } = device(['1'])
    await chooseRange(m, shows, '2027-06-02')
    expect(calls.at(-1)?.[1]).deep.includes({
      css: '[aria-label="2027-06-02"]'
    })
    // A day before the month shown is looked for backwards.
    const back = device(['1'])
    await chooseRange(back.m, shows, '2027-05-31').catch(() => undefined)
    expect(back.calls[0][1]).deep.includes({
      css: '[aria-label="Previous month"]'
    })
    expect(
      await shows.evaluate(
        `document.querySelector(${scriptLiteral(datesRow('Windows from Monday, March 1, 2027'))}).id`
      )
    ).equals('row')
  })
})

describe('scheduler steps: each frame', function () {
  it('keeps what a page function answers on each frame while a step runs, however it ends', async function () {
    const { window } = new JSDOM(
      '<div style="opacity: 0.5"><p style="opacity: 0.5">a</p></div>',
      { runScripts: 'outside-only' }
    )
    const frames: Array<() => void> = []
    Object.assign(window, {
      requestAnimationFrame: (run: () => void) => frames.push(run)
    })
    const page = {
      evaluate: async (script: string) => window.eval(script)
    } as unknown as Parameters<typeof eachFrame>[0]
    const frame = (): void => {
      frames.shift()!()
    }
    const node = window.document.querySelector('p')!
    const read = `() => {
      const p = document.querySelector('p')
      return p === null ? null : ${OPACITY}(p)
    }`
    const seen = await eachFrame<number>(page, read, async () => {
      frame()
      node.style.opacity = '1'
      frame()
      node.remove()
      frame()
    })
    expect(seen).deep.equals([0.25, 0.5])
    // Stopped, it asks for no more frames.
    frame()
    expect(frames).deep.equals([])
    let failed: unknown
    try {
      await eachFrame(page, read, async () => {
        throw new Error('no')
      })
    } catch (error) {
      failed = error
    }
    expect(String(failed)).equals('Error: no')
    frame()
    expect(frames).deep.equals([])
  })

  it('says what failed in the step, though the page went with it', async function () {
    let gone = false
    const page = {
      evaluate: async () => {
        if (gone) throw new Error('window.__eachFrame is not a function')
      }
    } as unknown as Parameters<typeof eachFrame>[0]
    let failed: unknown
    try {
      await eachFrame(page, '() => 1', async () => {
        gone = true
        throw new Error('no element Save')
      })
    } catch (error) {
      failed = error
    }
    expect(String(failed)).equals('Error: no element Save')
  })
})

describe('scheduler steps: a photo', function () {
  it('makes a valid PNG of one colour', function () {
    const png = solidPng(4, 2, [0x3f, 0x7f, 0x2f])
    expect([...png.subarray(0, 8)]).deep.equals([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a
    ])
    expect(png.subarray(12, 16).toString('ascii')).equals('IHDR')
    expect(png.readUInt32BE(16)).equals(4)
    expect(png.readUInt32BE(20)).equals(2)
    // IHDR's CRC, as zlib's crc32 computes it.
    const zlib = require('node:zlib') as { crc32?: (data: Buffer) => number }
    if (zlib.crc32 != null)
      expect(png.readUInt32BE(29)).equals(zlib.crc32(png.subarray(12, 29)))
    const idatLength = png.readUInt32BE(33)
    expect(png.subarray(37, 41).toString('ascii')).equals('IDAT')
    const raw = inflateSync(png.subarray(41, 41 + idatLength))
    expect(raw).lengthOf(2 * (1 + 4 * 3))
    expect([...raw.subarray(0, 4)]).deep.equals([0, 0x3f, 0x7f, 0x2f])
    expect(png.subarray(-8, -4).toString('ascii')).equals('IEND')
  })
})

describe('scheduler steps: the stack', function () {
  it('reads the stack’s database, or blocks without its control routes', async function () {
    let message = ''
    try {
      const stack: Partial<HarnessContext['stack']> = {}
      sqlOf({ stack: stack as HarnessContext['stack'] })
    } catch (error) {
      expect(error).instanceOf(BlockedError)
      message = (error as Error).message
    }
    expect(message).includes('no control routes')
    const asked: unknown[] = []
    const sql = sqlOf({
      stack: {
        control: {
          sql: async (text: string, values?: unknown[]) => {
            asked.push([text, values])
            return { rows: [{ n: 1 }], rowCount: 1 }
          }
        }
      } as unknown as HarnessContext['stack']
    })
    expect((await sql('select 1', [2])).rows).deep.equals([{ n: 1 }])
    expect(asked).deep.equals([['select 1', [2]]])
  })

  it('opens a browser signed in as a role, and visits paths', async function () {
    const { m, calls } = device()
    const asked: unknown[] = []
    const web = { m }
    const ctx = {
      stack: { origin: 'https://stack.test' },
      browser: async (size: unknown, emulation: unknown) => {
        asked.push(['browser', size, emulation])
        return web
      },
      signIn: async (role: string, on: unknown) => {
        asked.push(['signIn', role, on === m])
        return {}
      }
    } as unknown as HarnessContext
    expect(await signedIn(ctx, 'setupAdmin')).equals(web)
    await visit(ctx, web as any, '/notifications')
    expect(asked).deep.equals([
      ['browser', { width: 402, height: 874 }, {}],
      ['signIn', 'setupAdmin', true]
    ])
    expect(calls).deep.equals([
      ['openLink', { link: 'https://stack.test' }],
      ['openLink', { link: 'https://stack.test/notifications' }]
    ])
  })

  it('reads a stored preview, its options as JSON or text', async function () {
    const rows: Array<Record<string, unknown>> = [
      { options: '[{"games":[]}]', blocking: null, status: 'open' }
    ]
    const sql: Sql = async () => ({ rows, rowCount: rows.length })
    expect(await storedPreview(sql, 'sp_1')).deep.equals({
      options: [{ games: [] }],
      blocking: null,
      status: 'open'
    })
    rows[0] = { options: [], blocking: 'why', status: 'open' }
    expect((await storedPreview(sql, 'sp_1')).blocking).equals('why')
    rows.pop()
    let message = ''
    await storedPreview(sql, 'sp_2').catch((error: unknown) => {
      message = (error as Error).message
    })
    expect(message).equals('No preview sp_2')
  })

  it('finds games on a field that overlap', async function () {
    const rows = [
      {
        id: 'a',
        start_at: '2027-04-10T14:00:00Z',
        end_at: '2027-04-10T16:00:00Z'
      },
      {
        id: 'b',
        start_at: '2027-04-10T16:00:00Z',
        end_at: '2027-04-10T18:00:00Z'
      },
      {
        id: 'c',
        start_at: '2027-04-10T17:00:00Z',
        end_at: '2027-04-10T19:00:00Z'
      }
    ]
    const sql: Sql = async () => ({ rows, rowCount: rows.length })
    expect(await overlapsOn(sql, 'fld_1')).deep.equals(['b and c'])
  })

  it('settles the pin map once it has its tiles, is idle and has nothing running', async function () {
    const { web, frame } = framed('<iframe src="/mapFrame.html"></iframe>', '')
    const waits: unknown[] = []
    const network = {
      settled: async (options: unknown) => {
        waits.push(options)
      }
    }
    const session = { ...web, network } as unknown as Parameters<
      typeof pinMapSettled
    >[0]
    const late = async (): Promise<string> => {
      try {
        await pinMapSettled(session, 1)
      } catch (error) {
        return (error as Error).message
      }
      return ''
    }
    expect(await late()).contains('no PIN_MAP_WATCH in the map frame')
    const win = frame.dom.window as any
    win.e2ePinMapWatch = { tiles: true, idle: false }
    expect(await late()).contains('seen: {"tiles":true,"idle":false}')
    expect(waits).deep.equals([])
    win.e2ePinMapWatch.idle = true
    await pinMapSettled(session, 1)
    expect(waits).deep.equals([{ idleMs: 500, timeout: 5000 }])
  })
})
