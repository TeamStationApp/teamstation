// One of the processes nativeBabel.integration.test.ts shares its files among:
// puts each file it is sent through the phone app's Babel configuration, and
// answers with the first line of Babel's refusal, or null.
const { transformFileSync } = require('@babel/core')

process.on('message', file => {
  let refusal = null
  try {
    transformFileSync(file, {
      cwd: process.cwd(),
      configFile: './babel.config.js',
      babelrc: false
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    refusal = message.split('\n')[0]
  }
  process.send(refusal)
})
