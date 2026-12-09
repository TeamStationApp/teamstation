import { expect } from 'chai'
import { describe, it } from 'mocha'

import { ABOUT_GOLDEN, ABOUT_WEB_GOLDEN } from './aboutTeamStation'

/** The values a stack's web sheet shows, row by row, as a stack builds it. */
const WEB_SHEET = {
  version: '1.5.1',
  buildNumber: '1.5.1-e2e-20261209-165359-953e83b',
  branch: '953e83bc02bfacea72eb0ea2b25c20e2f98e3181',
  commit: '953e83',
  built: 'Dec 9, 2026, 4:57 PM UTC',
  server: 'https://stack.example.test'
}
/** The rows' labels and the sheet's buttons, which the golden keeps. */
const KEPT = [
  'TeamStation',
  'Version',
  'Build number',
  'Branch',
  'Commit',
  'Built',
  'App server URL',
  'Credits',
  'IP geolocation by DB-IP',
  'Send a test error',
  'Test a render error',
  'Close'
]

const matching = (pattern: unknown, texts: string[]): string[] =>
  texts.filter(text => new RegExp(String(pattern)).test(text))

describe('the About TeamStation goldens', function () {
  it('mask each of the web sheet’s build values, each with its own mask', function () {
    const values = Object.values(WEB_SHEET)
    const masks = ABOUT_WEB_GOLDEN.mask.map(mask => mask.text)
    expect(masks).length(values.length)
    // In the sheet's order, the first value a mask finds is its own.
    masks.forEach((mask, index) => {
      expect(matching(mask, values)[0], String(mask)).equals(values[index])
    })
    for (const value of values)
      expect(matching(masks.join('|'), [value]), value).length(1)
    expect(ABOUT_WEB_GOLDEN.mask.every(mask => !('id' in mask))).equals(true)
  })

  it('mask a commit named in full as the branch, from 7 to 40 characters', function () {
    const branch = ABOUT_WEB_GOLDEN.mask[2].text
    for (const hash of ['953e83b', WEB_SHEET.branch])
      expect(new RegExp(branch).test(hash), hash).equals(true)
    for (const other of ['953e83', `${WEB_SHEET.branch}0`, 'develop', 'Close'])
      expect(new RegExp(branch).test(other), other).equals(false)
  })

  it('keep the labels and buttons', function () {
    for (const golden of [ABOUT_WEB_GOLDEN, ABOUT_GOLDEN]) {
      const texts = golden.mask
        .map(mask => ('text' in mask ? mask.text : undefined))
        .filter((text): text is string => text != null)
      expect(matching(texts.join('|'), KEPT)).deep.equals([])
    }
  })
})
