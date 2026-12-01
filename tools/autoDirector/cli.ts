import { spawnSync } from 'node:child_process'
import { chmodSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, hostname } from 'node:os'
import { join } from 'node:path'

import { cloudInit, copySourceInit, MOUNT, READY } from './cloudInit'
import * as corpus from './corpus'
import * as scorebook from './scorebook'
import { type DoApi, doApi, tokenFromEnv } from './doApi'
import * as gpu from './gpu'
import { runLabeling } from './labeling/cli'
import { loadGold, pickSubset, reviewItems } from './review/gold'
import { startReview } from './review/server'

/**
 * `npm run autodirector -- <group> <command> …`, from the repository root.
 *
 * Every command prints one JSON line per result on stdout, so a timing log or
 * an agent can read it back. Nothing here prints the token.
 */

export interface Deps {
  api: DoApi
  print: (line: unknown) => void
  callerIp: () => Promise<string>
  publicKey: () => string
  ssh: (target: { ip: string; name: string }, command: string[]) => number
  /** Runs one command line on a Droplet and returns what it printed. */
  sshRead: (
    target: { ip: string; name: string },
    command: string
  ) => { status: number; stdout: string }
  /** Copies a local file to a Droplet path; the exit status. */
  copyTo: (
    target: { ip: string; name: string },
    local: string,
    remote: string
  ) => number
  /** Runs one command line on a host over SSH and returns what it printed. */
  remote: (host: string, command: string) => { status: number; stdout: string }
  /** Writes a file only its owner can read. */
  writeSecret: (path: string, text: string) => void
  readText: (path: string) => string
  /** Starts the gold review page and answers its address. */
  review: (options: {
    batches: string
    labels: string
    gold: string
    port: number
    host: string
    subset?: string
  }) => Promise<string>
  sleep: (ms: number) => Promise<void>
  now: () => Date
}

export function option(
  args: string[],
  name: string,
  fallback?: string
): string | undefined {
  const at = args.indexOf(`--${name}`)
  if (at < 0) return fallback
  const value = args[at + 1]
  if (value == null || value.startsWith('--')) {
    throw new Error(`--${name} needs a value`)
  }
  return value
}

export const USAGE = [
  'autodirector gpu up --size <slug> [--hours 3] [--branch <branch>] [--wait]',
  'autodirector gpu status',
  'autodirector gpu ssh <name> [-- <command…>]',
  'autodirector gpu down <name>',
  'autodirector gpu copy <name>',
  'autodirector reap',
  'autodirector corpus manifest --host <ssh host> --out <file> [--config <path>] [--seed <n>] [--max 30]',
  'autodirector corpus manifest --host <ssh host> --out <file> --base <manifest> [--add <game>:<split>,…] [--drop <game>,…]',
  'autodirector corpus events --host <ssh host> --manifest <file> --out <file> [--config <path>]',
  'autodirector corpus key create --bucket <bucket> --out <file>',
  'autodirector corpus key delete --key-file <file>',
  'autodirector corpus keys',
  'autodirector corpus push <droplet> --manifest <file> --key-file <file>',
  'autodirector labeling init|status --batches <dir> --labels <dir>',
  'autodirector labeling next --batches <dir> --labels <dir> [--count 4] [--reclaim]',
  'autodirector labeling check <batch>|--all --batches <dir> --labels <dir>',
  'autodirector review --batches <dir> --labels <dir> --gold <file> [--subset <file>] [--port 8787] [--host 127.0.0.1]',
  'autodirector review subset --batches <dir> --labels <dir> --gold <file> --out <file> [--roles 100] [--cuts 600]'
].join('\n')

async function waitReady(deps: Deps, name: string): Promise<string> {
  for (let tries = 0; tries < 120; tries++) {
    const droplet = await gpu.findDroplet(deps.api, name)
    const ip = gpu.publicIp(droplet)
    if (droplet.status === 'active' && ip != null) {
      if (deps.ssh({ ip, name }, ['test', '-f', READY]) === 0) return ip
    }
    await deps.sleep(10000)
  }
  throw new Error(`${name} did not finish first boot in 20 minutes`)
}

function keyName(): string {
  return `${hostname().split('.')[0]} (autodirector)`
}

/** The key a Droplet uses to read the corpus from a copy source. */
const COPY_KEY = '/root/.ssh/autodirector-copy'

/**
 * Brings the corpus to the Droplet's own region when the newest copy is in
 * another one. A small CPU Droplet attaches the newest volume read-only next
 * to it; the GPU Droplet pulls from it with rsync, which skips what it already
 * has, so a rerun after a failure resumes. The source Droplet is destroyed and
 * the firewall narrowed back to the caller whatever happens.
 */
async function copyCorpus(
  deps: Deps,
  target: { name: string; ip: string; region: string }
): Promise<void> {
  const volumes = await gpu.corpusVolumes(deps.api)
  const from = gpu.currentVolume(volumes)
  const to = volumes.find(one => one.region.slug === target.region)
  if (from == null || to == null || from.id === to.id) {
    deps.print({ copy: 'not needed', region: target.region })
    return
  }
  const callerIp = await deps.callerIp()
  const source = await gpu.startCopySource(deps.api, from, {
    publicKey: deps.publicKey(),
    keyName: keyName(),
    userData: copySourceInit(),
    now: deps.now()
  })
  deps.print({ copySource: source.name, region: from.region.slug })
  try {
    const sourceIp = await waitReady(deps, source.name)
    await gpu.ensureFirewall(deps.api, callerIp, [target.ip])
    const key = deps.sshRead(
      target,
      `test -f ${COPY_KEY} || ssh-keygen -q -t ed25519 -N '' -C autodirector-copy -f ${COPY_KEY}; cat ${COPY_KEY}.pub`
    )
    const publicKey = key.stdout.trim()
    if (
      key.status !== 0 ||
      !/^ssh-ed25519 [A-Za-z0-9+/=]+ autodirector-copy$/.test(publicKey)
    ) {
      throw new Error(`could not make a copy key on ${target.name}`)
    }
    const sourceTarget = { ip: sourceIp, name: source.name }
    if (
      deps.ssh(sourceTarget, [
        `echo '${publicKey}' >> /root/.ssh/authorized_keys`
      ]) !== 0
    ) {
      throw new Error(`could not let ${target.name} into ${source.name}`)
    }
    const started = deps.now().getTime()
    const status = deps.ssh(target, [
      `rsync -a --whole-file --info=stats1 -e 'ssh -i ${COPY_KEY} -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15' root@${sourceIp}:${MOUNT}/ ${MOUNT}/`
    ])
    if (status !== 0) {
      throw new Error(
        `copying the corpus from ${from.region.slug} to ${target.region} exited ${status}; ` +
          `\`gpu copy ${target.name}\` resumes it`
      )
    }
    await gpu.markCurrent(deps.api, to, from)
    deps.print({
      copied: {
        from: from.region.slug,
        to: target.region,
        minutes: Math.round((deps.now().getTime() - started) / 60000)
      }
    })
  } finally {
    await gpu.down(deps.api, source.name)
    await gpu.ensureFirewall(deps.api, callerIp)
    deps.print({ destroyed: source.name })
  }
}

export async function run(args: string[], deps: Deps): Promise<number> {
  const [group, command, ...rest] = args
  if (group === 'reap') {
    deps.print({ reaped: await gpu.reap(deps.api, deps.now()) })
    return 0
  }
  if (group === 'corpus') return await runCorpus(command, rest, deps)
  if (group === 'labeling') return runLabeling(command, rest, deps.print)
  if (group === 'review' && command === 'subset') {
    const batches = required(rest, 'batches')
    const labels = required(rest, 'labels')
    const subset = pickSubset(
      reviewItems(batches, labels),
      loadGold(required(rest, 'gold')),
      Number(option(rest, 'roles', '100')),
      Number(option(rest, 'cuts', '600'))
    )
    writeFileSync(required(rest, 'out'), `${JSON.stringify(subset, null, 1)}\n`)
    deps.print({
      subset: { roles: subset.roles.length, cuts: subset.cuts.length }
    })
    return 0
  }
  if (group === 'review') {
    const flags = [command ?? '', ...rest]
    const server = await deps.review({
      batches: required(flags, 'batches'),
      labels: required(flags, 'labels'),
      gold: required(flags, 'gold'),
      port: Number(option(flags, 'port', '8787')),
      host: option(flags, 'host', '127.0.0.1') ?? '127.0.0.1',
      subset: option(flags, 'subset')
    })
    deps.print({ review: server })
    return 0
  }
  if (group !== 'gpu') {
    deps.print({ usage: USAGE })
    return 2
  }
  switch (command) {
    case 'up': {
      const sizeSlug = option(rest, 'size')
      if (sizeSlug == null) throw new Error('--size is required')
      const hours = Number(option(rest, 'hours', '3'))
      const branch = option(rest, 'branch', 'paul/autoDirectorTraining') ?? ''
      const made = await gpu.up(deps.api, {
        sizeSlug,
        hours,
        callerIp: await deps.callerIp(),
        publicKey: deps.publicKey(),
        keyName: keyName(),
        userData: cloudInit(branch),
        now: deps.now()
      })
      const { name, id } = made.droplet
      deps.print({ created: name, id, size: sizeSlug, region: made.region })
      // The corpus must be in the Droplet's region before anything runs on
      // it, so a Droplet away from the newest copy always waits and copies.
      if (made.copyFrom == null && !rest.includes('--wait')) return 0
      const ip = await waitReady(deps, name)
      if (made.copyFrom != null) {
        await copyCorpus(deps, { name, ip, region: made.region })
      }
      deps.print({ ready: name, ip })
      return 0
    }
    case 'copy': {
      const [name] = rest
      if (name == null) throw new Error('gpu copy needs a Droplet name')
      const droplet = await gpu.findDroplet(deps.api, name)
      const region = droplet.region?.slug
      if (region == null) throw new Error(`${name} has no region yet`)
      const ip = await waitReady(deps, name)
      await copyCorpus(deps, { name, ip, region })
      return 0
    }
    case 'status': {
      const rows = await gpu.status(deps.api, deps.now())
      for (const row of rows) deps.print(row)
      if (rows.length === 0) deps.print({ droplets: 0 })
      return 0
    }
    case 'ssh': {
      const [name, ...more] = rest
      if (name == null) throw new Error('gpu ssh needs a Droplet name')
      const droplet = await gpu.findDroplet(deps.api, name)
      const ip = gpu.publicIp(droplet)
      if (ip == null) throw new Error(`${name} has no public address yet`)
      const command = more[0] === '--' ? more.slice(1) : more
      return deps.ssh({ ip, name }, command)
    }
    case 'down': {
      const [name] = rest
      if (name == null) throw new Error('gpu down needs a Droplet name')
      const droplet = await gpu.down(deps.api, name)
      deps.print({ destroyed: droplet.name })
      return 0
    }
    default:
      deps.print({ usage: USAGE })
      return 2
  }
}

const PRODUCTION_CONFIG = '/srv/teamstation/serverConfig.json'
export const REMOTE_MANIFEST = `${MOUNT}/manifest.json`
export const REMOTE_KEY = '/root/.spaces-read'

function required(args: string[], name: string): string {
  const value = option(args, name)
  if (value == null) throw new Error(`--${name} is required`)
  return value
}

async function runCorpus(
  command: string | undefined,
  rest: string[],
  deps: Deps
): Promise<number> {
  if (command === 'manifest') {
    const host = required(rest, 'host')
    const out = required(rest, 'out')
    const config =
      option(rest, 'config', PRODUCTION_CONFIG) ?? PRODUCTION_CONFIG
    const seed = Number(option(rest, 'seed', '20261128'))
    const max = Number(option(rest, 'max', String(corpus.MAX_GAMES)))
    const base = option(rest, 'base')
    const answer = deps.remote(host, corpus.manifestCommand(config))
    if (answer.status !== 0) {
      throw new Error(`the manifest query on ${host} exited ${answer.status}`)
    }
    const rows = corpus.parseRows(answer.stdout)
    const list = (name: string): string[] =>
      (option(rest, name) ?? '').split(',').filter(one => one !== '')
    const manifest =
      base == null
        ? corpus.buildManifest(rows, seed, deps.now(), max)
        : corpus.editManifest(
            JSON.parse(deps.readText(base)) as corpus.Manifest,
            rows,
            list('add').map(one => {
              const [gameId, split] = one.split(':')
              if (!['train', 'validation', 'test'].includes(split))
                throw new Error(`--add wants <game>:<split>, not ${one}`)
              return { gameId, split: split as corpus.Split }
            }),
            list('drop'),
            deps.now()
          )
    deps.writeSecret(out, `${JSON.stringify(manifest, null, 2)}\n`)
    deps.print({ report: corpus.report(manifest).split('\n') })
    return 0
  }
  if (command === 'events') {
    const host = required(rest, 'host')
    const out = required(rest, 'out')
    const config =
      option(rest, 'config', PRODUCTION_CONFIG) ?? PRODUCTION_CONFIG
    const manifest = JSON.parse(
      deps.readText(required(rest, 'manifest'))
    ) as corpus.Manifest
    const ids = manifest.games.map(game => game.gameId)
    const answer = deps.remote(host, scorebook.eventsCommand(config, ids))
    if (answer.status !== 0) {
      throw new Error(`the events query on ${host} exited ${answer.status}`)
    }
    const book = scorebook.parseScorebook(answer.stdout)
    deps.writeSecret(out, `${JSON.stringify(book)}\n`)
    deps.print({
      lagSec: book.lagSec,
      games: scorebook.scorebookReport(book, ids)
    })
    return 0
  }
  if (command === 'key') {
    const [what] = rest
    if (what === 'create') {
      const key = await corpus.createReadKey(
        deps.api,
        required(rest, 'bucket'),
        deps.now()
      )
      deps.writeSecret(
        required(rest, 'out'),
        `${JSON.stringify(key, null, 2)}\n`
      )
      deps.print({ created: key.name, bucket: key.bucket, permission: 'read' })
      return 0
    }
    if (what === 'delete') {
      const key = JSON.parse(
        deps.readText(required(rest, 'key-file'))
      ) as corpus.SpacesKey
      await corpus.deleteKey(deps.api, key.accessKey)
      deps.print({ deleted: key.name })
      return 0
    }
  }
  if (command === 'keys') {
    deps.print({ readKeysLeft: await corpus.readKeysLeft(deps.api) })
    return 0
  }
  if (command === 'push') {
    const [name] = rest
    if (name == null || name.startsWith('--'))
      throw new Error('corpus push needs a Droplet name')
    const droplet = await gpu.findDroplet(deps.api, name)
    const ip = gpu.publicIp(droplet)
    if (ip == null) throw new Error(`${name} has no public address yet`)
    const target = { ip, name }
    for (const [local, remote] of [
      [required(rest, 'manifest'), REMOTE_MANIFEST],
      [required(rest, 'key-file'), REMOTE_KEY]
    ]) {
      if (deps.copyTo(target, local, remote) !== 0) {
        throw new Error(`copying to ${name}:${remote} failed`)
      }
    }
    if (deps.ssh(target, ['chmod', '600', REMOTE_MANIFEST, REMOTE_KEY]) !== 0) {
      throw new Error(`could not restrict the copies on ${name}`)
    }
    deps.print({ pushed: name, files: [REMOTE_MANIFEST, REMOTE_KEY] })
    return 0
  }
  deps.print({ usage: USAGE })
  return 2
}

/* c8 ignore start: the real world the tests replace */
const SSH_OPTIONS = (name: string): string[] => [
  '-o',
  'StrictHostKeyChecking=accept-new',
  '-o',
  `UserKnownHostsFile=${join(homedir(), '.ssh', 'autodirector_known_hosts')}`,
  '-o',
  `HostKeyAlias=${name}`,
  '-o',
  'ConnectTimeout=10'
]

function lazyApi(): DoApi {
  let api: DoApi | undefined
  const real = (): DoApi => (api ??= doApi(tokenFromEnv()))
  return {
    get: async path => await real().get(path),
    post: async (path, body) => await real().post(path, body),
    put: async (path, body) => await real().put(path, body),
    del: async path => {
      await real().del(path)
    }
  }
}

export function realDeps(): Deps {
  return {
    // Built on first use, so the labeling and review commands, which never
    // call DigitalOcean, run without a token.
    api: lazyApi(),
    print: line => {
      process.stdout.write(`${JSON.stringify(line)}\n`)
    },
    callerIp: async () => {
      const response = await fetch('https://api.ipify.org')
      return (await response.text()).trim()
    },
    publicKey: () =>
      readFileSync(join(homedir(), '.ssh', 'id_ed25519.pub'), 'utf8'),
    // Each Droplet's host key is pinned under its own name, in a file of the
    // tool's own: DigitalOcean reuses addresses, so pinning by address would
    // turn the next Droplet on a recycled address into a "host key changed".
    ssh: ({ ip, name }, command) =>
      spawnSync('ssh', [...SSH_OPTIONS(name), `root@${ip}`, ...command], {
        stdio:
          command.length === 0 ? 'inherit' : ['ignore', 'inherit', 'inherit']
      }).status ?? 1,
    sshRead: ({ ip, name }, command) => {
      const answer = spawnSync(
        'ssh',
        [...SSH_OPTIONS(name), `root@${ip}`, command],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }
      )
      return { status: answer.status ?? 1, stdout: answer.stdout }
    },
    copyTo: ({ ip, name }, local, remote) =>
      spawnSync(
        'scp',
        [...SSH_OPTIONS(name), '-q', local, `root@${ip}:${remote}`],
        {
          stdio: 'inherit'
        }
      ).status ?? 1,
    remote: (host, command) => {
      const answer = spawnSync(
        'ssh',
        ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', host, command],
        {
          encoding: 'utf8',
          maxBuffer: 256 * 1024 * 1024,
          stdio: ['ignore', 'pipe', 'inherit']
        }
      )
      return { status: answer.status ?? 1, stdout: answer.stdout }
    },
    writeSecret: (path, text) => {
      writeFileSync(path, text, { mode: 0o600 })
      // `mode` applies only when the file is new; an old one keeps its own.
      chmodSync(path, 0o600)
    },
    readText: path => readFileSync(path, 'utf8'),
    review: async ({ port, host, ...options }) => {
      const server = await startReview(options, port, host)
      const address = server.address()
      return `http://${host}:${typeof address === 'object' && address != null ? address.port : port}/`
    },
    sleep: async ms => {
      await new Promise(resolve => setTimeout(resolve, ms))
    },
    now: () => new Date()
  }
}

if (require.main === module) {
  run(process.argv.slice(2), realDeps()).then(
    code => {
      process.exitCode = code
    },
    (error: unknown) => {
      process.stderr.write(
        `${error instanceof Error ? error.message : String(error)}\n`
      )
      process.exitCode = 1
    }
  )
}
/* c8 ignore stop */
