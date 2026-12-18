import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BlockedError } from '../../../core/result'
import { deviceScript } from './sponsorGame'

const GAP = /^mason-gap:ios-safari-page-script: /

/** A phone browser whose `evalBrowserScript` answers with `answer`. */
function browser(answer: (script: string) => Promise<unknown>): {
  scripts: string[]
  evalBrowserScript: (options: { script: string }) => Promise<unknown>
} {
  const scripts: string[] = []
  return {
    scripts,
    evalBrowserScript: async ({ script }) => {
      scripts.push(script)
      return await answer(script)
    }
  }
}

describe('sponsorGame: deviceScript, the phone browser’s page reader', function () {
  it('probes once and answers the page’s JSON', async function () {
    const m = browser(async script =>
      script.includes('true') ? { data: 'true' } : { data: '{"volume":1}' }
    )
    const run = await deviceScript(m)
    expect(await run('return JSON.stringify({volume:1})')).equals(
      '{"volume":1}'
    )
    expect(m.scripts).deep.equals([
      'return JSON.stringify(true)',
      'return JSON.stringify({volume:1})'
    ])
    const empty = await deviceScript(browser(async () => null))
    expect(await empty('return 1')).equals('null')
  })

  it('blocks a client with no evalBrowserScript', async function () {
    const error = await deviceScript({}).catch((caught: unknown) => caught)
    expect(error).instanceOf(BlockedError)
    expect((error as Error).message).match(GAP)
    expect((error as Error).message).includes(
      "needs maestro-d's evalBrowserScript on the phone's browser"
    )
  })

  it('blocks Mason’s UNSUPPORTED and unknown-step answers to the probe', async function () {
    for (const refusal of [
      Object.assign(new Error('not on WebDriverAgent'), {
        code: 'UNSUPPORTED'
      }),
      new Error('UNSUPPORTED: evalBrowserScript on iOS Safari'),
      new Error('unknown step type: evalBrowserScript'),
      new Error('unsupported step type: *flow.EvalBrowserScriptStep')
    ]) {
      const error = await deviceScript(
        browser(async () => await Promise.reject(refusal))
      ).catch((caught: unknown) => caught)
      expect(error, refusal.message).instanceOf(BlockedError)
      expect((error as Error).message).equals(
        `mason-gap:ios-safari-page-script: ${String(refusal)}`
      )
    }
  })

  it('rethrows any other probe failure', async function () {
    for (const failure of [
      new Error('Operation not supported on socket'),
      new Error('the page is gone')
    ]) {
      const error = await deviceScript(
        browser(async () => await Promise.reject(failure))
      ).catch((caught: unknown) => caught)
      expect(error, failure.message).equals(failure)
    }
  })
})
