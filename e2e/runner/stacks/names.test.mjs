import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  BROWSER_PREFIX,
  browserDropletName,
  BUCKET_MAX,
  ID,
  LABEL_MAX,
  labelFromBranch,
  labelOf,
  parseId,
  STACK_PREFIX,
  stackId,
  stampIn
} from './names.mjs'

const STAMP = '20261126-061940'

describe('stack and droplet names', () => {
  it('turns text into a kebab-case label of [a-z0-9-]', () => {
    assert.equal(labelOf('improveScoring'), 'improve-scoring')
    assert.equal(labelOf('e2eInfraSplit'), 'e2e-infra-split')
    assert.equal(labelOf('HTTPServerFix'), 'http-server-fix')
    assert.equal(labelOf('  Fix: the__Big   bug!! '), 'fix-the-big-bug')
    assert.equal(labelOf('déjà-vu'), 'd-j-vu')
    assert.equal(labelOf('---'), '')
    assert.equal(labelOf(undefined), '')
    for (const text of ['improveScoring', 'A/B_c.d', 'x'.repeat(50)])
      assert.match(labelOf(text), /^[a-z0-9-]*$/)
  })

  it('cuts a label to 30 characters, never ending in a hyphen', () => {
    assert.equal(LABEL_MAX, 30)
    assert.equal(labelOf('a'.repeat(40)), 'a'.repeat(30))
    // The 30th character would be the hyphen between words: it goes.
    const cut = labelOf(`${'a'.repeat(29)}Bcd`)
    assert.equal(cut, 'a'.repeat(29))
    assert.ok(labelOf('someVeryLongBranchNameThatGoesOnAndOn').length <= 30)
    assert.doesNotMatch(labelOf('someVeryLongBranchNameThatGoesOnAndOn'), /-$/)
  })

  it('takes the default label from a branch, without its owner prefix', () => {
    assert.equal(labelFromBranch('paul/improveScoring'), 'improve-scoring')
    assert.equal(labelFromBranch('paul/e2eInfraSplit'), 'e2e-infra-split')
    assert.equal(labelFromBranch('develop'), 'develop')
    assert.equal(labelFromBranch('team/feature/subPart'), 'feature-sub-part')
    assert.equal(labelFromBranch(''), '')
  })

  it('makes a labelled id, or the old form with no label', () => {
    assert.equal(
      stackId('improve-scoring', STAMP),
      'e2e-stack-improve-scoring-20261126-061940'
    )
    assert.equal(
      stackId('improveScoring', STAMP),
      'e2e-stack-improve-scoring-20261126-061940'
    )
    assert.equal(stackId(undefined, STAMP), `e2e-stack-${STAMP}`)
    assert.equal(stackId('', STAMP), `e2e-stack-${STAMP}`)
    assert.equal(stackId('!!', STAMP), `e2e-stack-${STAMP}`)
  })

  it('parses both id forms, reading the stamp from the end', () => {
    assert.deepEqual(parseId('e2e-stack-improve-scoring-20261126-061940'), {
      label: 'improve-scoring',
      stamp: STAMP
    })
    assert.deepEqual(parseId(`e2e-stack-${STAMP}`), {
      label: undefined,
      stamp: STAMP
    })
    // A label with digits, even a date-like one, still leaves the last stamp as the stamp.
    assert.deepEqual(parseId(`e2e-stack-m3-20261101-${STAMP}`), {
      label: 'm3-20261101',
      stamp: STAMP
    })
    for (const bad of [
      'e2e-stack-',
      'e2e-stack-Upper-20261126-061940',
      'e2e-stack--x-20261126-061940',
      'e2e-stack-x-20261126-06194',
      'stress-20261126-061940',
      `e2e-stack-${'a'.repeat(31)}-${STAMP}`
    ]) {
      assert.equal(parseId(bad), undefined, bad)
      assert.equal(ID.test(bad), false, bad)
    }
    assert.ok(ID.test(stackId('a'.repeat(30), STAMP)))
  })

  it('reads the stamp of any resource of a stack, labelled or not, suffix and all', () => {
    assert.equal(stampIn(`e2e-stack-${STAMP}`), STAMP)
    assert.equal(stampIn(`e2e-stack-${STAMP}-pub`), STAMP)
    assert.equal(stampIn(`e2e-stack-improve-scoring-${STAMP}-admin-up`), STAMP)
    assert.equal(stampIn(`e2e-stack-improve-scoring-${STAMP}`), STAMP)
    assert.equal(stampIn('e2e-stack-20261126-0619401'), undefined)
    assert.equal(stampIn('teamstation-daily-20261126-061940'), undefined)
  })

  it('keeps the longest label inside a Space bucket name of 63 lowercase characters', () => {
    const id = stackId('z'.repeat(LABEL_MAX), STAMP)
    assert.equal(id.length, STACK_PREFIX.length + LABEL_MAX + 1 + STAMP.length)
    assert.ok(id.length <= BUCKET_MAX)
    assert.equal(BUCKET_MAX, 63)
    assert.match(id, /^[a-z0-9-]{3,63}$/)
    assert.equal(
      stackId(`${'Long'.repeat(20)}Branch`, STAMP).length <= BUCKET_MAX,
      true
    )
  })

  it('names a browser droplet for its label, stamp and number', () => {
    assert.equal(
      browserDropletName('improve-scoring', STAMP, 1),
      `${BROWSER_PREFIX}improve-scoring-${STAMP}-01`
    )
    assert.equal(browserDropletName('', STAMP, 12), `e2e-browser-${STAMP}-12`)
  })
})
