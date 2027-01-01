import type { WebSession } from '../core/spec'
import { scriptLiteral } from './pageScript'

/**
 * Draws each of the world's nonces on the page in a box as wide as as many
 * zeros, for a golden taken straight after. A nonce is eight random hex
 * digits whose glyphs differ in width, so a name that carries one wraps, or
 * moves what is beside it, differently from run to run; the golden masks the
 * name, and the box keeps everything around it where it was. Only the
 * nonce's own characters move into the box: the text reads as before, and a
 * field's value is left as it is.
 *
 * It rewrites text nodes the page's React owns, so it goes straight before a
 * capture, and nothing taps or changes state on that page afterwards: the
 * next step opens a page anew. A nonce already boxed is left alone.
 */
export async function boxNonce(web: WebSession, nonce: string): Promise<void> {
  await web.m.evalBrowserScript({
    script: `{ const nonce = ${scriptLiteral(nonce)}
      const nodes = []
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode())
        if (String(node.textContent).includes(nonce) &&
          !node.parentElement?.hasAttribute('data-e2e-nonce'))
          nodes.push(node)
      for (let node of nodes) {
        let at = String(node.textContent).indexOf(nonce)
        while (at !== -1) {
          const rest = String(node.textContent).slice(at + nonce.length)
          node.textContent = String(node.textContent).slice(0, at)
          const box = document.createElement('span')
          box.setAttribute('data-e2e-nonce', '')
          box.textContent = nonce
          box.style.cssText = 'display:inline-block;width:' + nonce.length + 'ch;white-space:nowrap;overflow:hidden;vertical-align:bottom'
          node.after(box)
          node = document.createTextNode(rest)
          box.after(node)
          at = rest.indexOf(nonce)
        }
      } }`
  })
}
