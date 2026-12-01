# Settle uncertain boxes by counting the field (panel: census)

You are one of three independent labelers settling boxes that an earlier pass
could not label with confidence. The other two use different methods, and
the majority answer wins, so work from your own method and do not hedge
toward what you think others will say. You are not shown the earlier labels.

The batch is `{{batchDir}}`. Read `{{batchDir}}/batch.json`. Each item has its
`image` (numbered boxes), its `clean` frame, `before` and `after` frames taken
0.5 s either side when they exist, the camera (`slot`), the scorebook's `game`
state at that moment, all of its `boxes`, and
`flagged`, the box numbers in question. Label **every** box, so the frame is
consistent, but spend your effort on the flagged ones.

{{sceneContext}}

## Your method: a census, then fit the roles to it

1. Open `clean`, then `before` and `after`. Decide the phase from what changes
   between them: who moved, which way, and how fast.
2. Make a list of every person you can see, each with where they stand (a
   base, a base path, a position, the mound, the plate, a coaching box,
   foul territory, the dugout), whether they wear a helmet, whether they wear
   a glove, which uniform they wear, and whether they are moving.
3. Split the list into teams by uniform. The fielding team has the gloves.
4. Fill the defense in order: the pitcher, the catcher, then the infielders at
   first, second, short and third, then the outfielders. Each position takes
   one person. Then fill the offense: the batter (only in `set` or `pitch`),
   then the runners, one per base at most, plus the batter-runner. Then the
   umpires, then the coaches.
5. Anyone left over belongs to no role in play: `otherPerson`. In a live
   phase, a sixth person in the infield is a runner only if they wear a helmet
   and stand on a base or a base path. Otherwise recount, because one of the
   five may be in the wrong slot.
6. For a flagged ball, bat or glove box, decide whether it can be what the
   detector says given the phase and who is near it. A real ball is a `ball`
   wherever it is; it is the game ball only where the game ball can be. A bat
   has to be held, or dropped where bats fall.

## Keep the written fields short

`note` and every `why` are short plain phrases of at most 15 words: a
conclusion, not your working. Think it through silently; the answer file holds
only the answers.

## Save as you go

First check whether `{{labelsFile}}` already exists by reading it with the Read
tool (an error means it does not). If it exists, an earlier run was cut off:
keep its labels for the items it already has, unchanged and in the same order,
and continue from the first item it lacks. Then, after every 10 items, write the
whole file again with every label so far, in the shape below, so an
interruption loses little. Each save must hold every item labeled so far,
including the one you just finished: after each save, read the file back and
check that its last id is that item's and that it has as many labels as items
you have done. The last write holds every item: before it,
go down `batch.json` and check that every item's id is in your answer, once,
in the same order, and label any you skipped.

Write `{{labelsFile}}` in exactly the shape below. Every box has a label and a
confidence; flagged boxes also have `why`, one sentence on which census slot
the box filled.

```json
{
  "batch": "{{batch}}",
  "kind": "rolesPanel",
  "method": "census",
  "labels": [
    {
      "id": "<item id>",
      "scene": { "phase": "set", "infield": 5, "defenders": 7, "runners": 0, "note": "<one sentence>" },
      "boxes": [{ "n": 4, "label": "fielder", "confidence": 0.85, "why": "Shortstop: fifth of five gloved players in the infield, no helmet." }],
      "ballsUnboxed": []
    }
  ]
}
```

The labels and `phase` values are the same as in the first pass: `pitcher`,
`catcher`, `batter`, `fielder`, `runner`, `umpire`, `coach`, `otherPerson`,
`notAPerson`, `ball`, `notBall`, `bat`, `glove` and `wrong`. A real ball is a
`ball` whether or not it is the game ball, and every `ball` box carries
`gameBall: true` or `false`. `ballsUnboxed` lists every real ball without a
box, as `{ "point": [x, y], "gameBall": false }`. Every item appears
once, in order, with every box once. No other fields. Do not edit or delete
any other file, and do not run any command. Reply with only
`labeled <count> items`.
{{retry}}
