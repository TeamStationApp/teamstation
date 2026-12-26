import { copyFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { build } from 'esbuild'

import { webSettings } from '../../scripts/web-build-settings.mjs'
import { ASSET_LOADER } from '../../src/esbuildLoaders.mjs'

/**
 * `node e2e/motion/bundle.mjs <screens.tsx> <directory>`: bundles a motion
 * job's page as the web build bundles the app, and writes it to the directory
 * as `index.html`, which opens from the disk with no server. The page scrolls
 * on past its content, unless its root element has `data-page-end`: then it
 * ends as it does in the app.
 */
const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const FONTS = join(ROOT, 'src/app/assets/fonts')
const WEIGHTS = { Regular: 400, Medium: 500, SemiBold: 600, Bold: 700 }

const [entry, out] = process.argv.slice(2)
if (out == null)
  throw new Error('usage: node e2e/motion/bundle.mjs <screens.tsx> <directory>')

await build({
  ...webSettings,
  absWorkingDir: ROOT,
  entryPoints: [entry],
  outfile: join(out, 'app.js'),
  bundle: true,
  platform: 'browser',
  format: 'iife',
  jsx: 'automatic',
  define: {
    __DEV__: 'false',
    global: 'globalThis',
    TS_API_BASE_URL: JSON.stringify('/api/v1'),
    TS_PASSWORD_WORKER_URL: JSON.stringify('/password.js'),
    'process.env': '{}',
    'process.env.NODE_ENV': JSON.stringify('production'),
    'process.env.TS_SENTRY_DSN': JSON.stringify('')
  },
  loader: ASSET_LOADER,
  logLevel: 'error'
})

const faces = []
for (const file of readdirSync(FONTS)) {
  const text = /^SpaceGrotesk-(\w+)\.ttf$/.exec(file)
  if (text == null && file !== 'MaterialSymbolsOutlined.ttf') continue
  copyFileSync(join(FONTS, file), join(out, file))
  const family = text == null ? 'Material Symbols Outlined' : 'Space Grotesk'
  const weight = text == null ? 400 : WEIGHTS[text[1]]
  faces.push(
    `@font-face{font-family:'${family}';font-weight:${weight};font-display:block;src:url('${file}') format('truetype')}`
  )
}
writeFileSync(
  join(out, 'index.html'),
  `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>${faces.join('\n')}
html,body,#root{margin:0;height:100%}
body{overflow:hidden}
#root{display:flex}
*:focus{outline:none}
html:not([data-page-end]) [data-breakpoint]{padding-bottom:1800px!important}
</style>
</head>
<body><div id="root"></div><script src="app.js"></script></body>
</html>
`
)
