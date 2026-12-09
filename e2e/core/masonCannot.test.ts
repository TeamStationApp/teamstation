import { expect } from 'chai'
import { describe, it } from 'mocha'

import { masonCannot } from './masonCannot'

describe('masonCannot: whether Mason lacks a command', function () {
  it('reads each wording Mason uses for a command it does not have', function () {
    const coded = Object.assign(new Error('nope'), { code: 'UNSUPPORTED' })
    expect(masonCannot(coded)).equals(true)
    for (const said of [
      'UNSUPPORTED: memory sampling on tvOS',
      'step swipe is unsupported here',
      'unknown command: startSampler',
      'Unknown step "holdAndTap"',
      'memory sampling is not supported on this device',
      'no such command: setTrafficShape'
    ]) {
      expect(masonCannot(new Error(said)), said).equals(true)
      expect(masonCannot(said), said).equals(true)
    }
  })

  it('counts a client without the named command as Mason lacking it, and no other TypeError', function () {
    const missing = new TypeError('device.startSampler is not a function')
    expect(masonCannot(missing, { commands: ['startSampler'] })).equals(true)
    expect(masonCannot(missing)).equals(false)
    expect(masonCannot(missing, { commands: ['stopSampler'] })).equals(false)
    // The same words outside a TypeError are a harness break.
    expect(
      masonCannot(new Error('device.startSampler is not a function'), {
        commands: ['startSampler']
      })
    ).equals(false)
  })

  it("adds a helper's own wording, and leaves a call that failed a failure", function () {
    const shaper = new Error('no traffic shaper is configured for iphone-1')
    expect(masonCannot(shaper)).equals(false)
    expect(
      masonCannot(shaper, { also: [/no traffic shaper is configured/] })
    ).equals(true)
    for (const failure of [
      new Error('the device is offline'),
      new Error('swipe timed out after 30000 ms'),
      { code: 'TIMEOUT' },
      null,
      undefined
    ])
      expect(masonCannot(failure)).equals(false)
  })
})
