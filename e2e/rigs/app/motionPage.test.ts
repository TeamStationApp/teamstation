import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { motionPage, picturedPage } from './motionPage'

/** A browser that runs a step's script here, and answers `data` instead when given. */
const browser = (data?: unknown): Parameters<typeof motionPage>[0] => ({
  evalBrowserScript: async ({ script }: { script: string }) => ({
    // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
    data: data ?? (new Function(script)() as unknown)
  })
})

describe('the motion check’s page of a Mason browser', function () {
  it('answers what a script is, null for one with no value', async function () {
    const page = motionPage(browser())
    expect(await page.evaluate('({ a: [1, 2] })')).deep.equals({ a: [1, 2] })
    expect(await page.evaluate('undefined')).equals(null)
  })

  it('says what the page answered when that is no script’s value', async function () {
    let error: unknown
    await motionPage(browser(7))
      .evaluate('1')
      .catch((caught: unknown) => {
        error = caught
      })
    expect(String(error)).includes('The page answered 7')
  })

  it('pictures the page at rest, and draws a strip in another browser', async function () {
    const scripts: string[] = []
    const page = picturedPage(
      { ...browser(), screenshot: async () => new Uint8Array([1, 2, 3]) },
      async () => ({
        evalBrowserScript: async ({ script }) => {
          scripts.push(script)
          return { data: '{"value":true}' }
        },
        screenshot: async () => new Uint8Array([4, 5])
      })
    )
    const cdp = await page.createCDPSession!()
    expect(
      await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 70 })
    ).deep.equals({ data: 'AQID' })
    expect(await cdp.send('Page.stopScreencast')).equals(undefined)
    const strip = await page.browser!().newPage()
    await strip.setContent('<div style="display:flex">one</div>')
    const dir = await mkdtemp(join(tmpdir(), 'strip-'))
    const path = join(dir, 'strip.png')
    await strip.screenshot({ path, fullPage: true })
    await strip.close()
    expect(scripts.join()).includes('display:flex;flex-wrap:wrap')
    expect([...(await readFile(path))]).deep.equals([4, 5])
    await rm(dir, { recursive: true })
  })
})
