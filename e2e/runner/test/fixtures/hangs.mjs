// Tests that hang their file, for endsWithItsTests.test.mjs: not a *.test.mjs, so the suite never runs it.
import assert from 'node:assert/strict'
import { it } from 'node:test'

const kept = () => setInterval(() => {}, 1000)

if (process.env.HANGS === 'never-ends')
  it('never ends', async () => {
    await new Promise(() => kept())
  })
if (process.env.HANGS === 'fails-first')
  it('fails before it clears its timer', () => {
    kept()
    assert.fail('the check before the end')
  })
if (process.env.HANGS === 'passes')
  it('passes and leaves a timer', () => {
    kept()
  })
it('ends', () => {})
