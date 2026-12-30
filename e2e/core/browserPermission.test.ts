import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  browserPermissions,
  checkPermission,
  type PermissionBrowser,
  setBrowserPermission
} from './browserPermission'
import { BlockedError, HarnessError } from './result'
import type { Surface, WebSession } from './spec'

/** A browser that records each `Browser.setPermission` it is sent. */
function fakeBrowser(name: string, sent: string[]): PermissionBrowser {
  return {
    setPermission: async (origin, ...permissions) => {
      for (const { permission, state } of permissions) {
        sent.push(`${name} ${origin} ${permission.name} ${state}`)
      }
    }
  }
}

function fakeSession(name: string): WebSession {
  // Never read: permissions go to the browser, not the page.
  const page = {} as unknown as WebSession['page']
  return {
    m: { name },
    page,
    // Never read either: no page is read here.
    web: {} as unknown as WebSession['web'],
    network: {} as unknown as WebSession['network'],
    deviceClass: 'chromium-390x844-153',
    resize: async () => undefined,
    close: async () => undefined
  }
}

function runOn(surface: Surface): {
  permissions: ReturnType<typeof browserPermissions>
  degraded: string[]
} {
  const degraded: string[] = []
  const permissions = browserPermissions({
    surface,
    origin: 'https://e2e-03.example.test/',
    degrade: reason => {
      degraded.push(reason)
    }
  })
  return { permissions, degraded }
}

describe('ctx.browserPermission', function () {
  it('sends CDP Browser.setPermission for the origin alone, each setting as asked', async function () {
    const sent: string[] = []
    const browser = fakeBrowser('a', sent)
    for (const setting of ['granted', 'denied', 'prompt'] as const) {
      await setBrowserPermission(
        browser,
        'https://e2e-03.example.test/games/1?x=1',
        'notifications',
        setting
      )
    }
    expect(sent).deep.equals([
      'a https://e2e-03.example.test notifications granted',
      'a https://e2e-03.example.test notifications denied',
      'a https://e2e-03.example.test notifications prompt'
    ])
  })

  it('refuses a permission or a setting it does not know, as a harness error', function () {
    expect(() => {
      checkPermission('geolocation', 'granted')
    })
      .throws(HarnessError)
      .with.property('message')
      .that.equals(
        'ctx.browserPermission sets notifications, not "geolocation"'
      )
    expect(() => {
      checkPermission('notifications', 'default')
    })
      .throws(HarnessError)
      .with.property('message')
      .that.equals(
        'a browser permission is granted, denied, prompt, not "default"'
      )
  })

  it('on web-chromium sets every open browser and each one opened later, before its first page', async function () {
    const sent: string[] = []
    const { permissions, degraded } = runOn('web-chromium')
    // Set before any browser is open: it stands for the ones to come.
    expect(await permissions.set('notifications', 'denied')).equals(true)
    expect(sent).deep.equals([])
    const first = fakeSession('first')
    await permissions.opened(first, fakeBrowser('first', sent))
    expect(sent).deep.equals([
      'first https://e2e-03.example.test notifications denied'
    ])
    await permissions.opened(fakeSession('second'), fakeBrowser('second', sent))
    sent.length = 0
    expect(await permissions.set('notifications', 'granted')).equals(true)
    expect(sent).deep.equals([
      'first https://e2e-03.example.test notifications granted',
      'second https://e2e-03.example.test notifications granted'
    ])
    // A closed browser is set no more.
    permissions.closed(first.m)
    sent.length = 0
    await permissions.set('notifications', 'prompt')
    expect(sent).deep.equals([
      'second https://e2e-03.example.test notifications prompt'
    ])
    expect(degraded).deep.equals([])
  })

  it('given `on`, sets that browser alone, by its session or its m, and does not stand for later ones', async function () {
    const sent: string[] = []
    const { permissions } = runOn('web-chromium')
    const a = fakeSession('a')
    const b = fakeSession('b')
    await permissions.opened(a, fakeBrowser('a', sent))
    await permissions.opened(b, fakeBrowser('b', sent))
    expect(await permissions.set('notifications', 'granted', { on: a })).equals(
      true
    )
    expect(
      await permissions.set('notifications', 'denied', { on: b.m })
    ).equals(true)
    await permissions.opened(fakeSession('c'), fakeBrowser('c', sent))
    expect(sent).deep.equals([
      'a https://e2e-03.example.test notifications granted',
      'b https://e2e-03.example.test notifications denied'
    ])
    const error = await permissions
      .set('notifications', 'granted', { on: { name: 'a phone' } })
      .catch((caught: unknown) => caught)
    expect(error).instanceOf(HarnessError)
    expect((error as Error).message).equals(
      'ctx.browserPermission: `on` is not an open browser ctx.browser returned'
    )
  })

  it('on a phone surface sets a Chromium ctx.browser opened beside it, given as `on`', async function () {
    const sent: string[] = []
    const { permissions } = runOn('ios-app')
    const web = fakeSession('mac')
    await permissions.opened(web, fakeBrowser('mac', sent))
    expect(
      await permissions.set('notifications', 'granted', { on: web })
    ).equals(true)
    expect(sent).deep.equals([
      'mac https://e2e-03.example.test notifications granted'
    ])
  })

  for (const surface of [
    'web-safari-ios',
    'web-chrome-android',
    'ios-app',
    'android-app'
  ] as const) {
    it(`blocks on ${surface}, naming it, and only degrades when optional`, async function () {
      const sent: string[] = []
      const { permissions, degraded } = runOn(surface)
      await permissions.opened(fakeSession('mac'), fakeBrowser('mac', sent))
      const reason = `notification permission is not settable on ${surface}`
      for (const on of [undefined, { name: 'phone' }]) {
        const error = await permissions
          .set('notifications', 'denied', on == null ? {} : { on })
          .catch((caught: unknown) => caught)
        expect(error).instanceOf(BlockedError)
        expect((error as Error).message).equals(reason)
      }
      expect(
        await permissions.set('notifications', 'denied', { optional: true })
      ).equals(false)
      expect(degraded).deep.equals([reason])
      // The Chromium beside it is not the surface's browser: left alone.
      expect(sent).deep.equals([])
    })
  }
})
