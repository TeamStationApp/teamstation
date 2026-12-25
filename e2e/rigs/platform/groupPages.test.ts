import { expect } from 'chai'
import { JSDOM } from 'jsdom'
import { describe, it } from 'mocha'

import type { WebSession } from '../../core/spec'
import { stableGolden, VOLATILE } from './groupPages'

/**
 * A page over JSDOM whose maestro-d scripts run in it. JSDOM lays nothing
 * out, so every element is given a drawn box, except those marked
 * `data-undrawn`.
 */
function fakeWeb(html: string): { web: WebSession; dom: JSDOM } {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`, {
    runScripts: 'outside-only'
  })
  const win = dom.window as unknown as Record<string, any>
  win.Element.prototype.getBoundingClientRect = function (this: Element) {
    const drawn = !this.hasAttribute('data-undrawn')
    const size = drawn ? 20 : 0
    return {
      top: 10,
      left: 10,
      bottom: 30,
      right: 30,
      width: size,
      height: size
    }
  }
  const m = {
    evalBrowserScript: async (value: { script: string }) => ({
      data: await win.eval(`(async () => { ${value.script} })()`)
    })
  }
  return { web: { m } as unknown as WebSession, dom }
}

/** The ids of the elements `stableGolden` marked. */
function marked(dom: JSDOM): string[] {
  return Array.from(dom.window.document.querySelectorAll(`[${VOLATILE}]`)).map(
    node => node.id
  )
}

describe('stableGolden', function () {
  it('masks initials tiles, and leaves counts, numbers and codes compared', async function () {
    const { web, dom } = fakeWeb(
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
    expect(marked(dom)).deep.equals(['tile', 'person'])
    expect(golden).deep.equals({
      mask: [{ css: `[${VOLATILE}]`, every: true }]
    })
  })

  it('masks the nonce, the clock’s texts and `also`, drawn only', async function () {
    const { web, dom } = fakeWeb(
      '<span id="name">Demo Hawks n0nce</span>' +
        '<input id="field" value="Lakes n0nce">' +
        '<span id="when">Sat 9:30 AM</span>' +
        '<span id="hidden" data-undrawn>Owls n0nce</span>' +
        '<div id="off" data-testid="emblem" data-undrawn><span>OW</span></div>' +
        '<span id="old" data-e2e-volatile>kept from before</span>'
    )
    const golden = await stableGolden(web, 'n0nce', ['.ticker'], [/^Sat /])
    expect(marked(dom)).deep.equals(['name', 'field', 'when'])
    expect(golden.mask).deep.equals([
      { css: `[${VOLATILE}]`, every: true },
      { css: '.ticker', every: true }
    ])
  })

  it('masks a hero card’s slug, and compares its button', async function () {
    const { web, dom } = fakeWeb(
      '<div id="line"><span id="slug" data-testid="hero-slug">demohawks-0a1b2c3d4</span>' +
        '<div id="copy" data-testid="hero-slug-copy"><span>content_copy</span></div></div>' +
        '<span id="under" data-testid="hero-slug" data-undrawn>owls-0a1b2c3d4</span>'
    )
    await stableGolden(web, 'n0nce')
    expect(marked(dom)).deep.equals(['slug'])
  })
})
