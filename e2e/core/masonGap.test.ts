import { expect } from 'chai'
import { describe, it } from 'mocha'

import { masonCommand, masonGap } from './masonGap'
import { BlockedError } from './result'

/** What `send` threw through `masonCommand`, or what it answered. */
async function outcome(
  send: () => Promise<unknown>,
  options: { commands: readonly string[]; also?: readonly RegExp[] } = {
    commands: ['setClipboard']
  }
): Promise<unknown> {
  return await masonCommand('iphone-clipboard', options, send).catch(
    (error: unknown) => error
  )
}

describe('masonGap: driver-gap reasons the runner totals', function () {
  it('builds mason-gap:<capability>: <why>', function () {
    expect(
      masonGap('background-tab', 'maestro-d drives the tab in front')
    ).equals('mason-gap:background-tab: maestro-d drives the tab in front')
  })

  it('passes a command’s answer through, from a promise or a value', async function () {
    expect(await outcome(async () => ({ ok: true }))).deep.equals({ ok: true })
    expect(
      await masonCommand('text-size', { commands: ['setTextSize'] }, () => 7)
    ).equals(7)
  })

  it('blocks on the capability when Mason cannot do the command', async function () {
    const coded = Object.assign(new Error('nope'), { code: 'UNSUPPORTED' })
    const unknown = new Error('unknown command: setClipboard')
    const missing = new TypeError('m.setClipboard is not a function')
    for (const error of [coded, unknown, missing]) {
      const said = await outcome(async () => await Promise.reject(error))
      expect(said, String(error)).instanceOf(BlockedError)
      expect((said as Error).message).equals(
        `mason-gap:iphone-clipboard: ${String(error)}`
      )
    }
    // A site's own narrow refusal, given in `also`.
    const helper = new Error('setting the clipboard needs the helper app')
    const said = await outcome(async () => await Promise.reject(helper), {
      commands: ['setClipboard'],
      also: [/helper app/]
    })
    expect(said).instanceOf(BlockedError)
    expect((said as Error).message).equals(
      'mason-gap:iphone-clipboard: Error: setting the clipboard needs the helper app'
    )
  })

  it('rethrows every other error untouched', async function () {
    const others = [
      // An unknown command it did not send is not this site's gap.
      new Error('unknown command: pasteText'),
      // A failure whose text happens to say "not supported".
      new Error('Operation not supported on socket'),
      new Error('the field did not take the text'),
      // The `also` wording without `also` given.
      new Error('setting the clipboard needs the helper app')
    ]
    for (const error of others) {
      const said = await outcome(async () => await Promise.reject(error))
      expect(said, error.message).equals(error)
    }
  })
})
