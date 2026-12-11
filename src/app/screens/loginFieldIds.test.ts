import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  LOGIN_EMAIL_ID,
  LOGIN_PASSWORD_ID,
  loginFieldTestId
} from './loginFieldIds'

describe('the sign-in form’s field ids', function () {
  it('gives both fields their ids on iOS as on Android, for a tap that finds the field itself', function () {
    for (const os of ['ios', 'android']) {
      expect(loginFieldTestId(LOGIN_EMAIL_ID, os), os).equals('login-email')
      expect(loginFieldTestId(LOGIN_PASSWORD_ID, os), os).equals(
        'login-password'
      )
    }
  })

  it('leaves the web’s fields without one, found by their labels', function () {
    expect(loginFieldTestId(LOGIN_EMAIL_ID, 'web')).equals(undefined)
    expect(loginFieldTestId(LOGIN_PASSWORD_ID, 'web')).equals(undefined)
  })
})
