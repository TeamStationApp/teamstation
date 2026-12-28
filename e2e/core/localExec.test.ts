import { expect } from 'chai'
import { describe, it } from 'mocha'

import { THIS_MACHINE } from './localExec'

describe('the machine a run is on', function () {
  it('gives its load and its cores', function () {
    expect(THIS_MACHINE.cores).greaterThan(0)
    expect(THIS_MACHINE.load()).a('number')
  })
})
