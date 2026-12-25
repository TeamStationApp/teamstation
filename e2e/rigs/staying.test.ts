import { expect } from 'chai'

import { staying } from './staying'

describe('the rigs’ readers of what stays on the page', function () {
  it('leave out what is inside a view that is leaving', function () {
    expect(staying('.a, [aria-label="Ball"]')).equals(
      ':is(.a, [aria-label="Ball"]):not([aria-hidden="true"], [aria-hidden="true"] *)'
    )
  })
})
