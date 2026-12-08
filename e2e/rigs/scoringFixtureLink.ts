import { setTimeout as pause } from 'node:timers/promises'

import { requireDropletHandle } from '../core/dropletStack'
import { type MachineRemote, machineRemote } from '../core/machine'
import type { E2eContext } from '../core/spec'

export class FixtureEmailRateLimit extends Error {}

/**
 * The isolated server delivers its fresh fixture accounts' sign-in links to
 * its log, read over mason ssh. `deps` are seams for tests: `remoteFor` the
 * machine's remote, `fetch` what asks for the link, and `pauseMs` the wait
 * between reads of the log (300 ms).
 */
export async function scoringFixtureLink(
  ctx: E2eContext,
  email: string,
  platform: 'ios' | 'android' | 'web',
  deps: {
    remoteFor?: (machine: string) => MachineRemote
    fetch?: typeof fetch
    pauseMs?: number
  } = {}
): Promise<string> {
  if (ctx.stack.attached == null)
    throw new Error('Fixture sign-in needs an isolated stack')
  const stack = requireDropletHandle(ctx.stack.attached)
  if (
    !/^[A-Za-z0-9_.+@-]+$/.test(email) ||
    !/^[/A-Za-z0-9_.-]+$/.test(stack.serverLog)
  )
    throw new Error('Invalid fixture mailbox or log path')
  const sent = await (deps.fetch ?? fetch)(stack.api + '/auth/email-code', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, origin: platform })
  })
  if (sent.status === 429)
    throw new FixtureEmailRateLimit('Fixture email requests are rate limited')
  if (sent.status !== 202)
    throw new Error('Fixture sign-in returned ' + sent.status)
  const match = 'sign-in code for ' + email + ':'
  const remote = (deps.remoteFor ?? machineRemote)(stack.machine)
  for (let attempt = 0; attempt < 12; attempt++) {
    const { code, stdout, stderr } = await remote.ssh(
      "grep -F -A1 '" + match + "' " + stack.serverLog + ' | tail -2',
      { timeoutMs: 10000 }
    )
    // The pipeline answers tail's 0: any other code is mason's or ssh's.
    if (code !== 0)
      throw new Error(
        'Reading the isolated stack log exited ' + code + ': ' + stderr.trim()
      )
    const found =
      /link: https?:\/\/[^/\s]+\/signin(?:-browser)?\/([\w-]+)/.exec(stdout)
    if (found != null) return 'signin/' + found[1]
    await pause(deps.pauseMs ?? 300)
  }
  throw new Error('The isolated stack did not deliver the fixture sign-in')
}
