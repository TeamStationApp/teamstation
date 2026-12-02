import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'
import { createTransport } from 'nodemailer'

import { transportOptions } from '../../src/server/email/sendMail'
import type { SmtpSettings } from '../../src/server/serverConfig'
import {
  type CapturedMail,
  decodeHeader,
  MailStore,
  readMessage,
  signInLogger,
  signInLogLines,
  type SmtpCapture,
  startSmtpCapture
} from './mailCapture'
import { MAIL_FROM, makeMailCert } from './stackConfig'

const mail = (at: number, to: string[], subject = 'Hi'): CapturedMail => ({
  at,
  from: `TeamStation <${MAIL_FROM}>`,
  to,
  subject,
  body: 'Hello'
})

describe('the mail capture’s store', function () {
  it('answers what it took since a time, to one address whatever its case, oldest first', function () {
    const store = new MailStore()
    store.add(mail(10, ['e2e+a@example.test']))
    store.add(mail(20, ['e2e+b@example.test', 'E2E+A@example.test']))
    store.add(mail(30, ['e2e+b@example.test']))
    expect(
      store.since(15, 'e2e+a@example.test').map(row => row.at)
    ).deep.equals([20])
    expect(store.since(0, 'E2E+B@EXAMPLE.TEST').map(row => row.at)).deep.equals(
      [20, 30]
    )
    expect(store.since(0).map(row => row.at)).deep.equals([10, 20, 30])
    expect(store.since(31)).deep.equals([])
  })

  it('keeps the newest it is told to', function () {
    const store = new MailStore(2)
    for (const at of [1, 2, 3]) store.add(mail(at, ['x@example.test']))
    expect(store.since(0).map(row => row.at)).deep.equals([2, 3])
  })
})

describe('reading a captured message', function () {
  it('decodes encoded words, joining adjacent ones', function () {
    expect(
      decodeHeader('=?UTF-8?Q?Caf=C3=A9_time?= =?UTF-8?B?IOKAlCBvaw==?=')
    ).equals('Café time — ok')
    expect(decodeHeader('Plain')).equals('Plain')
  })

  it('takes the text and the HTML of a multipart message, quoted-printable and base64', function () {
    const raw = Buffer.from(
      [
        'From: TeamStation <noreply@teamstation.test>',
        'To: e2e+a@example.test',
        'Subject: =?UTF-8?Q?Be_Bo=E2=80=99s_guardian?=',
        'MIME-Version: 1.0',
        'Content-Type: multipart/alternative;',
        ' boundary="--_b1"',
        '',
        'preamble',
        '----_b1',
        'Content-Type: text/plain; charset=utf-8',
        'Content-Transfer-Encoding: quoted-printable',
        '',
        'Nothing to accept =E2=80=94 a long line that goes on and on and o=',
        'n.',
        '----_b1',
        'Content-Type: text/html; charset=utf-8',
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from('<p>Hi — there</p>').toString('base64'),
        '----_b1--',
        ''
      ].join('\r\n'),
      'latin1'
    )
    const read = readMessage(raw, ['e2e+a@example.test'], 7)
    expect(read).deep.equals({
      at: 7,
      from: 'TeamStation <noreply@teamstation.test>',
      to: ['e2e+a@example.test'],
      subject: 'Be Bo’s guardian',
      body: 'Nothing to accept — a long line that goes on and on and on.',
      html: '<p>Hi — there</p>'
    })
  })

  it('takes a single-part message’s body as it is, and the HTML as the body when there is no text', function () {
    const plain = readMessage(
      Buffer.from('Subject: x\r\n\r\nline one\r\nline two\r\n'),
      ['a@example.test'],
      1
    )
    expect(plain.body).equals('line one\nline two')
    expect(plain.html).equals(undefined)
    const html = readMessage(
      Buffer.from('Subject: x\r\nContent-Type: text/html\r\n\r\n<b>x</b>\r\n'),
      ['a@example.test'],
      1
    )
    expect(html.body).equals('<b>x</b>')
    expect(html.html).equals('<b>x</b>')
  })
})

describe('a captured sign-in code in the API’s log', function () {
  const code = (body: string): CapturedMail => ({
    ...mail(
      1,
      ['e2e+fx@example.test'],
      '123456 is your TeamStation sign-in code'
    ),
    body
  })

  it('writes the code, and the link on the next line, as rigs read them from the log', function () {
    const lines = signInLogLines(
      code(
        'Tap to sign in:\nhttps://s1.teamstation.app/signin/abc-DEF_1\n\nOr type the code instead.'
      )
    )
    expect(lines).equals(
      '[mail capture] sign-in code for e2e+fx@example.test: 123456\n' +
        '[mail capture] link: https://s1.teamstation.app/signin/abc-DEF_1\n'
    )
    // As `scoringFixtureLink.ts` and `replayKit.ts` find them.
    expect(
      /sign-in code for e2e\+fx@example.test: (\d{6})/.exec(lines!)?.[1]
    ).equals('123456')
    expect(
      /link: https?:\/\/[^/\s]+\/signin(?:-browser)?\/([\w-]+)/.exec(
        lines!
      )?.[1]
    ).equals('abc-DEF_1')
    expect(signInLogLines(code('Your code is 123456.'))).equals(
      '[mail capture] sign-in code for e2e+fx@example.test: 123456\n'
    )
    expect(signInLogLines(mail(1, ['a@example.test'], 'Welcome'))).equals(null)
  })

  it('appends them to the file, and only for a sign-in code', function () {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-mail-log-'))
    try {
      const file = join(dir, 'api.log')
      writeFileSync(file, 'worker 1 listening\n')
      const log = signInLogger(file)
      log(mail(1, ['a@example.test'], 'Welcome'))
      log(code('Your code is 123456.'))
      expect(readFileSync(file, 'utf8')).equals(
        'worker 1 listening\n[mail capture] sign-in code for e2e+fx@example.test: 123456\n'
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('the SMTP stand-in', function () {
  let dir: string
  let caFile: string
  let store: MailStore
  let taken: CapturedMail[]
  let capture: SmtpCapture

  before(async function () {
    dir = mkdtempSync(join(tmpdir(), 'e2e-mail-capture-'))
    caFile = makeMailCert(dir)
    store = new MailStore()
    taken = []
    capture = await startSmtpCapture({
      host: '127.0.0.1',
      port: 0,
      tls: {
        cert: readFileSync(caFile),
        key: readFileSync(join(dir, 'key.pem'))
      },
      store,
      onMail: row => taken.push(row),
      now: () => 1234
    })
  })

  after(async function () {
    await capture.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const smtp = (over: Partial<SmtpSettings> = {}): SmtpSettings => ({
    host: '127.0.0.1',
    port: capture.port,
    secure: false,
    user: '',
    password: '',
    fromAddress: MAIL_FROM,
    fromName: 'TeamStation',
    caFile,
    ...over
  })

  it('takes what the server’s own transport sends, over STARTTLS checked against its certificate', async function () {
    const transport = createTransport(transportOptions(smtp()))
    const info = await transport.sendMail({
      from: `TeamStation <${MAIL_FROM}>`,
      to: 'e2e+invite@example.test',
      subject: 'Ichiro has invited you to watch Demo Hawks — 2026',
      text: 'Open this to accept — now:\nhttps://s1.teamstation.app/invite/x\n.a line with a dot',
      html: '<p>Open this — <a href="https://s1.teamstation.app/invite/x">accept</a></p>'
    })
    transport.close()
    expect(info.accepted).deep.equals(['e2e+invite@example.test'])
    const [got] = store.since(0, 'e2e+invite@example.test')
    expect(got).deep.include({
      at: 1234,
      from: `TeamStation <${MAIL_FROM}>`,
      to: ['e2e+invite@example.test'],
      subject: 'Ichiro has invited you to watch Demo Hawks — 2026',
      body: 'Open this to accept — now:\nhttps://s1.teamstation.app/invite/x\n.a line with a dot'
    })
    expect(got.html).contains('Open this — ')
    expect(taken).deep.equals([got])
  })

  it('is refused by a transport that checks it against the system’s authorities', async function () {
    const transport = createTransport(transportOptions(smtp({ caFile: '' })))
    let failed: unknown
    try {
      await transport.sendMail({
        from: MAIL_FROM,
        to: 'nobody@example.test',
        subject: 'x',
        text: 'x'
      })
    } catch (error) {
      failed = error
    }
    transport.close()
    expect(String(failed)).match(/certificate/i)
    expect(store.since(0, 'nobody@example.test')).deep.equals([])
  })

  it('answers commands out of turn, and says goodbye', async function () {
    const said = await new Promise<string>((resolve, reject) => {
      const socket = connect(capture.port, '127.0.0.1')
      let text = ''
      socket.on('data', chunk => {
        text += String(chunk)
        if (text.includes('221 ')) socket.end()
      })
      socket.on('end', () => {
        resolve(text)
      })
      socket.on('error', reject)
      socket.write(
        'HELO me\r\nRCPT TO:<a@example.test>\r\nDATA\r\nVRFY x\r\nNOOP\r\nQUIT\r\n'
      )
    })
    expect(said.split('\r\n').map(line => line.slice(0, 3))).deep.equals([
      '220',
      '250',
      '503',
      '503',
      '502',
      '250',
      '221',
      ''
    ])
  })
})
