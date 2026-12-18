import assert from 'node:assert/strict'

import { describe, it } from 'mocha'

import { disabledOn, issueLabel } from '../../core/spec'
import { SAFARI_SEEK_HELD } from './knownAppBugs'

describe('phone-playback known app bugs', () => {
  it('switches the Safari seek hold off in Safari only, under #242', () => {
    assert.equal(issueLabel(SAFARI_SEEK_HELD.issue), '#242')
    assert.equal(disabledOn(SAFARI_SEEK_HELD, 'web-safari-ios'), true)
    assert.equal(disabledOn(SAFARI_SEEK_HELD, 'ios-app'), false)
    assert.equal(disabledOn(SAFARI_SEEK_HELD, 'android-app'), false)
  })
})
