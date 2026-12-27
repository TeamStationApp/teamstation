import type { MasonPage } from '../../core/masonPage'

/** An answer of the app's own origin that loads none of its code. */
const PLAIN = '/api/v1/health'

/** Runs in a page of the app's origin that is not the app's. */
export async function loadReduced(path: string): Promise<void> {
  const { prototype } = MediaQueryList
  const real = Object.getOwnPropertyDescriptor(prototype, 'matches')!
  Object.defineProperty(prototype, 'matches', {
    configurable: true,
    get(this: MediaQueryList): boolean {
      return /prefers-reduced-motion:\s*reduce/.test(this.media)
        ? true
        : Boolean(real.get!.call(this))
    }
  })
  const html = await (await fetch(path)).text()
  history.replaceState(null, '', path)
  document.open()
  document.write(html)
  document.close()
}

/**
 * Opens the app at `path` as a reader who asked for Reduce Motion has it. A
 * Mason browser cannot emulate the preference (mason#79) nor run a script
 * before a page (mason#80), and the app asks for it as its code loads. So the
 * browser stands on the API's `/health` first, which has no code of the app, is told
 * what to answer there, and the app's own page is written into it. It lasts
 * until the next navigation.
 */
export async function openReduced(
  m: { openLink: (step: { link: string }) => Promise<unknown> },
  web: MasonPage,
  origin: string,
  path: string
): Promise<void> {
  await m.openLink({ link: `${origin}${PLAIN}` })
  await web.waitFor((plain: string) => location.pathname === plain, {}, PLAIN)
  await web.evaluate(loadReduced, path)
}
