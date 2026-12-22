import { execFileSync } from 'node:child_process'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { accountHarness } from '../../test/accountHarness'
import { authRoutes } from '../routes/auth'
import type { SmtpSettings } from '../serverConfig'
import {
  accountCodeSender,
  deliverSignInCode,
  mergeCodeSender
} from './codeDelivery'

const smtp: SmtpSettings = {
  host: 'mail.example.com',
  port: 587,
  secure: false,
  user: '',
  password: '',
  fromAddress: 'mail@example.com',
  fromName: 'TeamStation',
  caFile: ''
}
const logger = { log: () => undefined, error: () => undefined }
describe('production sign-in code delivery adapter', function () {
  this.timeout(60000)
  it('sends the exact address, code and link through the configured relay', async () => {
    let called = false
    await deliverSignInCode(
      smtp,
      'babe@example.com',
      '123456',
      'https://example.com/sign-in',
      {
        logger,
        send: async (config, email, code, link) => {
          expect(config).equals(smtp)
          expect([email, code, link]).deep.equals([
            'babe@example.com',
            '123456',
            'https://example.com/sign-in'
          ])
          called = true
          return { accepted: 1, messageId: 'fixture-message' }
        }
      }
    )
    expect(called).equals(true)
  })
  it('retains the development console fallback without calling a relay', async () => {
    for (const link of [undefined, 'https://example.com/sign-in']) {
      let logged = ''
      await deliverSignInCode(
        { ...smtp, host: '' },
        'babe@example.com',
        '123456',
        link,
        {
          logger: {
            log: value => {
              logged = String(value)
            },
            error: logger.error
          },
          send: async () => {
            throw new Error('The relay must not be called')
          }
        }
      )
      expect(logged).includes('[no mail configured]')
      expect(logged).includes('123456')
      if (link != null) expect(logged).includes(link)
    }
  })
  it('propagates the production adapter failure into request consumption and a recoverable HTTP response', async () => {
    const h = await accountHarness(undefined, (app, { db }) => {
      app.use(
        '/delivery-fixture',
        authRoutes(db, {
          sendCode: async (email, code, link) => {
            await deliverSignInCode(smtp, email, code, link, {
              logger,
              send: async () => {
                throw new Error('Synthetic SMTP delivery failure')
              }
            })
          }
        })
      )
    })
    try {
      const response = await fetch(
        h.origin + '/delivery-fixture/auth/email-code',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: 'undelivered@example.com' })
        }
      )
      expect(response.status).equals(503)
      expect(await response.json()).property('code', 'unavailable')
      const request = await h.db
        .selectFrom('email_codes')
        .select('consumed_at')
        .where('email', '=', 'undelivered@example.com')
        .executeTakeFirstOrThrow()
      expect(request.consumed_at).not.equals(null)
      expect(
        await h.db
          .selectFrom('user_emails')
          .select('id')
          .where('email', '=', 'undelivered@example.com')
          .execute()
      ).length(0)
    } finally {
      await h.close()
    }
  })
})

describe('mergeCodeSender', function () {
  it('logs who a code went to and never the code, mail configured or not', async function () {
    const logged: string[] = []
    const mailed: Array<[string, string]> = []
    const options: Parameters<typeof mergeCodeSender>[1] = {
      send: async (_smtp, to, code) => {
        mailed.push([to, code])
        return { accepted: 1, messageId: 'id' }
      },
      logger: {
        log: (line: string) => logged.push(line),
        error: (line: string) => logged.push(line)
      }
    }
    await mergeCodeSender(smtp, options)('person@example.test', '123456')
    expect(mailed).deep.equals([['person@example.test', '123456']])
    expect(logged).deep.equals([
      'merge code sent to person@example.test: 1 accepted, id id'
    ])
    const refused = await mergeCodeSender({ ...smtp, host: '' }, options)(
      'person@example.test',
      '123456'
    ).catch((error: unknown) => String(error))
    expect(refused).equals('Error: Email is not configured')
    expect(mailed).length(1)
    expect(logged).length(1)
  })
})

describe('accountCodeSender', function () {
  it('refuses when mail is not configured, and logs no code', async function () {
    const logged: string[] = []
    const send = accountCodeSender(
      { ...smtp, host: '' },
      {
        logger: {
          log: (line: string) => logged.push(line),
          error: (line: string) => logged.push(line)
        }
      }
    )
    let message = ''
    try {
      await send('person@example.test', '123456')
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).equals('Email is not configured')
    expect(logged).deep.equals([])
  })

  it('logs its recipient like every other code', async function () {
    const logged: string[] = []
    const send = accountCodeSender(smtp, {
      send: async () => ({ accepted: 1, messageId: 'id' }),
      logger: {
        log: (line: string) => logged.push(line),
        error: (line: string) => logged.push(line)
      }
    })
    await send('person@example.test', '123456')
    expect(logged.join()).includes('sign-in code sent to person@example.test')
    expect(logged.join()).not.includes('123456')
  })

  it('is how codes are sent: nothing else calls the sender directly', function () {
    const callers = execFileSync(
      'git',
      ['grep', '-l', 'sendSignInCode', '--', 'src/server'],
      { encoding: 'utf8' }
    )
      .trim()
      .split('\n')
      .filter(file => !file.endsWith('.test.ts'))
      .sort()
    expect(callers).deep.equals([
      'src/server/auth/codeDelivery.ts',
      'src/server/email/sendMail.ts'
    ])
  })
})
