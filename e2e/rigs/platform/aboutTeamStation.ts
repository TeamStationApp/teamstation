/**
 * The About TeamStation sheet, from the phone header's TeamStation menu, on
 * the apps and on a phone-sized page: where a node administrator finds
 * "Send a test error" and, in the apps, "Test a native crash".
 */

export const SEND_TEST_ERROR = 'Send a test error'
export const TEST_NATIVE_CRASH = 'Test a native crash'

/**
 * Opens the sheet once the home is up. A tap while the home is still
 * loading its teams can be lost, so the menu and the sheet are asked for
 * again, three times in all, until the sheet shows its test error.
 */
export async function openAbout(m: any): Promise<void> {
  await m.assertVisible({ text: '^Account, .+', timeout: 60_000 })
  for (let attempt = 1; ; attempt++) {
    try {
      await m.tapOn({ text: 'TeamStation menu' })
      await m.tapOn({ text: 'About TeamStation', timeout: 15_000 })
      await m.assertVisible({ text: SEND_TEST_ERROR, timeout: 15_000 })
      return
    } catch (error) {
      if (attempt === 3) throw error
    }
  }
}

/**
 * The sheet's golden in the apps leaves out what every build changes: the
 * server it talks to, and the build rows' values (version, number, commit,
 * time).
 */
export const ABOUT_GOLDEN = {
  mask: [
    { id: 'server-origin' },
    { text: '^\\d+(\\.\\d+)+.*$' },
    { text: '^\\d+$' },
    { text: '^[0-9a-f]{6}$' },
    { text: '^\\w{3} \\d{1,2}, \\d{4}.*$' }
  ]
}

/**
 * The sheet's golden on a stack's web page. Each mask must find its one
 * element, and the web sheet differs from the apps': it names its server as
 * plain text (the web has no server control, so no `server-origin`), its
 * build number is the stack's deploy version (the version, then the stack and
 * the commit), and a stack builds a commit, which the Branch row names in
 * full (a hash of 7 to 40 characters).
 */
export const ABOUT_WEB_GOLDEN = {
  mask: [
    { text: '^\\d+(\\.\\d+)+$' },
    { text: '^\\d+(\\.\\d+)+-.+$' },
    { text: '^[0-9a-f]{7,40}$' },
    { text: '^[0-9a-f]{6}$' },
    { text: '^\\w{3} \\d{1,2}, \\d{4}.*$' },
    { text: '^https?://.+$' }
  ]
}
