import { expect } from 'chai'
import { describe, it } from 'mocha'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { PracticeScoringDrawing as WebDrawing } from './PracticeScoringDrawing'
import { PracticeScoringDrawing as NativeDrawing } from './PracticeScoringDrawing.native'
import { PRACTICE_SCORING_PATH } from './practiceScoringPaths'

describe('Practice Scoring: the drawing on Home’s row', () => {
  for (const [where, Drawing] of [
    ['a browser', WebDrawing],
    ['the apps', NativeDrawing]
  ] as const)
    it(`strokes the one set of paths at its size and color in ${where}`, () => {
      const host = document.createElement('div')
      host.innerHTML = renderToStaticMarkup(
        <Drawing size={24} color="#123456" />
      )
      const svg = host.querySelector('svg')!
      expect(svg.getAttribute('viewBox')).equals('0 0 32 32')
      expect(svg.getAttribute('width')).equals('24')
      expect(svg.getAttribute('height')).equals('24')
      const paths = [...svg.querySelectorAll('path')]
      expect(paths.map(path => path.getAttribute('d'))).deep.equals([
        PRACTICE_SCORING_PATH
      ])
      expect(paths[0].getAttribute('stroke')).equals('#123456')
      expect(paths[0].getAttribute('fill')).equals('none')
    })
})
