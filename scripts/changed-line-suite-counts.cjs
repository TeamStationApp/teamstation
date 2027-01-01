const { readdirSync, readFileSync, writeFileSync } = require('node:fs')
const { dirname, relative, resolve } = require('node:path')
const { pathToFileURL } = require('node:url')

const { mappedV8LineCounts } = require('./changed-line-coverage.cjs')

// The lines one suite ran, from V8's own counters:
//
//   node scripts/changed-line-suite-counts.cjs <NODE_V8_COVERAGE dir>
//     <required.json> <output.json> [<bundle.cjs>]
//
// `required.json` is { path: [line, …] }; the output is { path: { line: count
// } } for the lines this suite has a counter for, zero counts included.
//
// c8 is not used: it maps a range's two ends back to the source and gives every
// line between them the range's count. esbuild moves a module's functions out
// of its body, so the body that is left, imports at the top and styles at the
// bottom, spans the whole file there: loading the module marked each of its
// lines as run, whatever the tests did. Here each token takes the count of the
// innermost range around it in the code V8 ran.

// The test bundler swaps some imports for stand-ins (`DefensiveField?phone`).
// Only the import's path differs, so the lines are still the file's own.
const withoutImportPaths = text => text.replace(/ from '[^'\n]*'/g, '')
const sameCode = (a, b) =>
  a != null && withoutImportPaths(a) === withoutImportPaths(b)

// Adds `from`'s counts to `into`: a line counts as the most any source gives.
function mergeCounts(into, from) {
  for (const [path, lines] of Object.entries(from)) {
    const own = (into[path] ??= {})
    for (const [line, count] of Object.entries(lines))
      own[line] = Math.max(own[line] ?? 0, count)
  }
  return into
}

// The code `sucrase/register` handed Node for a file, with its source map.
function registered(path, original, cwd) {
  const { transform } = require('sucrase')
  const absolute = resolve(cwd, path)
  const compiled = transform(original, {
    transforms: path.endsWith('.tsx')
      ? ['imports', 'typescript', 'jsx']
      : ['imports', 'typescript'],
    ...JSON.parse(process.env.SUCRASE_OPTIONS ?? '{}'),
    sourceMapOptions: { compiledFilename: absolute },
    filePath: absolute
  })
  const map = Buffer.from(JSON.stringify(compiled.sourceMap)).toString('base64')
  return {
    code: `${compiled.code}\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,${map}`,
    map: {
      ...compiled.sourceMap,
      sources: [path],
      sourcesContent: [original]
    }
  }
}

/**
 * The counts of `required`'s lines in one suite's V8 reports: from its bundle,
 * when it has one, and from the files `sucrase/register` compiled one by one.
 */
function suiteLineCounts({ reports, required, bundle, cwd = process.cwd() }) {
  const counts = {}
  const options = { unproven: () => {} }
  const scripts = reports.flatMap(report => report.result ?? [])
  const at = path => {
    const url = pathToFileURL(resolve(cwd, path)).href
    return scripts.filter(
      script => script.url === url || script.url === resolve(cwd, path)
    )
  }
  if (bundle != null) {
    const ran = at(bundle)
    if (ran.length === 0) throw new Error(`No V8 counters for ${bundle}`)
    const code = readFileSync(resolve(cwd, bundle), 'utf8')
    const map = JSON.parse(readFileSync(resolve(cwd, `${bundle}.map`), 'utf8'))
    const paths = {}
    const wanted = {}
    map.sources.forEach((source, index) => {
      const file = resolve(cwd, dirname(bundle), source.replace(/\?\w+$/, ''))
      const path = relative(cwd, file)
      if (
        required[path] != null &&
        sameCode(map.sourcesContent[index], readFileSync(file, 'utf8'))
      ) {
        paths[source] = path
        wanted[source] = new Set(required[path])
      }
    })
    if (Object.keys(wanted).length > 0)
      for (const [source, lines] of Object.entries(
        mappedV8LineCounts(code, map, ran, wanted, options)
      ))
        mergeCounts(counts, { [paths[source]]: lines })
  }
  for (const [path, lines] of Object.entries(required)) {
    const ran = at(path)
    if (ran.length === 0) continue
    const { code, map } = registered(
      path,
      readFileSync(resolve(cwd, path), 'utf8'),
      cwd
    )
    // Another compiler's offsets would be read against the wrong code.
    if (ran.some(s => s.functions[0]?.ranges[0]?.endOffset !== code.length))
      throw new Error(`V8 ran other code for ${path} than sucrase makes`)
    mergeCounts(
      counts,
      mappedV8LineCounts(
        code,
        map,
        ran,
        { [path]: new Set(lines) },
        { ...options, linePreserving: true }
      )
    )
  }
  return counts
}

/** Every line of `required`: one no suite has a counter for did not run. */
function provenCounts(required, counts) {
  return Object.fromEntries(
    Object.entries(required).map(([path, lines]) => [
      path,
      Object.fromEntries(lines.map(line => [line, counts[path]?.[line] ?? 0]))
    ])
  )
}

function main([dir, required, output, bundle], cwd = process.cwd()) {
  const reports = readdirSync(resolve(cwd, dir))
    .filter(name => name.endsWith('.json'))
    .map(name => JSON.parse(readFileSync(resolve(cwd, dir, name), 'utf8')))
  const counts = suiteLineCounts({
    reports,
    required: JSON.parse(readFileSync(resolve(cwd, required), 'utf8')),
    bundle,
    cwd
  })
  writeFileSync(resolve(cwd, output), JSON.stringify(counts))
}

module.exports = { main, mergeCounts, provenCounts, suiteLineCounts }

if (require.main === module) main(process.argv.slice(2))
