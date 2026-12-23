import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  hidden,
  labelHolding,
  labelled,
  logoPaths,
  openFieldScorer,
  overrideBases,
  showing,
  tapUntilShown,
  unexpectedWrite,
  visible,
  waitReady
} from './runner-outs'

type Listener = (request: any) => void

/** A page whose `waitForSelector` answers from `shows`, recording each wait. */
function fakePage(shows: (css: string) => boolean = () => true): any {
  const listeners = new Map<string, Listener[]>()
  return {
    listeners,
    waits: [] as Array<{ css: string; options: any }>,
    on(event: string, listener: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
    },
    async waitForSelector(css: string, options: any) {
      this.waits.push({ css, options })
      if (!shows(css)) throw new Error(`no ${css}`)
      return {}
    },
    async $(css: string) {
      return shows(css) ? {} : null
    },
    async evaluateOnNewDocument() {},
    setDefaultTimeout(ms: number) {
      this.timeout = ms
    }
  }
}

/** A scorer whose presses are recorded. */
function fakeScorer(shows?: (css: string) => boolean): any {
  const pressed: string[] = []
  return {
    pressed,
    page: fakePage(shows),
    press: async (css: string) => {
      pressed.push(css)
    }
  }
}

const world = (ids: Record<string, string>): any => ({
  world: 'scoring-field',
  nonce: 'n',
  accounts: { scorer: { email: 'scorer@example.test', password: 'pw' } },
  ids: {
    game: 'g',
    awayTeam: 'at',
    homeTeam: 'ht',
    awayUser1: 'u1',
    ...ids
  }
})

describe('runner-outs port rig', function () {
  it('counts only writes that are no save as unexpected', function () {
    expect(unexpectedWrite('GET', '/api/v1/games/g')).equals(false)
    expect(unexpectedWrite('HEAD', '/api/v1/x')).equals(false)
    expect(unexpectedWrite('OPTIONS', '/api/v1/x')).equals(false)
    expect(unexpectedWrite('POST', '/assets/app.js')).equals(false)
    expect(unexpectedWrite('POST', '/api/v1/games/g/events')).equals(false)
    expect(unexpectedWrite('POST', '/api/v1/games/g/swap-sides')).equals(false)
    expect(unexpectedWrite('PUT', '/api/v1/games/g/roster-players')).equals(
      false
    )
    expect(unexpectedWrite('PUT', '/api/v1/games/g/guest-players')).equals(
      false
    )
    expect(unexpectedWrite('POST', '/api/v1/analytics/events')).equals(false)
    expect(unexpectedWrite('PATCH', '/api/v1/games/g')).equals(true)
    expect(unexpectedWrite('PUT', '/api/v1/games/g/events')).equals(true)
  })

  it('answers the logo pair the world kept, or blocks naming why', function () {
    const kept = world({
      pictures: 'stored',
      logoValidAway: 'va',
      logoValidHome: 'vh',
      logoBrokenAway: 'ba',
      logoBrokenHome: 'bh'
    })
    expect(logoPaths(kept, 'valid')).deep.equals({ away: 'va', home: 'vh' })
    expect(logoPaths(kept, 'broken')).deep.equals({ away: 'ba', home: 'bh' })
    expect(() => logoPaths(world({ pictures: 'none' }), 'valid')).throws(
      /stores none/
    )
    expect(() =>
      logoPaths(
        world({ pictures: 'none', picturesFailure: 'AccessDenied' }),
        'broken'
      )
    ).throws(/refused the scoring-field world's logos: AccessDenied/)
  })

  it('writes label selectors', function () {
    expect(labelled('Ball')).equals('[aria-label="Ball"]')
    expect(labelHolding('2 outs')).equals('[aria-label*="2 outs"]')
  })

  it('waits for a selector to show, to go and for Ball to be enabled', async function () {
    const page = fakePage()
    await visible(page, '#a')
    await hidden(page, '#b', 5)
    await waitReady(page)
    expect(page.waits[0]).deep.equals({
      css: '#a',
      options: { timeout: 30000 }
    })
    expect(page.waits[1]).deep.equals({
      css: '#b',
      options: { hidden: true, timeout: 5 }
    })
    expect(page.waits[2].css).includes('[aria-label="Ball"]')
    expect(page.waits[2].css).includes(':not([aria-disabled="true"])')
  })

  it('taps again until what it opens shows, then gives up quietly', async function () {
    let opened = false
    const scorer = fakeScorer(() => opened)
    scorer.press = async (css: string) => {
      scorer.pressed.push(css)
      opened = scorer.pressed.length === 2
    }
    await tapUntilShown(scorer, '#open', '#then', 4, 1)
    expect(scorer.pressed).deep.equals(['#open', '#open'])
    const never = fakeScorer(() => false)
    await tapUntilShown(never, '#open', '#then', 3, 1)
    expect(never.pressed).has.length(3)
  })

  it('puts players on bases through Overrides, and nothing for none', async function () {
    const idle = fakeScorer()
    await overrideBases(idle, [])
    expect(idle.pressed).deep.equals([])
    const scorer = fakeScorer()
    await overrideBases(scorer, [
      ['First base', 'Player 6'],
      ['Third base', 'Player 2']
    ])
    expect(scorer.pressed).has.length(7)
    expect(scorer.pressed[0]).includes('[aria-label="Open scoring menu"]')
    expect(scorer.pressed[1]).includes('[aria-label="Overrides"]')
    expect(scorer.pressed[2]).includes('[aria-label="First base"]')
    expect(scorer.pressed[3]).includes(
      '[aria-label="Choose First base Player 6"]'
    )
    expect(scorer.pressed[3]).includes(
      '[aria-label^="Choose First base Player 6 #"]'
    )
    expect(scorer.pressed[4]).includes('[aria-label="Third base"]')
    expect(scorer.pressed[5]).includes(
      '[aria-label="Choose Third base Player 2"]'
    )
    expect(scorer.pressed[6]).includes('[aria-label="Apply Override"]')
    // Overrides waits up to 90 s for the screen to settle.
    expect(
      scorer.page.waits.some((w: any) => w.options?.timeout === 90000)
    ).equals(true)
  })

  it('reads back what shows and what must not', async function () {
    const page = fakePage(css => css === '#here')
    await showing(page, [{ css: '#here' }, { css: '#gone', absent: true }])()
    let failed: unknown
    await showing(page, [{ css: '#gone' }])().catch((error: unknown) => {
      failed = error
    })
    expect(String(failed)).includes('#gone is shown')
    failed = undefined
    await showing(page, [{ css: '#here', absent: true }])().catch(
      (error: unknown) => {
        failed = error
      }
    )
    expect(String(failed)).includes('#here is not shown')
  })

  it('opens the scoring screen of a fresh world, set up and signed in', async function () {
    const sql: unknown[][] = []
    const steps: unknown[] = []
    const page = fakePage()
    let size: unknown
    let emulation: any
    const ctx: any = {
      fixture: async () =>
        world({
          pictures: 'stored',
          logoValidAway: 'va',
          logoValidHome: 'vh'
        }),
      stack: {
        origin: 'https://stack.example.test',
        control: {
          sql: async (text: string, values: unknown[]) => {
            sql.push([text, values])
            return { rows: [], rowCount: 0 }
          },
          rateLimits: async () => ({})
        }
      },
      browser: async (s: unknown, e: unknown) => {
        size = s
        emulation = e
        return {
          page,
          m: {
            openLink: async (o: unknown) => {
              steps.push(o)
            }
          }
        }
      },
      signIn: async (role: string) => {
        steps.push(`sign in ${role}`)
        // The sign-in form's own post is not the scoring screen's.
        for (const listener of page.listeners.get('request'))
          listener({
            method: () => 'POST',
            url: () => 'https://stack.example.test/api/v1/auth/password'
          })
      }
    }
    const s = await openFieldScorer(ctx, {
      size: { width: 390, height: 844 },
      touch: true,
      bats: 'right',
      logos: 'valid',
      observeNetwork: true
    })
    expect(s.game).equals('g')
    expect(size).deep.equals({ width: 390, height: 844 })
    expect(emulation).deep.equals({
      observeNetwork: true,
      touch: { width: 390, height: 844 }
    })
    expect(sql).deep.equals([
      ['update users set bats = $1 where id = $2', ['right', 'u1']],
      ['update teams set logo_path = $1 where id = $2', ['va', 'at']],
      ['update teams set logo_path = $1 where id = $2', ['vh', 'ht']]
    ])
    expect(steps).deep.equals([
      { link: 'https://stack.example.test/' },
      'sign in scorer',
      { link: 'https://stack.example.test/games/g/score' }
    ])
    expect(page.waits.at(-1).css).equals('canvas[data-field-ready="true"]')
    expect(typeof s.field.tap).equals('function')
    expect(typeof s.api).equals('function')
    // A write that is no save is kept; a save and a read are not.
    const request = (method: string, url: string): any => ({
      method: () => method,
      url: () => url
    })
    for (const listener of page.listeners.get('request'))
      for (const r of [
        request('PATCH', 'https://stack.example.test/api/v1/games/g'),
        request('POST', 'https://stack.example.test/api/v1/games/g/events'),
        request('GET', 'https://stack.example.test/api/v1/games/g')
      ])
        listener(r)
    expect(s.unexpected).deep.equals(['PATCH /api/v1/games/g'])
  })

  it('opens without setup when none is asked, and blocks with no database', async function () {
    const sql: unknown[] = []
    const ctx: any = {
      fixture: async () => world({}),
      stack: {
        origin: 'https://stack.example.test',
        control: {
          sql: async (text: string) => {
            sql.push(text)
            return { rows: [], rowCount: 0 }
          },
          rateLimits: async () => ({})
        }
      },
      browser: async (_s: unknown, e: unknown) => {
        expect(e).deep.equals({ observeNetwork: true })
        return { page: fakePage(), m: { openLink: async () => undefined } }
      },
      signIn: async () => undefined
    }
    await openFieldScorer(ctx, {
      size: { width: 1200, height: 900 },
      observeNetwork: true
    })
    expect(sql).deep.equals([])
    let failed: unknown
    await openFieldScorer(
      { ...ctx, stack: { origin: ctx.stack.origin } },
      { size: { width: 1200, height: 900 }, bats: 'left' }
    ).catch((error: unknown) => {
      failed = error
    })
    expect(String(failed)).includes('needs a stack whose database')
  })
})
