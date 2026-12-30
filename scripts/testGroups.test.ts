import { expect } from 'chai'

import {
  dealGroups,
  expectedSeconds,
  orderGroups,
  shardOf,
  SLOW_FILES
} from './testGroups.mjs'
import { appFiles, specFiles } from './testTiers.mjs'

const group = (
  name: string,
  expected: number
): { name: string; expected: number } => ({ name, expected })
const names = (groups: Array<{ name: string }>): string[] =>
  groups.map(({ name }) => name)

describe('testGroups', function () {
  it('expects a slow file’s measured seconds, and any other’s by its size and kind', function () {
    const slow = 'src/app/player/multiCam/useMultiCam.test.tsx'
    expect(expectedSeconds(slow, 1)).equals(SLOW_FILES[slow])
    expect(expectedSeconds(slow, 9_000_000)).equals(SLOW_FILES[slow])
    expect(expectedSeconds('src/app/Quick.test.tsx', 200_000)).equals(46)
    expect(expectedSeconds('src/common/quick.test.ts', 200_000)).equals(10)
  })

  it('goes by size alone for integration files, whatever their kind', function () {
    for (const file of [
      'src/a.integration.test.ts',
      'src/B.integration.test.tsx'
    ])
      expect(expectedSeconds(file, 200_000), file).equals(10)
  })

  it('orders the longest first, by name on a tie, and leaves its input alone', function () {
    const groups = [group('b', 5), group('c', 9), group('a', 5), group('a', 5)]
    const before = [...groups]
    expect(names(orderGroups(groups))).deep.equals(['c', 'a', 'a', 'b'])
    expect(groups).deep.equals(before)
  })

  it('starts a group small in source and long in time before larger, quicker ones', function () {
    const [slowest] = Object.entries(SLOW_FILES).sort((a, b) => b[1] - a[1])
    const slow = {
      name: 'slow',
      expected: expectedSeconds(slowest[0], 190_000)
    }
    const large = ['x', 'y', 'z'].map(name => ({
      name,
      expected: expectedSeconds(`src/app/${name}.test.tsx`, 200_000)
    }))
    expect(names(dealGroups([...large, slow], shardOf('1/2')))).deep.equals([
      'slow'
    ])
    expect(names(dealGroups([...large, slow], shardOf('1/1')))[0]).equals(
      'slow'
    )
  })

  it('gives each group to the shard with the least expected time, the first on a tie', function () {
    const groups = [
      group('long', 10),
      group('s1', 4),
      group('s2', 4),
      group('s3', 4),
      group('s4', 1)
    ]
    // s1 to s3 fill the second shard to 12 s, past the first's 10.
    expect(names(dealGroups(groups, shardOf('1/2')))).deep.equals([
      'long',
      's4'
    ])
    expect(names(dealGroups(groups, shardOf('2/2')))).deep.equals([
      's1',
      's2',
      's3'
    ])
    const tied = [group('a', 3), group('b', 3)]
    expect(names(dealGroups(tied, shardOf('1/2')))).deep.equals(['a'])
  })

  it('runs every group once between the shards, whatever order they are given in', function () {
    const groups = Array.from({ length: 23 }, (_, i) =>
      group(`g${i}`, (i * 7) % 11)
    )
    const all = names(orderGroups(groups))
    for (const count of [1, 2, 3]) {
      const dealt = (given: typeof groups): string[][] =>
        Array.from({ length: count }, (_, i) =>
          names(dealGroups(given, { index: i + 1, count }))
        )
      expect(dealt(groups).flat().sort()).deep.equals([...all].sort())
      expect(dealt([...groups].reverse())).deep.equals(dealt(groups))
    }
    expect(names(dealGroups(groups, shardOf(undefined)))).deep.equals(all)
  })

  it('leaves the shards past the last group empty', function () {
    const groups = [group('a', 2), group('b', 1)]
    expect(names(dealGroups(groups, shardOf('2/4')))).deep.equals(['b'])
    expect(dealGroups(groups, shardOf('3/4'))).deep.equals([])
    expect(dealGroups(groups, shardOf('4/4'))).deep.equals([])
  })

  it('reads a shard as i/n, the whole run when unset, and refuses the rest', function () {
    expect(shardOf('2/3')).deep.equals({ index: 2, count: 3 })
    expect(shardOf(undefined)).deep.equals({ index: 1, count: 1 })
    expect(shardOf('')).deep.equals({ index: 1, count: 1 })
    for (const value of ['0/2', '3/2', '1/0', '2', 'a/b'])
      expect(() => shardOf(value), value).throws(/TS_TEST_SHARD to be i\/n/)
  })

  it('names only files the unit tier runs as slow', function () {
    const files = new Set([...specFiles('unit'), ...appFiles('unit')])
    const gone = Object.keys(SLOW_FILES).filter(file => !files.has(file))
    expect(gone, 'slow files the unit tier does not run').deep.equals([])
    for (const [file, seconds] of Object.entries(SLOW_FILES))
      expect(seconds, file).greaterThan(0)
  })
})
