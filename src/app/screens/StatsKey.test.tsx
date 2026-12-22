import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { BASEBALL_STAT_FLAGS, type StatFlags } from '../../common/statFlags'
import { render, unmount } from '../../test/tessTestKit'
import { replayBoxLabels } from './boxScoreLabels'
import {
  battingColumns,
  battingColumnsFor,
  pitchingColumns,
  pitchingColumnsFor
} from './statColumns'
import { meaningOf, StatsKey, statsKeyId } from './StatsKey'
import { statColumnsOf } from './statsView'

const LBFP = 'LBFP - Pitch count at the first pitch to the last batter faced'

describe('stats keys', function () {
  afterEach(unmount)
  for (const kind of ['batting', 'pitching'] as const) {
    it(`defines every ${kind} column in two columns filled left first`, async function () {
      await render(<StatsKey kind={kind} />)
      const key = document.querySelector(`[data-testid="${kind}-stats-key"]`)!
      const columns = [...key.children]
      const labels = columns.flatMap(column =>
        [...column.children].map(row => row.firstElementChild!.textContent)
      )
      expect(columns).has.length(2)
      expect(labels).deep.equals(
        (kind === 'batting' ? battingColumns : pitchingColumns).map(
          c => c.label
        )
      )
      expect(columns.map(column => column.children.length)).deep.equals(
        kind === 'batting' ? [13, 13] : [15, 14]
      )
      for (const column of columns)
        for (const row of [...column.children]) {
          expect(row.children).has.length(3)
          expect(row.children[1].textContent).equals(' - ')
          expect(row.children[2].textContent!.length).greaterThan(0)
          expect(getComputedStyle(row.children[0]).fontWeight).equals('700')
        }
      if (kind === 'batting')
        expect(key.textContent).includes(
          'OPS - On-base percentage plus slugging percentage'
        )
      else {
        expect(key.textContent).includes('#P - Number of pitches')
        expect(key.textContent).includes('S - Strikes')
      }
    })
  }
  it('defines every box-score column once in the shared bottom key', async function () {
    await render(<StatsKey kind="box" columns={replayBoxLabels} color="#fff" />)
    const key = document.querySelector('[data-testid="box-stats-key"]')!
    const labels = [...key.children].flatMap(column =>
      [...column.children].map(row => row.firstElementChild!.textContent)
    )
    expect(labels).deep.equals([
      'AB',
      'R',
      'H',
      'RBI',
      'BB',
      'SO',
      'IP',
      'ER',
      'HBP',
      '#P',
      'LBFP',
      'S',
      'E'
    ])
    expect(new Set(labels).size).equals(labels.length)
    expect([...key.children].map(column => column.children.length)).deep.equals(
      [7, 6]
    )
    for (const column of [...key.children])
      for (const row of [...column.children])
        expect(row.children[2].textContent!.length).greaterThan(0)
    expect(key.textContent).includes('E - Errors')
    expect(key.textContent).includes(`#P - Number of pitches${LBFP}S - Strikes`)
    expect(
      getComputedStyle(key.children[0].children[0].children[0]).color
    ).equals('rgb(255, 255, 255)')
  })
  it('uses readable TV sizing for every part of every definition', async function () {
    await render(
      <StatsKey kind="box" columns={replayBoxLabels} fontSize={28} />
    )
    const key = document.querySelector('[data-testid="box-stats-key"]')!
    for (const column of [...key.children])
      for (const row of [...column.children])
        for (const cell of [...row.children])
          expect(getComputedStyle(cell).fontSize).equals('28px')
  })
})

describe('stats keys by the games’ rules', function () {
  afterEach(unmount)
  const IPRIDE: StatFlags = {
    stealing: false,
    hitBatter: false,
    bunting: false,
    balk: false,
    wildPitch: false,
    illegalPitch: true,
    homeRunLimit: true,
    sacrificeSlap: true,
    mba: true
  }
  const OVER_LIMIT =
    'AVG - Batting average; a home run over the limit is an at-bat and an out'
  /** The key's lines, `label - meaning`, in order. */
  const lines = (kind: string): string[] =>
    [
      ...document.querySelector(`[data-testid="${kind}-stats-key"]`)!.children
    ].flatMap(column => [...column.children].map(row => row.textContent ?? ''))

  it('lists MBA and HRX, not SB, and AVG’s over-limit clause, for iPride batting', async function () {
    await render(<StatsKey kind="batting" flags={IPRIDE} />)
    const key = lines('batting')
    expect(key).includes(
      'MBA - Modified batting average: hits plus times reached on error, per at-bat'
    )
    expect(key).includes(
      'HRX - Home runs over the limit (each an at-bat and an out)'
    )
    expect(key).includes('SAC-SL - Sacrifice slaps')
    expect(key).includes(OVER_LIMIT)
    expect(key.some(line => line.startsWith('SB - '))).equals(false)
  })

  it('lists ILP, not BK, for iPride pitching', async function () {
    await render(<StatsKey kind="pitching" flags={IPRIDE} />)
    const key = lines('pitching')
    expect(key).includes('ILP - Illegal pitches')
    expect(key.some(line => line.startsWith('BK - '))).equals(false)
  })

  it('gives AVG its plain meaning under Baseball, and the clause on a flagged box score', async function () {
    await render(<StatsKey kind="batting" />)
    expect(lines('batting')).includes('AVG - Batting average')
    await unmount()
    await render(<StatsKey kind="box" columns={['AB', 'AVG']} flags={IPRIDE} />)
    expect(lines('box')).deep.equals(['AB - At bats', OVER_LIMIT])
    await unmount()
    await render(<StatsKey kind="box" columns={['AB', 'AVG']} />)
    expect(lines('box')).deep.equals(['AB - At bats', 'AVG - Batting average'])
  })

  it('keeps today’s keys without flags', async function () {
    for (const kind of ['batting', 'pitching'] as const) {
      await render(<StatsKey kind={kind} />)
      expect(lines(kind).map(line => line.split(' - ')[0])).deep.equals(
        (kind === 'batting' ? battingColumns : pitchingColumns).map(
          column => column.label
        )
      )
      for (const line of lines(kind)) {
        const [label, meaning] = line.split(' - ')
        expect(meaning).equals(meaningOf(label, BASEBALL_STAT_FLAGS))
      }
      await unmount()
    }
  })

  it('draws the TV and replay key as it always has', async function () {
    await render(<StatsKey kind="box" columns={replayBoxLabels} />)
    expect(lines('box')).deep.equals([
      'AB - At bats',
      'R - Runs scored',
      'H - Hits',
      'RBI - Runs batted in',
      'BB - Base on balls (walks)',
      'SO - Strikeouts',
      'IP - Innings pitched',
      'ER - Earned runs',
      'HBP - Hit by pitch',
      '#P - Number of pitches',
      LBFP,
      'S - Strikes',
      'E - Errors'
    ])
  })

  it('defines LBFP only beside a table that draws it', async function () {
    const single = pitchingColumnsFor(BASEBALL_STAT_FLAGS, {
      singleGame: true
    }).map(column => column.label)
    const career = pitchingColumns.map(column => column.label)
    await render(<StatsKey kind="pitching" columns={single} />)
    expect(lines('pitching')).includes(LBFP)
    expect(lines('pitching').map(line => line.split(' - ')[0])).deep.equals(
      single
    )
    await unmount()
    for (const columns of [career, undefined]) {
      await render(<StatsKey kind="pitching" columns={columns} />)
      expect(lines('pitching')).not.includes(LBFP)
      await unmount()
    }
    // What a page cross-fades its key by: its labels, and what they mean.
    const id = statsKeyId('pitching', career, BASEBALL_STAT_FLAGS)
    expect(statsKeyId('pitching', [...career], BASEBALL_STAT_FLAGS)).equals(id)
    expect(statsKeyId('pitching', single, BASEBALL_STAT_FLAGS)).not.equals(id)
    expect(statsKeyId('batting', ['AVG'], IPRIDE)).not.equals(
      statsKeyId('batting', ['AVG'], BASEBALL_STAT_FLAGS)
    )
  })

  it('says what every advanced and scoring-position label means, each once', async function () {
    for (const kind of ['batting', 'pitching'] as const) {
      const columns = [
        ...statColumnsOf(kind, 'advanced', IPRIDE),
        ...statColumnsOf(kind, 'risp', BASEBALL_STAT_FLAGS)
      ].map(column => column.label)
      await render(<StatsKey kind={kind} columns={columns} />)
      const labels = lines(kind).map(line => line.split(' - ')[0])
      expect(labels).deep.equals([...new Set(columns)])
      for (const label of columns)
        expect(
          meaningOf(label, BASEBALL_STAT_FLAGS, kind),
          `${kind} ${label}`
        ).not.equals(undefined)
      await unmount()
    }
  })

  it('reads each side’s own meaning where a label has two', function () {
    const of = (label: string): Array<string | undefined> =>
      (['batting', 'pitching'] as const).map(kind =>
        meaningOf(label, BASEBALL_STAT_FLAGS, kind)
      )
    expect(of('LOB')).deep.equals([
      'Runners left on base after making an out',
      'Runners left on base'
    ])
    expect(of('BABIP')).deep.equals([
      'Batting average on balls in play',
      'Opponent batting average on balls in play'
    ])
    expect(of('BA/RISP')).deep.equals([
      'Batting average with runners in scoring position',
      'Opponent batting average with runners in scoring position'
    ])
    expect(of('HHB')[0]).equals(
      "Hard hit balls: line drives, ground balls that reach the outfield, and balls a radar read at the division's hard-hit speed or faster"
    )
    // So a key that changes sides is another key.
    expect(statsKeyId('batting', ['LOB'], BASEBALL_STAT_FLAGS)).not.equals(
      statsKeyId('pitching', ['LOB'], BASEBALL_STAT_FLAGS)
    )
  })

  it('gives every label of both flagged lists a meaning', function () {
    for (const flags of [IPRIDE, BASEBALL_STAT_FLAGS])
      for (const column of [
        ...battingColumnsFor(flags),
        ...pitchingColumnsFor(flags, { singleGame: true })
      ])
        expect(meaningOf(column.label, flags), column.label).not.equals(
          undefined
        )
  })
})
