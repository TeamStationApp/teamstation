import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { RunTool } from '../../core/video'
import { cardLines, cardProblem } from './fieldCards'

const CARD = { x: 10, y: 20, width: 109, height: 46 }

/** Stands in for both tools: tesseract reads `text`, or ends with `status`. */
const tools =
  (calls: string[][], text: string, status = 0): RunTool =>
  (file, args) => {
    calls.push([file, ...args])
    return args.includes('--psm')
      ? { status, stdout: text, stderr: 'no such language' }
      : { status: 0, stdout: '', stderr: '' }
  }

describe('the Defense cards read from a picture', function () {
  it('reads the lines inside the card, in the picture’s pixels', function () {
    const calls: string[][] = []
    expect(
      cardLines('a.png', CARD, 3, 'cut.png', tools(calls, 'SS\n\nMarte\n\f'))
    ).deep.equals(['SS', 'Marte'])
    expect(calls[0].join(' ')).contains('crop=309:120:39:69')
    expect(calls[1].slice(1)).deep.equals(['cut.png', 'stdout', '--psm', '6'])
  })

  it('fails by name when tesseract cannot read, or is missing', function () {
    expect(() =>
      cardLines('a.png', CARD, 3, 'cut.png', tools([], '', 1))
    ).throws('tesseract could not read the card: no such language')
    const missing: RunTool = (file, args) => {
      if (args.includes('--psm')) throw new Error('spawnSync tesseract ENOENT')
      return { status: 0, stdout: '', stderr: '' }
    }
    expect(() => cardLines('a.png', CARD, 3, 'cut.png', missing)).throws(
      'tesseract'
    )
  })

  it('takes the position over the whole name on one line', function () {
    expect(cardProblem(['ss', 'Marte'], 'SS', 'Marte')).equals(undefined)
    expect(cardProblem(['Cc', 'Lindor'], 'C', 'Lindor')).equals(undefined)
    expect(cardProblem(['1B.', 'Alonso'], '1B', 'Alonso')).equals(undefined)
  })

  it('refuses another name, a part of one, a wrapped one or none', function () {
    expect(cardProblem(['SS', 'Nimmo'], 'SS', 'Marte')).contains('not Marte')
    expect(cardProblem(['SS', 'Mart'], 'SS', 'Marte')).contains('not Marte')
    expect(cardProblem(['SS', 'Mar', 'te'], 'SS', 'Marte')).contains(
      'not two lines'
    )
    expect(cardProblem(['SS'], 'SS', 'Marte')).contains('not two lines')
    expect(cardProblem(['RF', 'Marte'], 'SS', 'Marte')).contains('not SS')
  })
})
