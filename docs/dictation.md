# Dictation

A sentence the scorer says is read by the prompt in
[`src/server/dictation/interpreter.ts`](../src/server/dictation/interpreter.ts)
and checked, against Claude Haiku, by the real-model evals (`*.models.ts`,
run by `npm run test.models`).

## A phrase in the prompt is a real-model eval

When a sentence scores wrong and the prompt is changed because of it, add
that sentence to the real-model evals in the same change. One test per
sentence, in
[`src/server/dictation/promptCases.models.ts`](../src/server/dictation/promptCases.models.ts),
using the invented players already in that file.

Then run every real-model eval. A prompt written for one sentence changes how
the others are read.

```sh
npm run e2e -- exec --secret-names anthropic -- npm run test.models
```

It runs each `*.models.ts` file and reports its cases passed and the tokens
and dollars it spent (`scripts/testModels.mjs`). The key is the `anthropic`
testing secret the end-to-end runner hands over, or `dictation.anthropic` in
the file `TS_DICTATION_CONFIG` names. Without one every file is reported
skipped, never passed.

These tests call Haiku and check the actions it returns. `*.test.ts` is the unit
run (`npm test`). `*.e2e.ts` launches the app. A sentence whose reply cannot
be scored is said once more by the file. A reply that scores the wrong play
fails.
