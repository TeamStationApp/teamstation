import { appendFileSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { createSecureContext, type SecureContext, TLSSocket } from 'node:tls'

/**
 * The stack's mail capture: an SMTP stand-in on a loopback port of its own,
 * which the stack's server sends all its mail to (`stackConfig.ts` points
 * `smtp` at it), and the fault server answers for under
 * `GET /__e2e/mail?to=<address>&since=<ms>`. Nothing it takes is sent on.
 *
 * The server's transport insists on STARTTLS (`src/server/email/sendMail.ts`),
 * so the capture offers it, with the certificate `stackConfig.ts` makes for
 * 127.0.0.1, which the server checks against `smtp.caFile`. It takes no
 * authentication, since the server sends none without a user.
 *
 * Each message is kept in memory, newest last, with when it was taken: its
 * envelope's recipients, its `From`, its subject, and its plain text (the
 * HTML when it has none) as `body`, the shape `ctx.mail` reads.
 */

/** Where the capture listens on a stack: beside the model and speech stand-ins. */
export const MAIL_PORT = 9303

/** How many messages are kept, the newest; older ones are dropped. */
const KEEP = 5000
/** The largest message taken; a larger one is refused. */
const MAX_BYTES = 10 * 1024 * 1024

export interface CapturedMail {
  /** When the capture took it, in ms. */
  at: number
  /** The `From` header as sent: `TeamStation <noreply@teamstation.test>`. */
  from: string
  /** The envelope's recipients, as the server addressed them. */
  to: string[]
  subject: string
  /** The plain text part, or the HTML when there is none. */
  body: string
  html?: string
}

/** The messages the capture took, in the order it took them. */
export class MailStore {
  private readonly messages: CapturedMail[] = []
  private readonly keep: number

  constructor(keep = KEEP) {
    this.keep = keep
  }

  add(message: CapturedMail): void {
    this.messages.push(message)
    if (this.messages.length > this.keep) {
      this.messages.splice(0, this.messages.length - this.keep)
    }
  }

  /** Those taken at or after `since`, to `to` when it is given, whatever its case. */
  since(since: number, to?: string): CapturedMail[] {
    const wanted = to?.trim().toLowerCase()
    return this.messages.filter(
      message =>
        message.at >= since &&
        (wanted == null ||
          wanted === '' ||
          message.to.some(address => address.toLowerCase() === wanted))
    )
  }
}

// ---- Reading a message --------------------------------------------------------------

interface Part {
  headers: Map<string, string>
  body: Buffer
}

/** Headers, unfolded and lower-cased by name, and the body after the blank line. */
function splitPart(raw: Buffer): Part {
  const text = raw.toString('latin1')
  const blank = /\r?\n\r?\n/.exec(text)
  const head = blank == null ? text : text.slice(0, blank.index)
  const bodyAt = blank == null ? raw.length : blank.index + blank[0].length
  const headers = new Map<string, string>()
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const name = line.slice(0, colon).trim().toLowerCase()
    if (!headers.has(name)) headers.set(name, line.slice(colon + 1).trim())
  }
  return { headers, body: raw.subarray(bodyAt) }
}

function decodeCharset(bytes: Buffer, charset: string): string {
  try {
    return new TextDecoder(charset === '' ? 'utf-8' : charset).decode(bytes)
  } catch {
    return bytes.toString('utf8')
  }
}

function quotedPrintable(text: string, header: boolean): Buffer {
  const bytes: number[] = []
  const source = header ? text.replace(/_/g, ' ') : text.replace(/=\r?\n/g, '')
  for (let i = 0; i < source.length; i++) {
    const hex = source.slice(i + 1, i + 3)
    if (source[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(hex)) {
      bytes.push(parseInt(hex, 16))
      i += 2
    } else {
      bytes.push(source.charCodeAt(i) & 0xff)
    }
  }
  return Buffer.from(bytes)
}

/** A header's value with its encoded words (RFC 2047) read, as UTF-8 text. */
export function decodeHeader(value: string): string {
  const raw = Buffer.from(value, 'latin1').toString('utf8')
  return raw
    .replace(/(=\?[^?]+\?[BbQq]\?[^?]*\?=)\s+(?==\?)/g, '$1')
    .replace(
      /=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g,
      (_word, charset: string, encoding: string, text: string) =>
        decodeCharset(
          encoding.toUpperCase() === 'B'
            ? Buffer.from(text, 'base64')
            : quotedPrintable(text, true),
          charset.split('*')[0]
        )
    )
}

/** A header's parameter: `boundary` of `multipart/alternative; boundary="x"`. */
function parameter(value: string, name: string): string | undefined {
  const found = new RegExp(
    `;\\s*${name}\\s*=\\s*("([^"]*)"|[^;\\s]+)`,
    'i'
  ).exec(value)
  return found == null ? undefined : (found[2] ?? found[1])
}

function decodeBody(part: Part): string {
  const encoding = (
    part.headers.get('content-transfer-encoding') ?? '7bit'
  ).toLowerCase()
  const charset =
    parameter(part.headers.get('content-type') ?? '', 'charset') ?? 'utf-8'
  const text = part.body.toString('latin1')
  const bytes =
    encoding === 'base64'
      ? Buffer.from(text.replace(/\s+/g, ''), 'base64')
      : encoding === 'quoted-printable'
        ? quotedPrintable(text, false)
        : part.body
  return decodeCharset(bytes, charset)
}

/** The text and HTML of a part, through any multipart nesting; the first of each. */
function bodiesOf(
  part: Part,
  found: { text?: string; html?: string } = {}
): { text?: string; html?: string } {
  const type = part.headers.get('content-type') ?? 'text/plain'
  const kind = type.split(';')[0].trim().toLowerCase()
  if (kind.startsWith('multipart/')) {
    const boundary = parameter(type, 'boundary')
    if (boundary == null) return found
    const text = part.body.toString('latin1')
    const pieces = text.split(new RegExp(`\\r?\\n?--${escapeRegExp(boundary)}`))
    // The preamble goes, and so does all after the closing boundary.
    for (const piece of pieces.slice(1)) {
      if (piece.startsWith('--')) break
      bodiesOf(
        splitPart(Buffer.from(piece.replace(/^[ \t]*\r?\n/, ''), 'latin1')),
        found
      )
    }
    return found
  }
  if (/attachment/i.test(part.headers.get('content-disposition') ?? '')) {
    return found
  }
  if (kind === 'text/plain' && found.text == null) found.text = decodeBody(part)
  if (kind === 'text/html' && found.html == null) found.html = decodeBody(part)
  return found
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** A message as the capture keeps it, from its raw bytes and its envelope. */
export function readMessage(
  raw: Buffer,
  recipients: string[],
  at: number
): CapturedMail {
  const top = splitPart(raw)
  const { text, html } = bodiesOf(top)
  return {
    at,
    from: decodeHeader(top.headers.get('from') ?? ''),
    to: recipients,
    subject: decodeHeader(top.headers.get('subject') ?? ''),
    body: (text ?? html ?? '').replace(/\r\n/g, '\n').trimEnd(),
    ...(html == null ? {} : { html: html.replace(/\r\n/g, '\n').trimEnd() })
  }
}

/**
 * The lines the stack's server logged for a sign-in code before it had mail
 * to send it by, which rigs still read from its log (`replayKit.ts`,
 * `scoringFixtureLink.ts`, `streaming/soakSignIn.ts`): the code, and the
 * one-tap link on the line after it when the mail has one. Null for any
 * other mail.
 */
export function signInLogLines(mail: CapturedMail): string | null {
  const code = /^(\d{6}) is your TeamStation sign-in code$/.exec(
    mail.subject
  )?.[1]
  if (code == null || mail.to.length === 0) return null
  const link = /https?:\/\/[^\s<>"]+\/signin[^\s<>"]*/.exec(mail.body)?.[0]
  return mail.to
    .map(
      to =>
        `[mail capture] sign-in code for ${to}: ${code}\n` +
        (link == null ? '' : `[mail capture] link: ${link}\n`)
    )
    .join('')
}

/** Appends a captured sign-in code's lines to the API's log, as `signInLogLines` reads. */
export function signInLogger(file: string): (mail: CapturedMail) => void {
  return mail => {
    const lines = signInLogLines(mail)
    if (lines == null) return
    try {
      appendFileSync(file, lines)
    } catch (error) {
      console.error(`mail capture: cannot write to ${file}: ${String(error)}`)
    }
  }
}

// ---- The SMTP stand-in --------------------------------------------------------------

export interface SmtpCaptureOptions {
  host: string
  port: number
  /** The certificate and key STARTTLS offers; without them it is not offered. */
  tls?: { cert: string | Buffer; key: string | Buffer }
  store: MailStore
  /** Told of each message once it is kept. */
  onMail?: (mail: CapturedMail) => void
  now?: () => number
}

export interface SmtpCapture {
  port: number
  close: () => Promise<void>
}

/** The address between `<` and `>` of `MAIL FROM:<a>` or `RCPT TO:<a> NOTIFY=…`. */
function pathOf(argument: string): string {
  const inside = /<([^>]*)>/.exec(argument)?.[1]
  return (inside ?? argument.split(/\s+/)[0] ?? '').trim()
}

/** One SMTP conversation, on a socket that STARTTLS may swap for its TLS one. */
function converse(
  first: Socket,
  options: SmtpCaptureOptions,
  context: SecureContext | undefined,
  sockets: Set<Socket>
): void {
  const now = options.now ?? Date.now
  let socket: Socket = first
  let secure = false
  let buffered = Buffer.alloc(0)
  let from: string | null = null
  let recipients: string[] = []
  let data: Buffer[] | null = null
  let dataBytes = 0
  let tooBig = false

  const reply = (line: string): void => {
    if (!socket.destroyed) socket.write(`${line}\r\n`)
  }
  const reset = (): void => {
    from = null
    recipients = []
    data = null
    dataBytes = 0
    tooBig = false
  }

  const command = (line: string): void => {
    const verb = line.slice(0, 4).toUpperCase()
    const upper = line.toUpperCase()
    if (verb === 'EHLO') {
      const offers = [
        'mail-capture',
        '8BITMIME',
        'SMTPUTF8',
        `SIZE ${MAX_BYTES}`,
        ...(context != null && !secure ? ['STARTTLS'] : [])
      ]
      offers.forEach((offer, index) => {
        reply(`250${index === offers.length - 1 ? ' ' : '-'}${offer}`)
      })
      reset()
    } else if (verb === 'HELO') {
      reply('250 mail-capture')
      reset()
    } else if (upper === 'STARTTLS') {
      if (context == null || secure) {
        reply('502 STARTTLS is not offered')
        return
      }
      reply('220 ready to start TLS')
      upgrade()
    } else if (upper.startsWith('MAIL FROM:')) {
      reset()
      from = pathOf(line.slice('MAIL FROM:'.length))
      reply('250 sender ok')
    } else if (upper.startsWith('RCPT TO:')) {
      if (from == null) {
        reply('503 MAIL FROM first')
        return
      }
      recipients.push(pathOf(line.slice('RCPT TO:'.length)))
      reply('250 recipient ok')
    } else if (upper === 'DATA') {
      if (from == null || recipients.length === 0) {
        reply('503 MAIL FROM and RCPT TO first')
        return
      }
      data = []
      reply('354 end data with <CR><LF>.<CR><LF>')
    } else if (verb === 'RSET') {
      reset()
      reply('250 reset')
    } else if (verb === 'NOOP') {
      reply('250 ok')
    } else if (verb === 'QUIT') {
      reply('221 bye')
      socket.end()
    } else {
      // AUTH among them: the server authenticates only with a user, which a stack never gives.
      reply(`502 ${verb} is not understood`)
    }
  }

  const dataLine = (line: Buffer): void => {
    const text = line.toString('latin1')
    if (text === '.') {
      const raw = Buffer.concat(data ?? [])
      const to = recipients
      const big = tooBig
      reset()
      if (big) {
        reply(`552 a message is ${MAX_BYTES} bytes at most`)
        return
      }
      const mail = readMessage(raw, to, now())
      options.store.add(mail)
      try {
        options.onMail?.(mail)
      } catch (error) {
        console.error(`mail capture: ${String(error)}`)
      }
      reply('250 captured')
      return
    }
    // A line that starts with a dot was sent with one more (RFC 5321 4.5.2).
    const body = text.startsWith('.') ? line.subarray(1) : line
    dataBytes += body.length + 2
    if (dataBytes > MAX_BYTES) {
      tooBig = true
      return
    }
    data!.push(body, Buffer.from('\r\n'))
  }

  const onData = (chunk: Buffer): void => {
    buffered = Buffer.concat([buffered, chunk])
    for (;;) {
      const end = buffered.indexOf('\r\n')
      if (end < 0) {
        // A command line has no business being this long.
        if (data == null && buffered.length > 4096) socket.destroy()
        return
      }
      const line = buffered.subarray(0, end)
      buffered = buffered.subarray(end + 2)
      // STARTTLS empties `buffered`: what follows it is the TLS socket's.
      if (data != null) dataLine(line)
      else command(line.toString('utf8'))
    }
  }

  const upgrade = (): void => {
    first.removeListener('data', onData)
    buffered = Buffer.alloc(0)
    const wrapped = new TLSSocket(first, {
      isServer: true,
      secureContext: context
    })
    sockets.add(wrapped)
    wrapped.on('close', () => sockets.delete(wrapped))
    wrapped.on('error', () => {
      wrapped.destroy()
    })
    wrapped.on('data', onData)
    socket = wrapped
    secure = true
    reset()
  }

  first.on('data', onData)
  first.on('error', () => {
    first.destroy()
  })
  reply('220 mail-capture ESMTP the e2e stack keeps every message')
}

/** Starts the SMTP stand-in; `port` 0 takes any free one. */
export async function startSmtpCapture(
  options: SmtpCaptureOptions
): Promise<SmtpCapture> {
  const context =
    options.tls == null
      ? undefined
      : createSecureContext({ cert: options.tls.cert, key: options.tls.key })
  const sockets = new Set<Socket>()
  const server: Server = createServer(socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    converse(socket, options, context, sockets)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port, options.host, () => {
      server.removeListener('error', reject)
      resolve()
    })
  })
  const address = server.address()
  return {
    port: typeof address === 'object' && address != null ? address.port : 0,
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>(resolve => {
        server.close(() => {
          resolve()
        })
      })
    }
  }
}
