import { expect } from 'chai'
import { describe, it } from 'mocha'

import { type Box, pageQuestionAtRest, questionAtRest } from './deleteQuestion'

const box = (y: number, height = 44): Box => ({ x: 20, y, width: 200, height })
/** A button's words, within it. */
const words = (y: number): Box => ({ x: 90, y: y + 12, width: 50, height: 20 })

/** Answers each look in turn, then the last again; `looks` counts them. */
function looking(...looks: Box[][]): {
  read: () => Promise<Box[]>
  count: () => number
} {
  let at = 0
  return {
    read: async () => looks[Math.min(at++, looks.length - 1)],
    count: () => at
  }
}

describe('the question before a message is deleted', () => {
  it('rests once one Delete is left, and has stopped moving', async () => {
    const page = looking(
      [],
      // The action that fades out stands still beside the question's button.
      [box(300), words(300), box(420), words(420)],
      [box(300), words(300), box(420), words(420)],
      [box(410), words(410)],
      [box(400), words(400)],
      [box(400), words(400)]
    )
    await questionAtRest(page.read)
    expect(page.count()).equals(6)
  })

  it('says so when it never rests', async () => {
    let y = 0
    const error = await questionAtRest(async () => [box(y++)], 300).catch(
      (caught: unknown) => caught
    )
    expect(String(error)).includes('the question before a delete to rest')
  })

  it('reads a page, whichever way its answer comes', async () => {
    for (const answer of [[words(400)], JSON.stringify([words(400)])]) {
      let scripts = 0
      await pageQuestionAtRest({
        evalBrowserScript: async ({ script }: { script: string }) => {
          expect(script).includes("==='Delete'")
          scripts++
          return { data: answer }
        }
      })
      expect(scripts).equals(2)
    }
  })
})
