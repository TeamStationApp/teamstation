// What a real-model test spent, loaded with `-r ./scripts/modelUsage.cjs` by
// `npm run test.models` (scripts/testModels.mjs). It wraps the global fetch:
// every Anthropic Messages request (a POST whose URL ends in `/messages`) is
// counted, its usage read from the answer, plain JSON or a stream of events,
// and priced. With TS_MODEL_USAGE naming a file, the totals are written there
// after each answer, so a run that ends abruptly still leaves what it spent.
// Nothing else changes: the caller gets the same response, unread.
'use strict'

const { writeFileSync } = require('node:fs')

/**
 * Dollars per million tokens, from https://platform.claude.com/docs/en/about-claude/pricing
 * (2026-12-21): input, 5-minute cache write, 1-hour cache write, cache read,
 * output. Haiku 5.5 is priced by prompt length: `over` holds the prices of a
 * request whose prompt (input, cache writes and cache reads) is over 100,000
 * tokens.
 */
const PRICES = {
  'claude-haiku-5-5': {
    input: 0.1,
    write5m: 0.125,
    write1h: 0.2,
    read: 0.01,
    output: 0.5,
    over: {
      above: 100000,
      input: 0.5,
      write5m: 0.625,
      write1h: 1,
      read: 0.05,
      output: 2.5
    }
  },
  'claude-sonnet-5-5': {
    input: 2,
    write5m: 2.5,
    write1h: 4,
    read: 0.1,
    output: 10
  },
  'claude-sonnet-5-6': {
    input: 2,
    write5m: 2.5,
    write1h: 4,
    read: 0.1,
    output: 10
  },
  'claude-opus-5-5': {
    input: 4,
    write5m: 5,
    write1h: 8,
    read: 0.2,
    output: 20
  }
}

/** A total with nothing in it. */
function emptyUsage() {
  return {
    requests: 0,
    input: 0,
    output: 0,
    cacheWrite: 0,
    cacheRead: 0,
    usd: 0,
    unpriced: []
  }
}

/**
 * One answer's tokens from the API's `usage` object(s): a JSON answer has
 * one; a stream has message_start's and then message_delta's, whose output
 * count is the running total, so the last one wins.
 */
function tokensOf(usages) {
  const tokens = { input: 0, output: 0, write5m: 0, write1h: 0, read: 0 }
  for (const usage of usages) {
    if (usage == null || typeof usage !== 'object') continue
    if (typeof usage.input_tokens === 'number')
      tokens.input = usage.input_tokens
    if (typeof usage.output_tokens === 'number')
      tokens.output = usage.output_tokens
    if (typeof usage.cache_read_input_tokens === 'number')
      tokens.read = usage.cache_read_input_tokens
    // message_start's usage splits the cache writes into 5-minute and 1-hour
    // ones; a later message_delta tells only their total, so the last split
    // seen holds and the 5-minute writes are the rest.
    const split = usage.cache_creation
    if (split != null && typeof split.ephemeral_1h_input_tokens === 'number')
      tokens.write1h = split.ephemeral_1h_input_tokens
    if (typeof usage.cache_creation_input_tokens === 'number')
      tokens.write5m = Math.max(
        0,
        usage.cache_creation_input_tokens - tokens.write1h
      )
  }
  return tokens
}

/** One request's price in dollars, or null for a model PRICES does not list. */
function priceOf(model, tokens) {
  const base = PRICES[model]
  if (base == null) return null
  const prompt = tokens.input + tokens.write5m + tokens.write1h + tokens.read
  const p = base.over != null && prompt > base.over.above ? base.over : base
  return (
    (tokens.input * p.input +
      tokens.write5m * p.write5m +
      tokens.write1h * p.write1h +
      tokens.read * p.read +
      tokens.output * p.output) /
    1e6
  )
}

/** Adds one answer to `total`. */
function addAnswer(total, model, tokens) {
  total.requests += 1
  total.input += tokens.input
  total.output += tokens.output
  total.cacheWrite += tokens.write5m + tokens.write1h
  total.cacheRead += tokens.read
  const usd = priceOf(model, tokens)
  if (usd == null) {
    if (!total.unpriced.includes(model)) total.unpriced.push(model)
  } else total.usd += usd
}

/** The `usage` objects of an answer's text: JSON, or server-sent events. */
function usagesOf(text, contentType) {
  if (!/event-stream/.test(contentType)) {
    try {
      return [JSON.parse(text).usage]
    } catch {
      return []
    }
  }
  const usages = []
  for (const line of text.split('\n')) {
    if (!line.startsWith('data:')) continue
    let event
    try {
      event = JSON.parse(line.slice('data:'.length))
    } catch {
      continue
    }
    if (event.type === 'message_start') usages.push(event.message?.usage)
    else if (event.type === 'message_delta') usages.push(event.usage)
  }
  return usages
}

/** The model a request's body names, or `unknown`. */
function modelOf(init) {
  try {
    const model = JSON.parse(String(init?.body ?? '')).model
    return typeof model === 'string' ? model : 'unknown'
  } catch {
    return 'unknown'
  }
}

/**
 * The text of a response's body, as far as it arrives: an answer the caller
 * cuts off (a deadline, an abort) still gives the part read, so a stream's
 * message_start usage, already billed, is counted. A body that fails before
 * any text gives ''.
 */
async function textSoFar(response) {
  if (response.body == null) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
  } catch {
    // Cut off: keep what came.
  }
  return text
}

/**
 * A fetch that counts into `total` and calls `save` after each answer it
 * read. Answers that are not a Messages POST, failed, or tell no usage are
 * not counted. Each answer's read is in `pending` until it is counted, so an
 * exit can wait for it (see install).
 */
function meteredFetch(inner, total, save, pending = new Set()) {
  return async function fetch(url, init) {
    const response = await inner(url, init)
    const href = typeof url === 'string' ? url : String(url?.url ?? url)
    const messages =
      String(init?.method ?? 'GET').toUpperCase() === 'POST' &&
      /\/messages$/.test(href.replace(/\?.*$/, ''))
    if (messages && response.ok) {
      const model = modelOf(init)
      const copy = response.clone()
      const read = textSoFar(copy)
        .then(text => {
          const usages = usagesOf(
            text,
            copy.headers.get('content-type') ?? ''
          ).filter(usage => usage != null && typeof usage === 'object')
          // Only a model's answer tells its usage: a POST to some other
          // `/messages` (an app's own route, say) is not a model request.
          if (usages.length === 0) return
          addAnswer(total, model, tokensOf(usages))
          save(total)
        })
        .catch(() => {
          // A usage that cannot be read is not counted.
        })
        .finally(() => {
          pending.delete(read)
        })
      pending.add(read)
    }
    return response
  }
}

/** How long an exit waits for answers still being read. */
const EXIT_WAIT_MS = 10000

/**
 * Installs the meter on the global fetch when TS_MODEL_USAGE names a file.
 * The evals end with process.exit (mocha's --exit, Tess's main), which would
 * drop an answer whose usage is still being read; the meter's exit first
 * waits for those reads, at most EXIT_WAIT_MS.
 */
function install(env = process.env, target = globalThis, proc = process) {
  const file = env.TS_MODEL_USAGE
  if (file == null || file === '' || typeof target.fetch !== 'function')
    return null
  const total = emptyUsage()
  const save = now => {
    writeFileSync(file, JSON.stringify(now))
  }
  save(total)
  const pending = new Set()
  target.fetch = meteredFetch(target.fetch.bind(target), total, save, pending)
  const exit = proc.exit.bind(proc)
  proc.exit = code => {
    if (pending.size === 0) return exit(code)
    let timer
    const late = new Promise(resolve => {
      timer = setTimeout(resolve, EXIT_WAIT_MS)
    })
    Promise.race([Promise.allSettled([...pending]), late])
      .then(() => {
        clearTimeout(timer)
        exit(code)
      })
      .catch(() => {
        exit(code)
      })
  }
  return total
}

module.exports = {
  EXIT_WAIT_MS,
  PRICES,
  addAnswer,
  emptyUsage,
  install,
  meteredFetch,
  priceOf,
  textSoFar,
  tokensOf,
  usagesOf
}

install()
