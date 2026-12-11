import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, createReadStream, createWriteStream } from 'node:fs'
import {
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { presignGetUrl } from '../media/presign'
import type { SpaceSettings } from '../media/spacesHls'

/**
 * A local, signature-checking S3 stand-in for development and HTTP tests.
 *
 * It checks a presigned URL's signature over the headers its
 * `X-Amz-SignedHeaders` names, and refuses an `x-amz-*` header the signature
 * does not cover, as S3 does. An object keeps the `x-amz-acl` and
 * `cache-control` it was written with: a request with no signature at all
 * reads a `public-read` object (with its cache header) and is refused (403)
 * anything else. A `PUT` with `x-amz-copy-source` copies a stored object,
 * and multipart uploads (`POST ?uploads`, part `PUT`s, `POST ?uploadId`,
 * `DELETE ?uploadId`) are put together the same way.
 */
export const FAKE_SPACE_PORT = 9199

export interface FakeSpaceFault {
  method?: string
  key?: RegExp
  delayMs?: number
  status?: number
  truncateTo?: number
  readBack?: Buffer
  /** Applies to this many requests, then no more; every one by default. */
  times?: number
}

export class FakeSpaceFaults {
  private rules: FakeSpaceFault[] = []

  set(rule: FakeSpaceFault): void {
    this.rules.push(rule)
  }

  clear(): void {
    this.rules = []
  }

  matching(method: string, key: string): FakeSpaceFault[] {
    const matched = this.rules.filter(rule => {
      if (rule.method != null && rule.method !== method) return false
      if (rule.key == null) return true
      rule.key.lastIndex = 0
      return rule.key.test(key)
    })
    for (const rule of matched) if (rule.times != null) rule.times--
    this.rules = this.rules.filter(rule => rule.times == null || rule.times > 0)
    return matched
  }
}

export interface FakeSpaceOptions {
  space: SpaceSettings
  dir: string
  log?: string
  faults?: FakeSpaceFaults
}

type Handler = (req: IncomingMessage, res: ServerResponse) => void

export function fakeSpaceHandler(options: FakeSpaceOptions): Handler {
  return (req, res) => {
    if (options.log != null)
      res.once('finish', () => {
        appendFileSync(
          options.log!,
          `${new Date().toISOString()} ${req.method} ${(req.url ?? '/').split('?')[0]} ${res.statusCode} ${req.socket.remoteAddress}\n`
        )
      })
    handle(options, req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500).end()
      else res.destroy()
    })
  }
}

export async function listen(
  host: string,
  port: number,
  options: FakeSpaceOptions
): Promise<Server> {
  const server = createServer(fakeSpaceHandler(options))
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      resolve()
    })
  })
  return server
}

/** The caller sets space.endpoint to url when port zero chose the port. */
export async function startFakeSpace(
  options: FakeSpaceOptions & { host?: string; port?: number }
): Promise<{ server: Server; url: string; faults: FakeSpaceFaults }> {
  const faults = options.faults ?? new FakeSpaceFaults()
  if (options.log != null)
    await mkdir(dirname(options.log), { recursive: true })
  const host = options.host ?? '127.0.0.1'
  const server = await listen(host, options.port ?? 0, { ...options, faults })
  const address = server.address() as { port: number }
  return { server, url: `http://${host}:${address.port}`, faults }
}

/** What is kept beside each object, in a file of its own. */
const SIDECARS = ['.content-type', '.acl', '.cache-control'] as const

/** A key must stay inside its own object directory. Sidecars are private. */
export function pathOfKey(dir: string, key: string): string | undefined {
  const parts = key.split('/')
  if (
    parts.some(
      part =>
        part === '' ||
        part === '.' ||
        part === '..' ||
        part.includes('\\') ||
        part.includes('\0') ||
        SIDECARS.some(sidecar => part.endsWith(sidecar)) ||
        part.startsWith('.upload-')
    )
  )
    return undefined
  if (
    (parts[0] === 'videos' && parts.length >= 3) ||
    (parts[0] === 'images' && parts.length >= 3) ||
    (parts[0] === 'chat' && parts.length === 3) ||
    // The e2e stack-media catalogue and a stack's copy of it
    // (e2e/faults/stackMedia.ts).
    ((parts[0] === 'e2e-fixtures' || parts[0] === 'e2e-media') &&
      parts.length >= 3)
  )
    return join(dir, ...parts)
  return undefined
}

async function handle(
  options: FakeSpaceOptions,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const { space, dir } = options
  res.setHeader('access-control-allow-origin', '*')
  res.setHeader('access-control-allow-methods', 'GET,HEAD,PUT,DELETE')
  res.setHeader('access-control-allow-headers', 'range')
  res.setHeader(
    'access-control-expose-headers',
    'content-length,content-range,accept-ranges'
  )
  if (req.method === 'OPTIONS') {
    res.writeHead(204).end()
    return
  }
  const method = req.method
  if (
    method !== 'GET' &&
    method !== 'HEAD' &&
    method !== 'PUT' &&
    method !== 'POST' &&
    method !== 'DELETE'
  ) {
    res.writeHead(405).end()
    return
  }
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const prefix = `/${space.bucket}/`
  if (!url.pathname.startsWith(prefix) && url.pathname !== `/${space.bucket}`) {
    res.writeHead(404).end('no such bucket')
    return
  }
  const key = decodeURIComponent(url.pathname.slice(prefix.length))
  const listing =
    key === '' && method === 'GET' && url.searchParams.get('list-type') === '2'
  const path = pathOfKey(dir, key)
  if (!listing && path == null) {
    res.writeHead(404).end('no such key')
    return
  }
  const query = Object.fromEntries(
    [...url.searchParams].filter(([name]) => !name.startsWith('X-Amz-'))
  )
  // No signature at all is an anonymous request: it may read a public object.
  if ([...url.searchParams.keys()].every(name => !name.startsWith('X-Amz-'))) {
    await anonymous(method, path, req, res)
    return
  }
  const signedNames = (url.searchParams.get('X-Amz-SignedHeaders') ?? '')
    .split(';')
    .filter(name => name !== '' && name !== 'host')
  const signedHeaders: Record<string, string> = {}
  for (const name of signedNames) {
    const value = req.headers[name]
    if (typeof value !== 'string') {
      res.writeHead(403).end(`signed header ${name} not sent`)
      return
    }
    signedHeaders[name] = value
  }
  // An `x-amz-*` header the signature does not cover is refused, as S3 does.
  if (
    Object.keys(req.headers).some(
      name => name.startsWith('x-amz-') && !signedNames.includes(name)
    )
  ) {
    req.resume()
    res.writeHead(403).end('unsigned x-amz header')
    return
  }
  const expires = Number(url.searchParams.get('X-Amz-Expires') ?? '0')
  const expected = new URL(
    presignGetUrl({
      ...space,
      method,
      key,
      query,
      expiresSec: expires,
      now: parseAmzDate(url.searchParams.get('X-Amz-Date') ?? ''),
      signedHeaders
    })
  )
  if (
    url.searchParams.size !== expected.searchParams.size ||
    [...expected.searchParams].some(
      ([name, value]) => url.searchParams.get(name) !== value
    )
  ) {
    res.writeHead(403).end('bad signature')
    return
  }
  let truncateTo: number | undefined
  let readBack: Buffer | undefined
  for (const fault of options.faults?.matching(method, key) ?? []) {
    if (fault.delayMs != null)
      await new Promise(resolve => setTimeout(resolve, fault.delayMs))
    if (fault.status != null) {
      req.resume()
      res.writeHead(fault.status).end()
      return
    }
    truncateTo = fault.truncateTo ?? truncateTo
    readBack = fault.readBack ?? readBack
  }
  if (listing) {
    const all = (await objectKeys(dir))
      .filter(key => key.startsWith(query.prefix ?? ''))
      .sort()
    const after = query['continuation-token'] ?? ''
    const max = Math.max(1, Math.min(1000, Number(query['max-keys'] ?? 1000)))
    const remaining = all.filter(key => key > after)
    const page = remaining.slice(0, max)
    const contents: string[] = []
    // Recordings can exceed Buffer's size limit. Bound both open files and
    // memory while computing their ETags, preserving the sorted page order.
    for (let offset = 0; offset < page.length; offset += 8) {
      contents.push(
        ...(await Promise.all(
          page.slice(offset, offset + 8).map(async key => {
            const file = await open(join(dir, key), 'r')
            try {
              const { size } = await file.stat()
              const hash = createHash('md5')
              for await (const chunk of file.createReadStream({
                autoClose: false
              }))
                hash.update(chunk)
              return `<Contents><Key>${xml(key)}</Key><Size>${size}</Size><ETag>&quot;${hash.digest('hex')}&quot;</ETag></Contents>`
            } finally {
              await file.close()
            }
          })
        ))
      )
    }
    const truncated = remaining.length > page.length
    res
      .writeHead(200, { 'content-type': 'application/xml' })
      .end(
        `<ListBucketResult>${contents.join('')}<IsTruncated>${truncated}</IsTruncated>${truncated ? `<NextContinuationToken>${xml(page[page.length - 1])}</NextContinuationToken>` : ''}</ListBucketResult>`
      )
    return
  }
  // path has been checked above; a listing has already returned.
  const file = path!
  const access = {
    acl: signedHeaders['x-amz-acl'],
    cacheControl: signedHeaders['cache-control']
  }
  if (method === 'POST') {
    await multipart(dir, file, url, req, res, access)
    return
  }
  if (method === 'PUT' && url.searchParams.has('uploadId')) {
    await putPart(dir, url, req, res)
    return
  }
  if (method === 'DELETE' && url.searchParams.has('uploadId')) {
    await rm(uploadDir(dir, url.searchParams.get('uploadId')!), {
      recursive: true,
      force: true
    })
    res.writeHead(204).end()
    return
  }
  const copySource = signedHeaders['x-amz-copy-source']
  if (method === 'PUT' && copySource != null) {
    req.resume()
    const sourceKey = decodeURIComponent(copySource).replace(
      new RegExp(`^/?${space.bucket}/`),
      ''
    )
    const source = pathOfKey(dir, sourceKey)
    const held =
      source == null ? undefined : await stat(source).catch(() => undefined)
    if (source == null || held?.isFile() !== true) {
      res.writeHead(404).end('<Error><Code>NoSuchKey</Code></Error>')
      return
    }
    await mkdir(dirname(file), { recursive: true })
    const temp = join(dirname(file), `.upload-${randomUUID()}`)
    try {
      await pipeline(
        truncateTo == null
          ? createReadStream(source)
          : Readable.from([
              (await readFile(source)).subarray(0, Math.max(0, truncateTo))
            ]),
        createWriteStream(temp)
      )
      await rename(temp, file)
    } finally {
      await rm(temp, { force: true })
    }
    // REPLACE: the request's type and headers, not the source's.
    await writeSidecars(file, {
      contentType:
        req.headers['content-type'] ??
        (await readFile(`${source}.content-type`, 'utf8').catch(() =>
          contentType(file)
        )),
      ...access
    })
    res
      .writeHead(200, { 'content-type': 'application/xml' })
      .end(
        '<CopyObjectResult><ETag>&quot;copied&quot;</ETag></CopyObjectResult>'
      )
    return
  }
  if (method === 'PUT') {
    await mkdir(dirname(file), { recursive: true })
    const temp = join(dirname(file), `.upload-${randomUUID()}`)
    let taken = 0
    const trim = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        const out =
          truncateTo == null
            ? chunk
            : chunk.subarray(0, Math.max(0, truncateTo - taken))
        taken += out.length
        done(null, out)
      }
    })
    try {
      await pipeline(req, trim, createWriteStream(temp))
      await rename(temp, file)
      await writeSidecars(file, {
        contentType: req.headers['content-type'] ?? contentType(file),
        ...access
      })
    } finally {
      await rm(temp, { force: true })
    }
    res.writeHead(200).end()
    return
  }
  if (method === 'DELETE') {
    await rm(file, { force: true })
    for (const sidecar of SIDECARS)
      await rm(`${file}${sidecar}`, { force: true })
    res.writeHead(204).end()
    return
  }
  await serve(method, file, req, res, readBack)
}

/** A read with no signature: a public object is served, anything else is 403. */
async function anonymous(
  method: string,
  path: string | undefined,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  req.resume()
  const acl =
    path == null
      ? undefined
      : await readFile(`${path}.acl`, 'utf8').catch(() => undefined)
  const info =
    path == null ? undefined : await stat(path).catch(() => undefined)
  if (
    (method !== 'GET' && method !== 'HEAD') ||
    acl !== 'public-read' ||
    info?.isFile() !== true
  ) {
    res.writeHead(403).end('<Error><Code>AccessDenied</Code></Error>')
    return
  }
  await serve(method, path!, req, res, undefined)
}

/** Writes what is kept beside an object; a header not sent is not kept. */
async function writeSidecars(
  file: string,
  meta: { contentType: string; acl?: string; cacheControl?: string }
): Promise<void> {
  await writeFile(`${file}.content-type`, meta.contentType)
  if (meta.acl == null) await rm(`${file}.acl`, { force: true })
  else await writeFile(`${file}.acl`, meta.acl)
  if (meta.cacheControl == null)
    await rm(`${file}.cache-control`, { force: true })
  else await writeFile(`${file}.cache-control`, meta.cacheControl)
}

/** Where a multipart upload's parts wait: outside every key's directory. */
function uploadDir(dir: string, uploadId: string): string {
  if (!/^[0-9a-f-]{36}$/.test(uploadId)) throw new Error('bad upload id')
  return join(dir, '.multipart', uploadId)
}

/** `POST ?uploads` starts an upload; `POST ?uploadId` puts it together. */
async function multipart(
  dir: string,
  file: string,
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
  access: { acl?: string; cacheControl?: string }
): Promise<void> {
  if (url.searchParams.has('uploads')) {
    req.resume()
    const uploadId = randomUUID()
    await mkdir(uploadDir(dir, uploadId), { recursive: true })
    await writeFile(
      join(uploadDir(dir, uploadId), 'meta.json'),
      JSON.stringify({
        contentType: req.headers['content-type'] ?? contentType(file),
        ...access
      })
    )
    res
      .writeHead(200, { 'content-type': 'application/xml' })
      .end(
        `<InitiateMultipartUploadResult><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`
      )
    return
  }
  const uploadId = url.searchParams.get('uploadId')
  if (uploadId == null) {
    req.resume()
    res.writeHead(400).end()
    return
  }
  const held = uploadDir(dir, uploadId)
  const body = await new Promise<string>((resolve, reject) => {
    let text = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => (text += chunk))
    req.on('end', () => {
      resolve(text)
    })
    req.on('error', reject)
  })
  const meta = JSON.parse(
    await readFile(join(held, 'meta.json'), 'utf8').catch(() => 'null')
  ) as { contentType: string; acl?: string; cacheControl?: string } | null
  if (meta == null) {
    res.writeHead(404).end('<Error><Code>NoSuchUpload</Code></Error>')
    return
  }
  const numbers = [...body.matchAll(/<PartNumber>(\d+)<\/PartNumber>/g)].map(
    match => match[1]
  )
  await mkdir(dirname(file), { recursive: true })
  const temp = join(dirname(file), `.upload-${randomUUID()}`)
  try {
    const out = createWriteStream(temp)
    for (const number of numbers)
      await pipeline(createReadStream(join(held, `part-${number}`)), out, {
        end: false
      })
    out.end()
    await new Promise<void>((resolve, reject) => {
      out.once('finish', resolve)
      out.once('error', reject)
    })
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
  await writeSidecars(file, meta)
  await rm(held, { recursive: true, force: true })
  res
    .writeHead(200, { 'content-type': 'application/xml' })
    .end('<CompleteMultipartUploadResult/>')
}

/** One part of a multipart upload, kept until the upload is put together. */
async function putPart(
  dir: string,
  url: URL,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const held = uploadDir(dir, url.searchParams.get('uploadId')!)
  const number = Number(url.searchParams.get('partNumber'))
  if (!Number.isInteger(number) || number < 1 || !(await exists(held))) {
    req.resume()
    res.writeHead(404).end('<Error><Code>NoSuchUpload</Code></Error>')
    return
  }
  const hash = createHash('md5')
  const tap = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      hash.update(chunk)
      done(null, chunk)
    }
  })
  await pipeline(req, tap, createWriteStream(join(held, `part-${number}`)))
  res.writeHead(200, { etag: `"${hash.digest('hex')}"` }).end()
}

async function exists(path: string): Promise<boolean> {
  return (await stat(path).catch(() => undefined)) != null
}

/** A stored object, whole or a range of it, with its type and cache header. */
async function serve(
  method: string,
  file: string,
  req: IncomingMessage,
  res: ServerResponse,
  readBack: Buffer | undefined
): Promise<void> {
  const info = await stat(file).catch(() => undefined)
  if (info?.isFile() !== true) {
    res.writeHead(404).end('no such object')
    return
  }
  const type = await readFile(`${file}.content-type`, 'utf8').catch(() =>
    contentType(file)
  )
  const cacheControl = await readFile(`${file}.cache-control`, 'utf8').catch(
    () => undefined
  )
  if (cacheControl != null) res.setHeader('cache-control', cacheControl)
  const size = readBack?.length ?? info.size
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '')
  let start = 0
  let end = size - 1
  if (range != null) {
    start =
      range[1] === '' ? Math.max(0, size - Number(range[2])) : Number(range[1])
    end =
      range[1] === '' || range[2] === ''
        ? size - 1
        : Math.min(size - 1, Number(range[2]))
    if (start > end || start >= size) {
      res.writeHead(416, { 'content-range': `bytes */${size}` }).end()
      return
    }
    res.setHeader('content-range', `bytes ${start}-${end}/${size}`)
  }
  res.writeHead(range == null ? 200 : 206, {
    'content-type': type,
    'content-length': String(end - start + 1),
    'accept-ranges': 'bytes'
  })
  if (method === 'HEAD') res.end()
  else if (readBack != null) res.end(readBack.subarray(start, end + 1))
  else
    await pipeline(
      createReadStream(file, range == null ? undefined : { start, end }),
      res
    )
}

async function objectKeys(dir: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(join(dir, prefix), {
    withFileTypes: true
  }).catch(() => [])
  const keys: string[] = []
  for (const entry of entries) {
    const key = prefix + entry.name
    if (entry.isDirectory()) keys.push(...(await objectKeys(dir, key + '/')))
    else if (entry.isFile() && pathOfKey(dir, key) != null) keys.push(key)
  }
  return keys
}

function xml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function contentType(file: string): string {
  if (file.endsWith('.m3u8')) return 'application/vnd.apple.mpegurl'
  if (file.endsWith('.m4s')) return 'video/iso.segment'
  if (file.endsWith('.mp4')) return 'video/mp4'
  if (file.endsWith('.png')) return 'image/png'
  return 'application/octet-stream'
}

/** `20130524T000000Z` back into a Date. */
function parseAmzDate(value: string): Date {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(value)
  if (match == null) return new Date(0)
  const [, y, mo, d, h, mi, s] = match
  return new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}Z`)
}

/* c8 ignore start: the script itself, run by `npm run fake-space` */
async function main(): Promise<void> {
  // Read here, not at the top: importing the configuration reads (and may
  // write) `./serverConfig.json`, which the tests of the handler must not.
  const { serverConfig } = await import('../serverConfig')
  const host = process.env.TS_FAKE_SPACE_HOST ?? '127.0.0.1'
  // Another port only when 9199 is taken (another worktree's stand-in).
  const port = Number(process.env.TS_FAKE_SPACE_PORT ?? FAKE_SPACE_PORT)
  const dir =
    process.env.TS_FAKE_SPACE_DIR ?? join(serverConfig.workDir, 'space')
  await startFakeSpace({
    host,
    port,
    space: serverConfig.space,
    dir,
    log: process.env.TS_FAKE_SPACE_LOG
  })
  console.log(
    `a stand-in Space on http://${host}:${port}/${serverConfig.space.bucket}/`
  )
  console.log(`serving ${dir}/{videos,images,chat}, signatures enforced`)
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error)
    process.exit(1)
  })
}
/* c8 ignore stop */
