import { writeFile } from 'node:fs/promises'

import type { MaestroDevice } from '../../core/maestro'
import type { ScriptDevice } from '../../core/masonPage'
import type { MotionPage } from '../../core/motion'
import { scriptLiteral } from '../pageScript'

type Browser = ScriptDevice | MaestroDevice
type PicturedBrowser = Browser & Pick<MaestroDevice, 'screenshot'>

/** What `checkMotion` needs of a page, of a Mason browser: each script is sent as source. */
export function motionPage(m: Browser): MotionPage {
  return {
    evaluate: async script => {
      const answer = (await m.evalBrowserScript({
        script: `const value = ${script}; return JSON.stringify({ value: value === undefined ? null : value })`
      })) as { data?: unknown }
      if (typeof answer.data !== 'string')
        throw new Error(`The page answered ${JSON.stringify(answer.data)}`)
      return (JSON.parse(answer.data) as { value: unknown }).value
    }
  }
}

/** The window a strip of a phone-sized page is drawn in: five pictures to a row. */
export const STRIP_WINDOW = { width: 1240, height: 1660 }

/**
 * `motionPage` with the pictures a strip needs, which a Mason browser has no
 * CDP session to take: the page at rest is the device's own screenshot, and
 * the strip is drawn in the browser `drawer` opens, of `STRIP_WINDOW`. It
 * cannot film.
 */
export function picturedPage(
  m: PicturedBrowser,
  drawer: () => Promise<PicturedBrowser>
): MotionPage {
  return {
    ...motionPage(m),
    createCDPSession: async () => ({
      on: () => undefined,
      send: async (method: string) =>
        method === 'Page.captureScreenshot'
          ? { data: Buffer.from(await m.screenshot()).toString('base64') }
          : undefined,
      detach: async () => undefined
    }),
    browser: () => ({
      newPage: async () => {
        const strip = await drawer()
        return {
          setContent: async (html: string) => {
            const rows = html.replace(
              'display:flex',
              'display:flex;flex-wrap:wrap'
            )
            await motionPage(strip).evaluate(
              `(document.documentElement.innerHTML = ${scriptLiteral(rows)}, await Promise.all([...document.images].map(image => image.decode())), true)`
            )
          },
          screenshot: async ({ path }: { path: string }) => {
            await writeFile(path, await strip.screenshot())
          },
          close: async () => undefined
        }
      }
    })
  }
}
