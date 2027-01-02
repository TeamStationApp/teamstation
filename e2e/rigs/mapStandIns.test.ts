import { expect } from 'chai'
import { JSDOM } from 'jsdom'
import { describe, it } from 'mocha'

import { framed } from './mapFrame.test'
import {
  answerFrames,
  answerShownFrame,
  drawingScript,
  type FrameAnswers,
  frameMayLoad,
  frameScript
} from './mapStandIns'

const GOOGLE =
  'https://maps.googleapis.com/maps/api/js?key=test-key&callback=initPinMap'
const TILE = 'https://tile.openstreetmap.org/15/1/2.png'
const PAGE = '<iframe src="/mapFrame.html"></iframe>'

/** The window of a map's frame (or of a page at `path`) after the script has run in it. */
function frameOf(answers: FrameAnswers, path = '/mapFrame.html'): any {
  const win = new JSDOM('<!doctype html><body></body>', {
    url: `https://stack.example.test${path}`,
    runScripts: 'outside-only'
  }).window as any
  // A frame's window is not its page's; JSDOM's own here is both.
  win.eval(
    frameScript(answers).replace('window === window.top', 'window === null')
  )
  return win
}

/** The address an element's `src` is set to, as the document leaves it. */
function addressOf(win: any, name: 'script' | 'img', address: string): string {
  const node = win.document.createElement(name)
  node.src = address
  return node.getAttribute('src')
}

describe('mapStandIns', function () {
  it("gives Google's script address a script of its own, which reads the address's query", function () {
    const win = frameOf({ google: { script: 'window.ran = "100% ?"' } })
    const given = addressOf(win, 'script', GOOGLE)
    expect(given.startsWith('data:text/javascript,')).equals(true)
    expect(given.split('?')[1]).equals('key=test-key&callback=initPinMap')
    win.eval(decodeURIComponent(given.slice('data:text/javascript,'.length)))
    expect(win.ran).equals('100% ?')
  })

  it('gives a script that never loads, and tiles that draw or fail', function () {
    expect(addressOf(frameOf({ google: 'fails' }), 'script', GOOGLE)).equals(
      'data:text/javascript;base64,!'
    )
    const served = addressOf(frameOf({ tiles: 'serve' }), 'img', TILE)
    expect(served.startsWith('data:image/svg+xml,')).equals(true)
    expect(addressOf(frameOf({ tiles: 'fail' }), 'img', TILE)).equals('data:,')
  })

  it('leaves every other address, what is not answered, and every other page alone', function () {
    const all: FrameAnswers = { google: 'fails', tiles: 'fail' }
    const other = 'https://stack.example.test/app.js'
    expect(addressOf(frameOf(all), 'script', other)).equals(other)
    expect(addressOf(frameOf(all), 'img', other)).equals(other)
    expect(addressOf(frameOf({}), 'script', GOOGLE)).equals(GOOGLE)
    expect(addressOf(frameOf({}), 'img', TILE)).equals(TILE)
    expect(addressOf(frameOf(all, '/games/1'), 'script', GOOGLE)).equals(GOOGLE)
  })

  it("answers the frames drawn from then on, with the repository's stand-in for Google", async function () {
    const added: any[] = []
    const { web } = framed(PAGE, '')
    web.m.command = async (name: string, step: object) => {
      added.push({ command: name, ...step })
    }
    await answerFrames(web, { google: { script: drawingScript() } })
    expect(added[0].command).equals('addInitScript')
    expect(added[0].allFrames).equals(true)
    expect(added[0].script).contains('__dragPin')
  })

  it('changes what the frame on show is answered with', async function () {
    const { web, frame } = framed(PAGE, '')
    await answerShownFrame(web, { tiles: 'serve' })
    expect((frame.dom.window as any).e2eMapAnswers.tiles).equals('serve')
  })

  it('says whether the frame’s policy lets the real addresses in', async function () {
    const { web, frame } = framed(PAGE, '')
    const win = frame.dom.window as any
    win.e2eMapAnswers = { google: 'fails' }
    const append = (violates: boolean): void => {
      win.document.head.appendChild = (node: any) => {
        if (violates) {
          const event = new win.Event('securitypolicyviolation')
          event.blockedURI = node.src
          win.document.dispatchEvent(event)
        }
        node.onerror()
        return node
      }
    }
    append(false)
    expect(await frameMayLoad(web)).equals(true)
    append(true)
    expect(await frameMayLoad(web)).equals(false)
    expect(win.e2eMapAnswers).deep.equals({ google: 'fails' })
  })
})
