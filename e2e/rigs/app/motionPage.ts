import { readFile, writeFile } from 'node:fs/promises'

import type { MaestroDevice } from '../../core/maestro'
import type { ScriptDevice } from '../../core/masonPage'
import {
  checkMotion,
  type CheckOptions,
  drawnFrames,
  MotionError,
  type MotionPage,
  type MotionReport,
  type MotionSamples
} from '../../core/motion'
import { scriptLiteral } from '../pageScript'

type Browser = ScriptDevice | MaestroDevice
export type PicturedBrowser = Browser & Pick<MaestroDevice, 'screenshot'>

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

/** The one thing of a CDP session a motion check's pictures need: the page's screenshot, which `shot` takes. */
function photographed(
  shot: () => Promise<Uint8Array>
): NonNullable<MotionPage['createCDPSession']> {
  return async () => ({
    on: () => undefined,
    send: async (method: string) =>
      method === 'Page.captureScreenshot'
        ? { data: Buffer.from(await shot()).toString('base64') }
        : undefined,
    detach: async () => undefined
  })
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
    createCDPSession: photographed(async () => await m.screenshot()),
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

const escaped = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;')

/** A device's screenshot of the page at rest, or a cell that says there is none. */
function restCell(shot: Uint8Array | undefined, when: string): string {
  const caption = `screenshot, at rest ${when}`
  return shot === undefined
    ? `<figure><figcaption>${caption}: none could be taken</figcaption></figure>`
    : `<figure><img src="data:image/png;base64,${Buffer.from(shot).toString('base64')}"><figcaption>${caption}</figcaption></figure>`
}

/**
 * `checkMotion` on a Mason browser, its strip kept as a page of pictures:
 * `<report name>-strip.html` beside the report holds the page at rest before
 * the change, the frames drawn from its samples, and the page at rest after
 * it. Writing it opens no browser and takes no focus from the page checked.
 * Each frame is read as it is painted, and none is filmed: a Mason browser
 * has no screencast.
 */
export async function checkPictured(
  m: PicturedBrowser,
  label: string,
  act: () => Promise<unknown>,
  options: CheckOptions
): Promise<MotionReport> {
  // `checkMotion` asks for two, before the change and after it. One that
  // fails keeps its place.
  const shots: Array<Uint8Array | undefined> = []
  const page: MotionPage = {
    ...motionPage(m),
    createCDPSession: photographed(async () => {
      const at = shots.push(undefined) - 1
      const shot = await m.screenshot()
      shots[at] = shot
      return shot
    })
  }
  const report = await checkMotion(page, label, act, {
    ...options,
    painted: true,
    film: false,
    // Thrown below, once the strip is written.
    strict: false
  })
  const flagged = report.flags.length > 0
  if (options.strip !== false && (flagged || options.stripAlways === true)) {
    const { samples } = JSON.parse(await readFile(report.report, 'utf8')) as {
      samples: MotionSamples
    }
    const width = samples.viewport.width > 600 ? 480 : 240
    const cells = [
      restCell(shots[0], 'before'),
      ...drawnFrames(samples, report.flags),
      restCell(shots[1], 'after')
    ]
    report.strip = report.report.replace(/\.json$/, '-strip.html')
    await writeFile(
      report.strip,
      `<!doctype html><html><head><meta charset="utf-8"><title>${escaped(label)}</title><style>body{margin:0;font:12px sans-serif;background:#fff}figure{margin:0}img,svg{display:block;width:${width}px;border:1px solid #888}</style></head><body><div style="padding:4px">${escaped(label)}</div><div style="display:flex;flex-wrap:wrap;gap:4px;align-items:flex-start">${cells.join('')}</div></body></html>\n`
    )
  }
  if (options.strict === true && flagged) throw new MotionError(report)
  return report
}
