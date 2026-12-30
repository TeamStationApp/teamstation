import { JSDOM } from 'jsdom'

import { masonPage } from '../../core/masonPage'
import { networkLog } from '../../core/networkLog'
import type { WebSession } from '../../core/spec'

/**
 * A mesh browser's session for the rigs' unit tests: every Mason step is
 * recorded, a resize among them, a script runs in a DOM of its own, and the
 * puppeteer page throws as the harness's does, so a rig that reads one fails.
 */
export interface FakeMason {
  session: WebSession
  m: any
  dom: JSDOM
  /** The window the scripts run in. */
  window: Record<string, any>
  steps: Array<[string, any]>
}

export function fakeMason(html = ''): FakeMason {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`, {
    url: 'https://stack.example.test/games/G/score',
    runScripts: 'outside-only',
    pretendToBeVisual: true
  })
  const window = dom.window as unknown as Record<string, any>
  const steps: FakeMason['steps'] = []
  const kept: Record<string, string> = {}
  const target: Record<string, any> = {}
  const m: any = new Proxy(target, {
    get: (_target, name) => {
      if (typeof name !== 'string' || name === 'then') return undefined
      if (name === 'vars') return async () => ({ ...kept })
      return async (options: any) => {
        steps.push([name, options])
        if (name === 'getConsoleLogs') return { data: '[]' }
        if (name !== 'evalBrowserScript') return undefined
        const data = await window.eval(`(async () => { ${options.script} })()`)
        if (options.output != null) kept[options.output] = data
        return { data }
      }
    }
  })
  const session = {
    m,
    web: masonPage(m),
    network: networkLog(m, { bodies: true }),
    get page(): WebSession['page'] {
      throw new Error('the rig read the puppeteer page')
    },
    deviceClass: 'web-mesh',
    resize: async (size: { width: number; height: number }) => {
      steps.push(['resize', size])
      window.innerWidth = size.width
      window.innerHeight = size.height
    },
    close: async () => {
      steps.push(['close', undefined])
    }
  }
  return { session, m, dom, window, steps }
}
