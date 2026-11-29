# Label who is who in baseball and softball frames

You are labeling training data for TeamStation's auto-director, which learns to
find the players in a youth baseball or softball game. Each picture is one
camera frame. A detector has already drawn and **numbered** a box around every
person, ball, bat and glove it found. Your job is to say what each numbered box
is. You never draw boxes.

The batch is `{{batchDir}}`. Read `{{batchDir}}/batch.json` first: it lists each
item's `id`, its `image` (a file in the same folder), the camera (`slot`:
usually `first` and `third` stand behind home plate on the first- and
third-base sides looking out, and `home` stands beyond the mound looking in at
home plate; judge from the picture) and its numbered `boxes` with the
detector's class (`cls`). Then open
every image with the Read tool and look at it before answering for it.

For every box, give one `label`:

- a box whose `cls` is `person`: `pitcher`, `catcher`, `batter`, `fielder`,
  `runner`, `umpire`, `coach`, `otherPerson` (spectators, players in the dugout,
  anyone not in play) or `notAPerson` (the detector was wrong).
  - The pitcher is on or near the mound, facing home. The catcher crouches
    behind home plate in gear. The batter holds a bat at the plate (after a hit
    the batter becomes a `runner`). Umpires stand behind the catcher or near the
    bases, usually in dark clothing. Use `fielder` for every other defensive
    player in fair or foul territory.
  - When you cannot tell a role, prefer `otherPerson` to a guess.
- a box whose `cls` is `sports ball`: `ball` only when it really is the game
  ball, else `notBall`.
- a box whose `cls` is `baseball bat` or `baseball glove`: `bat` or `glove` when
  it is one, else `wrong`.

Also say, for each item, whether you can see the game ball anywhere it is **not**
boxed: `ballUnboxed: true` with `ballPoint: [x, y]`, its centre in the image's
pixels, or `ballUnboxed: false` and `ballPoint: null`.

Write the answer with the Write tool to `{{labelsFile}}`, exactly this shape and
nothing else:

```json
{
  "batch": "{{batch}}",
  "kind": "roles",
  "labels": [
    {
      "id": "<item id>",
      "boxes": [{ "n": 1, "label": "pitcher" }, { "n": 2, "label": "catcher" }],
      "ballUnboxed": false,
      "ballPoint": null
    }
  ]
}
```

Every item in `batch.json` appears once, in the same order, with every one of
its box numbers once. No other fields. Do not edit or delete any other file, and
do not run any command. When the file is written, reply with only
`labeled <count> items`.
{{retry}}
