import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  fakeWeb,
  here,
  type MeshSession,
  meshSession
} from '../../../rigs/umpires/web.test'
import {
  blobPictures,
  bodyText,
  buttonEnding,
  linkCodeLabel,
  pageShows,
  reachable
} from './phoneChat'

/** A page at `html`, each function sent to it run in Node, so its lines count. */
const inNode = (html: string): MeshSession => meshSession(here(fakeWeb(html)))
/** The same page, each function run from its source, as a browser runs it. */
const inPage = (html: string): MeshSession => meshSession(fakeWeb(html))

type Box = Pick<DOMRect, 'x' | 'y' | 'width' | 'height'>

/** Gives the element `id` a box; an element without one measures 0 by 0. */
function place(web: MeshSession, id: string, box: Box): void {
  const node = web.dom.window.document.getElementById(id)!
  node.getBoundingClientRect = () => box as DOMRect
}

/** Answers, at each centre in `tops` ("x,y"), the element on top there. */
function onTop(web: MeshSession, tops: Record<string, string>): void {
  const { document } = web.dom.window
  document.elementFromPoint = (x, y) => {
    const id = tops[`${x},${y}`]
    return id == null ? null : document.getElementById(id)
  }
}

const approvals =
  '<main><div id="under" aria-label="Approve Phone"></div><div id="flat" aria-label="Approve Phone"></div><div id="free" aria-label="Approve Phone"><span id="words">Approve</span></div></main><aside id="panel"></aside>'
const APPROVE = '[aria-label^="Approve "]'

/** Three Approves: one beneath a panel, one with no width, one free. */
function placeApprovals(web: MeshSession): void {
  place(web, 'under', { x: 0, y: 0, width: 100, height: 40 })
  place(web, 'flat', { x: 200, y: 0, width: 0, height: 40 })
  place(web, 'free', { x: 0, y: 100, width: 100, height: 40 })
}

const buttons =
  '<div id="hidden" role="button">x Delete</div><div id="inside" role="button">Delete Chat</div><div id="shown" role="button">x Delete</div>'

function placeButtons(web: MeshSession): void {
  for (const id of ['inside', 'shown'])
    place(web, id, { x: 0, y: 0, width: 80, height: 40 })
}

const pictures =
  '<img id="loaded" src="blob:https://stack.example.test/1"><img src="blob:https://stack.example.test/2"><img id="plain" src="https://stack.example.test/a.png">'

function loadPictures(web: MeshSession): void {
  for (const id of ['loaded', 'plain'])
    Object.defineProperty(
      web.dom.window.document.getElementById(id)!,
      'naturalWidth',
      { value: 192 }
    )
}

describe('the browser page beside a chat phone', function () {
  it('waits for a string or a pattern in the page’s text, and names what never came', async function () {
    for (const web of [
      inNode('<p>Hawks Members</p>'),
      inPage('<p>Hawks Members</p>')
    ]) {
      expect(await bodyText(web)).equals('Hawks Members')
      await pageShows(web, 'Members', 'the chat')
      await pageShows(web, /members/i, 'the chat')
      const error = await pageShows(web, 'members', 'Hc’s chat', 0).catch(
        (caught: unknown) => caught
      )
      expect(String(error)).contains('Timed out waiting for Hc’s chat')
    }
  })

  it('reads the label of a linking request’s code, and null without one', async function () {
    const request =
      '<div aria-label="Decode 1"></div><div aria-label="Code 123456">123 456</div>'
    for (const at of [inNode, inPage]) {
      expect(await linkCodeLabel(at(request))).equals('Code 123456')
      expect(await linkCodeLabel(at('<p>No requests</p>'))).equals(null)
    }
  })

  it('finds the first match nothing covers', async function () {
    for (const at of [inNode, inPage]) {
      const web = at(approvals)
      placeApprovals(web)
      // The flat one is on top at its own point: only its width rules it out.
      onTop(web, { '50,20': 'panel', '200,20': 'flat', '50,120': 'words' })
      expect(await reachable(web, APPROVE)).equals(2)
      onTop(web, { '50,20': 'panel', '200,20': 'flat', '50,120': 'panel' })
      expect(await reachable(web, APPROVE)).equals(-1)
      // A centre outside the window has nothing on top.
      onTop(web, {})
      expect(await reachable(web, APPROVE)).equals(-1)
    }
  })

  it('finds the first visible button whose words end so', async function () {
    for (const at of [inNode, inPage]) {
      const web = at(buttons)
      placeButtons(web)
      expect(await buttonEnding(web, 'Delete')).equals(2)
      expect(await buttonEnding(web, 'Pin')).equals(-1)
    }
  })

  it('counts decrypted pictures only, and with loaded only those with a size', async function () {
    for (const at of [inNode, inPage]) {
      const web = at(pictures)
      loadPictures(web)
      expect(await blobPictures(web, false)).equals(2)
      expect(await blobPictures(web, true)).equals(1)
    }
  })
})
