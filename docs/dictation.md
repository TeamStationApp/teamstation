# Dictation

A sentence the scorer says is read by the prompt in
[`src/server/dictation/interpreter.ts`](../src/server/dictation/interpreter.ts)
and checked, against Claude Haiku, by the model tests (`*.models.ts`).

## A phrase in the prompt is a model test

When a sentence scores wrong and the prompt is changed because of it, add
that sentence to the model tests in the same change. One test per
sentence, in
[`src/server/dictation/promptCases.models.ts`](../src/server/dictation/promptCases.models.ts),
using the invented players already in that file.

Then run every dictation model test. A prompt written for one sentence
changes how the others are read.

```sh
npm run -s e2e -- exec --secret-names anthropic -- npm run test.models -- \
  src/app/scoring/dictatedDefense.models.ts \
  src/app/scoring/dictatedDistance.models.ts \
  src/app/scoring/dictatedFieldersChoice.models.ts \
  src/app/scoring/dictatedForcePlays.models.ts \
  src/server/dictation/promptCases.models.ts
```

The key is the `anthropic` testing secret the end-to-end runner hands over
(`src/test/modelKey.ts`); nothing else is read. Without it
`npm run test.models` reports each file skipped and exits 2, and a file run
by itself fails, so a finished run is the one whose tests passed.

These tests call Haiku and check the actions it returns. `*.test.ts` is the unit
run (`npm test`). `*.e2e.ts` launches the app. A sentence whose reply cannot
be scored is said once more by the file. A reply that scores the wrong play
fails.
