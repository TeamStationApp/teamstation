import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir, hostname } from 'node:os'
import { join } from 'node:path'

import { cloudInit, READY } from './cloudInit'
import { type DoApi, doApi, tokenFromEnv } from './doApi'
import * as gpu from './gpu'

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
  'autodirector reap'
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

export async function run(args: string[], deps: Deps): Promise<number> {
  const [group, command, ...rest] = args
  if (group === 'reap') {
    deps.print({ reaped: await gpu.reap(deps.api, deps.now()) })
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
      const droplet = await gpu.up(deps.api, {
        sizeSlug,
        hours,
        callerIp: await deps.callerIp(),
        publicKey: deps.publicKey(),
        keyName: `${hostname().split('.')[0]} (autodirector)`,
        userData: cloudInit(branch),
        now: deps.now()
      })
      deps.print({ created: droplet.name, id: droplet.id, size: sizeSlug })
      if (rest.includes('--wait')) {
        deps.print({
          ready: droplet.name,
          ip: await waitReady(deps, droplet.name)
        })
      }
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

/* c8 ignore start: the real world the tests replace */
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
      spawnSync(
        'ssh',
        [
          '-o',
          'StrictHostKeyChecking=accept-new',
          '-o',
          `UserKnownHostsFile=${join(homedir(), '.ssh', 'autodirector_known_hosts')}`,
          '-o',
          `HostKeyAlias=${name}`,
          '-o',
          'ConnectTimeout=10',
          `root@${ip}`,
          ...command
        ],
        {
          stdio:
            command.length === 0 ? 'inherit' : ['ignore', 'inherit', 'inherit']
        }
      ).status ?? 1,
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
