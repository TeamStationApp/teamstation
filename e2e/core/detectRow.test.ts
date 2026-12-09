/**
 * The detect row's layer for a picture or sound check.
 */
import { expect } from 'chai'
import { describe, it } from 'mocha'

import { caughtByLayer, detectRow } from './detectRow'
import type { RunResult } from './result'

describe('detectRow', function () {
  it('names video for a picture or sound check, after any checkpoint that failed first', function () {
    const red: RunResult = {
      scenario: 'playback/live-outage/viewers-ride-through#without-sound',
      surface: 'web-chromium',
      ref: 'abc',
      deviceClass: 'web-chromium',
      status: 'failed',
      durationMs: 1,
      costUsd: 0,
      degradations: [],
      checkpoints: [],
      failureKind: 'assertion',
      failureLayer: 'video'
    }
    expect(caughtByLayer(red, 'frozen-video')).equals('video')
    expect(
      caughtByLayer(
        { ...red, checkpoints: [{ visual: { verdict: 'fail' } }] },
        'frozen-video'
      )
    ).equals('golden')
    const { failureLayer: _none, ...plain } = red
    expect(caughtByLayer(plain, 'frozen-video')).equals('expect')
    expect(
      detectRow(
        red,
        {
          scenario: red.scenario,
          surface: 'web-chromium',
          fault: 'frozen-video'
        },
        new Date(0)
      )
    ).deep.include({
      caught: true,
      caughtBy: 'video',
      expectedLayer: true
    })
  })
})
