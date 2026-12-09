import assert from 'node:assert/strict'
import { test } from 'node:test'

import { testDefines } from './buildTestOptIns.mjs'

const NAMES = [
  'TS_DECLARED_AGE_LOWER',
  'TS_DECLARED_AGE_UPPER',
  'TS_CHAT_BENCH'
]

test('with nothing set, every name is the empty string’s define text', () => {
  for (const serve of [false, true]) {
    const defines = testDefines({}, serve)
    assert.deepEqual(Object.keys(defines).sort(), [...NAMES].sort())
    for (const name of NAMES) assert.equal(defines[name], '""')
  }
})

test('a serve takes the age stand-in’s integers', () => {
  const defines = testDefines(
    { TS_DECLARED_AGE_LOWER: '13', TS_DECLARED_AGE_UPPER: '15' },
    true
  )
  assert.equal(defines.TS_DECLARED_AGE_LOWER, '"13"')
  assert.equal(defines.TS_DECLARED_AGE_UPPER, '"15"')
  assert.equal(defines.TS_CHAT_BENCH, '""')
})

test('a build takes them only with TS_DECLARED_AGE_STANDIN=1', () => {
  const env = { TS_DECLARED_AGE_LOWER: '137', TS_DECLARED_AGE_UPPER: '-2' }
  const on = testDefines({ ...env, TS_DECLARED_AGE_STANDIN: '1' }, false)
  assert.equal(on.TS_DECLARED_AGE_LOWER, '"137"')
  assert.equal(on.TS_DECLARED_AGE_UPPER, '"-2"')
  for (const standIn of [undefined, '0', 'true']) {
    const off = testDefines(
      {
        ...env,
        ...(standIn == null ? {} : { TS_DECLARED_AGE_STANDIN: standIn })
      },
      false
    )
    assert.equal(off.TS_DECLARED_AGE_LOWER, '""')
    assert.equal(off.TS_DECLARED_AGE_UPPER, '""')
  }
})

test('text that is not an integer is the empty string, stand-in or serve', () => {
  for (const value of ['', '13.5', '1e2', ' 13', 'thirteen', '13 ']) {
    for (const [env, serve] of [
      [{ TS_DECLARED_AGE_STANDIN: '1' }, false],
      [{}, true]
    ]) {
      const defines = testDefines(
        { ...env, TS_DECLARED_AGE_LOWER: value, TS_DECLARED_AGE_UPPER: value },
        serve
      )
      assert.equal(defines.TS_DECLARED_AGE_LOWER, '""', value)
      assert.equal(defines.TS_DECLARED_AGE_UPPER, '""', value)
    }
  }
})

test('TS_CHAT_BENCH is "1" only for 1', () => {
  assert.equal(testDefines({ TS_CHAT_BENCH: '1' }, false).TS_CHAT_BENCH, '"1"')
  assert.equal(testDefines({ TS_CHAT_BENCH: '0' }, false).TS_CHAT_BENCH, '""')
  assert.equal(testDefines({ TS_CHAT_BENCH: 'true' }, true).TS_CHAT_BENCH, '""')
  assert.equal(testDefines({}, false).TS_CHAT_BENCH, '""')
})

test('every value parses as JavaScript to a string', () => {
  for (const [env, serve] of [
    [{}, false],
    [
      {
        TS_DECLARED_AGE_STANDIN: '1',
        TS_DECLARED_AGE_LOWER: '18',
        TS_CHAT_BENCH: '1'
      },
      false
    ],
    [{ TS_DECLARED_AGE_LOWER: '12' }, true]
  ]) {
    for (const value of Object.values(testDefines(env, serve)))
      assert.equal(typeof JSON.parse(value), 'string')
  }
})
