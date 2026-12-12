// npm run e2e -- judge-eval [--import-from-store <dir>] [--budget-usd n] [--secrets -]
//
// Scores the Mason daemon's AI-check waterfall (Jev, then Claude Haiku, Sonnet and
// Opus) against the labelled corpus on the testing Space, `corpus/`, and
// merges the score as `judges.waterfall` into this checkout's
// `e2e/goldens/judge-bar.json`, keeping every other entry, for the caller to
// commit. Until that entry has reached the bar, an `ai` checkpoint's `fail`
// is `needs-review`.
//
// It opens this machine's browser through a local mason daemon of its own
// (under the runner's daemon home, with the pinned binary: mason.mjs),
// with `jev` and `anthropic` in each attach's `ai` (testing secrets, fetched
// from Mason with the testing Space's key, testingSecrets.mjs, unless handed
// over on stdin), and for each
// image item a page holding only that image, full-bleed with no margin, at
// the image's own width and height, then asks `assertWithAI` the item's
// question. Log (`.txt`) items are no part of the waterfall's bar: they are
// skipped, and the rates count image items only. An `unsure` on a defect is a
// miss; on a clean item it is no false failure. With `--import-from-store`,
// the old store's corpus is first copied into `corpus/`, skipping every item
// already there.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { openLocalBrowser } from './browsers.mjs'
import { loadConfig } from './config.mjs'
import { spaceClient } from './goldens.mjs'
import { loadMasonClient, TEAMSTATION_ROOT } from './load.mjs'
import { masonTarget, readyLocalDaemon } from './mason.mjs'
import {
  aiKeysOf,
  Blocked,
  readSecrets,
  redact,
  remember,
  requireInfrastructure,
  spaceKeyOf
} from './secrets.mjs'
import { testingSpace } from './site.mjs'
import { testingSecretsFor } from './testingSecrets.mjs'

/** The corpus's manifest on the testing Space. */
export const CORPUS_MANIFEST = 'corpus/manifest.json'
/** The bar TeamStation's corpus.ts holds a judge to. */
export const BAR = { recall: 0.95, falseFailures: 0.02 }

/** A PNG's width and height, from its IHDR chunk. */
export function pngSize(bytes) {
  const signature = '89504e470d0a1a0a'
  if (
    bytes.length < 24 ||
    bytes.subarray(0, 8).toString('hex') !== signature ||
    bytes.subarray(12, 16).toString('latin1') !== 'IHDR'
  )
    throw new Error('not a PNG')
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

/** A data-URL page holding only the image, full-bleed with no margin, at its own size. */
export function imagePage(bytes, { width, height }) {
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;overflow:hidden;background:#fff}img{display:block;width:${width}px;height:${height}px}</style></head><body><img alt="" width="${width}" height="${height}" src="data:image/png;base64,${bytes.toString('base64')}"></body></html>`
  return `data:text/html;base64,${Buffer.from(html).toString('base64')}`
}

/** The corpus's items on the Space, or none. */
export async function readCorpus(space) {
  const bytes = await space.get(CORPUS_MANIFEST)
  if (bytes == null) return { items: [] }
  const parsed = JSON.parse(bytes.toString('utf8'))
  return { items: Array.isArray(parsed.items) ? parsed.items : [] }
}

const sameItem = (a, b) => a.file === b.file && a.question === b.question

/**
 * Copies the old store's corpus (`<store>/corpus/manifest.json` and the
 * files it names) into the Space's `corpus/`, skipping every file and item
 * already there. Answers how many files and items it copied.
 */
export async function importCorpus(space, store, { say = () => {} } = {}) {
  const file = join(store, 'corpus', 'manifest.json')
  if (!existsSync(file))
    throw new Blocked(`${store} has no corpus/manifest.json`)
  const theirs = JSON.parse(readFileSync(file, 'utf8')).items ?? []
  const corpus = await readCorpus(space)
  let files = 0
  let items = 0
  for (const item of theirs) {
    if (typeof item.file !== 'string' || !item.file.startsWith('corpus/'))
      continue
    if (!(await space.exists(item.file))) {
      await space.put(
        item.file,
        readFileSync(join(store, item.file)),
        item.file.endsWith('.txt') ? 'text/plain' : 'image/png'
      )
      files++
    }
    if (!corpus.items.some(known => sameItem(known, item))) {
      corpus.items.push({
        file: item.file,
        class: item.class,
        expected: item.expected,
        question: item.question
      })
      items++
    }
  }
  if (items > 0)
    await space.put(
      CORPUS_MANIFEST,
      Buffer.from(`${JSON.stringify(corpus, null, 2)}\n`),
      'application/json'
    )
  say(
    `imported from ${store}: ${files} file(s) and ${items} item(s) copied, the rest already in corpus/`
  )
  return { files, items }
}

/**
 * Scores the waterfall over the image items: `ask(item, bytes)` answers
 * maestro-d's AICheckResult. Answers the score, TeamStation's JudgeScore
 * shape, with `images` and `skipped` beside it.
 */
export async function scoreWaterfall(
  items,
  { read, ask, budgetUsd, say = () => {} }
) {
  let defects = 0
  let caught = 0
  let clean = 0
  let falseFailures = 0
  let costUsd = 0
  let notScored = 0
  let skipped = 0
  const models = new Set()
  const classes = {}
  for (const item of items) {
    if (!item.file.endsWith('.png')) {
      skipped++
      continue
    }
    if (costUsd >= budgetUsd) {
      notScored++
      continue
    }
    const answer = await ask(item, await read(item), budgetUsd - costUsd)
    costUsd += answer.costUsd ?? 0
    if (answer.model != null && answer.model !== '') models.add(answer.model)
    const row = (classes[item.class] ??= { total: 0, correct: 0, unsure: 0 })
    row.total++
    if (answer.verdict === 'unsure') row.unsure++
    if (answer.verdict === item.expected) row.correct++
    if (item.expected === 'fail') {
      defects++
      if (answer.verdict === 'fail') caught++
    } else {
      clean++
      if (answer.verdict === 'fail') falseFailures++
    }
    say(
      `${item.class}\texpected ${item.expected}\t${answer.verdict}\t${answer.model ?? ''}\t$${(answer.costUsd ?? 0).toFixed(4)}\t${item.file}`
    )
  }
  const recall = defects === 0 ? 0 : caught / defects
  const falseRate = clean === 0 ? 1 : falseFailures / clean
  return {
    judge: 'waterfall',
    images: defects + clean,
    skipped,
    classes,
    recall,
    falseFailures: falseRate,
    costUsd,
    notScored,
    models: [...models],
    passed:
      notScored === 0 &&
      defects > 0 &&
      clean > 0 &&
      recall >= BAR.recall &&
      falseRate <= BAR.falseFailures
  }
}

/** Merges the waterfall's record into the checkout's judge-bar.json, keeping every other judge. */
export function mergeJudgeBar(checkout, score, date) {
  const file = join(checkout, 'e2e', 'goldens', 'judge-bar.json')
  const bar = existsSync(file)
    ? JSON.parse(readFileSync(file, 'utf8'))
    : { judges: {} }
  bar.judges = {
    ...(bar.judges ?? {}),
    waterfall: {
      passed: score.passed,
      recall: score.recall,
      falseFailures: score.falseFailures,
      model:
        score.models.length === 0
          ? 'waterfall'
          : `waterfall: ${score.models.join(', ')}`,
      date
    }
  }
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(bar, null, 2)}\n`)
  return { file, bar }
}

/** One judge-eval. Answers `{ code, score }`: 0 when the waterfall reached the bar, 1 when not, 2 when blocked. */
export async function judgeEval(options, deps = {}) {
  const env = deps.env ?? process.env
  const print = deps.print ?? (line => process.stdout.write(`${line}\n`))
  const say = line => print(redact(line))
  const config = deps.config ?? loadConfig({ env })
  const releases = []
  try {
    // The checkout the runner is in, unless a test names another.
    const checkout = resolve(options.checkout ?? TEAMSTATION_ROOT)
    const given =
      deps.secrets ??
      readSecrets(options.secretsFile, { readStdin: deps.readStdin })
    remember(given)
    // Everything it needs, before the browser opens: what the caller did not hand over, from Mason.
    const names = ['testingSpace', 'jev', 'anthropic']
    const secrets = await (deps.testingSecretsFor ?? testingSecretsFor)({
      given,
      names,
      resolveTarget: () => (deps.masonTarget ?? masonTarget)({ env }),
      fetchFn: deps.fetchFn,
      stateDir: config.stateDir,
      testingSpace: testingSpace(),
      say
    })
    requireInfrastructure(secrets, names)
    const space = (deps.spaceClient ?? spaceClient)({
      key: spaceKeyOf(secrets.testingSpace),
      space: testingSpace()
    })
    if (options.importFromStore != null)
      await importCorpus(space, resolve(options.importFromStore), { say })
    const corpus = await readCorpus(space)
    const images = corpus.items.filter(item => item.file.endsWith('.png'))
    say(
      `corpus/ on ${testingSpace().bucket}: ${corpus.items.length} item(s), ${images.length} image(s); the ${corpus.items.length - images.length} log item(s) are skipped`
    )
    if (images.length === 0) throw new Blocked('the corpus has no image item')
    const { Mason } = (deps.loadMasonClient ?? loadMasonClient)()
    const stamp = new Date().toISOString().replace(/[-:.]/g, '').slice(0, 15)
    // The judge-eval's own Mason homes, in a run directory of its own (never ~/.mason), before the browser's daemon starts.
    const runDir = join(
      config.runsDir ?? tmpdir(),
      `e2e-judge-${stamp}-${process.pid}`
    )
    const local = await (deps.readyLocalDaemon ?? readyLocalDaemon)({
      env,
      scratch: runDir,
      stateDir: config.stateDir,
      say
    })
    // Each page's browser on a fresh profile, in a folder that goes when the browser does.
    const profiles = join(
      config.runsDir ?? tmpdir(),
      `e2e-judge-${stamp}-${process.pid}-browser-profiles`
    )
    const opened = await (deps.openLocalBrowser ?? openLocalBrowser)({
      Mason,
      name: `e2e-judge-${stamp}-${process.pid}`,
      home: local.home,
      ai: aiKeysOf(secrets),
      profiles,
      say
    })
    releases.push(async () => await opened.close())
    let n = 0
    const score = await scoreWaterfall(corpus.items, {
      read: async item => {
        const bytes = await space.get(item.file)
        if (bytes == null)
          throw new Blocked(
            `${item.file} is in the corpus's manifest but not on the Space`
          )
        return bytes
      },
      ask: async (item, bytes, remaining) => {
        const size = pngSize(bytes)
        const name = `judge-${++n}`
        // A window of the image's size, then the page: the web driver opens about:blank at attach and navigates on openLink.
        const blank = `about:blank#${name}`
        const device = await opened.client.attach({
          device: name,
          platform: 'web',
          url: blank,
          appId: blank,
          extra: {
            browser: 'chromium',
            windowSize: `${size.width}x${size.height}`,
            headed: false
          }
        })
        try {
          await device.openLink({ link: imagePage(bytes, size) })
          const reply = await device.assertWithAI({
            assertion: item.question,
            budgetUsd: remaining
          })
          const data = reply?.data ?? reply
          if (data?.verdict == null)
            throw new Error(`assertWithAI answered no verdict for ${item.file}`)
          return data
        } finally {
          await device.detach?.().catch(() => undefined)
        }
      },
      budgetUsd: options.budgetUsd ?? 2,
      say
    })
    const { file, bar } = mergeJudgeBar(
      checkout,
      score,
      (deps.now?.() ?? new Date()).toISOString().slice(0, 10)
    )
    say(
      `waterfall over ${score.images} image(s): recall ${score.recall.toFixed(3)} (bar ${BAR.recall}), false failures ${score.falseFailures.toFixed(3)} (bar ${BAR.falseFailures}), $${score.costUsd.toFixed(4)}, ${score.notScored} not scored: ${score.passed ? 'reached the bar' : 'below the bar'}`
    )
    say(`${file}: judges ${Object.keys(bar.judges).join(', ')}`)
    return { code: score.passed ? 0 : 1, score }
  } catch (error) {
    const blocked = error instanceof Blocked || error?.name === 'Blocked'
    say(
      `${blocked ? 'blocked: ' : ''}${error instanceof Error ? error.message : String(error)}`
    )
    return { code: blocked ? 2 : 3 }
  } finally {
    for (const release of releases.reverse())
      await release().catch(() => undefined)
  }
}
