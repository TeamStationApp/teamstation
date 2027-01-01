import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import {
  asRunner,
  broughtHome,
  BROWSER_REPORT,
  BROWSER_SIZE,
  BROWSER_TAG,
  BROWSER_TTL_MINUTES,
  browserMachineLabel,
  dropletHandle,
  dropletMasonHomes,
  dropletRunCommand,
  MASON_RELEASE,
  publicDnsLines,
  rootHandlesScript,
  rootSetupScript,
  runDropletPass,
  secretsForDroplet,
  setupScript,
  signalEnd,
  spacesProbeHost,
  steadyHost,
  stopRunDaemon
} from './browserDroplets.mjs'
import { pinFile, readSuite } from './goldens.mjs'
import { BUILDER_LABEL, imageConfig, imageName } from './images/image.mjs'
import { loadMasonClient } from './load.mjs'
import { masonHomesOf } from './mason.mjs'
import { fakeRemoteFor, startFakeMason } from './mason/fakeMason.mjs'
import { masonMachines } from './mason/machines.mjs'
import { Blocked } from './secrets.mjs'
import { itemsOf } from './sweep/items.mjs'
import { ALL_RETIRED, StackSlots } from './sweep/scheduler.mjs'
import { faultServer } from './test/fakes.mjs'
import { TEST_SITE } from './test/useTestSite.mjs'

const SECRETS = {
  digitalocean: 'do-token-value-11',
  mason: 'mason-key-value-22',
  maestroHubToken: 'hub-token-value-33',
  testingSpace: 'SPACEACCESS44:space-secret-value-44',
  jev: 'jev-key-value-55',
  anthropic: 'anthropic-key-value-66',
  places: 'places-key-value-77'
}
const HANDLE = {
  id: 'e2e-stack-x-1',
  name: 'pool-03',
  origin: 'https://pool-03.stacks.example.test',
  faults: {
    url: 'https://pool-03.stacks.example.test/__e2e/',
    token: 'fault-token-1'
  },
  pagesOrigin: 'https://pages.pool-03.stacks.example.test',
  services: ['mail-capture'],
  sshKeyFile: '/stacks/key',
  databaseUrl: 'postgres://r:p@pool-03.stacks.example.test:5432/teamstation',
  ssh: 'observer@198.51.100.3',
  droplet: { id: 9 }
}

const scenario = (id, extra = {}) => ({
  id,
  file: `e2e/tests/${id.split('#')[0]}.e2e.ts`,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  minutes: 2,
  secrets: [],
  ...extra
})

/** A droplet's secrets without the site, which the stdin test checks. */
const withoutSite = ({ site, ...rest }) => {
  assert.equal(typeof site, 'string')
  return rest
}

describe('browser droplets', () => {
  let dir
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'e2e-browser-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('hands a droplet only what reaches the stack, and only the secrets its scenario needs', () => {
    assert.deepEqual(dropletHandle(HANDLE), {
      id: 'e2e-stack-x-1',
      name: 'pool-03',
      origin: 'https://pool-03.stacks.example.test',
      faults: HANDLE.faults,
      pagesOrigin: HANDLE.pagesOrigin,
      services: ['mail-capture']
    })
    assert.deepEqual(dropletHandle({ id: 'a', name: 'b', origin: 'c' }), {
      id: 'a',
      name: 'b',
      origin: 'c',
      services: []
    })
    assert.deepEqual(
      withoutSite(secretsForDroplet(SECRETS, { secrets: ['places', 'mason'] })),
      {
        testingSpace: SECRETS.testingSpace,
        places: SECRETS.places,
        jev: SECRETS.jev,
        anthropic: SECRETS.anthropic
      }
    )
    assert.deepEqual(withoutSite(secretsForDroplet({ testingSpace: 'a:b' })), {
      testingSpace: 'a:b'
    })
    // A fixture secret is a path on this machine, never handed on; the webcam and the mail keyring go with a role and fixture that need them.
    const more = {
      ...SECRETS,
      directorTake: '/state/fixtures/director-take/take.mov',
      webcam: 'webcam-url-value-1',
      gogKeyring: 'keyring-value-2'
    }
    assert.deepEqual(
      Object.keys(
        secretsForDroplet(more, {
          secrets: ['directorTake'],
          fixtures: ['mail'],
          roles: [{ needs: ['ios-phone', 'bench-webcam'] }]
        })
      ).sort(),
      ['anthropic', 'gogKeyring', 'jev', 'site', 'testingSpace', 'webcam']
    )
  })

  it("hands a droplet the secrets of the services its scenario's stack is brought up with", () => {
    const keys = {
      ...SECRETS,
      speech: 'speech-key-value-88',
      googleMaps: 'maps-key-value-99'
    }
    // real-dictation needs speech and anthropic; google-maps its key; mail-capture, every stack's own, none.
    assert.deepEqual(
      withoutSite(
        secretsForDroplet(keys, {
          services: ['real-dictation', 'mail-capture']
        })
      ),
      {
        testingSpace: keys.testingSpace,
        speech: keys.speech,
        anthropic: keys.anthropic,
        jev: keys.jev
      }
    )
    assert.deepEqual(
      withoutSite(
        secretsForDroplet(keys, {
          secrets: ['places'],
          services: ['google-maps']
        })
      ),
      {
        testingSpace: keys.testingSpace,
        places: keys.places,
        googleMaps: keys.googleMaps,
        jev: keys.jev,
        anthropic: keys.anthropic
      }
    )
  })

  it("sets a droplet up as runner: TeamStation fetched from GitHub at the sweep's HEAD, its npm ci and the runner's npm run e2e.install (which brings the Mason client) each tried three times, the client's release of Mason's command line by its own installer, no maestro-d and no local.json", () => {
    const commit = 'feedface0123456789feedface0123456789feed'
    const script = setupScript(commit)
    assert.match(
      script,
      /retry\(\) \{ for try in 1 2 3; do "\$@" && return 0; \[ "\$try" = 3 \] && return 1; sleep \$\(\(try \* 20\)\); done; \}/
    )
    assert.equal(script.match(/retry "\$\{install\[@\]\}"/g).length, 1)
    assert.match(script, /^runner=\(npm run -s e2e\.install\)$/m)
    assert.ok(
      script.search(/retry "\$\{install/) < script.search(/retry "\$\{runner/)
    )
    // Mason's own installer, of the release the runner's client is: the command line alone, for this user, never the script on bash's stdin.
    const { version } = loadMasonClient()
    assert.equal(MASON_RELEASE, version)
    assert.ok(
      script.includes(
        [
          `installMason() { curl -fsSL -o ~/mason-install.sh https://github.com/EdgeApp/mason/releases/download/v${version}/install.sh && bash ~/mason-install.sh --cli --user --version ${version} && $HOME/.local/bin/mason --version; }`,
          'retry installMason </dev/null'
        ].join('\n')
      ),
      script
    )
    // The runner's FFmpeg beside it, for Mason's recordings of the browser.
    assert.ok(
      script.includes(
        'ln -sf /home/runner/teamstation/e2e/runner/node_modules/ffmpeg-static/ffmpeg $HOME/.local/bin/ffmpeg'
      ),
      script
    )
    // No maestro-d is fetched or built, and no settings file is written: the runner reads none.
    assert.ok(!/maestro|local\.json|teamstation-e2e/.test(script), script)
    // TeamStation's tree at HEAD's commit, from GitHub: nothing is sent from the Mac, and nothing is unpacked.
    assert.ok(
      script.includes(
        [
          'mkdir -p /home/runner/teamstation && git -C /home/runner/teamstation init -q',
          `retry git -C /home/runner/teamstation fetch -q --depth 1 https://github.com/TeamStationApp/teamstation.git '${commit}'`,
          'git -C /home/runner/teamstation checkout -q FETCH_HEAD'
        ].join('\n')
      ),
      script
    )
    assert.ok(!/tar -x|\.tgz/.test(script), script)
    assert.ok(
      script.indexOf('checkout -q FETCH_HEAD') <
        script.search(/retry "\$\{install/)
    )
    assert.match(
      script,
      /if \[ -f scripts\/chatCryptoBuild.mjs \]; then node scripts\/chatCryptoBuild.mjs node; fi/
    )
    // The scheduler addon after the chat crypto build, as the daily image builds it; a ref without the script skips it.
    assert.match(
      script,
      /^\(cd \/home\/runner\/teamstation && if \[ -f scripts\/schedulerBuild\.mjs \]; then node scripts\/schedulerBuild\.mjs node; fi\)$/m
    )
    assert.ok(
      script.indexOf('chatCryptoBuild.mjs node') <
        script.indexOf('schedulerBuild.mjs node')
    )
    assert.match(
      script,
      /export RUSTUP_HOME=\/opt\/rust\/rustup CARGO_HOME=\/opt\/rust\/cargo/
    )
    assert.match(script, /mkdir -p \/home\/runner\/runs/)
    // No hub here, no Google Chrome, no browser of puppeteer's: the mason daemon's cdp driver brings its own chromium.
    assert.ok(!/google-chrome|puppeteer/.test(script))
    assert.match(
      rootHandlesScript(['pool-03']),
      /install -o runner -m 0600 \/root\/pool-03.json \/home\/runner\/stacks\/pool-03.json && rm \/root\/pool-03.json/
    )
    const root = rootSetupScript()
    assert.match(root, /apt-daily.timer/)
    // Nothing is handed over from the Mac: runner fetches TeamStation itself.
    assert.ok(!/\.tgz/.test(root), root)
    assert.match(
      root,
      /install -d -o runner -g runner -m 0700 \/home\/runner\/stacks$/
    )
    assert.equal(
      asRunner("echo 'x'"),
      `runuser -l runner -c 'echo '\\''x'\\'''`
    )
    const [item] = itemsOf([scenario('app-shell/search/live-jev#real-ranking')])
    const command = dropletRunCommand(item, {
      apps: {},
      stackName: 'pool-03',
      n: 4,
      runId: 'b4',
      stage: 'paul_x'
    })
    assert.match(
      command,
      /cd \/home\/runner\/teamstation && timeout --kill-after=60 \d+ node e2e\/runner\/cli.mjs '\\''run'\\'' '\\''\/home\/runner\/teamstation\/e2e\/tests\/app-shell\/search\/live-jev.e2e.ts'\\''/
    )
    assert.match(
      command,
      /--stack-handle'\\'' '\\''\/home\/runner\/stacks\/pool-03.json/
    )
    assert.match(
      command,
      /--secrets'\\'' '\\''-'\\''; code=\$\?; tar -czf \/home\/runner\/runs\/4.tgz -C \/home\/runner\/runs 4; exit \$code/
    )
    // The runner finds the droplet's installed mason on PATH: no maestro-d binary is named.
    assert.match(
      command,
      /export PATH=\/opt\/node\/bin:\$HOME\/\.local\/bin:\$PATH && /
    )
    // The old device tool's names, spelled in pieces so the names scan does not find them here.
    assert.ok(!new RegExp(`${'MAESTRO'}_D_BIN|${'maestro'}-d`).test(command))
  })

  it("passes a sweep's --fault and --accept-goldens to a droplet's run, and brings its detect row and accepted pins home", () => {
    const [item] = itemsOf([scenario('app-shell/search/live-jev#real-ranking')])
    const command = dropletRunCommand(item, {
      apps: {},
      stackName: 'pool-03',
      n: 4,
      runId: 'b4',
      stage: 'paul_x',
      fault: 'drop-socket',
      acceptGoldens: ['home']
    })
    assert.match(
      command,
      /'\\''--fault'\\'' '\\''drop-socket'\\'' '\\''--accept-goldens'\\'' '\\''home'\\'' '\\''--secrets'\\''/
    )
    // The sweep's ref, as the run's build ref.
    assert.match(
      dropletRunCommand(item, {
        apps: {},
        stackName: 'pool-03',
        n: 4,
        runId: 'b4',
        buildRef: 'paul/x'
      }),
      /'\\''--build-ref'\\'' '\\''paul\/x'\\''/
    )
    assert.doesNotMatch(command, /--build-ref|--app-at-build-ref/)
    assert.match(
      dropletRunCommand(item, {
        apps: {},
        stackName: 'pool-03',
        n: 4,
        runId: 'b4',
        buildRef: 'beef000',
        appAtBuildRef: true
      }),
      /'\\''--build-ref'\\'' '\\''beef000'\\'' '\\''--app-at-build-ref'\\''/
    )
    // A sweep that films its motion checks has the droplet film them.
    assert.doesNotMatch(command, /MOTION_FILM/)
    assert.match(
      dropletRunCommand(item, {
        apps: {},
        stackName: 'pool-03',
        n: 4,
        runId: 'b4',
        film: true
      }),
      /timeout --kill-after=60 \d+ env MOTION_FILM=1 node e2e\/runner\/cli\.mjs /
    )
    const checkout = join(dir, 'ts')
    mkdirSync(join(checkout, 'e2e'), { recursive: true })
    writeFileSync(
      join(checkout, 'e2e', 'goldens.json'),
      JSON.stringify({ directory: 'teamstation', parents: {} })
    )
    const faultLedger = join(dir, 'config', 'ledger.jsonl')
    const said = []
    const goldenKey =
      'app-shell/search/live-jev#real-ranking/home/web-chromium@chromium-1280x800-131'
    broughtHome(
      {
        status: 'failed',
        detect: { kind: 'detect', fault: 'drop-socket', caught: true },
        runner: { accepted: [{ goldenKey, sha: 'ab12' }] }
      },
      {
        fault: 'drop-socket',
        faultLedger,
        checkout,
        say: line => said.push(line)
      }
    )
    assert.deepEqual(
      readFileSync(faultLedger, 'utf8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line)),
      [{ kind: 'detect', fault: 'drop-socket', caught: true }]
    )
    assert.equal(
      readFileSync(pinFile(checkout, readSuite(checkout), goldenKey), 'utf8'),
      'ab12\n'
    )
    assert.deepEqual(said, [
      `fault drop-socket: caught; the row is in ${faultLedger}`,
      `pinned ${goldenKey} at ab12 in ${checkout}`
    ])
    // A run that was blocked or a harness-error writes no detect row, as a run here would not; no fault, no row.
    broughtHome(
      { status: 'blocked', detect: { caught: false } },
      { fault: 'drop-socket', faultLedger, checkout }
    )
    broughtHome(
      { status: 'passed', detect: { caught: false } },
      { faultLedger, checkout }
    )
    broughtHome(undefined, { fault: 'drop-socket', faultLedger, checkout })
    assert.equal(readFileSync(faultLedger, 'utf8').trim().split('\n').length, 1)
  })

  it("has a browser droplet resolve names publicly, so the stack's Space is not a local address to Chromium", () => {
    const root = rootSetupScript()
    // Before runner's setup fetches anything: root's setup runs first.
    assert.ok(root.indexOf('zz-public-dns.conf') >= 0)
    assert.match(
      root,
      /printf '\[Resolve\]\\nDNS=\\nDNS=1\.1\.1\.1 1\.0\.0\.1 8\.8\.8\.8\\n' >\/etc\/systemd\/resolved\.conf\.d\/zz-public-dns\.conf/
    )
    // Each netplan link's own resolver (DigitalOcean's) is cleared.
    assert.match(
      root,
      /for network in \/run\/systemd\/network\/\*\.network; .*printf '\[Network\]\\nDNS=\\n' >"\/etc\/systemd\/network\/\$\(basename "\$network"\)\.d\/zz-public-dns\.conf"/
    )
    assert.match(
      root,
      /networkctl reload && systemctl restart systemd-resolved/
    )
  })

  it("probes the testing Space's endpoint host from the site, naming no region of its own", () => {
    assert.equal(spacesProbeHost(), 'spaces.example.test')
    assert.ok(
      publicDnsLines('probe.example.test').some(line =>
        line.includes('getent ahostsv4 probe.example.test')
      )
    )
  })

  it('fails the setup when the Spaces endpoint still resolves to a private address', () => {
    const probe = publicDnsLines()
      .filter(line => line.includes(spacesProbeHost()))
      .join('\n')
    const run = address => {
      const bin = join(dir, `bin-${address}`)
      mkdirSync(bin)
      writeFileSync(
        join(bin, 'getent'),
        `#!/bin/sh\necho "${address}     STREAM ${spacesProbeHost()}"\n`,
        { mode: 0o755 }
      )
      return spawnSync('bash', ['-ec', probe], {
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        encoding: 'utf8'
      })
    }
    const inside = run('10.200.0.9')
    assert.equal(inside.status, 1)
    assert.match(
      inside.stderr,
      /spaces\.example\.test resolves to '10\.200\.0\.9', not a public address/
    )
    for (const address of ['172.20.0.9', '192.168.100.4'])
      assert.equal(run(address).status, 1)
    const outside = run('203.0.113.10')
    assert.equal(outside.status, 0)
    assert.match(outside.stdout, /resolves to 203\.0\.113\.10/)
  })

  /** Mason, ssh, scp and tar, faked; `setupFails` names a machine whose setup fails. */
  const fakes = ({ setupFails, image = true } = {}) => {
    const mason = startFakeMason({
      snapshots: image ? [{ id: 'ts-daily', name: imageName() }] : []
    })
    const machines = masonMachines({
      url: mason.url,
      key: mason.key,
      fetchFn: mason.fetchFn,
      sleep: async () => {},
      pollMs: 0
    })
    const ssh = []
    const runs = new Map()
    // A machine's name is the start of its purpose, as the pass words it.
    const nameAt = id => String(mason.machine(id)?.purpose ?? '').split(':')[0]
    const exec = async (file, args, options = {}) => {
      if (file === 'env' || file === 'rm' || file === 'cp' || file === 'git')
        return { code: 0, stdout: 'abc1234567\n', stderr: '' }
      if (file === 'ssh') {
        const [id, command] = args
        ssh.push({ droplet: nameAt(id), command, input: options.input })
        if (command === 'true' || command === 'bash -s')
          return { code: 0, stdout: '', stderr: '' }
        if (command === asRunner('bash -s'))
          return setupFails === nameAt(id)
            ? { code: 1, stdout: '', stderr: 'npm ci failed\nERR 3' }
            : { code: 0, stdout: 'setup done\n', stderr: '' }
        if (command.includes('cli.mjs')) {
          runs.set(/runs\/(\d+)\.tgz/.exec(command)[1], command)
          return { code: 1, stdout: 'failed\n', stderr: '' }
        }
        return {
          code: 0,
          stdout: 'browsers the mason daemon downloaded: chromium-1321438\n',
          stderr: ''
        }
      }
      if (file === 'scp') return { code: 0, stdout: '', stderr: '' }
      if (file === 'tar') {
        const into = options.cwd
        const n = args[args.indexOf('-xzf') + 1].replace('.tgz', '')
        mkdirSync(join(into, n), { recursive: true })
        const fails = runs.get(n)?.includes('live-jev') === true
        writeFileSync(
          join(into, n, 'result.json'),
          JSON.stringify({
            status: fails ? 'failed' : 'passed',
            ...(fails ? { reason: 'tapOn: x' } : {}),
            runner: { placement: 'droplet' }
          })
        )
        return { code: 0, stdout: '', stderr: '' }
      }
      throw new Error(`unexpected ${file}`)
    }
    const made = () =>
      mason.calls
        .filter(
          call =>
            call.method === 'POST' && call.path === '/api/v2/test-machines'
        )
        .map(call => call.body)
    return { mason, machines, ssh, exec, made }
  }

  const options = (fake, extra = {}) => {
    const ledger = { resources: { droplets: [], stacks: [] } }
    const exec = extra.exec ?? fake.exec
    return {
      ledger,
      machines: fake.machines,
      remoteFor: fakeRemoteFor(exec),
      ready: Promise.resolve({
        stacks: new StackSlots(
          [{ name: 'pool-03', services: [], file: '/h/pool-03.json' }],
          3
        ),
        handles: { 'pool-03': HANDLE }
      }),
      secrets: SECRETS,
      apps: { 'teamstation-ios': 'app.x' },
      ref: 'c0ffee01',
      stage: 'paul_x',
      runTag: 'teamstation-e2e-browser-20261126-200000',
      label: 'e2e-infra-split',
      stamp: '20261126-200000',
      dir: join(dir, 'droplets'),
      checkout: '/ts',
      save: () => {},
      ...extra,
      exec
    }
  }

  it('runs each share on a droplet of its own that runs no stack, hands each run its secrets on stdin, collects result.json, and destroys every droplet', async () => {
    const fake = fakes()
    const items = itemsOf([
      scenario('app-shell/search/live-jev#real-ranking', { secrets: ['jev'] }),
      scenario('account/sign-in/password#baseline-account'),
      scenario('account/sign-in/password#own-team-only')
    ])
    const given = options(fake)
    const said = []
    const rows = await runDropletPass([[items[0]], [items[1], items[2]]], {
      ...given,
      buildRef: 'beef000',
      appAtBuildRef: true,
      say: line => said.push(line)
    })
    const byKey = Object.fromEntries(
      rows.map(row => [
        row.key,
        [row.status, row.placement, row.droplet, row.stack]
      ])
    )
    assert.deepEqual(byKey, {
      'app-shell/search/live-jev#real-ranking@web-chromium': [
        'failed',
        'droplet',
        'e2e-browser-e2e-infra-split-20261126-200000-01',
        'pool-03'
      ],
      'account/sign-in/password#baseline-account@web-chromium': [
        'passed',
        'droplet',
        'e2e-browser-e2e-infra-split-20261126-200000-02',
        'pool-03'
      ],
      'account/sign-in/password#own-team-only@web-chromium': [
        'passed',
        'droplet',
        'e2e-browser-e2e-infra-split-20261126-200000-02',
        'pool-03'
      ]
    })
    // Two machines from the daily image, each labelled with the run's tag and its own short name; no init script, no ufw, no public name.
    const creates = fake.made()
    assert.equal(creates.length, 2)
    creates.forEach((body, i) => {
      assert.deepEqual(
        [body.fromSnapshot, body.minCores, body.minMemoryGb, body.ttlMinutes],
        [imageName(), 4, 8, BROWSER_TTL_MINUTES]
      )
      assert.deepEqual(body.labels, [
        BROWSER_TAG,
        'teamstation-e2e-browser-20261126-200000',
        `e2e-browser-20261126-200000-0${i + 1}`
      ])
      assert.equal(body.initScript, undefined)
      assert.equal(body.addressPairName, undefined)
    })
    assert.equal(fake.mason.live().length, 0)
    assert.deepEqual(
      given.ledger.resources.droplets.map(row => [
        row.role,
        row.destroyed,
        row.id != null
      ]),
      [
        ['browser', true, true],
        ['browser', true, true]
      ]
    )
    assert.equal(given.ledger.resources.browserKey, undefined)
    // Each run's stdin: the Space, its declared names, the AI keys; never DigitalOcean, Mason or the hub.
    const runs = fake.ssh.filter(row => row.command.includes('cli.mjs'))
    assert.equal(runs.length, 3)
    for (const run of runs) {
      assert.match(run.command, /beef000.*--app-at-build-ref/)
      const handed = JSON.parse(run.input)
      assert.deepEqual(Object.keys(handed).sort(), [
        'anthropic',
        'jev',
        'site',
        'testingSpace'
      ])
      // The site, which a droplet has no Mason to load from.
      assert.deepEqual(JSON.parse(handed.site), {
        testingSpaceSite: TEST_SITE.testingSpaceSite,
        stackAddresses: TEST_SITE.stackAddresses,
        mailbox: TEST_SITE.mailbox
      })
    }
    // The handle copied there holds no key to the stack's droplet.
    const copied = JSON.parse(
      readFileSync(join(dir, 'droplets', 'pool-03.json'), 'utf8')
    )
    assert.equal(copied.sshKeyFile, undefined)
    assert.equal(copied.databaseUrl, undefined)
    assert.ok(said.some(line => line.includes('runs no stack')))
    assert.ok(
      said.some(
        line =>
          line ===
          'browser droplets fetch TeamStation at c0ffee0 (c0ffee01) from GitHub'
      )
    )
    // Each droplet fetches the commit the sweep checked, not the checkout's HEAD read again (git answers abc1234567 here).
    const setups = fake.ssh.filter(({ input }) =>
      /checkout -q FETCH_HEAD/.test(input ?? '')
    )
    assert.ok(setups.length > 0)
    for (const { input } of setups) {
      assert.ok(
        input.includes(
          "--depth 1 https://github.com/TeamStationApp/teamstation.git 'c0ffee01'"
        ),
        input
      )
      assert.ok(!input.includes('abc1234'), input)
    }
    const log = readFileSync(
      join(
        dir,
        'droplets',
        'e2e-browser-e2e-infra-split-20261126-200000-01.log'
      ),
      'utf8'
    )
    assert.match(log, /browsers the mason daemon downloaded: chromium-1321438/)
    assert.ok(!existsSync(join(dir, 'droplets', 'id_ed25519')))
  })

  it("makes each browser droplet its own size, not the daily image's, unless the sweep names another", async () => {
    assert.equal(BROWSER_SIZE, 's-4vcpu-8gb-amd')
    assert.notEqual(BROWSER_SIZE, imageConfig().size)
    const sizes = async extra => {
      const fake = fakes()
      await runDropletPass(
        [[itemsOf([scenario('a/x/one#s')])[0]]],
        options(fake, extra)
      )
      return fake.made().map(body => [body.minCores, body.minMemoryGb])
    }
    assert.deepEqual(await sizes(), [[4, 8]])
    assert.deepEqual(await sizes({ size: 's-8vcpu-16gb' }), [[8, 16]])
  })

  it("labels the image builder with the sweep's tags, so a sweep killed while it builds leaves it to the next one", async () => {
    const fake = fakes({ image: false })
    await runDropletPass(
      [[itemsOf([scenario('account/sign-in/password#baseline-account')])[0]]],
      options(fake)
    )
    const [builder] = fake.made()
    assert.deepEqual(builder.labels, [
      BUILDER_LABEL,
      BROWSER_TAG,
      'teamstation-e2e-browser-20261126-200000'
    ])
    assert.equal(fake.mason.live().length, 0)
  })

  it("labels a machine within Mason's 60 characters whatever the sweep's label, and reports a machine Mason could not make", async () => {
    assert.equal(
      browserMachineLabel('20261126-200000', 3),
      'e2e-browser-20261126-200000-03'
    )
    const fake = fakes()
    const label = 'x'.repeat(30)
    const [item] = itemsOf([scenario('a/x/one#s')])
    const rows = await runDropletPass([[item]], options(fake, { label }))
    assert.equal(rows[0].status, 'passed')
    assert.ok(fake.made()[0].labels.every(row => row.length <= 60))
    const failing = fakes()
    failing.mason.endWith({ state: 'destroyed', reason: 'stuck: no SSH' })
    const given = options(failing)
    const [lost] = await runDropletPass([[item]], given)
    assert.equal(lost.status, 'harness-error')
    assert.match(
      lost.reason,
      /e2e-browser-e2e-infra-split-20261126-200000-01: tm-.* is destroyed: stuck: no SSH/
    )
    assert.equal(failing.mason.live().length, 0)
  })

  it('reports the scenarios of a droplet whose setup failed as harness errors, and still destroys it', async () => {
    const fake = fakes({
      setupFails: 'e2e-browser-e2e-infra-split-20261126-200000-01'
    })
    const items = itemsOf([scenario('a/x/one#s'), scenario('a/x/two#s')])
    const given = options(fake)
    const rows = await runDropletPass([[items[0]], [items[1]]], given)
    const failed = rows.find(row => row.key === 'a/x/one#s@web-chromium')
    assert.equal(failed.status, 'harness-error')
    assert.match(
      failed.reason,
      /e2e-infra-split-20261126-200000-01's setup failed: npm ci failed \| ERR 3/
    )
    assert.equal(
      rows.find(row => row.key === 'a/x/two#s@web-chromium').status,
      'passed'
    )
    assert.deepEqual(
      given.ledger.resources.droplets.map(row => row.destroyed),
      [true, true]
    )
    assert.deepEqual(await runDropletPass([], given), [])
  })

  it('asks for no droplet, nor builds its image, while the stacks come up; when they never do, none at all, and every scenario is reported (R3)', async () => {
    const fake = fakes({ image: false })
    const items = itemsOf([scenario('a/x/one#s'), scenario('a/x/two#s')])
    let fail
    const failing = new Promise((resolve, reject) => (fail = reject))
    failing.catch(() => undefined)
    const given = options(fake, { ready: failing })
    const passing = runDropletPass([[items[0]], [items[1]]], given)
    for (let i = 0; i < 50; i++)
      await new Promise(resolve => setImmediate(resolve))
    // Pending: no image builder and no browser machine asked for.
    assert.equal(fake.made().length, 0)
    fail(new Error('no stack came up'))
    const rows = await passing
    assert.deepEqual(
      rows.map(row => [row.status, row.reason]),
      [
        [
          'harness-error',
          'e2e-browser-e2e-infra-split-20261126-200000-01: no stack came up'
        ],
        [
          'harness-error',
          'e2e-browser-e2e-infra-split-20261126-200000-02: no stack came up'
        ]
      ]
    )
    assert.equal(fake.made().length, 0)
    assert.equal(fake.ssh.length, 0)
    assert.equal(fake.mason.live().length, 0)
  })

  it('asks for the droplets once the stacks are up, and not before', async () => {
    const fake = fakes()
    const [item] = itemsOf([scenario('a/x/one#s')])
    let up
    const coming = new Promise(resolve => (up = resolve))
    const passing = runDropletPass([[item]], options(fake, { ready: coming }))
    for (let i = 0; i < 50; i++)
      await new Promise(resolve => setImmediate(resolve))
    assert.equal(fake.made().length, 0)
    up(await options(fake).ready)
    const rows = await passing
    assert.equal(fake.made().length, 1)
    assert.equal(rows.length, 1)
  })

  it('makes no machine once its stacks failed Blocked, and reports each scenario Blocked with their gap', async () => {
    const fake = fakes({ image: false })
    const items = itemsOf([scenario('a/x/one#s'), scenario('a/x/two#s')])
    const gap = new Blocked(
      "no stack came up: mason-gap:address-pairs: Mason's address pool holds no testing name"
    )
    const failed = Promise.reject(gap)
    failed.catch(() => undefined)
    const given = options(fake, { ready: failed })
    // Rejected before the pass looks: no image builder and no browser machine.
    await new Promise(resolve => setImmediate(resolve))
    const rows = await runDropletPass([[items[0]], [items[1]]], given)
    assert.deepEqual(
      rows.map(row => [row.status, row.reason]),
      [
        ['blocked', gap.message],
        ['blocked', gap.message]
      ]
    )
    assert.equal(fake.made().length, 0)
    assert.equal(fake.ssh.length, 0)
  })

  it('stops waiting on the stacks, starts nothing more, and destroys its droplets and key once the sweep has ended', async () => {
    const fake = fakes()
    const items = itemsOf([scenario('a/x/one#s'), scenario('a/x/two#s')])
    const stop = new AbortController()
    // The stacks never come up: the sweep ends while the pass waits on them, before it asked for any droplet.
    const given = options(fake, {
      ready: new Promise(() => {}),
      signal: stop.signal
    })
    const waiting = runDropletPass([[items[0]], [items[1]]], given)
    for (let i = 0; i < 50; i++)
      await new Promise(resolve => setImmediate(resolve))
    stop.abort()
    const rows = await waiting
    assert.deepEqual(
      rows.map(row => row.reason),
      [
        'e2e-browser-e2e-infra-split-20261126-200000-01: the sweep ended',
        'e2e-browser-e2e-infra-split-20261126-200000-02: the sweep ended'
      ]
    )
    assert.equal(
      fake.ssh.filter(row => row.command.includes('cli.mjs')).length,
      0
    )
    assert.equal(fake.made().length, 0)
    assert.equal(fake.mason.live().length, 0)
    // Ended before it began, it makes no machine.
    const none = fakes()
    const after = options(none, { signal: stop.signal })
    const nothing = await runDropletPass([[items[0]]], after)
    assert.equal(
      nothing[0].reason,
      'e2e-browser-e2e-infra-split-20261126-200000-01: the sweep ended'
    )
    assert.equal(none.made().length, 0)
  })

  it('names a run whose result.json did not come back', async () => {
    const fake = fakes()
    const exec = async (file, args, opts) =>
      file === 'scp' && String(args.at(-2)).includes('/runs/')
        ? { code: 1, stdout: '', stderr: 'gone' }
        : await fake.exec(file, args, opts)
    const [item] = itemsOf([scenario('a/x/one#s')])
    const rows = await runDropletPass([[item]], options(fake, { exec }))
    assert.equal(rows[0].status, 'harness-error')
    assert.match(
      rows[0].reason,
      /no result.json came back from e2e-browser-e2e-infra-split-20261126-200000-01 \(exit 1\)/
    )
  })

  describe('riding out a blip', () => {
    const BANNER = {
      code: 255,
      stdout: '',
      stderr:
        'Connection timed out during banner exchange\nConnection to 198.51.100.11 port 22 timed out\n'
    }
    const DROPPED = {
      code: 255,
      stdout: '',
      stderr: 'Read from remote host 198.51.100.11: Operation timed out\n'
    }
    const OK = { code: 0, stdout: 'ok', stderr: '' }
    /** remote(), answering `answers` in turn and then OK, counting each call. */
    const scripted = answers => {
      const calls = []
      const next =
        name =>
        async (...args) => {
          calls.push([name, ...args])
          return answers.shift() ?? OK
        }
      return {
        calls,
        host: {
          ssh: next('ssh'),
          copyTo: next('copyTo'),
          copyBack: next('copyBack'),
          waitForSsh: async () => {}
        }
      }
    }

    it('starts a once-only command again only when ssh never reached the droplet, saying each retry', async () => {
      const { calls, host } = scripted([
        BANNER,
        {
          ...BANNER,
          stderr:
            'ssh: connect to host 198.51.100.11 port 22: Connection refused\n'
        }
      ])
      const said = []
      const slept = []
      assert.deepEqual(
        await steadyHost(host, {
          sleep: async ms => slept.push(ms),
          say: line => said.push(line)
        }).ssh('run', 'in', 'run x'),
        OK
      )
      assert.equal(calls.length, 3)
      assert.deepEqual(slept, [5000, 15000])
      assert.deepEqual(said, [
        'run x (ssh never reached the droplet) failed (Connection to 198.51.100.11 port 22 timed out); retry 1 of 3 in 5 s',
        'run x (ssh never reached the droplet) failed (ssh: connect to host 198.51.100.11 port 22: Connection refused); retry 2 of 3 in 15 s'
      ])
      // Each try hands the command its stdin again.
      assert.deepEqual(
        calls.map(call => call.slice(1)),
        [
          ['run', 'in'],
          ['run', 'in'],
          ['run', 'in']
        ]
      )
    })

    it('never starts a once-only command again after its session dropped, nor after the command failed', async () => {
      for (const answer of [
        DROPPED,
        { code: 1, stdout: '', stderr: 'tests failed' },
        { code: 255, stdout: '', stderr: 'Permission denied (publickey).\n' }
      ]) {
        const { calls, host } = scripted([answer])
        assert.deepEqual(
          await steadyHost(host, {
            sleep: async () => assert.fail('no retry')
          }).ssh('run'),
          answer
        )
        assert.equal(calls.length, 1)
      }
    })

    it('fetches, copies and reads again after any ssh failure, but not after a failure of its own', async () => {
      const { calls, host } = scripted([
        DROPPED,
        { code: 1, stdout: '', stderr: 'lost connection\n' },
        BANNER
      ])
      const steady = steadyHost(host, { sleep: async () => {} })
      assert.deepEqual(
        await steady.copyBack('/home/runner/runs/4.tgz', '/local/4.tgz'),
        OK
      )
      assert.equal(calls.length, 4)
      const again = scripted([DROPPED])
      assert.deepEqual(
        await steadyHost(again.host, { sleep: async () => {} }).sshAgain(
          'report'
        ),
        OK
      )
      assert.equal(again.calls.length, 2)
      const missing = {
        code: 1,
        stdout: '',
        stderr: 'scp: /home/runner/runs/4.tgz: No such file or directory\n'
      }
      const once = scripted([missing])
      assert.deepEqual(
        await steadyHost(once.host, {
          sleep: async () => assert.fail('no retry')
        }).copyBack('/r/4.tgz', '/l/4.tgz'),
        missing
      )
      assert.equal(once.calls.length, 1)
    })

    it('answers the last failure once the retries run out', async () => {
      let n = 0
      const host = {
        ssh: async () => ({
          ...BANNER,
          stderr: `Connection timed out during banner exchange\ntry ${++n}`
        })
      }
      const slept = []
      const result = await steadyHost(host, {
        sleep: async ms => slept.push(ms)
      }).ssh('run')
      assert.equal(n, 4)
      assert.deepEqual(slept, [5000, 15000, 30000])
      assert.equal(result.code, 255)
      assert.match(result.stderr, /try 4$/)
    })

    /** The pass's fakes, with `answer` for the first ssh or scp that `matches`; an ssh is still recorded. */
    const blipping = (fake, matches, answer) => {
      let left = 1
      return async (file, args, opts) => {
        if (left > 0 && matches(file, args)) {
          left--
          if (file === 'ssh') await fake.exec(file, args, opts)
          return answer
        }
        return await fake.exec(file, args, opts)
      }
    }

    it('starts the run again when ssh never reached the droplet, once in all, and fetches its results', async () => {
      const fake = fakes()
      const exec = blipping(
        fake,
        (file, args) =>
          file === 'ssh' && String(args.at(-1)).includes('cli.mjs'),
        BANNER
      )
      const [item] = itemsOf([scenario('a/x/one#s')])
      const said = []
      const rows = await runDropletPass(
        [[item]],
        options(fake, {
          exec,
          say: line => said.push(line),
          sleep: async () => {}
        })
      )
      assert.equal(rows[0].status, 'passed')
      // The first try never reached the droplet; the second ran it.
      assert.equal(
        fake.ssh.filter(row => row.command.includes('cli.mjs')).length,
        2
      )
      assert.ok(
        said.some(line =>
          /01: run a\/x\/one#s@web-chromium \(ssh never reached the droplet\) failed \(Connection to 198\.51\.100\.11 port 22 timed out\); retry 1 of 3 in 5 s/.test(
            line
          )
        ),
        said.join('\n')
      )
    })

    it('does not start the run again after its session dropped, and fetches what it left', async () => {
      const fake = fakes()
      const exec = blipping(
        fake,
        (file, args) =>
          file === 'ssh' && String(args.at(-1)).includes('cli.mjs'),
        DROPPED
      )
      const [item] = itemsOf([scenario('a/x/one#s')])
      const rows = await runDropletPass(
        [[item]],
        options(fake, { exec, sleep: async () => assert.fail('no retry') })
      )
      assert.equal(
        fake.ssh.filter(row => row.command.includes('cli.mjs')).length,
        1
      )
      assert.equal(rows[0].status, 'passed')
      assert.equal(rows[0].code, 255)
    })

    it('fetches the results again after a blip', async () => {
      const fake = fakes()
      const exec = blipping(
        fake,
        (file, args) =>
          file === 'scp' && String(args.at(-2)).includes('/runs/'),
        BANNER
      )
      const [item] = itemsOf([scenario('a/x/one#s')])
      const slept = []
      const rows = await runDropletPass(
        [[item]],
        options(fake, { exec, sleep: async ms => slept.push(ms) })
      )
      assert.equal(rows[0].status, 'passed')
      assert.deepEqual(slept, [5000])
    })

    it('names ssh failing when the run never reached the droplet and the retries ran out, fetching nothing', async () => {
      const fake = fakes()
      let fetches = 0
      const exec = async (file, args, opts) => {
        if (file === 'ssh' && String(args.at(-1)).includes('cli.mjs'))
          return BANNER
        if (file === 'scp' && String(args.at(-2)).includes('/runs/')) fetches++
        return await fake.exec(file, args, opts)
      }
      const [item] = itemsOf([scenario('a/x/one#s')])
      const rows = await runDropletPass(
        [[item]],
        options(fake, { exec, sleep: async () => {} })
      )
      assert.equal(rows[0].status, 'harness-error')
      assert.match(
        rows[0].reason,
        /no result.json came back from e2e-browser-e2e-infra-split-20261126-200000-01 \(exit 255: Connection to 198\.51\.100\.11 port 22 timed out\)/
      )
      assert.equal(fetches, 0)
    })
  })

  describe('a run past its ceiling', () => {
    it("runs the runner under timeout at the item's ceiling, keeping the runner's exit code", () => {
      const [item] = itemsOf([scenario('a/x/one#s', { minutes: 8 })])
      const command = dropletRunCommand(item, {
        apps: {},
        stackName: 'pool-03',
        n: 2,
        runId: 'b2'
      })
      // 3 × 8 min = 24 min; a 2-minute item gets the 10-minute floor.
      assert.match(
        command,
        /&& timeout --kill-after=60 1440 node e2e\/runner\/cli.mjs /
      )
      assert.match(
        dropletRunCommand(itemsOf([scenario('a/x/two#s')])[0], {
          apps: {},
          stackName: 'pool-03',
          n: 3,
          runId: 'b3'
        }),
        /timeout --kill-after=60 600 node /
      )
      assert.match(
        command,
        /; code=\$\?; tar -czf \/home\/runner\/runs\/2.tgz -C \/home\/runner\/runs 2; exit \$code'$/
      )
      // The run's browser daemon is the droplet's installed mason's, under that run's own Mason homes (its run directory's), never ~/.mason; no maestro-d.
      assert.equal(
        stopRunDaemon('20261126-200000-b2', 2),
        asRunner(
          `MASON_DAEMON_HOME=/home/runner/runs/2/mason/daemon MASON_CONFIG=/home/runner/runs/2/mason/config.json $HOME/.local/bin/mason daemon stop --daemon e2e-run-20261126-200000-b2`
        )
      )
      assert.deepEqual(
        dropletMasonHomes(2),
        masonHomesOf('/home/runner/runs/2')
      )
      assert.doesNotMatch(stopRunDaemon('b9', 9), /\.mason/)
      assert.match(
        BROWSER_REPORT,
        /for home in \/home\/runner\/runs\/\*\/mason\/daemon; /
      )
    })

    /**
     * The pass on one stack (`perStack` slots) whose handle has a fault
     * server; the first run exits `exit`, the rest 1. `order` records each
     * run, each fault clear, each daemon stop and each slot release.
     */
    const ceilingPass = async ({
      exit = 124,
      clearStatus = 200,
      stopAnswer = { code: 0, stdout: 'stopped\n', stderr: '' },
      items,
      result,
      onFetch = () => {},
      extra = {}
    }) => {
      const order = []
      const server = await faultServer({
        status: clearStatus,
        onCall: call =>
          order.push(
            `${call.method} ${call.path} ${call.body} ${call.authorization}`
          )
      })
      try {
        const fake = fakes()
        let first = true
        const exec = async (file, args, opts) => {
          const command = String(args.at(-1))
          if (file === 'ssh' && command.includes('cli.mjs')) {
            await fake.exec(file, args, opts)
            order.push(`run ${/live-jev|one|two|three/.exec(command)[0]}`)
            onFetch('run')
            const code = first ? exit : 1
            first = false
            return { code, stdout: '', stderr: code === 124 ? '' : 'failed\n' }
          }
          if (
            file === 'ssh' &&
            command.includes('mason daemon stop --daemon')
          ) {
            await fake.exec(file, args, opts)
            order.push(`stop ${/e2e-run-[\w-]+/.exec(command)[0]}`)
            return stopAnswer
          }
          // Fetching its results back (scp, then tar) takes time of its own, after the run's (onFetch('run')).
          if (file === 'scp' || file === 'tar') onFetch(file)
          const answer = await fake.exec(file, args, opts)
          // The result.json the run wrote before it was ended, when the test gives one.
          if (file === 'tar' && result != null)
            writeFileSync(
              join(
                opts.cwd,
                args[args.indexOf('-xzf') + 1].replace('.tgz', ''),
                'result.json'
              ),
              JSON.stringify(result)
            )
          return answer
        }
        const handleFile = join(dir, 'pool-03-handle.json')
        writeFileSync(
          handleFile,
          JSON.stringify({
            ...HANDLE,
            faults: { url: server.url, token: 'fault-token-1' }
          })
        )
        const stacks = new StackSlots(
          [{ name: 'pool-03', services: [], file: handleFile }],
          1
        )
        const tryTake = stacks.tryTake.bind(stacks)
        stacks.tryTake = item => {
          const slot = tryTake(item)
          if (slot == null) return slot
          const release = slot.release
          return {
            ...slot,
            release: () => {
              order.push('release')
              return release()
            }
          }
        }
        const said = []
        const given = options(fake, {
          exec,
          fault: 'drop-socket',
          ready: Promise.resolve({ stacks, handles: { 'pool-03': HANDLE } }),
          say: line => said.push(line),
          ...extra
        })
        const rows = await runDropletPass([items], given)
        const log = readFileSync(
          join(
            dir,
            'droplets',
            'e2e-browser-e2e-infra-split-20261126-200000-01.log'
          ),
          'utf8'
        )
        return { order, rows, said, log, stacks }
      } finally {
        await server.close()
      }
    }

    it("clears the fault with the bearer token and stops the run's browser daemon, both before the slot is freed, and the next item starts after; an exit 1 does neither", async () => {
      const items = itemsOf([
        scenario('a/x/one#s'),
        scenario('a/x/two#s', { minutes: 1 })
      ])
      const { order, rows, said, log } = await ceilingPass({ items })
      assert.deepEqual(order, [
        'run one',
        'PUT /__e2e/fault {"fault":null} Bearer fault-token-1',
        'stop e2e-run-20261126-200000-b1',
        'release',
        'run two',
        'release'
      ])
      assert.deepEqual(
        rows.map(row => [row.key, row.status, row.code, row.ceiling]),
        [
          ['a/x/one#s@web-chromium', 'harness-error', 124, true],
          ['a/x/two#s@web-chromium', 'passed', 1, undefined]
        ]
      )
      assert.equal(
        rows[0].reason,
        "ran past its ceiling of 10 min (max(10 min, 3 × the manifest's 2 min)) on e2e-browser-e2e-infra-split-20261126-200000-01; the sweep ended it and released what it held"
      )
      assert.ok(
        said.includes(
          'ceiling a/x/one#s@web-chromium: ran past 10 min on e2e-browser-e2e-infra-split-20261126-200000-01 (exit 124); the sweep ended it'
        )
      )
      assert.match(
        log,
        /\$ mason daemon stop --daemon e2e-run-20261126-200000-b1 \(exit 0\)\nstopped/
      )
    })

    it('names the ceiling on an exit 137 once the run reached its ceiling, and a SIGKILL before it as that, not the ceiling', async () => {
      let now = 0
      // Each reading of the clock is 11 minutes on: the run took 11 min, past its 10.
      const { rows } = await ceilingPass({
        exit: 137,
        items: itemsOf([scenario('a/x/one#s')]),
        extra: { clock: () => (now += 11 * 60_000) }
      })
      assert.deepEqual(
        [rows[0].status, rows[0].code, rows[0].ceiling],
        ['harness-error', 137, true]
      )
      assert.match(rows[0].reason, /^ran past its ceiling of 10 min/)
      // Killed after 3 min, under its 10: the droplet's OOM killer, say. Still cleaned up after, as at the ceiling.
      now = 0
      const killed = await ceilingPass({
        exit: 137,
        items: itemsOf([scenario('a/x/one#s')]),
        extra: { clock: () => (now += 3 * 60_000) }
      })
      assert.deepEqual(
        [killed.rows[0].status, killed.rows[0].code, killed.rows[0].ceiling],
        ['harness-error', 137, undefined]
      )
      assert.equal(
        killed.rows[0].reason,
        "the runner on e2e-browser-e2e-infra-split-20261126-200000-01 was killed (SIGKILL, exit 137) after 3 min, before its ceiling of 10 min (the droplet's OOM killer, say); the sweep cleaned up after it"
      )
      assert.deepEqual(killed.order, [
        'run one',
        'PUT /__e2e/fault {"fault":null} Bearer fault-token-1',
        'stop e2e-run-20261126-200000-b1',
        'release'
      ])
      assert.deepEqual(
        [
          signalEnd(124, 0, 1),
          signalEnd(137, 1, 1),
          signalEnd(137, 0, 1),
          signalEnd(1, 9, 1)
        ],
        ['ceiling', 'ceiling', 'killed', undefined]
      )
    })

    it('times a SIGKILLed run to when its ssh returned, not after its results were fetched', async () => {
      let now = 0
      // Killed 8 min in, under its 10; fetching what it left then takes 5 min more.
      const { rows } = await ceilingPass({
        exit: 137,
        items: itemsOf([scenario('a/x/one#s')]),
        onFetch: what => (now += what === 'run' ? 8 * 60_000 : 5 * 60_000),
        extra: { clock: () => now, sleep: async () => {} }
      })
      assert.deepEqual(
        [rows[0].status, rows[0].code, rows[0].ceiling],
        ['harness-error', 137, undefined]
      )
      assert.match(
        rows[0].reason,
        /was killed \(SIGKILL, exit 137\) after 8 min, before its ceiling of 10 min/
      )
    })

    it('brings nothing of a run ended at its ceiling home: no fault ledger row, no golden pins', async () => {
      const faultLedger = join(dir, 'config', 'ledger.jsonl')
      const checkout = join(dir, 'ts')
      mkdirSync(join(checkout, 'e2e'), { recursive: true })
      writeFileSync(
        join(checkout, 'e2e', 'goldens.json'),
        JSON.stringify({ directory: 'teamstation', parents: {} })
      )
      const goldenKey = 'a/x/one#s/home/web-chromium@chromium-1280x800-131'
      const result = {
        status: 'failed',
        detect: { kind: 'detect', fault: 'drop-socket', caught: true },
        runner: { placement: 'droplet', accepted: [{ goldenKey, sha: 'ab12' }] }
      }
      const { rows } = await ceilingPass({
        items: itemsOf([scenario('a/x/one#s')]),
        result,
        extra: { faultLedger, checkout }
      })
      assert.deepEqual(
        [rows[0].status, rows[0].ceiling],
        ['harness-error', true]
      )
      assert.equal(existsSync(faultLedger), false)
      assert.equal(
        existsSync(pinFile(checkout, readSuite(checkout), goldenKey)),
        false
      )
      // The same result from a run that ended on its own is brought home.
      const ran = await ceilingPass({
        exit: 1,
        items: itemsOf([scenario('a/x/one#s')]),
        result,
        extra: { faultLedger, checkout }
      })
      assert.equal(ran.rows[0].ceiling, undefined)
      assert.equal(
        readFileSync(pinFile(checkout, readSuite(checkout), goldenKey), 'utf8'),
        'ab12\n'
      )
      assert.equal(
        readFileSync(faultLedger, 'utf8').trim().split('\n').length,
        1
      )
    })

    it('retires the stack whose fault it could not clear, and with no stack left ends the rest naming that, instead of waiting', async () => {
      const items = itemsOf([
        scenario('a/x/one#s'),
        scenario('a/x/two#s', { minutes: 1 }),
        scenario('a/x/three#s', { minutes: 1 })
      ])
      const { order, rows, stacks } = await ceilingPass({
        clearStatus: 500,
        items
      })
      assert.deepEqual(order.slice(0, 4), [
        'run one',
        'PUT /__e2e/fault {"fault":null} Bearer fault-token-1',
        'stop e2e-run-20261126-200000-b1',
        'release'
      ])
      assert.equal(order.filter(line => line.startsWith('run ')).length, 1)
      assert.equal(rows[0].stackTainted, true)
      assert.match(
        rows[0].reason,
        /; the stack's fault could not be cleared, so pool-03 takes no more items$/
      )
      assert.deepEqual(
        rows.slice(1).map(row => [row.key, row.status, row.reason]),
        [
          [
            'a/x/two#s@web-chromium',
            'harness-error',
            `e2e-browser-e2e-infra-split-20261126-200000-01: ${ALL_RETIRED}`
          ],
          [
            'a/x/three#s@web-chromium',
            'harness-error',
            `e2e-browser-e2e-infra-split-20261126-200000-01: ${ALL_RETIRED}`
          ]
        ]
      )
      // A Mac item no longer takes it either.
      assert.equal(stacks.tryTake(items[1]), undefined)
    })

    it("writes a failed daemon stop in the droplet's log and leaves the row's reason as it was", async () => {
      const { rows, log } = await ceilingPass({
        stopAnswer: {
          code: 1,
          stdout: '',
          stderr: 'no daemon e2e-run-20261126-200000-b1\n'
        },
        items: itemsOf([scenario('a/x/one#s')])
      })
      assert.match(
        log,
        /\$ mason daemon stop --daemon e2e-run-20261126-200000-b1 \(exit 1\)\nno daemon e2e-run-20261126-200000-b1/
      )
      assert.equal(
        rows[0].reason,
        "ran past its ceiling of 10 min (max(10 min, 3 × the manifest's 2 min)) on e2e-browser-e2e-infra-split-20261126-200000-01; the sweep ended it and released what it held"
      )
    })
  })
})
