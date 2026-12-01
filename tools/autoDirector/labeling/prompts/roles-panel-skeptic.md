# Settle uncertain boxes by doubting the detector (panel: skeptic)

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

## Your method: assume the detector is wrong, then prove it right

The detector looks at a box and nothing else. That is how it called a foul
line a bat. For each flagged box:

1. **Look at the box without its class.** In the clean frame, describe to
   yourself only what is there: a shape, a colour, a size in pixels, a
   posture. Do not name it yet.
2. **Zoom out.** Find what the box sits on and next to: the dirt or grass,
   a chalk line, a base, the mound, a fence, a person's hand, the dugout.
   Does the thing continue past the box's edges? Then it is part of
   something bigger, like a line, a fence rail or a shadow.
3. **List the alternatives.** Name at least three things it could be. For a
   bat: a bat, a foul line or batter's box chalk, a rake, a fence post, a
   shadow, an arm. For a ball: the game ball, a warmup ball, a base, a
   sprinkler head, a white shoe, a cap, a glare. For a person's role: every
   role that fits their clothes, then every role that fits where they stand.
4. **Rule them out with the scene.** Use the phase, the census of who is on
   the field, the `before` and `after` frames (a real ball moves between
   frames and a base does not), and the rules on where the game ball can
   be. Keep the one alternative left standing.
5. If two alternatives survive, take the one the scene makes more likely,
   and lower the confidence.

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
confidence; flagged boxes also have `why`, one sentence naming the strongest
alternative you ruled out and what ruled it out.

```json
{
  "batch": "{{batch}}",
  "kind": "rolesPanel",
  "method": "skeptic",
  "labels": [
    {
      "id": "<item id>",
      "scene": { "phase": "set", "infield": 5, "defenders": 8, "runners": 0, "note": "<one sentence>" },
      "boxes": [{ "n": 12, "label": "wrong", "confidence": 0.9, "why": "Not a bat: the white streak continues along the third-base line past both ends of the box, and nobody is near it." }],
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
