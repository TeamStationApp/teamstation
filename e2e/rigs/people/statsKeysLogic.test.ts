import { expect } from 'chai'
import { JSDOM } from 'jsdom'
import { describe, it } from 'mocha'

import {
  BOX_DEFINITIONS,
  boxDefinitions,
  boxKeyScript,
  lbfpScript,
  pageKeysScript,
  passed,
  type PitchingPage,
  type ShownFigure,
  statsViewScript
} from './statsKeysLogic'

/** Whether `script` parses as a function body, as a page would run it. */
function parses(script: string): boolean {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
  return typeof new Function(script) === 'function'
}

/** One pitcher's figures in a drawn box, or its totals'. */
type Figures = readonly string[]

const HEAD: Figures = ['IP', 'HBP', '#P', 'LBFP', 'S']

/**
 * What `boxKeyScript` answers for a game's box score with these pitching
 * rows, its head first and its totals last, or with no pitching table.
 */
function readBox(rows: readonly Figures[] | null): unknown {
  const table = (cells: readonly Figures[]): string =>
    `<div data-testid="frozen-figures"><div>${cells
      .map(
        row => `<div>${row.map(cell => `<span>${cell}</span>`).join('')}</div>`
      )
      .join('')}</div></div>`
  const { window } = new JSDOM(
    `<body>${table([
      ['AB', 'SO', 'HBP'],
      ['3', '1', '0'],
      ['3', '1', '0']
    ])}${
      rows == null ? '<p>#P</p>' : table(rows)
    }<div data-testid="box-stats-key">${boxDefinitions('game-box')
      .concat('#P - Number of pitches', 'S - Strikes')
      .map(definition => `<p>${definition}</p>`)
      .join('')}</div></body>`
  )
  window.HTMLElement.prototype.scrollIntoView = () => undefined
  // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
  return new Function('document', 'getComputedStyle', boxKeyScript('game-box'))(
    window.document,
    window.getComputedStyle.bind(window)
  )
}

const LBFP_MEANING =
  'LBFP - Pitch count at the first pitch to the last batter faced'

/** What `lbfpScript` answers for a page with this one pitching table. */
function readLbfp(
  page: PitchingPage,
  lines: ReadonlyArray<readonly [string, Figures]>,
  key: string,
  row?: { name: string; figure: string }
): unknown {
  const cells = (texts: readonly string[]): string =>
    texts.map(text => `<div>${text}</div>`).join('')
  const table = (
    rows: ReadonlyArray<readonly [string, Figures]>,
    hidden = false
  ): string =>
    `<div${hidden ? ' aria-hidden="true"' : ''}>
      <div data-testid="frozen-names">${cells(rows.map(([name]) => name))}</div>
      <div data-testid="frozen-figures"><div><div>${rows
        .map(([, figures]) => `<div>${cells(figures)}</div>`)
        .join('')}</div></div></div>
    </div>`
  const scope = page === 'box' ? 'box-tables' : 'pitching-stats-table'
  const { window } = new JSDOM(
    `<body>${table([['', HEAD]], true)}<div data-testid="${scope}">${table([
      ['', ['AB', 'H']],
      ['Totals', ['3', '1']]
    ])}${table(lines)}</div><div data-testid="${
      page === 'box' ? 'box' : 'pitching'
    }-stats-key">#P - Number of pitches${key}</div></body>`
  )
  window.HTMLElement.prototype.scrollIntoView = () => undefined
  // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
  return new Function('document', lbfpScript(page, row))(window.document)
}

/** A page's two stats sections: what each pill says, and each table's lines. */
interface Sections {
  pill: string
  batting: ReadonlyArray<readonly [string, Figures]>
  pitching: ReadonlyArray<readonly [string, Figures]>
  risp?: ReadonlyArray<readonly [string, Figures]>
  /** Labels the keys leave out. */
  undefinedLabel?: string
  /** What a table's sideways scroll takes with it. */
  drags?: string
  /** Whether the tables are wider than their box. */
  wide?: boolean
}

/** Text as a page's markup holds it. */
const escaped = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')

/** What `statsViewScript` answers for a page drawn so. */
function readView(
  sections: Sections,
  view: 'simple' | 'advanced',
  figures: ShownFigure[] = [],
  scrolls = false
): unknown {
  const { pill, risp, undefinedLabel, drags, wide = false } = sections
  const cells = (texts: readonly string[]): string =>
    texts.map(text => `<div>${escaped(text)}</div>`).join('')
  const table = (
    id: string,
    lines: ReadonlyArray<readonly [string, Figures]>
  ): string =>
    `<div data-testid="${id}-table"><div>
      <div data-testid="frozen-names">${cells(lines.map(([name]) => name))}</div>
      <div data-testid="frozen-figures"><div><div>${lines
        .map(([, own]) => `<div>${cells(own)}</div>`)
        .join('')}</div></div></div>
    </div></div>`
  const section = (kind: 'batting' | 'pitching'): string => {
    const labels = [...sections[kind][0][1], ...(risp?.[0][1] ?? [])]
    return `<button data-testid="${kind}-stats-view">${pill}</button>${table(
      `${kind}-stats`,
      sections[kind]
    )}${risp == null ? '' : table(`${kind}-risp`, risp)}<div data-testid="${kind}-stats-key">${cells(
      labels
        .filter(label => label !== undefinedLabel)
        .map(label => `${label} - what it means`)
    )}</div>`
  }
  const { window } = new JSDOM(
    `<body>${section('batting')}${section('pitching')}</body>`
  )
  let scrolled = 0
  for (const node of window.document.querySelectorAll('*')) {
    Object.defineProperty(node, 'scrollWidth', { value: wide ? 900 : 0 })
    Object.defineProperty(node, 'scrollLeft', {
      get: () => scrolled,
      set: (to: number) => {
        scrolled = to
      }
    })
    node.getBoundingClientRect = () =>
      new window.DOMRect(
        node.getAttribute('data-testid') === drags ? -scrolled : 0,
        0,
        60,
        20
      )
  }
  // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
  return new Function('document', statsViewScript(view, figures, scrolls))(
    window.document
  )
}

describe('the stats keys page scripts', function () {
  it('reads both sections’ view, its figures, and what stays as a table scrolls', function () {
    const simple: Sections = {
      pill: 'Advanced',
      batting: [
        ['Player', ['GP', 'OPS']],
        ['Babe Ruth', ['1', '2.000']]
      ],
      pitching: [
        ['Player', ['IP', 'ERA']],
        ['Babe Ruth', ['3.0', '3.00']]
      ]
    }
    const advanced: Sections = {
      pill: 'Simple',
      batting: [
        ['Player', ['GP', 'QAB']],
        ['Lou Gehrig', ['1', '0']],
        ['Babe Ruth', ['1', '2']]
      ],
      pitching: [
        ['Player', ['IP', 'LOO', '<13']],
        ['Babe Ruth', ['3.0', '2', '2']]
      ],
      risp: [
        ['Scoring position', ['#P']],
        ['Babe Ruth', ['8']]
      ],
      wide: true
    }
    const ruth = { row: 'Babe Ruth' }
    const figures: ShownFigure[] = [
      { ...ruth, table: 'batting-stats', label: 'QAB', figure: '2' },
      { ...ruth, table: 'pitching-stats', label: '<13', figure: '2' },
      { ...ruth, table: 'pitching-risp', label: '#P', figure: '8' }
    ]
    expect(readView(simple, 'simple')).equals('PASS')
    expect(readView(advanced, 'advanced', figures, true)).equals('PASS')
    // Each way a page can be wrong.
    expect(() => readView(simple, 'advanced')).throws(
      'batting pill reads Advanced'
    )
    expect(() => readView({ ...advanced, pill: 'Advanced' }, 'simple')).throws(
      'batting has GP,QAB'
    )
    expect(() => readView({ ...simple, risp: advanced.risp }, 'simple')).throws(
      'A scoring-position table in the simple view'
    )
    expect(() => readView({ ...advanced, risp: undefined }, 'advanced')).throws(
      '0 of batting-risp-table'
    )
    expect(() =>
      readView({ ...advanced, undefinedLabel: 'LOO' }, 'advanced')
    ).throws('pitching key lacks LOO')
    for (const drags of ['batting-stats-view', 'frozen-names'])
      expect(() => readView({ ...advanced, drags }, 'advanced')).throws(
        'batting moved from'
      )
    expect(() =>
      readView({ ...advanced, wide: false }, 'advanced', [], true)
    ).throws('No table scrolled')
    expect(() =>
      readView(advanced, 'advanced', [{ ...figures[0], figure: '3' }])
    ).throws('batting-stats Babe Ruth QAB is 2')
    expect(() =>
      readView(advanced, 'advanced', [{ ...figures[0], row: 'Ty Cobb' }])
    ).throws('No Ty Cobb in batting-stats')
  })

  it('reads a pitcher’s LBFP after #P, its dash in the totals and its meaning in the key', function () {
    const lines = [
      ['', HEAD],
      ['Tyler Glasnow', ['3.0', '0', '28', '26', '20']],
      ['Totals', ['3.0', '0', '28', '—', '20']]
    ] as const
    const row = { name: 'Tyler Glasnow', figure: '26' }
    for (const page of ['box', 'player', 'group'] as const)
      expect(readLbfp(page, lines, LBFP_MEANING, row), page).equals('PASS')
    // A row a game: his figure in any of them.
    expect(
      readLbfp(
        'player',
        [
          ['Game', HEAD],
          ['Oct 4 vs Hawks', ['9.0', '0', '81', '79', '81']],
          ['Oct 2 vs Hawks', lines[1][1]],
          lines[2]
        ],
        LBFP_MEANING,
        { ...row, name: '' }
      )
    ).equals('PASS')
    expect(() => readLbfp('box', lines, '', row)).throws('No LBFP key entry')
    expect(() =>
      readLbfp('box', lines, LBFP_MEANING, { ...row, figure: '25' })
    ).throws('Tyler Glasnow has LBFP 26')
    expect(() =>
      readLbfp('box', lines, LBFP_MEANING, { ...row, name: 'Gerrit Cole' })
    ).throws('No row for Gerrit Cole')
    expect(() =>
      readLbfp(
        'box',
        [
          ...lines.slice(0, 2),
          ['Totals', ['3.0', '0', '28', '26', '20']] as const
        ],
        LBFP_MEANING,
        row
      )
    ).throws('LBFP total is not a dash')
    expect(() =>
      readLbfp(
        'box',
        [['', ['IP', 'LBFP', '#P', 'S']], ...lines.slice(1)],
        LBFP_MEANING,
        row
      )
    ).throws('LBFP does not follow #P')
  })

  it('reads that a page has neither an LBFP column nor its meaning', function () {
    const lines = [
      ['Team', ['IP', '#P', 'S']],
      ['Total', ['3.0', '28', '20']]
    ] as const
    for (const page of ['player', 'group'] as const)
      expect(readLbfp(page, lines, ''), page).equals('PASS')
    expect(() => readLbfp('player', lines, LBFP_MEANING)).throws(
      'An LBFP key entry'
    )
    expect(() =>
      readLbfp('player', [['Game', HEAD], lines[1]], LBFP_MEANING)
    ).throws('An LBFP column')
    expect(() => readLbfp('player', [['', ['AB']]], '')).throws(
      'Missing pitching table'
    )
  })

  it('passes a drawn box whose #P and S add up beside a dash for LBFP', function () {
    const rows = [
      HEAD,
      ['5.0', '0', '71', '66', '48'],
      ['2.0', '1', '20', '15', '11']
    ]
    expect(readBox([...rows, ['7.0', '1', '91', '—', '59']])).equals('PASS')
    // Each way a box can be wrong.
    expect(() => readBox(null)).throws('Missing pitching table')
    expect(() => readBox([...rows, ['7.0', '1', '90', '—', '59']])).throws(
      '#P total does not equal pitcher rows'
    )
    expect(() => readBox([...rows, ['7.0', '1', '91', '81', '59']])).throws(
      'LBFP total is not a dash'
    )
  })

  it('reads a page’s batting and pitching keys and their #P and S', function () {
    const script = pageKeysScript()
    expect(parses(script)).equals(true)
    expect(script)
      .includes('[data-testid="\'+kind+\'-stats-key"]')
      .and.includes('[13, 13]')
      .and.includes('[15, 14]')
      .and.includes('#P - Number of pitches')
      .and.includes('S - Strikes')
      .and.includes("return 'PASS'")
  })

  it('asks every box definition of a full box score, and the compact ones of the replay', function () {
    expect(boxDefinitions('game-box')).deep.equals(BOX_DEFINITIONS)
    expect(boxDefinitions('coach-box')).deep.equals(BOX_DEFINITIONS)
    const compact = boxDefinitions('replay-box')
    expect(compact).has.length(BOX_DEFINITIONS.length - 3)
    for (const dropped of ['HR - ', 'AVG - ', 'BF - '])
      expect(compact.join('|')).not.includes(dropped)
    expect(compact).includes('HBP - Hit by pitch')
  })

  it('scopes each box score’s script to its own container', function () {
    for (const [kind, scope] of [
      ['game-box', 'document.body'],
      ['coach-box', 'Coach box score'],
      ['replay-box', 'replay-box-score']
    ] as const) {
      const script = boxKeyScript(kind)
      expect(parses(script), kind).equals(true)
      expect(script).includes(`const kind = "${kind}"`).and.includes(scope)
      for (const definition of boxDefinitions(kind))
        expect(script, definition).includes(definition)
    }
    expect(boxKeyScript('replay-box')).not.includes('HR - Home runs')
    expect(boxKeyScript('game-box')).includes('replay-pause')
  })

  it('knows a PASS answer from anything else', function () {
    expect(passed('PASS')).equals(true)
    expect(passed({ result: 'PASS' })).equals(true)
    expect(passed({ result: 'nope' })).equals(false)
    expect(passed(undefined)).equals(false)
  })
})
