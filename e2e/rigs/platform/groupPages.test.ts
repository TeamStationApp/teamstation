import { expect } from 'chai'
import type { JSDOM } from 'jsdom'
import { describe, it } from 'mocha'

import { isWaitTimeout } from '../../core/masonPage'
import type { HarnessContext } from '../../core/spec'
import { type FakeWeb, fakeWeb, here, meshSession } from '../umpires/web.test'
import {
  absent,
  contains,
  GLOW,
  maskGlow,
  open,
  PHONE,
  readGroup,
  scrollTo,
  signedInPage,
  stableGolden,
  VOLATILE
} from './groupPages'

/**
 * A mesh browser whose every element is given a drawn box, as JSDOM lays
 * nothing out, except those marked `data-undrawn`: 20 px wide, or as wide as
 * its `data-wide` says.
 */
function drawnWeb(html: string): FakeWeb {
  const web = fakeWeb(html)
  web.dom.window.Element.prototype.getBoundingClientRect = function (
    this: Element
  ) {
    const size = this.hasAttribute('data-undrawn') ? 0 : 20
    const box: Partial<DOMRect> = {
      top: 10,
      left: 10,
      bottom: 30,
      right: 30,
      width: size === 0 ? 0 : Number(this.getAttribute('data-wide') ?? size),
      height: size
    }
    return box as DOMRect
  }
  return web
}

/** What `run` threw. */
async function thrown(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
  } catch (error) {
    return error
  }
  throw new Error('nothing was thrown')
}

/** The ids of the elements `stableGolden` marked. */
function marked(dom: JSDOM): string[] {
  return Array.from(dom.window.document.querySelectorAll(`[${VOLATILE}]`)).map(
    node => node.id
  )
}

describe('stableGolden', function () {
  it('masks initials tiles, and leaves counts, numbers and codes compared', async function () {
    const web = drawnWeb(
      // A team's tile, its row's count, a jersey number and a position code.
      '<div id="team-row"><div id="tile" data-testid="emblem"><div>DH</div></div>' +
        '<div><span>Hawks</span><span>12</span></div></div>' +
        '<div id="player-row"><span>Josh S</span><span>7</span><span>SS</span></div>' +
        // Fitted initials sit a box deeper; the tinted tile is still masked.
        '<div id="person" data-testid="emblem"><div id="fit"><span>JS</span></div></div>' +
        // An icon tile is not tinted from an id.
        '<div id="icon" data-testid="emblem"><span>mail</span></div>'
    )
    const golden = await stableGolden(web, 'n0nce')
    expect(marked(web.dom)).deep.equals(['tile', 'person'])
    expect(golden).deep.equals({
      mask: [{ css: `[${VOLATILE}]`, every: true }]
    })
  })

  it('masks the nonce, the clock’s texts and `also`, drawn only', async function () {
    const web = drawnWeb(
      '<span id="name">Demo Hawks n0nce</span>' +
        '<input id="field" value="Lakes n0nce">' +
        '<span id="when">Sat 9:30 AM</span>' +
        '<span id="hidden" data-undrawn>Owls n0nce</span>' +
        '<div id="off" data-testid="emblem" data-undrawn><span>OW</span></div>' +
        '<span id="old" data-e2e-volatile>kept from before</span>'
    )
    const golden = await stableGolden(web, 'n0nce', ['.ticker'], [/^Sat /])
    expect(marked(web.dom)).deep.equals(['name', 'field', 'when'])
    expect(golden.mask).deep.equals([
      { css: `[${VOLATILE}]`, every: true },
      { css: '.ticker', every: true }
    ])
  })

  it('masks the box of a line wider than it only with `cutLines`', async function () {
    const web = drawnWeb(
      // A line that pans, in a scroller, and one that fits its own.
      '<div id="long" style="overflow: hidden" data-wide="100"><div>' +
        '<span id="pans" data-wide="240">Guardian of Josh S n0nce</span></div></div>' +
        '<div id="short" style="overflow: hidden" data-wide="100">' +
        '<span data-wide="80">Demo Hawks</span></div>' +
        // Nothing cuts this one, however wide.
        '<div id="open" data-wide="100"><span data-wide="240">Demo Owls</span></div>'
    )
    await stableGolden(web, 'n0nce', [], [], { cutLines: true })
    expect(marked(web.dom)).deep.equals(['long'])
    // Without it, only what the nonce is in.
    await stableGolden(web, 'n0nce')
    expect(marked(web.dom)).deep.equals(['pans'])
  })
})

describe('maskGlow', function () {
  it('covers the header’s near corner with a box that draws and takes nothing', async function () {
    const web = fakeWeb('<p>Demo Hawks</p>')
    expect(await maskGlow(web)).equals(`#${GLOW}`)
    const covers = Array.from(web.dom.window.document.querySelectorAll('div'))
    expect(covers.map(cover => cover.id)).deep.equals([GLOW])
    const { style } = covers[0]
    expect([style.position, style.left, style.top]).deep.equals([
      'fixed',
      '0px',
      '0px'
    ])
    expect([style.width, style.height]).deep.equals(['130px', '104px'])
    expect(style.pointerEvents).equals('none')
    expect([style.background, style.border, style.boxShadow]).deep.equals([
      '',
      '',
      ''
    ])
  })
})

describe('the group pages', function () {
  it('waits for shown text, and runs out as a failed check', async function () {
    const web = fakeWeb('<p>Demo Hawks</p>')
    await contains(web, 'Demo Hawks')
    await contains(here(web), 'Demo Hawks')
    expect(web.clock.now).equals(0)
    const error = await thrown(async () => {
      await contains(web, 'Demo Owls')
    })
    expect(isWaitTimeout(error) && error.lastError === undefined).equals(true)
    expect(web.clock.now).equals(30000)
  })

  it('fails when a text that must be absent is in the page', async function () {
    const web = here(fakeWeb('<p>Demo Hawks</p>'))
    await absent(web, 'Demo Owls')
    expect(
      String(
        await thrown(async () => {
          await absent(web, 'Demo Hawks')
        })
      )
    ).contains('"Demo Hawks" is not on the page')
  })

  it('reads a group as the page’s own fetch answers it', async function () {
    const web = here(fakeWeb(''))
    const asked: unknown[] = []
    let status = 200
    const native = globalThis.fetch
    globalThis.fetch = (async (where: string, init: RequestInit) => {
      asked.push([where, init.credentials])
      return new Response('{"name":"Demo Hawks"}', { status })
    }) as typeof fetch
    try {
      expect(await readGroup(web, '/teams/t_1')).deep.equals({
        name: 'Demo Hawks'
      })
      expect(asked).deep.equals([['/api/v1/teams/t_1', 'include']])
      status = 403
      expect(
        String(await thrown(async () => await readGroup(web, '/teams/t_1')))
      ).contains('GET /teams/t_1')
    } finally {
      globalThis.fetch = native
    }
  })

  it('signs a touch page in without reading the puppeteer page', async function () {
    const web = meshSession(fakeWeb('<p>Home</p>'))
    const asked: unknown[] = []
    const signed: unknown[] = []
    const ctx = {
      stack: { origin: 'https://stack.example.test' },
      browser: async (size: unknown, options: unknown) => {
        asked.push([size, options])
        return web
      },
      signIn: async (role: string, m: unknown) => {
        signed.push([role, m === web.m])
      }
    } as unknown as HarnessContext
    expect(await signedInPage(ctx, 'leagueAdmin')).equals(web)
    await signedInPage(ctx, 'coach')
    await signedInPage(ctx, 'member', PHONE, { timeZone: 'UTC' })
    expect(asked).deep.equals([
      [PHONE, { touch: PHONE }],
      [PHONE, { touch: PHONE }],
      [PHONE, { touch: PHONE, timeZone: 'UTC' }]
    ])
    expect(signed).deep.equals([
      ['leagueAdmin', true],
      ['coach', true],
      ['member', true]
    ])
    await open(ctx, web, '/teams/t_1', 'Home')
    expect(
      web.calls.filter(([name]) => name === 'openLink').map(([, link]) => link)
    ).deep.equals([
      { link: 'https://stack.example.test/sign-in' },
      { link: 'https://stack.example.test/sign-in' },
      { link: 'https://stack.example.test/sign-in' },
      { link: 'https://stack.example.test/teams/t_1' }
    ])
  })

  it('scrolls the leaf reading a text to the middle', async function () {
    const web = fakeWeb('<div><p id="hawks">Hawks</p></div>')
    const shown: string[] = []
    web.dom.window.HTMLElement.prototype.scrollIntoView = function (
      this: HTMLElement
    ) {
      shown.push(this.id)
    }
    await scrollTo(web, 'Hawks')
    expect(shown).deep.equals(['hawks'])
  })
})
