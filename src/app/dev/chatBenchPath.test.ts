import { expect } from 'chai'
import { describe, it } from 'mocha'

describe('chatBenchPath', function () {
  it('loads with neither __DEV__ nor TS_CHAT_BENCH defined, and gives no path', async function () {
    expect('__DEV__' in globalThis).equals(false)
    expect('TS_CHAT_BENCH' in globalThis).equals(false)
    const gate = await import('./chatBenchPath')
    expect(gate.chatBenchOn).equals(false)
    expect(gate.chatBenchPath).equals(undefined)
    const bench = await import('./chatBench')
    expect(bench.ChatBench).equals(undefined)
    expect(bench.chatBenchPath).equals(undefined)
  })
})
