import { expect } from 'chai'
import { JSDOM } from 'jsdom'
import { describe, it } from 'mocha'

import type { WebSession } from '../../core/spec'
import { tileBeside } from './displayNames'

const PICTURE = 'https://media.example.test/pictures/lakes.png'

/**
 * A page over JSDOM whose `evaluate` runs in it. JSDOM lays nothing out, so
 * each element is given the band of the nearest box carrying `data-top` and
 * `data-height`: a list's rows, one under the other.
 */
function fakeWeb(html: string): WebSession {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`, {
    runScripts: 'outside-only'
  })
  const win = dom.window as unknown as Record<string, any>
  win.Element.prototype.checkVisibility = () => true
  win.Element.prototype.getBoundingClientRect = function (this: Element) {
    const banded = this.closest('[data-top]')
    const top = Number(banded?.getAttribute('data-top') ?? 0)
    const height = Number(banded?.getAttribute('data-height') ?? 0)
    return {
      top,
      bottom: top + height,
      left: 0,
      right: 400,
      width: banded === null ? 0 : 400,
      height
    }
  }
  const read = {
    evaluate: async (fn: unknown, ...args: unknown[]) =>
      await win.eval(`(${String(fn)})`)(...args)
  }
  return { web: read } as unknown as WebSession
}

/** Rows as the app draws them: the name in a box of its own beside the tile. */
const LIST =
  '<div data-top="0" data-height="200">' +
  // A division drawing its league's picture, as React Native Web does: a
  // background and an image.
  '<div data-top="0" data-height="40">' +
  `<div><div style="background-image: url(&quot;${PICTURE}&quot;)"></div>` +
  `<img src="${PICTURE}"></div>` +
  '<div><span>Demo Regular n0nce</span></div></div>' +
  // A team with its initials.
  '<div data-top="50" data-height="40">' +
  '<div data-testid="emblem"><div>DH</div></div>' +
  '<div><span>Demo Hawks n0nce</span></div></div>' +
  // A person whose name and line under it share a column beside the tile.
  '<div data-top="100" data-height="40">' +
  '<div data-testid="emblem"><div>CR</div></div>' +
  '<div><div><span>Cal Ripken</span></div><span>Guardians: Ken Griffey</span></div></div>' +
  // A row with no tile at all.
  '<div data-top="150" data-height="40">' +
  '<div><span>Tileless</span></div><div><span>3 teams</span></div></div>' +
  '</div>'

describe('tileBeside', function () {
  it('finds the picture beside a name in a box of its own', async function () {
    const tile = await tileBeside(
      fakeWeb(LIST),
      'Demo Regular n0nce',
      'lakes.png'
    )
    expect(tile.pictures.length).greaterThan(0)
    for (const source of tile.pictures) expect(source).includes(PICTURE)
    expect(tile.letters).deep.equals([])
  })

  it('finds the letters beside a name, past the column it shares', async function () {
    const web = fakeWeb(LIST)
    expect(await tileBeside(web, 'Demo Hawks n0nce', 'lakes.png')).deep.equals({
      pictures: [],
      letters: ['DH']
    })
    expect(await tileBeside(web, 'Cal Ripken', 'lakes.png')).deep.equals({
      pictures: [],
      letters: ['CR']
    })
  })

  it('takes no other row’s tile for a row without one', async function () {
    const web = fakeWeb(LIST)
    const none = { pictures: [], letters: [] }
    expect(await tileBeside(web, 'Tileless', 'lakes.png')).deep.equals(none)
    expect(await tileBeside(web, 'Nobody', 'lakes.png')).deep.equals(none)
  })
})
