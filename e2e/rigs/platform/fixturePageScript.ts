/**
 * The pages stand-in's script for a fixture page, from what its build made:
 * the page itself at `/`, each output file of the bundle at its own path
 * beside it, each font at `/fonts/<name>`, and any JSON a fixture fetches.
 * Pure, so `fixturePage.ts` only builds and reads files.
 */

/** One path's answer, as the pages stand-in takes it (`e2e/faults/pages.ts`). */
export interface ScriptedPage {
  type: string
  body: string
  encoding?: 'base64'
}

/** A file the build emitted: its absolute path and bytes, as esbuild gives them. */
export interface BuiltFile {
  path: string
  contents: Uint8Array
}

/** A file of `src/app/assets/fonts`, by name. */
export interface FontFile {
  name: string
  contents: Uint8Array
}

export interface FixturePageInput {
  /** `src/app/web/index.html`'s text. */
  html: string
  /** The build's output files. */
  outputs: BuiltFile[]
  /** The directory the build would have written to, which `/` stands for. */
  outdir: string
  fonts: FontFile[]
  /** Paths a fixture fetches, each answered with its value as JSON. */
  json?: Record<string, unknown>
}

/** Text a browser reads as text, by extension. */
const TEXT_TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json; charset=utf-8'
}

/** Binary files, sent as base64, by extension. */
const BINARY_TYPES: Record<string, string> = {
  '.m4a': 'audio/mp4',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8'
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot).toLowerCase()
}

/** The page path an output file is served at: its place under `outdir`. */
export function servedPath(outdir: string, file: string): string {
  const base = outdir.replace(/\/+$/, '') + '/'
  if (!file.startsWith(base))
    throw new Error(`${file} is not inside the build's directory ${outdir}`)
  return '/' + file.slice(base.length)
}

/** One file's answer: text as it is, anything else as base64. */
export function scriptedFile(name: string, contents: Uint8Array): ScriptedPage {
  const extension = extensionOf(name)
  const text = TEXT_TYPES[extension]
  if (text != null)
    return { type: text, body: Buffer.from(contents).toString('utf8') }
  const binary = BINARY_TYPES[extension]
  if (binary == null)
    throw new Error(`${name}: no content type for "${extension}" files`)
  return {
    type: binary,
    body: Buffer.from(contents).toString('base64'),
    encoding: 'base64'
  }
}

/** The whole script for one fixture page. */
export function fixturePageScript(
  input: FixturePageInput
): Record<string, ScriptedPage> {
  const script: Record<string, ScriptedPage> = {
    '/': { type: 'text/html; charset=utf-8', body: input.html }
  }
  const add = (path: string, page: ScriptedPage): void => {
    if (script[path] != null) throw new Error(`${path} is scripted twice`)
    script[path] = page
  }
  for (const file of input.outputs) {
    const path = servedPath(input.outdir, file.path)
    add(path, scriptedFile(path, file.contents))
  }
  for (const font of input.fonts) {
    if (font.name.includes('/'))
      throw new Error(`${font.name}: a font is named, not a path`)
    add(`/fonts/${font.name}`, scriptedFile(font.name, font.contents))
  }
  for (const [path, value] of Object.entries(input.json ?? {})) {
    if (!path.startsWith('/')) throw new Error(`${path}: a path starts with /`)
    add(path, {
      type: 'application/json; charset=utf-8',
      body: JSON.stringify(value)
    })
  }
  return script
}
