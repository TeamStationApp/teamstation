import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { ROOT } from '../core/manifest'
import type { Web } from '../core/webReads'
import { inMapFrame } from './mapFrame'
import { scriptLiteral } from './pageScript'

/**
 * What answers a web map's frame in place of Google and the tile server.
 * The frame is sandboxed, so a leased browser draws it in a process of its
 * own, which Mason's network mocks do not reach. A script run in the frame
 * before its document's own answers there instead: the address of Google's
 * script, or of a tile, is exchanged for the stand-in's as the map's document
 * sets it, and the document's own handlers hear how it went. What the page
 * around the frame asks for stays on `mockNetwork` and `blockNetwork`.
 */

/** How the frame's outside answers. What is left out is the real thing. */
export interface FrameAnswers {
  /** Google's Maps script: this source in its place, or a script that never loads. */
  google?: { script: string } | 'fails'
  /** Each map tile: an empty picture, or one that fails. */
  tiles?: 'serve' | 'fail'
}

/** Google's Maps JavaScript API, wherever a map's document asks for it. */
const GOOGLE_SCRIPT = `https://${['maps', 'googleapis', 'com'].join('.')}/maps/api/js`
/** A Leaflet tile of OpenStreetMap's tile server. */
const TILES = 'https://tile.openstreetmap.org/'

/** What Google's script does for a key it refuses. */
export const REFUSING_SCRIPT =
  'window.gm_authFailure && window.gm_authFailure()'

/** Google's own stand-in, which draws a map and its pin: from the checkout, wherever the runner's working directory is. */
export function drawingScript(): string {
  return readFileSync(join(ROOT, 'src', 'test', 'googleMapsStub.js'), 'utf8')
}

const TILE =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"></svg>'
  )

/** Plain ES with no helpers, as the frame runs it. */
const SCRIPT = `(function (answers, google, tiles, tile) {
  if (window === window.top || !/\\/mapFrame\\.html$/.test(location.pathname)) return
  window.e2eMapAnswers = answers
  var exchange = function (prototype, standIn) {
    var own = Object.getOwnPropertyDescriptor(prototype, 'src')
    Object.defineProperty(prototype, 'src', {
      configurable: true,
      enumerable: own.enumerable,
      get: own.get,
      set: function (address) { own.set.call(this, standIn(String(address))) }
    })
  }
  exchange(HTMLScriptElement.prototype, function (address) {
    var answer = window.e2eMapAnswers.google
    if (!answer || address.indexOf(google) !== 0) return address
    if (answer === 'fails') return 'data:text/javascript;base64,!'
    // The address's own query goes along, in a comment, for the stand-in to read.
    return 'data:text/javascript,' + encodeURIComponent(answer.script + '\\n//') +
      address.slice(address.indexOf('?'))
  })
  exchange(HTMLImageElement.prototype, function (address) {
    var answer = window.e2eMapAnswers.tiles
    if (!answer || address.indexOf(tiles) !== 0) return address
    return answer === 'serve' ? tile : 'data:,'
  })
})`

/** The script that puts `answers` in a map's frame. */
export function frameScript(answers: FrameAnswers): string {
  return `${SCRIPT}(${[answers, GOOGLE_SCRIPT, TILES, TILE].map(scriptLiteral).join(', ')})`
}

/** Answers every map frame drawn from now on as `answers` says: a page opened, or a map started again by its Retry. */
export async function answerFrames(
  web: Web,
  answers: FrameAnswers
): Promise<void> {
  await web.m.command('addInitScript', {
    name: 'map-stand-ins',
    script: frameScript(answers),
    allFrames: true
  })
}

/** Changes what the map frame on show is answered with, its document as it is. */
export async function answerShownFrame(
  web: Web,
  answers: FrameAnswers
): Promise<void> {
  await inMapFrame(web, `(window.e2eMapAnswers = ${scriptLiteral(answers)})`)
}

/**
 * Whether the shown frame's content security policy lets it load Google's
 * script and the tiles. The stand-ins come from no address, so this asks for
 * the real ones, with no key: the browser settles it before it sends anything.
 */
export async function frameMayLoad(web: Web): Promise<boolean> {
  return await inMapFrame<boolean>(
    web,
    `await (async () => {
      const refused = []
      const heard = event => refused.push(event.blockedURI)
      document.addEventListener('securitypolicyviolation', heard)
      const own = window.e2eMapAnswers
      window.e2eMapAnswers = {}
      const load = (name, address) => new Promise(resolve => {
        const node = document.createElement(name)
        node.onload = node.onerror = () => { node.remove(); setTimeout(resolve, 0) }
        node.src = address
        document.head.appendChild(node)
      })
      await Promise.all([
        load('script', ${scriptLiteral(GOOGLE_SCRIPT)}),
        load('img', ${scriptLiteral(`${TILES}0/0/0.png`)})
      ])
      window.e2eMapAnswers = own
      document.removeEventListener('securitypolicyviolation', heard)
      return refused.length === 0
    })()`
  )
}
