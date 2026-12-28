import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { ArgonParameters } from '../../../../src/common/passwordProtocol'
import type { FixtureAccount } from '../../../core/fixtures'
import { BlockedError } from '../../../core/result'
import { signedInMark } from '../../../core/signIn'
import { defineHarness, type HarnessContext } from '../../../core/spec'

/**
 * A password sign-in to an address with no account: the server answers it as
 * it answers an account, in shape, words and time, and many of them at once
 * leave room for a real sign-in. The requests an attacker would script go
 * from this process; the person signs in in the browser.
 */

const PASSWORD_PATH = '/auth/password'
const WRONG = /^Wrong e-mail or password/
const SPRAYED = 12
const WRONG_TRIES = 3

/** The seven things a handshake says of an address, whoever's it is. */
const HANDSHAKE_KEYS = [
  'algorithm',
  'hashLength',
  'iterations',
  'memoryKiB',
  'parallelism',
  'salt',
  'version'
]

interface Answer {
  status: number
  body: Record<string, unknown>
  ms: number
}

async function post(
  ctx: HarnessContext,
  path: string,
  body: unknown
): Promise<Answer> {
  const started = performance.now()
  const response = await fetch(
    `${ctx.stack.origin.replace(/\/+$/, '')}/api/v1${path}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    }
  )
  const answer = (await response.json()) as Record<string, unknown>
  return {
    status: response.status,
    body: answer,
    ms: Math.round(performance.now() - started)
  }
}

/** A sign-in with a client hash no password is known to give. */
async function wrongSignIn(
  ctx: HarnessContext,
  email: string
): Promise<Answer> {
  return await post(ctx, PASSWORD_PATH, {
    email,
    clientHash: randomBytes(32).toString('hex'),
    normalized: true
  })
}

/** Opens the sign-in page's password form and types an address and password. */
async function fillForm(
  ctx: HarnessContext,
  email: string,
  password: string
): Promise<any> {
  const { m } = await ctx.browser({ width: 1280, height: 800 })
  await m.openLink({ link: `${ctx.stack.origin}/sign-in` })
  await m.tapOn({ text: 'Use a password instead' })
  await m.tapOn({ text: 'E-mail address' })
  await m.inputText({ text: email })
  await m.tapOn({ text: 'Password' })
  await m.inputText({ text: password })
  return m
}

/**
 * Gives `account` a password saved with `iterations`, so a check of it is as
 * heavy as one of an address answered with them. Nobody signs in with it.
 */
async function savePasswordAt(
  ctx: HarnessContext,
  account: FixtureAccount,
  iterations: number
): Promise<void> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError(
      'this stack has no control routes to set a password record with'
    )
  const { clientParameters, DEFAULT_PASSWORD_COSTS } =
    await import('../../../../src/common/passwordProtocol')
  const { createPasswordRecord, passwordSalt } =
    await import('../../../../src/server/auth/passwords')
  await control.sql('UPDATE users SET password_hash = $1 WHERE id = $2', [
    await createPasswordRecord(
      randomBytes(32).toString('hex'),
      clientParameters(passwordSalt(), {
        ...DEFAULT_PASSWORD_COSTS,
        iterations
      }),
      { accountId: account.userId }
    ),
    account.userId
  ])
}

const median = (times: number[]): number =>
  [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)]

export default defineHarness({
  id: 'account/sign-in/unknown-address',
  title:
    'An address with no account is answered as one with, and many of them leave room for a real sign-in',
  kind: 'e2e',
  covers: [
    'src/server/routes/auth.ts',
    'src/server/auth/passwords.ts',
    'src/server/auth/rateLimit.ts'
  ],
  stack: 'isolated',
  fixtures: ['team-with-roster'],
  // Another scenario's sign-in on the same stack would take a hashing slot,
  // and change these times and answers.
  exclusive: true,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'same-answer': async ctx => {
      const world = await ctx.fixture('team-with-roster')
      const player = world.accounts.player
      const unknown = `nobody-${world.nonce}@example.test`
      const handshake = async (email: string): Promise<Answer> =>
        await post(ctx, `${PASSWORD_PATH}/parameters`, { email })

      const unknownShakes = [await handshake(unknown), await handshake(unknown)]
      const { iterations } = unknownShakes[0].body as unknown as ArgonParameters
      await savePasswordAt(ctx, player, iterations)
      const accountShakes = [
        await handshake(player.email),
        await handshake(player.email)
      ]

      // In turn, so a change in the machine's load falls on both alike.
      const accountTries: Answer[] = []
      const unknownTries: Answer[] = []
      for (let tried = 0; tried < WRONG_TRIES; tried++) {
        accountTries.push(await wrongSignIn(ctx, player.email))
        unknownTries.push(await wrongSignIn(ctx, unknown))
      }
      const times = {
        account: median(accountTries.map(({ ms }) => ms)),
        unknown: median(unknownTries.map(({ ms }) => ms))
      }
      const lines = (
        who: string,
        request: string,
        answers: Answer[]
      ): string[] =>
        answers.map(
          ({ status, body, ms }) =>
            `| ${who} | ${request} | ${status} | ${JSON.stringify(body)} | ${ms} |`
        )
      writeFileSync(
        ctx.artifact('unknown-address.md'),
        [
          '| address | request | status | answer | ms |',
          '| --- | --- | --- | --- | --- |',
          ...lines('the player', 'handshake', accountShakes),
          ...lines('no account', 'handshake', unknownShakes),
          ...lines('the player', 'wrong password', accountTries),
          ...lines('no account', 'wrong password', unknownTries),
          '',
          `Median time of a wrong password: ${times.account} ms for the player, ${times.unknown} ms for no account.`,
          ''
        ].join('\n')
      )

      for (const [who, shakes] of [
        ['the player', accountShakes],
        ['no account', unknownShakes]
      ] as const) {
        for (const { status, body } of shakes) {
          expect(status, `${who}'s handshake`).equals(200)
          expect(Object.keys(body).sort(), `${who}'s handshake`).deep.equals(
            HANDSHAKE_KEYS
          )
        }
        expect(shakes[1].body, `${who}'s second handshake`).deep.equals(
          shakes[0].body
        )
      }
      const { salt: _account, ...accountCosts } = accountShakes[0].body
      const { salt: _unknown, ...unknownCosts } = unknownShakes[0].body
      expect(accountCosts, 'the costs both are checked at').deep.equals(
        unknownCosts
      )
      for (const { status, body } of [...accountTries, ...unknownTries]) {
        expect(status, 'a wrong password').equals(401)
        expect(body, 'a wrong password').deep.equals(accountTries[0].body)
        expect(body.message).matches(WRONG)
      }
      expect(
        Math.max(times.account, times.unknown) /
          Math.min(times.account, times.unknown),
        `the slower median over the faster (${JSON.stringify(times)} ms)`
      ).at.most(2)

      const m = await fillForm(ctx, unknown, 'not the password')
      await m.tapOn({ text: 'Sign in' })
      await ctx.checkpoint('refused', {
        expect: [{ text: 'Wrong e-mail or password.*', timeout: 60000 }]
      })
    },
    spray: async ctx => {
      const world = await ctx.fixture('team-with-roster')
      const player = world.accounts.player
      // Filled first, so the sign-in is one tap while the spray runs.
      const m = await fillForm(ctx, player.email, player.password)

      const answers: Array<{ address: number; status: number; ms: number }> = []
      const spray = Promise.all(
        Array.from({ length: SPRAYED }, async (_, address) => {
          const { status, body, ms } = await wrongSignIn(
            ctx,
            `nobody-${world.nonce}-${address}@example.test`
          )
          answers.push({ address, status, ms })
          return { status, message: body.message }
        })
      )
      const started = performance.now()
      // All twelve have reached the server: the first holds a slot by now.
      await new Promise(resolve => setTimeout(resolve, 1000))
      const answeredBefore = answers.length
      await m.tapOn({ text: 'Sign in' })
      await m.assertVisible({ text: signedInMark(player), timeout: 60000 })
      const signedInMs = Math.round(performance.now() - started)
      const unanswered = SPRAYED - answers.length
      const refusals = await spray
      writeFileSync(
        ctx.artifact('spray.md'),
        [
          `${SPRAYED} addresses with no account sign in at once; 1 s later the player signs in in the browser.`,
          '',
          `Answered before the player's tap: ${answeredBefore}. The player's name was on screen after ${signedInMs} ms, with ${unanswered} of the ${SPRAYED} still unanswered.`,
          '',
          '| no account | status | ms |',
          '| --- | --- | --- |',
          ...answers.map(
            ({ address, status, ms }) =>
              `| address ${address + 1} | ${status} | ${ms} |`
          ),
          ''
        ].join('\n')
      )
      for (const { status, message } of refusals) {
        expect(status, 'an address with no account').equals(401)
        expect(message).matches(WRONG)
      }
      expect(
        unanswered,
        'addresses still being answered when the player was in'
      ).at.least(1)
      await ctx.checkpoint('signed-in', {
        expect: [{ text: signedInMark(player) }]
      })
    }
  }
})
