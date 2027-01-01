/**
 * The question a message's Delete asks before it deletes: when its own Delete
 * can be pressed.
 */
import type { MaestroDevice } from '../../core/maestro'
import { until } from '../chat2Maestro'

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

const inside = (box: Box, outer: Box): boolean =>
  box.x >= outer.x - 1 &&
  box.y >= outer.y - 1 &&
  box.x + box.width <= outer.x + outer.width + 1 &&
  box.y + box.height <= outer.y + outer.height + 1

/**
 * Waits for the question to rest. It fades in where the message's actions fade
 * out, and its panel eases to a new height, so for a moment there are two
 * Deletes, or one that moves from under the press. `read` answers each box that
 * says Delete, a button's own and its words' alike: at rest they are all one
 * button's, and stand where they stood at the last look.
 */
export async function questionAtRest(
  read: () => Promise<Box[]>,
  timeout?: number
): Promise<void> {
  let last: string | undefined
  await until(
    async () => {
      const boxes = (await read()).filter(box => box.width > 0)
      const [button] = [...boxes].sort(
        (a, b) => b.width * b.height - a.width * a.height
      )
      const now =
        button != null && boxes.every(box => inside(box, button))
          ? JSON.stringify(boxes)
          : undefined
      const rests = now != null && now === last
      last = now
      return rests ? true : undefined
    },
    'the question before a delete to rest',
    timeout
  )
}

/** Page code: the box of each element whose own words are Delete. */
export const DELETE_BOXES = `return JSON.stringify(Array.from(document.querySelectorAll('*')).filter(node=>node.childElementCount===0&&String(node.textContent).trim()==='Delete').map(node=>{const box=node.getBoundingClientRect();return {x:box.x,y:box.y,width:box.width,height:box.height}}))`

/** `questionAtRest` in a page that Mason drives. */
export async function pageQuestionAtRest(m: object): Promise<void> {
  // The tests name their devices by several types, each one a Mason client.
  const page = m as MaestroDevice
  await questionAtRest(async () => {
    const { data } = (await page.evalBrowserScript({
      script: DELETE_BOXES
    })) as { data?: unknown }
    return (typeof data === 'string' ? JSON.parse(data) : data) as Box[]
  })
}
