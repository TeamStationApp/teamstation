import { expect } from 'chai'
import { describe, it } from 'mocha'

import { mappedBirthDate, registrationPage } from './registrationTable'

describe('registration table pages', () => {
  it('preserves CSV cell and source row identity across quotes, embedded newlines, BOM and pages', () => {
    const input =
      '\uFEFFName,Note\r\n"Trout, Mike","first\r\n""second"""\r\n\r\nIchiro,\r\n'
    const page = registrationPage(input, 0, 1)
    expect(page).deep.eq({
      format: 'csv',
      columns: ['Name', 'Note'],
      rows: [{ position: 2, cells: ['Trout, Mike', 'first\r\n"second"'] }],
      total: 2,
      nextOffset: 1
    })
    expect(registrationPage(input, 1).rows).deep.eq([
      { position: 5, cells: ['Ichiro', ''] }
    ])
    expect(registrationPage('A,B\r1,2\r3,4').total).eq(2)
  })
  it('aligns JSON objects by key, including optional fields and nested data', () => {
    const rows = registrationPage(
      '{"registrations":[{"number":0,"extra":{"tag":"new"}},{"name":"Ichiro","extra":null}]}'
    )
    expect(rows.format).eq('json')
    expect(rows.columns).deep.eq(['number', 'extra', 'name'])
    expect(rows.rows.map(row => row.cells)).deep.eq([
      ['0', '{"tag":"new"}', ''],
      ['', '', 'Ichiro']
    ])
    expect(
      registrationPage('[{"__proto__":"literal"},{"constructor":1}]').rows[1]
        .cells
    ).deep.eq(['', '1'])
  })
  it('reads tabular Markdown, TSV and unstructured lines with their positions', () => {
    expect(
      registrationPage('| Name | Note |\n|:---|---:|\n|Ichiro|left \\| right|')
        .rows
    ).deep.eq([{ position: 3, cells: ['Ichiro', 'left | right'] }])
    expect(registrationPage('Name\tTryout\nIchiro\t0').format).eq('tsv')
    expect(registrationPage('Mike Trout\n\nIchiro').rows[1]).deep.eq({
      position: 3,
      cells: ['Ichiro']
    })
    expect(registrationPage('Ichiro, 31', 0, 1, 'text').rows[0].cells).deep.eq([
      'Ichiro, 31'
    ])
  })
  it('maps original birth cells in CSV, pasted TSV, Markdown and JSON, asking for unresolved date order', () => {
    for (const text of [
      'Player,Birth\nIchiro,14/08/2015',
      'Player\tBirth\nIchiro\t08/14/2015',
      '| Player | Birth |\n|---|---|\n| Ichiro | 14 August 2015 |',
      '[{"Player":"Ichiro","Birth":"Aug. 14, 2015"}]'
    ]) {
      const page = registrationPage(text)
      expect(
        mappedBirthDate(page.rows[0].cells[page.columns.indexOf('Birth')])
      ).eq('2015-08-14')
    }
    for (const value of ['2015-08-14', ' 2015-08-14 '])
      expect(mappedBirthDate(value)).eq('2015-08-14')
    expect(() => mappedBirthDate('08/09/2015')).to.throw('Ask the organizer')
    expect(mappedBirthDate('08/09/2015', 'DMY')).eq('2015-09-08')
    expect(mappedBirthDate('08/09/2015', 'MDY')).eq('2015-08-09')
    expect(mappedBirthDate('02.02.2015')).eq('2015-02-02')
    // Any month abbreviation of three letters or more, with or without a period.
    for (const value of [
      'Sept 14, 2015',
      'Sept. 14, 2015',
      '14 Sept 2015',
      '14 Sept. 2015',
      'Sep 14 2015',
      'September 14, 2015'
    ])
      expect(mappedBirthDate(value), value).eq('2015-09-14')
    // A word that names no month asks for a complete date, not a valid one.
    for (const value of ['Nope 14, 2015', 'Se 14, 2015', '14 Septembers 2015'])
      expect(() => mappedBirthDate(value), value).to.throw(
        'Ask for a complete birth date'
      )
    for (const cell of [undefined, ' '])
      expect(mappedBirthDate(cell)).eq(undefined)
    expect(mappedBirthDate(null)).eq(null)
    for (const cell of [
      '14/15/2015',
      '08/2015',
      '2/29/2015',
      '0/8/2015',
      '2015-02-29',
      'Nope 14, 2015',
      true
    ])
      expect(() => mappedBirthDate(cell)).to.throw()
    const [clear, missing, blank] = registrationPage(
      '[{"Birth":null},{"Player":"Ichiro"},{"Birth":""}]'
    ).rows
    expect(clear.nullColumns).deep.eq(['Birth'])
    for (const row of [missing, blank])
      expect(row).not.to.have.property('nullColumns')
  })
  it('keeps oversized pages bounded and accepts an empty last page', () => {
    const wide =
      'A,B\n' + ('a'.repeat(1999) + ',' + 'b'.repeat(1999) + '\n').repeat(11)
    expect(registrationPage(wide).nextOffset).eq(3)
    expect(registrationPage(wide, 11).rows).deep.eq([])
  })
  it('budgets escaped column names and the whole paging envelope', () => {
    const columns = Array.from(
      { length: 64 },
      (_, i) => 'column' + i + 'x'.repeat(260)
    )
    expect(() =>
      registrationPage(
        JSON.stringify([Object.fromEntries(columns.map(c => [c, 0]))]),
        0,
        1
      )
    ).to.throw('Column headers')
    const record = {
      ['a'.repeat(1750)]: '\t'.repeat(1700),
      ['b'.repeat(1300)]: 'x'.repeat(1900)
    }
    const input = JSON.stringify(Array(6).fill(record))
    let offset: number | null = 0
    let count = 0
    do {
      const page = registrationPage(input, offset)
      expect(JSON.stringify(page).length).at.most(16000)
      count += page.rows.length
      offset = page.nextOffset
    } while (offset != null)
    expect(count).eq(6)
  })
  it('reports malformed data and enforces size and page bounds', () => {
    for (const [input, reason] of [
      ['[{}', 'Invalid JSON'],
      ['{"a":[],"b":[]}', 'JSON array'],
      ['[null]', 'row 1'],
      ['A,B\n"unfinished', 'row 2'],
      ['A,B\n"a"z,b', 'line 2'],
      ['A,B\nextra,field,here', 'row 2'],
      ['A,B\nx"y,z', 'line 2'],
      ['', 'No column names'],
      ['[]', 'No column names'],
      ['x'.repeat(1024 * 1024 + 1), '1 MB'],
      ['A,B\n' + 'x'.repeat(2001) + ',0', 'Row 2'],
      [
        JSON.stringify([
          Object.fromEntries(Array.from({ length: 65 }, (_, i) => ['c' + i, i]))
        ]),
        'Too many columns'
      ],
      [Array(66).fill('column').join(','), 'column or cell'],
      ['line\n'.repeat(10001), 'Too many rows'],
      ['A,B\n' + 'a,b\n'.repeat(10001), 'Too many rows'],
      [
        Array(10).fill('name').join(',') +
          '\n' +
          Array(10).fill('x'.repeat(2000)).join(','),
        'too large to preview'
      ]
    ])
      expect(() => registrationPage(input)).to.throw(reason)
    for (const [offset, limit] of [
      [-1, 2],
      [0, 0],
      [2.5, 1],
      [0, 51]
    ]) {
      expect(() => registrationPage('text', offset, limit)).to.throw(
        'row offset'
      )
    }
  })
})
