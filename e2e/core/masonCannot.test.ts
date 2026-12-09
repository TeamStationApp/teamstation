import { expect } from 'chai'
import { describe, it } from 'mocha'

import { masonCannot } from './masonCannot'

describe('masonCannot: whether Mason lacks a command', function () {
  it("reads Mason's UNSUPPORTED code on the error or leading its message", function () {
    const coded = Object.assign(new Error('nope'), { code: 'UNSUPPORTED' })
    expect(masonCannot(coded)).equals(true)
    expect(masonCannot('UNSUPPORTED: memory sampling on tvOS')).equals(true)
    expect(
      masonCannot(new Error('UNSUPPORTED: memory sampling on tvOS'))
    ).equals(true)
    // Inside the message it counts only when it names a command the helper sent.
    const late = new Error('stopSampler failed: UNSUPPORTED kind')
    expect(masonCannot(late, { commands: ['stopSampler'] })).equals(true)
    expect(masonCannot(late, { commands: ['startSampler'] })).equals(false)
    expect(masonCannot(late)).equals(false)
  })

  it('reads an unknown command or step only when it is the one the helper sent', function () {
    for (const [said, sent] of [
      ['unknown command: startSampler', 'startSampler'],
      ['Unknown step "holdAndTap"', 'holdAndTap'],
      ['unknown step holdAndTap', 'holdAndTap'],
      ['no such command: setTrafficShape', 'setTrafficShape']
    ] as const) {
      expect(masonCannot(new Error(said), { commands: [sent] }), said).equals(
        true
      )
      expect(masonCannot(said, { commands: [sent] }), said).equals(true)
      // Without the command named, or naming another one, it is not a gap.
      expect(masonCannot(new Error(said)), said).equals(false)
      expect(
        masonCannot(new Error(said), { commands: ['pointerDown'] }),
        said
      ).equals(false)
    }
    // A command whose name only begins like the one sent is another command.
    expect(
      masonCannot(new Error('unknown command: startSamplerV2'), {
        commands: ['startSampler']
      })
    ).equals(false)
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

  it("adds a helper's own wording", function () {
    const shaper = new Error('no traffic shaper is configured for iphone-1')
    expect(masonCannot(shaper)).equals(false)
    expect(
      masonCannot(shaper, { also: [/no traffic shaper is configured/] })
    ).equals(true)
  })

  it('leaves a real failure that says "not supported" or "unsupported" a failure', function () {
    const shaping = {
      commands: ['setTrafficShape', 'resetTrafficShape'],
      also: [/no traffic shaper is configured/]
    }
    for (const [failure, options] of [
      [
        new Error('setTrafficShape: Operation not supported on socket'),
        shaping
      ],
      [new Error('Operation not supported on socket'), shaping],
      [
        new Error('holdAndTap failed: tap point is not supported while locked'),
        { commands: ['holdAndTap'] }
      ],
      [
        new Error('step swipe is unsupported here'),
        { commands: ['holdAndTap'] }
      ],
      [
        new Error('startSampler: sampling interval 5 ms is not supported'),
        { commands: ['startSampler', 'stopSampler'] }
      ]
    ] as const)
      expect(masonCannot(failure, options), failure.message).equals(false)
  })

  it('leaves a call that failed a failure', function () {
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
