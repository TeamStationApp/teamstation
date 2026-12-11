import { expect } from 'chai'
import { describe, it } from 'mocha'

import { tapPoint } from './tapPoint'

describe('tapPoint', function () {
  it('is the point form the device driver acts on, in whole pixels', function () {
    expect(tapPoint({ x: 12, y: 340 })).deep.equals({ point: '12,340' })
    expect(tapPoint({ x: 12.4, y: 339.5 })).deep.equals({ point: '12,340' })
  })
})
