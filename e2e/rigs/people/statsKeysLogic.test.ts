import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  BOX_DEFINITIONS,
  boxDefinitions,
  boxKeyScript,
  pageKeysScript,
  passed
} from './statsKeysLogic'

/** Whether `script` parses as a function body, as a page would run it. */
function parses(script: string): boolean {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
  return typeof new Function(script) === 'function'
}

describe('the stats keys page scripts', function () {
  it('reads a page’s batting and pitching keys and their #P and S', function () {
    const script = pageKeysScript()
    expect(parses(script)).equals(true)
    expect(script)
      .includes('[data-testid="\'+kind+\'-stats-key"]')
      .and.includes('[13, 13]')
      .and.includes('[15, 14]')
      .and.includes('#P - Number of pitches')
      .and.includes('S - Strikes')
      .and.includes("return 'PASS'")
  })

  it('asks every box definition of a full box score, and the compact ones of the replay', function () {
    expect(boxDefinitions('game-box')).deep.equals(BOX_DEFINITIONS)
    expect(boxDefinitions('coach-box')).deep.equals(BOX_DEFINITIONS)
    const compact = boxDefinitions('replay-box')
    expect(compact).has.length(BOX_DEFINITIONS.length - 3)
    for (const dropped of ['HR - ', 'AVG - ', 'BF - '])
      expect(compact.join('|')).not.includes(dropped)
    expect(compact).includes('HBP - Hit by pitch')
  })

  it('scopes each box score’s script to its own container', function () {
    for (const [kind, scope] of [
      ['game-box', 'document.body'],
      ['coach-box', 'Coach box score'],
      ['replay-box', 'replay-box-score']
    ] as const) {
      const script = boxKeyScript(kind)
      expect(parses(script), kind).equals(true)
      expect(script).includes(`const kind = "${kind}"`).and.includes(scope)
      for (const definition of boxDefinitions(kind))
        expect(script, definition).includes(definition)
    }
    expect(boxKeyScript('replay-box')).not.includes('HR - Home runs')
    expect(boxKeyScript('game-box')).includes('replay-pause')
  })

  it('knows a PASS answer from anything else', function () {
    expect(passed('PASS')).equals(true)
    expect(passed({ result: 'PASS' })).equals(true)
    expect(passed({ result: 'nope' })).equals(false)
    expect(passed(undefined)).equals(false)
  })
})
