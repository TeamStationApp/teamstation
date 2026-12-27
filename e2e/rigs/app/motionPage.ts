import type { MaestroDevice } from '../../core/maestro'
import type { ScriptDevice } from '../../core/masonPage'
import type { MotionPage } from '../../core/motion'

/** What `checkMotion` needs of a page, of a Mason browser: each script is sent as source. */
export function motionPage(m: ScriptDevice | MaestroDevice): MotionPage {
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
