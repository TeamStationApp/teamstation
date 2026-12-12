import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import { DEFAULTS } from './config.mjs'
import { spaceClient } from './goldens.mjs'
import {
  CORPUS_MANIFEST,
  imagePage,
  importCorpus,
  judgeEval,
  mergeJudgeBar,
  pngSize,
  readCorpus,
  scoreWaterfall
} from './judgeEval.mjs'
import { testingSpace } from './site.mjs'
import { fakeSecrets, fakeSpace, masonVariants } from './test/fakes.mjs'

const TESTING_SPACE = testingSpace()

/** The first 33 bytes of a PNG of that size: enough for its IHDR. */
const png = (width, height, tag = 0) => {
  const bytes = Buffer.alloc(33 + tag)
  Buffer.from('89504e470d0a1a0a', 'hex').copy(bytes, 0)
  bytes.writeUInt32BE(13, 8)
  bytes.write('IHDR', 12, 'latin1')
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(height, 20)
  return bytes
}

const SECRETS = {
  testingSpace: 'SPACEACCESS44:space-secret-value-44',
  jev: 'jev-key-value-55',
  anthropic: 'anthropic-key-value-66'
}
const ITEMS = [
  {
    file: 'corpus/aa/clean1.png',
    class: 'clean',
    expected: 'pass',
    question: 'One game, Badgers at Sox'
  },
  {
    file: 'corpus/bb/blank1.png',
    class: 'blank',
    expected: 'fail',
    question: 'One game, Badgers at Sox'
  },
  {
    file: 'corpus/cc/clipped1.png',
    class: 'clipped',
    expected: 'fail',
    question: 'One game, Badgers at Sox'
  },
  {
    file: 'corpus/dd/log1.txt',
    class: 'log',
    expected: 'fail',
    question: 'The log shows no error'
  }
]

describe('judge-eval', () => {
  let dir
  let space
  let client
  let said
  let readied
  beforeEach(() => {
    readied = []
    dir = mkdtempSync(join(tmpdir(), 'e2e-judge-'))
    space = fakeSpace()
    client = spaceClient({
      key: { accessKey: 'SPACEACCESS44', secretKey: 'space-secret-value-44' },
      space: TESTING_SPACE,
      fetchFn: space.fetchFn
    })
    said = []
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  /** The old store, holding the items and their files. */
  const store = () => {
    const root = join(dir, 'store')
    const sizes = {
      'corpus/aa/clean1.png': [390, 844],
      'corpus/bb/blank1.png': [390, 844],
      'corpus/cc/clipped1.png': [1280, 720]
    }
    for (const item of ITEMS) {
      mkdirSync(join(root, item.file, '..'), { recursive: true })
      writeFileSync(
        join(root, item.file),
        item.file.endsWith('.txt')
          ? 'ERROR something'
          : png(...sizes[item.file])
      )
    }
    writeFileSync(
      join(root, 'corpus', 'manifest.json'),
      JSON.stringify({ items: ITEMS })
    )
    return root
  }

  it("reads a PNG's size, and builds a margin-free page of only that image at that size", () => {
    assert.deepEqual(pngSize(png(390, 844)), { width: 390, height: 844 })
    assert.throws(
      () => pngSize(Buffer.from('not a png at all, not at all, not')),
      /not a PNG/
    )
    const page = imagePage(png(390, 844), { width: 390, height: 844 })
    const html = Buffer.from(
      page.replace('data:text/html;base64,', ''),
      'base64'
    ).toString('utf8')
    assert.match(html, /html,body\{margin:0;padding:0;overflow:hidden/)
    assert.match(html, /img\{display:block;width:390px;height:844px\}/)
    assert.match(
      html,
      /<img alt="" width="390" height="844" src="data:image\/png;base64,/
    )
  })

  it("copies the store's corpus into corpus/, and a rerun copies nothing", async () => {
    const root = store()
    assert.deepEqual(
      await importCorpus(client, root, { say: line => said.push(line) }),
      { files: 4, items: 4 }
    )
    assert.equal((await readCorpus(client)).items.length, 4)
    assert.ok(space.objects.has('corpus/aa/clean1.png'))
    const writes = space.writes().length
    assert.deepEqual(await importCorpus(client, root), { files: 0, items: 0 })
    assert.equal(space.writes().length, writes, 'a rerun writes nothing')
    assert.match(said[0], /4 file\(s\) and 4 item\(s\) copied/)
    await assert.rejects(
      importCorpus(client, join(dir, 'none')),
      /has no corpus\/manifest.json/
    )
  })

  it('scores image items only, an unsure counted as a miss, and stops at the budget', async () => {
    const asked = []
    const verdicts = {
      'corpus/aa/clean1.png': 'pass',
      'corpus/bb/blank1.png': 'fail',
      'corpus/cc/clipped1.png': 'unsure'
    }
    const score = await scoreWaterfall(ITEMS, {
      read: async item => item.file,
      ask: async item => {
        asked.push(item.file)
        return {
          verdict: verdicts[item.file],
          model: item.file.includes('clean')
            ? 'jev-1.14.0'
            : 'claude-haiku-5-5',
          costUsd: 0.01
        }
      },
      budgetUsd: 1
    })
    assert.deepEqual(asked, [
      'corpus/aa/clean1.png',
      'corpus/bb/blank1.png',
      'corpus/cc/clipped1.png'
    ])
    assert.equal(score.images, 3)
    assert.equal(score.skipped, 1)
    // Two defects, one caught: the unsure clipped one is a miss.
    assert.equal(score.recall, 0.5)
    assert.equal(score.falseFailures, 0)
    assert.equal(score.passed, false)
    assert.deepEqual(score.models, ['jev-1.14.0', 'claude-haiku-5-5'])
    const broke = await scoreWaterfall(ITEMS, {
      read: async () => '',
      ask: async () => ({ verdict: 'fail', costUsd: 5 }),
      budgetUsd: 1
    })
    assert.equal(broke.notScored, 2)
    assert.equal(broke.passed, false)
    const clean = await scoreWaterfall(ITEMS, {
      read: async () => '',
      ask: async item => ({ verdict: item.expected, costUsd: 0 }),
      budgetUsd: 1
    })
    assert.equal(clean.passed, true)
    assert.equal(clean.recall, 1)
  })

  it('merges the waterfall into judge-bar.json beside the haiku entry', () => {
    const ts = join(dir, 'ts')
    mkdirSync(join(ts, 'e2e', 'goldens'), { recursive: true })
    const haiku = {
      passed: false,
      recall: 0.8,
      falseFailures: 0.1,
      model: 'claude-haiku-4-5',
      date: '2026-11-01'
    }
    writeFileSync(
      join(ts, 'e2e', 'goldens', 'judge-bar.json'),
      JSON.stringify({ judges: { haiku } })
    )
    mergeJudgeBar(
      ts,
      { passed: true, recall: 1, falseFailures: 0, models: ['jev-1.14.0'] },
      '2026-11-26'
    )
    const bar = JSON.parse(
      readFileSync(join(ts, 'e2e', 'goldens', 'judge-bar.json'), 'utf8')
    )
    assert.deepEqual(bar.judges, {
      haiku,
      waterfall: {
        passed: true,
        recall: 1,
        falseFailures: 0,
        model: 'waterfall: jev-1.14.0',
        date: '2026-11-26'
      }
    })
    const fresh = join(dir, 'fresh')
    mergeJudgeBar(
      fresh,
      { passed: false, recall: 0, falseFailures: 1, models: [] },
      '2026-11-26'
    )
    assert.equal(
      JSON.parse(
        readFileSync(join(fresh, 'e2e', 'goldens', 'judge-bar.json'), 'utf8')
      ).judges.waterfall.model,
      'waterfall'
    )
  })

  /** A browser daemon that records each attach and answers each question. */
  const browser = verdicts => {
    const attaches = []
    const opened = []
    return {
      attaches,
      opened,
      openLocalBrowser: async options => {
        opened.push(options)
        return {
          client: {
            attach: async options => {
              attaches.push(options)
              return {
                openLink: async ({ link }) => (attaches.at(-1).page = link),
                assertWithAI: async ({ assertion, budgetUsd }) => ({
                  data: {
                    verdict: verdicts[attaches.length - 1] ?? 'pass',
                    confidence: 0.9,
                    model: 'jev-1.14.0',
                    escalations: [],
                    observed: assertion,
                    costUsd: 0.002,
                    budgetUsd
                  }
                }),
                detach: async () => (attaches.at(-1).detached = true)
              }
            }
          },
          close: async () => said.push('browser closed')
        }
      }
    }
  }

  const depsOf = (fake, extra = {}) => ({
    config: {
      ...DEFAULTS,
      stateDir: join(dir, 'state'),
      testingSpace: TESTING_SPACE
    },
    env: {
      HOME: dir,
      MASON_API_KEY: 'mason-key-value-22',
      MASON_URL: 'https://mason.test'
    },
    // Mason holds no testing secret beyond what the caller hands over.
    fetchFn: fakeSecrets([]).fetchFn,
    secrets: SECRETS,
    print: line => said.push(line),
    now: () => new Date('2026-11-26T20:00:00Z'),
    spaceClient: () => client,
    loadMasonClient: () => ({ Mason: {}, root: '/mason-cli' }),
    // The runner's daemon home and the pinned binary, readied before its browser opens.
    readyLocalDaemon: async options => readied.push(options.stateDir),
    openLocalBrowser: fake.openLocalBrowser,
    ...extra
  })

  it('imports, opens one page per image sized to it in the local browser with the AI keys, never a log item, and writes the bar', async () => {
    const ts = join(dir, 'ts')
    mkdirSync(join(ts, 'e2e', 'goldens'), { recursive: true })
    writeFileSync(
      join(ts, 'e2e', 'goldens', 'judge-bar.json'),
      JSON.stringify({
        judges: {
          haiku: {
            passed: false,
            recall: 0.5,
            falseFailures: 0,
            model: 'h',
            date: 'd'
          }
        }
      })
    )
    const fake = browser(['pass', 'fail', 'fail'])
    const { code, score } = await judgeEval(
      { checkout: ts, importFromStore: store() },
      depsOf(fake)
    )
    assert.equal(code, 0, said.join('\n'))
    assert.deepEqual(fake.opened[0].ai, {
      jevKey: SECRETS.jev,
      anthropicKey: SECRETS.anthropic
    })
    assert.deepEqual(readied, [join(dir, 'state')])
    // Its browser's profiles in a folder of their own, which the browser's close deletes.
    assert.ok(fake.opened[0].profiles.startsWith(tmpdir()))
    assert.match(
      fake.opened[0].profiles,
      /e2e-judge-[0-9T]+-\d+-browser-profiles$/
    )
    assert.equal(fake.attaches.length, 3)
    assert.deepEqual(
      fake.attaches.map(row => row.extra.windowSize),
      ['390x844', '390x844', '1280x720']
    )
    for (const attach of fake.attaches) {
      assert.equal(attach.platform, 'web')
      assert.match(attach.url, /^about:blank#judge-\d$/)
      assert.match(attach.page, /^data:text\/html;base64,/)
      assert.equal(attach.extra.browser, 'chromium')
      assert.equal(attach.detached, true)
    }
    assert.equal(score.images, 3)
    assert.equal(score.recall, 1)
    assert.equal(score.falseFailures, 0)
    assert.equal(score.passed, true)
    const bar = JSON.parse(
      readFileSync(join(ts, 'e2e', 'goldens', 'judge-bar.json'), 'utf8')
    )
    assert.deepEqual(Object.keys(bar.judges), ['haiku', 'waterfall'])
    assert.equal(bar.judges.waterfall.date, '2026-11-26')
    assert.ok(said.includes('browser closed'))
    assert.ok(
      said.some(line =>
        line.includes('4 item(s), 3 image(s); the 1 log item(s) are skipped')
      )
    )
    for (const line of said)
      for (const value of Object.values(SECRETS))
        assert.ok(!line.includes(value))
  })

  it('fetches testingSpace, jev and anthropic from Mason when not handed over, blocks naming one Mason lacks before the browser opens, and on an empty corpus or a missing file', async () => {
    const masonNames = {
      testingSpace: 'TESTING_SPACE',
      jev: 'JEV',
      anthropic: 'ANTHROPIC'
    }
    for (const missing of ['testingSpace', 'jev', 'anthropic']) {
      const fake = browser([])
      const secrets = { ...SECRETS }
      delete secrets[missing]
      said = []
      const { code } = await judgeEval(
        { checkout: dir },
        depsOf(fake, { secrets })
      )
      assert.equal(code, 2)
      assert.deepEqual(fake.opened, [])
      assert.ok(
        said.includes(
          `blocked: secret ${missing} is not among Mason's teamstation-e2e secrets (${masonNames[missing]})`
        ),
        said.join('\n')
      )
    }
    // Handed nothing, it fetches all three from Mason by name.
    const mason = fakeSecrets(masonVariants(SECRETS, masonNames))
    said = []
    const fetched = browser([])
    assert.equal(
      (
        await judgeEval(
          { checkout: dir },
          depsOf(fetched, { secrets: {}, fetchFn: mason.fetchFn })
        )
      ).code,
      2
    )
    assert.equal(mason.calls.length, 4)
    assert.ok(said.includes('blocked: the corpus has no image item'))
    assert.equal((await judgeEval({}, depsOf(browser([])))).code, 2)
    const fake = browser([])
    said = []
    assert.equal((await judgeEval({ checkout: dir }, depsOf(fake))).code, 2)
    assert.ok(said.includes('blocked: the corpus has no image item'))
    await client.put(
      CORPUS_MANIFEST,
      Buffer.from(JSON.stringify({ items: [ITEMS[0]] })),
      'application/json'
    )
    said = []
    assert.equal((await judgeEval({ checkout: dir }, depsOf(fake))).code, 2)
    assert.ok(
      said.some(line =>
        line.includes("is in the corpus's manifest but not on the Space")
      )
    )
    assert.ok(said.includes('browser closed'))
  })

  it('is a harness error when assertWithAI answers no verdict', async () => {
    await client.put(
      CORPUS_MANIFEST,
      Buffer.from(JSON.stringify({ items: [ITEMS[0]] })),
      'application/json'
    )
    await client.put(ITEMS[0].file, png(10, 10))
    const fake = {
      openLocalBrowser: async () => ({
        client: {
          attach: async () => ({
            openLink: async () => {},
            assertWithAI: async () => ({ data: {} })
          })
        },
        close: async () => {}
      })
    }
    assert.equal((await judgeEval({ checkout: dir }, depsOf(fake))).code, 3)
    assert.ok(
      said.some(line =>
        line.includes(
          'assertWithAI answered no verdict for corpus/aa/clean1.png'
        )
      )
    )
  })
})
