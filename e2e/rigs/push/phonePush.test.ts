import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { CapturedPush } from './captured'
import { messageOf } from './phonePush'

describe('a phone push', function () {
  it("answers the message the server built for the push's sender", function () {
    const body = { aps: { alert: { body: 'hello' } }, t: 'chat' }
    const message = {
      platform: 'ios',
      pushType: 'alert',
      priority: 10,
      payload: body
    }
    const push: CapturedPush = {
      at: 1,
      via: 'apns',
      to: 'token',
      registrationId: 'a',
      payload: body,
      message
    }
    expect(messageOf(push)).deep.equals(message)
    expect(messageOf({ ...push, message: undefined })).deep.equals({})
  })
})
