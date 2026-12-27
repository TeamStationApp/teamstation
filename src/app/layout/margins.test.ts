import { expect } from 'chai'
import { describe, it } from 'mocha'

import { tsDark } from '../theme/tsDark'
import { cardGapRem, edgeMarginRem } from './margins'

describe('margins', function () {
  it('widens a step above a phone', function () {
    expect(edgeMarginRem(tsDark, 'phone')).is.lessThan(
      edgeMarginRem(tsDark, 'tablet')
    )
  })

  it('gives a tablet and a desktop the same margin', function () {
    expect(edgeMarginRem(tsDark, 'tablet')).equals(
      edgeMarginRem(tsDark, 'desktop')
    )
  })

  it('leaves a phone’s side margin between cards, and the column’s space in a wider window', function () {
    expect(tsDark.rem(cardGapRem(tsDark, 'phone'))).equals(16)
    expect(cardGapRem(tsDark, 'phone')).equals(edgeMarginRem(tsDark, 'phone'))
    expect(cardGapRem(tsDark, 'desktop')).equals(tsDark.spaceLgRem)
  })

  it('is wide enough to read as a margin rather than a mistake', function () {
    // The header used to carry `spaceSm` while the cards carried this, which
    // is what made the mark sit half as far in as the card below it.
    expect(edgeMarginRem(tsDark, 'phone')).is.greaterThan(tsDark.spaceSmRem)
  })
})
