import { BlockedError, HarnessError } from './result'
import type {
  BrowserPermission,
  PermissionOptions,
  PermissionSetting,
  Surface,
  WebSession
} from './spec'

/** What a message calls each permission `ctx.browserPermission` sets. */
export const BROWSER_PERMISSIONS: Record<BrowserPermission, string> = {
  notifications: 'notification'
}

export const PERMISSION_SETTINGS: readonly PermissionSetting[] = [
  'granted',
  'denied',
  'prompt'
]

/**
 * The browser a permission is set on: Puppeteer's `Browser.setPermission`,
 * which sends CDP `Browser.setPermission` on the connection the harness
 * already holds to the Chromium maestro-d started. A unit test stands in.
 */
export interface PermissionBrowser {
  setPermission: (
    origin: string,
    ...permissions: Array<{
      permission: { name: string }
      state: PermissionSetting
    }>
  ) => Promise<void>
}

/** Refuses a permission or setting `ctx.browserPermission` does not know: a spec's mistake. */
export function checkPermission(
  permission: string,
  setting: string
): asserts permission is BrowserPermission {
  if (!Object.hasOwn(BROWSER_PERMISSIONS, permission)) {
    throw new HarnessError(
      `ctx.browserPermission sets ${Object.keys(BROWSER_PERMISSIONS).join(', ')}, not "${permission}"`
    )
  }
  if (!(PERMISSION_SETTINGS as readonly string[]).includes(setting)) {
    throw new HarnessError(
      `a browser permission is ${PERMISSION_SETTINGS.join(', ')}, not "${setting}"`
    )
  }
}

/**
 * Sets `permission` for `origin` alone, as a person's answer to the
 * browser's question would: `prompt` is the question not yet answered.
 * Chromium applies it to the pages already open as well as later ones, and a
 * `notifications` setting answers `push` (`userVisibleOnly`) too.
 */
export async function setBrowserPermission(
  browser: PermissionBrowser,
  origin: string,
  permission: BrowserPermission,
  setting: PermissionSetting
): Promise<void> {
  checkPermission(permission, setting)
  await browser.setPermission(new URL(origin).origin, {
    permission: { name: permission },
    state: setting
  })
}

/** What `ctx.browserPermission` keeps for one run. */
export interface BrowserPermissions {
  /** A browser `ctx.browser` just opened: it takes every standing setting before any page. */
  opened: (session: WebSession, browser: PermissionBrowser) => Promise<void>
  /** A browser closed, by its maestro-d device: nothing is set on it again. */
  closed: (m: unknown) => void
  set: (
    permission: BrowserPermission,
    setting: PermissionSetting,
    options?: PermissionOptions
  ) => Promise<boolean>
}

/**
 * `ctx.browserPermission` for a run on `surface`, setting permissions for
 * the stack's `origin`.
 *
 * Given `on`, a browser `ctx.browser` returned (or its `m`), the setting
 * goes to that browser alone, whatever the surface. Without `on`, it goes
 * to the surface's own browser: on `web-chromium`, every browser
 * `ctx.browser` has opened and every one it opens later in the scenario.
 *
 * Anywhere else (Safari on an iPhone, Chrome on an Android phone, an app)
 * nothing can set it: the run is blocked, naming the surface
 * ("notification permission is not settable on web-safari-ios"), or, with
 * `optional`, the run is degraded with that reason and the call answers
 * false.
 */
export function browserPermissions(run: {
  surface: Surface
  origin: string
  degrade: (reason: string) => void
}): BrowserPermissions {
  const open: Array<{ session: WebSession; browser: PermissionBrowser }> = []
  const standing = new Map<BrowserPermission, PermissionSetting>()
  const apply = async (
    browser: PermissionBrowser,
    permission: BrowserPermission,
    setting: PermissionSetting
  ): Promise<void> => {
    await setBrowserPermission(browser, run.origin, permission, setting)
  }
  return {
    opened: async (session, browser) => {
      for (const [permission, setting] of standing) {
        await apply(browser, permission, setting)
      }
      open.push({ session, browser })
    },
    closed: m => {
      const at = open.findIndex(row => row.session.m === m)
      if (at >= 0) open.splice(at, 1)
    },
    set: async (permission, setting, options = {}) => {
      checkPermission(permission, setting)
      const { on } = options
      if (on != null) {
        const target = open.find(
          row => row.session === on || row.session.m === on
        )
        if (target != null) {
          await apply(target.browser, permission, setting)
          return true
        }
        if (run.surface === 'web-chromium') {
          throw new HarnessError(
            'ctx.browserPermission: `on` is not an open browser ctx.browser returned'
          )
        }
      } else if (run.surface === 'web-chromium') {
        standing.set(permission, setting)
        for (const row of open) await apply(row.browser, permission, setting)
        return true
      }
      const reason = `${BROWSER_PERMISSIONS[permission]} permission is not settable on ${run.surface}`
      if (options.optional !== true) throw new BlockedError(reason)
      run.degrade(reason)
      return false
    }
  }
}
