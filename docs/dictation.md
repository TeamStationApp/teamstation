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

## A sentence spoken aloud is a speech case

The real-model evals start from the words. The speech suite starts from the
sound: it synthesises a sentence, sends it to a testing stack's dictation
socket as a phone does, and scores the reply with the app's own reducer. It
checks the recogniser, the prompt, the model and what the app fills in
together, with no browser or device.

Add a case to
[`e2e/core/dictationSpeechCases.ts`](../e2e/core/dictationSpeechCases.ts) when
what a sentence scores depends on more than the model's reply: the fielder the
app credits, a runner's out, or a player found by a misheard name. A case has
the sentence, the runners and outs, and what must be scored. Use the invented
players already in that file.

Bring up a stack of the pushed branch, and give its handle file to the suite.
A new checkout builds the chat crypto first, which seeding a stack loads:

```sh
npm run chat-crypto
npm run e2e -- stack up --services real-dictation
npm run e2e -- exec --secret-names speech -- npm run test.speech -- --stack-handle <file>
npm run e2e -- stack down <id>
```

`--only <case>` (repeatable) speaks the cases named, `--samples <n>` sets how
many times each is spoken, and `--jobs <n>` how many sockets speak at once (4,
or fewer when the speech provider limits the run).

The recogniser and the model do not answer alike every time, so a case is a
rate: 4 of 5 samples, or 9 of 10 for the cases of a credited fielder. A case
under its rate is spoken again with `--only <case> --samples 20`, and that run
decides it: 16 of 20, or 18. Each sample is printed with what was said, what
was heard, the actions and the result. `misheard` marks words the recogniser
got wrong, and a socket or service that failed is an error, not a miss. The
suite exits 0 when every case passes, 1 when one is under its rate, and 2 when
it could not run.
