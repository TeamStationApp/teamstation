import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BlockedError } from '../../../core/result'
import type { HarnessContext } from '../../../core/spec'
import {
  fakeWeb,
  here,
  type MeshSession,
  meshSession
} from '../../../rigs/umpires/web.test'
import {
  deviceScript,
  logosLoaded,
  signedInWeb,
  webScript
} from './sponsorGame'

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

const FORM =
  '<input aria-label="E-mail address"><input aria-label="Password" type="password">'

/** A mesh browser on the sign-in form, whose Enter does `onEnter`. */
function signInPage(onEnter: (page: MeshSession) => void): MeshSession {
  const fake = fakeWeb(FORM)
  const page = meshSession(here(fake))
  fake.m.assertVisible = async (value: unknown) => {
    fake.calls.push(['assertVisible', value])
  }
  fake.m.pressKey = async (value: unknown) => {
    fake.calls.push(['pressKey', value])
    onEnter(page)
  }
  return page
}

const contextOf = (page: MeshSession): HarnessContext =>
  ({
    stack: { origin: 'https://stack.example.test' },
    browser: async () => page
  }) as unknown as HarnessContext

const PLAYER = {
  email: 'player@example.test',
  password: 'a-long-test-password'
} as unknown as Parameters<typeof signedInWeb>[1]

describe('sponsorGame: a viewer on a mesh browser', function () {
  it('types the account in, and is signed in once the password form has gone', async function () {
    let entered = (): void => undefined
    const enter = new Promise<void>(resolve => {
      entered = resolve
    })
    const page = signInPage(() => {
      entered()
    })
    let answered = false
    const signedIn = signedInWeb(contextOf(page), PLAYER).then(web => {
      answered = true
      return web
    })
    await enter
    await new Promise(resolve => setTimeout(resolve, 450))
    expect(answered, 'with the password form still up').equals(false)
    page.dom.window.document.body.innerHTML = '<p>Home</p>'
    expect(await signedIn).equals(page)
    expect(
      page.calls
        .filter(([name]) => name === 'inputText' || name === 'pressKey')
        .map(([, value]) => value)
    ).deep.equals([
      { text: PLAYER.email },
      { text: PLAYER.password },
      { key: 'Enter' }
    ])
  })

  it('waits for every sponsor logo’s picture, not only its box', async function () {
    const logo = (id: string): string =>
      `<div data-testid="sponsor-logo"><img id="${id}"></div>`
    const page = meshSession(
      here(fakeWeb('<div data-testid="sponsor-logo"></div>'))
    )
    const { document } = page.dom.window
    const load = (id: string): void => {
      Object.defineProperty(document.getElementById(id), 'naturalWidth', {
        value: 480
      })
    }
    let done = false
    const waiting = logosLoaded(page).then(() => {
      done = true
    })
    const pause = async (): Promise<void> => {
      await new Promise(resolve => setTimeout(resolve, 450))
    }
    await pause()
    expect(done, 'a box with no picture').equals(false)
    document.body.innerHTML = logo('one') + logo('two')
    load('one')
    await pause()
    expect(done, 'one picture of two').equals(false)
    load('two')
    await waiting
  })

  it('answers the string a page script returns', async function () {
    const page = meshSession(fakeWeb('<video></video><video></video>'))
    const run = webScript(page)
    expect(
      await run(
        "const found = document.querySelectorAll('video'); return JSON.stringify(found.length)"
      )
    ).equals('2')
  })
})
