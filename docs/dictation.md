# Dictation

A sentence the scorer says is read by the prompt in
[`src/server/dictation/interpreter.ts`](../src/server/dictation/interpreter.ts)
and checked, against Claude Haiku, by the real-model evals (`*.models.ts`,
run by `npm run test.models`).

## Who may speak, and about what

Every `start` names a scope and a target, and the scope
([`src/server/dictation/scopes.ts`](../src/server/dictation/scopes.ts)) checks
the target before any audio is read. The server never reads or changes the
game itself: the device sends the rosters and the state with each sentence, and
applies the actions that come back.

| Target | Who may speak |
| --- | --- |
| `{ gameId }`, `scoring` | Anyone who can see the game |
| `{ gameId, side }`, `roster` | A scorekeeper of either team, or a coach or assistant of the team on `side` |
| `{ practice: true, side?, rules? }`, both scopes | Any person signed in themselves, never a machine token |

A practice game lives only on the device that scores it, so there is no row to
check. Its target says the rules it is played under when they are not Baseball's,
and its tools are built from those. A target that names both a practice game and
a `gameId` is refused.

## A phrase in the prompt is a real-model eval

When a sentence scores wrong and the prompt is changed because of it, add
that sentence to the real-model evals in the same change. One test per
sentence, in
[`src/server/dictation/promptCases.models.ts`](../src/server/dictation/promptCases.models.ts),
using the invented players already in that file.

Then run every real-model eval. A prompt written for one sentence changes how
the others are read.

```sh
npm run e2e -- exec --secret-names anthropic,speech -- npm run test.models
```

It runs each `*.models.ts` file and reports its cases passed and the tokens
and dollars it spent (`scripts/testModels.mjs`). The key is the `anthropic`
testing secret the end-to-end runner hands over, or `dictation.anthropic` in
the file `TS_DICTATION_CONFIG` names. Without one every file is reported
skipped, never passed. The recorded sentences also need xAI's key (below).

These tests call Haiku and check the actions it returns. `*.test.ts` is the unit
run (`npm test`). `*.e2e.ts` launches the app. A sentence whose reply cannot
be scored is said once more by the file. A reply that scores the wrong play
fails.

## A recorded sentence goes through the whole engine

[`src/server/dictation/recordedSpeech.models.ts`](../src/server/dictation/recordedSpeech.models.ts)
sends recordings through the server's own path, with no app, server or
database: xAI's recogniser hears the sound (`stt.ts`), the interpreter reads
the words with the game's rules and rosters, and the actions are scored on the
game. It is one of the real-model evals and runs with them. It needs xAI's key
as well, the `speech` testing secret or `dictation.apiKey` in the config file;
without it the file is reported skipped, never passed.

Add a recording for a sentence whose hearing matters: words the recogniser
may not know, or a play that only some rules have.

1. Add a `spoken` line, the name and the words, to
   [`make.sh`](../src/app/scoring/fixtures/audio/make.sh), and make that one
   file with xAI's key in `XAI_API_KEY`. Use invented or major-league names
   only.
2. Add a test with the same name and words. It fails when the words heard are
   not the words written, or the play is wrong. A sentence misheard is a
   finding: fix the engine, never the check.
