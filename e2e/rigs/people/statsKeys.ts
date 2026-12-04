import { expect } from 'chai'

import type { HarnessContext, WebSession } from '../../core/spec'
import { boxKeyScript, type BoxKind, passed } from './statsKeysLogic'

/** A desktop window and a phone's, as the keys were read at both. */
export const DESKTOP = { width: 1280, height: 1000 }
export const PHONE = { width: 390, height: 844 }

/** The stack's web app, with `role` signed in through its password form. */
export async function signedInBrowser(
  ctx: HarnessContext,
  size: { width: number; height: number },
  role: string
): Promise<WebSession> {
  const session = await ctx.browser(size)
  await session.m.openLink({ link: `${origin(ctx)}/sign-in` })
  await ctx.signIn(role, session.m)
  return session
}

export function origin(ctx: HarnessContext): string {
  return ctx.stack.origin.replace(/\/+$/, '')
}

/**
 * Opens a box score at `route` and reads its key (`boxKeyScript`), then
 * shows it, every table scrolled to its last column, as checkpoint `kind`.
 */
export async function checkBoxKey(
  ctx: HarnessContext,
  session: WebSession,
  kind: BoxKind,
  route: string
): Promise<void> {
  await session.m.openLink({ link: origin(ctx) + route })
  await session.m.assertVisible({ text: '.*Totals.*', timeout: 30000 })
  const result = await session.m.evalBrowserScript({
    script: boxKeyScript(kind)
  })
  await new Promise(resolve => setTimeout(resolve, 1000))
  await ctx.checkpoint(
    `${kind}-key`,
    {
      expect: [{ text: '.*Totals.*' }],
      readBack: async () => {
        expect(passed(result), `${kind}: ${JSON.stringify(result)}`).equals(
          true
        )
      }
    },
    session.m
  )
}
