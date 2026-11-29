import { expect } from 'chai'
import { describe, it } from 'mocha'

import { surfaceOf } from './checkpoint'

describe('a checkpoint’s own surface', function () {
  it('judges a phone beside a desktop browser as the app, and the browser as the page', function () {
    expect(surfaceOf({ deviceClass: 'android-phone' }, 'web-chromium')).equals(
      'android-app'
    )
    expect(surfaceOf({ deviceClass: 'ios-phone' }, 'web-chromium')).equals(
      'ios-app'
    )
    expect(surfaceOf({ deviceClass: 'ipad' }, 'web-chromium')).equals('ios-app')
    // At run time a device's class is its goldens class.
    expect(
      surfaceOf({ deviceClass: 'ios-device-393x852-27' }, 'web-chromium')
    ).equals('ios-app')
    expect(
      surfaceOf({ deviceClass: 'android-device-412x915-16' }, 'web-chromium')
    ).equals('android-app')
    expect(
      surfaceOf({ deviceClass: 'chromium-1280x800' }, 'web-chromium')
    ).equals('web-chromium')
  })

  it('leaves a phone browser’s surface and an app’s surface as they are', function () {
    expect(surfaceOf({ deviceClass: 'ios-phone' }, 'web-safari-ios')).equals(
      'web-safari-ios'
    )
    expect(
      surfaceOf({ deviceClass: 'android-phone' }, 'web-chrome-android')
    ).equals('web-chrome-android')
    expect(surfaceOf({ deviceClass: 'android-phone' }, 'android-app')).equals(
      'android-app'
    )
  })
})
