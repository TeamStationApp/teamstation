import { posix } from 'node:path'

import ts from 'typescript'

/** Rules every test and framework file must keep, checked from its source. */
export interface LintProblem {
  file: string
  rule: string
  detail: string
}

const PROJECT_NAME =
  /(?:^|[/-])(?:fixes|tweaks?|follow-?up|refinements?|polish|cleanup|sweep|phase-?\d+|e\d+)(?:[/.#-]|\d*\.)|\d\.(?:e2e|integration)\./i
const DEVICE_ID =
  /\b[0-9A-F]{8}-[0-9A-F]{16}\b|\b[0-9A-F]{8}-(?:[0-9A-F]{4}-){3}[0-9A-F]{12}\b/g
const ZERO_ID = /^0{8}-/
const EMPTY_CATCH = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/
const OPTIONAL = /\boptional:\s*true\b/
const EMAIL = /\b[\w.+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+\b/gi
const GOLDEN_THRESHOLD = /\bmaxDifferingPercent:\s*([\d.]+)/g
const ASSERTION =
  /\bctx\.checkpoint\(|\bexpect\(|\bassert\b[.(]|\.assert[A-Z]\w*\(/

function isTest(file: string): boolean {
  return file.startsWith('e2e/tests/')
}

export interface LintOptions {
  /**
   * Whether `no-module-state` reads the file: unless false. `validate` reads
   * it under `--strict` only, as it does the other conversion rules.
   */
  moduleState?: boolean
}

/** Lints one file's text. Rigs and fixtures join in strict mode at the end. */
export function lintFile(
  file: string,
  text: string,
  options: LintOptions = {}
): LintProblem[] {
  const problems: LintProblem[] = []
  const add = (rule: string, detail: string): void => {
    problems.push({ file, rule, detail })
  }
  if (OPTIONAL.test(text)) {
    add('no-optional', 'a maestro `optional: true` step can never fail')
  }
  if (EMPTY_CATCH.test(text)) {
    add('no-empty-catch', 'an empty catch hides a failure')
  }
  for (const match of text.matchAll(DEVICE_ID)) {
    if (!ZERO_ID.test(match[0].toUpperCase())) {
      add('no-device-id', `device identifier ${match[0]}`)
    }
  }
  if (isTest(file) && PROJECT_NAME.test(file)) {
    add('no-project-name', 'name a test for its behaviour, not its project')
  }
  if (!file.endsWith('/visual.ts') && text.includes('.assertScreenshot(')) {
    add('no-direct-screenshot', 'use ctx.checkpoint, not assertScreenshot')
  }
  // A checkpoint's `compare: 'ai'` asks maestro-d, with the run's budget and
  // the bar's authority; nothing else calls its AI commands.
  if (
    /\b(?:assertWithAI|assertNoDefectsWithAI|extractTextWithAI)\b/.test(text)
  ) {
    if (!/\/(?:lint|checkpoint)(?:\.test)?\.ts$/.test(file)) {
      add('no-maestro-ai', "ask through a checkpoint with compare: 'ai'")
    }
  }
  // `motionCli` is a command-line tool that starts its own Chrome, not a test.
  if (
    /from 'puppeteer|require\('puppeteer/.test(text) &&
    !/\/(?:browserCdp|web)\.ts$/.test(file) &&
    file !== 'e2e/core/motionCli.ts'
  ) {
    add('no-puppeteer', 'drive the UI through maestro-d')
  }
  for (const match of text.matchAll(GOLDEN_THRESHOLD)) {
    const percent = Number(match[1])
    const from = text.lastIndexOf('{', match.index)
    const until = text.indexOf('}', match.index)
    if (percent > 1) {
      add(
        'golden-threshold',
        `${percent}% is above the 1% any golden may allow`
      )
    } else if (percent > 0.1 && !text.slice(from, until).includes('reason:')) {
      add('golden-threshold', `${percent}% is above the default: give a reason`)
    }
  }
  if (isTest(file)) {
    for (const [address] of text.matchAll(EMAIL)) {
      const reserved = address.toLowerCase().endsWith('@example.test')
      if (!reserved) {
        add('no-real-address', `${address}: use ctx.address, or example.test`)
      } else if (!/\bsendsNoMail:\s*true\b/.test(text)) {
        add('no-real-address', `${address}: mark the spec sendsNoMail: true`)
      }
    }
  }
  if (isTest(file) && !ASSERTION.test(text)) {
    add('needs-assertion', 'a test must check something')
  }
  if (
    (isTest(file) || file.startsWith('e2e/rigs/')) &&
    options.moduleState !== false
  ) {
    for (const found of moduleState(file, text)) {
      add('no-module-state', found)
    }
  }
  return problems
}

/**
 * `no-module-state`: the sweep imports a spec, and the rigs it reaches, once
 * and runs several of its scenarios at the same time in one process, so a
 * top-level `let` or `var` in either is overwritten by whichever scenario
 * started last. Only the declarations
 * are read; a write to a module-level object is not.
 */
function moduleState(file: string, text: string): string[] {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    false,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  )
  const found: string[] = []
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue
    if (
      statement.modifiers?.some(
        modifier => modifier.kind === ts.SyntaxKind.DeclareKeyword
      ) === true
    ) {
      continue
    }
    const list = statement.declarationList
    const kind =
      (list.flags & ts.NodeFlags.Let) !== 0
        ? 'let'
        : (list.flags & ts.NodeFlags.BlockScoped) === 0
          ? 'var'
          : undefined
    if (kind == null) continue
    for (const declaration of list.declarations) {
      const line =
        source.getLineAndCharacterOfPosition(declaration.getStart(source))
          .line + 1
      found.push(
        `line ${line}: \`${kind} ${declaration.name.getText(source)}\`: a module-level ${kind} is shared by every scenario the sweep runs at once; keep it in the scenario`
      )
    }
  }
  return found
}

/** The modules a test or rig may not import: each one reaches past maestro-d. */
const BANNED_MODULES = [
  'child_process',
  'net',
  'http',
  'https',
  'os',
  'puppeteer',
  'puppeteer-core'
]
const MODULE_IMPORT =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"](?:node:)?([\w/-]+)['"]/gm
const STRING = /'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g
const EMAIL_IN = /[\w.+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi
const URL_HOST =
  /\b(?:https?|wss?|postgres(?:ql)?|redis|rtmps?|rtsps?|ftp):\/\/([^/'"`\s$?#]+)/gi
const IP = /\b(?:\d{1,3}\.){3}\d{1,3}\b/
const DOMAIN =
  /\b(?:[a-z0-9-]+\.)+(?:app|com|net|org|io|dev|local|internal|lan|cloud|ai)\b/i
/**
 * Names no machine of ours answers to (RFC 2606's, and `example.<tld>` as
 * text a test sends, such as a bare domain to linkify), and public pages a test expects
 * the app to show or link to: the SVG namespace, the App Store, and edge.app,
 * the stable public page link previews are tested against.
 */
const RESERVED_HOST =
  /(?:^|\.)(?:example|test|invalid|example\.[a-z]+|w3\.org|apps\.apple\.com|edge\.app)$/i
const HOST_PORT = /(?:\blocalhost|\b(?:\d{1,3}\.){3}\d{1,3}|\]):\d{2,5}\b/i
const CODE_PORT = /\bport\s*[:=]\s*\d{2,5}\b/i
const SERIAL =
  /\bemulator-\d{4}\b|\b[0-9a-f]{40}\b|\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{10,16}\b/
const HOME_PATH = /\/Users\/[a-z]|\/home\/[a-z]|(?:^|[\s'"`(=])~\/|\.cursor\//
const HOME_CALL = /\bhomedir\s*\(/g

/** Blanks out comments, keeping every newline, so a finding's line stays true. */
function blankComments(text: string): string {
  return text.replace(
    /\/\*[\s\S]*?\*\/|(^|[^:\\'"`])\/\/[^\n]*/g,
    (match, lead: string | undefined) => {
      const kept = lead ?? ''
      const body = match.slice(kept.length)
      return kept + body.replace(/[^\n]/g, ' ')
    }
  )
}

function lineAt(text: string, index: number): number {
  let line = 1
  for (let i = 0; i < index; i += 1) if (text.charCodeAt(i) === 10) line += 1
  return line
}

/**
 * `no-infra`: a test or rig holds navigation, needs and expected results
 * only. It imports nothing that starts a process, opens a socket or reads the
 * machine, reads no environment, and names no host, address, port, device
 * serial or home path; the runner and the stack own all of those.
 */
export function noInfraProblems(file: string, text: string): LintProblem[] {
  const problems: LintProblem[] = []
  const code = blankComments(text)
  const add = (index: number, detail: string): void => {
    problems.push({
      file,
      rule: 'no-infra',
      detail: `line ${lineAt(code, index)}: ${detail}`
    })
  }
  for (const match of code.matchAll(MODULE_IMPORT)) {
    const name = match[1].split('/')[0]
    if (BANNED_MODULES.includes(name)) {
      add(match.index, `imports ${match[1]}`)
    }
  }
  for (const match of code.matchAll(/\bprocess\.env\b/g)) {
    add(match.index, 'reads process.env')
  }
  if (file.endsWith('.swift')) {
    for (const match of code.matchAll(
      /\bProcessInfo\.processInfo\.environment\b|\bProcess\s*\(\s*\)/g
    )) {
      add(match.index, `${match[0]} reaches past maestro-d`)
    }
  }
  for (const match of code.matchAll(HOME_CALL)) {
    add(match.index, 'reads the home directory')
  }
  for (const match of code.matchAll(new RegExp(CODE_PORT, 'gi'))) {
    add(match.index, `port literal ${match[0]}`)
  }
  for (const match of code.matchAll(STRING)) {
    const literal = match[0].replace(EMAIL_IN, '')
    const found = literalShape(literal)
    if (found != null) add(match.index, found)
  }
  return problems
}

/** Where the runner lives: a test or rig never reaches it (`no-runner-import`). */
export const RUNNER_DIR = 'e2e/runner'

/**
 * Every module specifier a source imports, re-exports or requires, with
 * where it is: quoted, or a template literal with no `${}`, and also what a
 * `createRequire(…)` result is called with, directly or through the name it
 * is bound to.
 */
const SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire(?:\.resolve)?\s*\(\s*|\bcreateRequire\s*\([^)]*\)\s*\(\s*|^\s*import\s+)(['"`])([^'"`\n$]+)\1/gm

/** A name a `createRequire(…)` result is bound to. */
const REQUIRE_BINDING = /\b([A-Za-z_$][\w$]*)\s*=\s*createRequire\s*\(/g

/** Every specifier `code` hands the runner's way, with where it is. */
function specifiersIn(
  code: string
): Array<{ index: number; specifier: string }> {
  const found = [...code.matchAll(SPECIFIER)].map(match => ({
    index: match.index,
    specifier: match[2]
  }))
  for (const binding of code.matchAll(REQUIRE_BINDING)) {
    const name = binding[1].replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
    const call = new RegExp(
      `(?<![\\w$.])${name}(?:\\.resolve)?\\s*\\(\\s*(['"\`])([^'"\`\\n$]+)\\1`,
      'g'
    )
    for (const match of code.matchAll(call))
      found.push({ index: match.index, specifier: match[2] })
  }
  return found
}

/**
 * Where a specifier in `file` (a repository path) resolves to, as a
 * repository path: a relative one from the file's folder, a rooted one
 * (`e2e/runner/…`) as it is, an absolute one from its `e2e/` on. A package
 * name resolves to itself, which is never under the runner.
 */
function resolvedFrom(file: string, specifier: string): string {
  if (specifier.startsWith('.'))
    return posix.normalize(posix.join(posix.dirname(file), specifier))
  if (specifier.startsWith('/')) {
    const at = specifier.lastIndexOf(`/${RUNNER_DIR}`)
    return at < 0 ? specifier : posix.normalize(specifier.slice(at + 1))
  }
  return posix.normalize(specifier)
}

/**
 * `no-runner-import`: a test or rig never imports or requires the runner
 * (`e2e/runner/`). The runner reaches `e2e/core` through `load.mjs` alone
 * (the harness and the spec), and the tests stay apart from it, as they
 * were when it lived in another repository.
 */
export function noRunnerImportProblems(
  file: string,
  text: string
): LintProblem[] {
  const problems: LintProblem[] = []
  const code = blankComments(text)
  for (const { index, specifier } of specifiersIn(code)) {
    const target = resolvedFrom(file, specifier)
    if (target !== RUNNER_DIR && !target.startsWith(`${RUNNER_DIR}/`)) continue
    problems.push({
      file,
      rule: 'no-runner-import',
      detail: `line ${lineAt(code, index)}: imports ${specifier}, the runner's (${target}): a test or rig reaches e2e/core, never the runner`
    })
  }
  return problems
}

/** What a string literal names that only infrastructure knows, if anything. */
function literalShape(literal: string): string | undefined {
  if (HOME_PATH.test(literal)) return `home path in ${short(literal)}`
  if (HOST_PORT.test(literal)) return `port literal in ${short(literal)}`
  for (const match of literal.matchAll(URL_HOST)) {
    const host = match[1].replace(/:\d+$/, '')
    if (host === '' || RESERVED_HOST.test(host)) continue
    if (/:\d{2,5}$/.test(match[1])) return `port literal in ${short(literal)}`
    return `hostname ${host}`
  }
  if (/\blocalhost\b/i.test(literal)) return 'hostname localhost'
  if (IP.test(literal)) return `IP address in ${short(literal)}`
  const domain = DOMAIN.exec(literal)
  if (domain != null && !RESERVED_HOST.test(domain[0])) {
    return `hostname ${domain[0]}`
  }
  if (SERIAL.test(literal)) return `device serial shape in ${short(literal)}`
  return undefined
}

function short(literal: string): string {
  return literal.length > 40 ? `${literal.slice(0, 37)}…` : literal
}
