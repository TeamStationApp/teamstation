/** Measurement only, on helper branches: never merged. */
import React, { useEffect, useLayoutEffect, useState } from "react";
import { Text, View } from "react-native";
import { makeMutable, useFrameCallback } from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";

const on = makeMutable(false);
const frames = makeMutable<number[]>([]);

type Kind = "open" | "fling";
let kind: Kind | undefined;
let start = 0;
let count = 0;
let startY = 0;
/** What the list says of its rows: which is first on screen, and where. */
interface ListState {
  start: number;
  data?: readonly unknown[];
  positionAtIndex: (index: number) => number;
}
let anchor: { index: number; rows: number; at: number } | undefined;
let travel: number | undefined;
let passed: number | undefined;
let drawn: Array<[number, number]> = [];
let batch = 0;
let pending = false;
let quiet: ReturnType<typeof setTimeout> | undefined;
let seq = 0;
let jsGaps: number[] = [];
let jsLast = 0;
let publish: ((text: string) => void) | undefined;

function jsLoop(now: number): void {
  if (kind == null) return;
  if (jsLast > 0) jsGaps.push(Math.round(now - jsLast));
  jsLast = now;
  requestAnimationFrame(jsLoop);
}

function begin(next: Kind, at: number): void {
  kind = next;
  start = at;
  count = 0;
  drawn = [];
  jsGaps = [];
  jsLast = 0;
  clearTimeout(quiet);
  scheduleOnUI(() => {
    "worklet";
    frames.value = [];
    on.value = true;
  });
  requestAnimationFrame(jsLoop);
}

function tell(all: number[], y: number): void {
  const was = kind;
  kind = undefined;
  const gaps = all.slice(1).map((t, i) => Math.round((t - all[i]) * 10) / 10);
  const text = JSON.stringify({
    n: ++seq,
    k: was,
    rows: count,
    drawn: drawn.map(([t, n]) => [Math.round(t - start), n]),
    from: Math.round((all[0] ?? 0) - start),
    dy: Math.round(y - startY),
    // How far the rows went on the screen, whatever the list did to the
    // offset as it learned the heights above.
    travel: travel == null ? undefined : Math.round(travel),
    passed,
    gaps,
    js: jsGaps.filter((gap) => gap > 24),
  });
  publish?.(text);
  // The stack's pages stand-in keeps what was asked of it.
  const { benchApi } = globalThis as { benchApi?: string };
  if (benchApi != null)
    fetch(
      benchApi.replace("://", "://pages.").replace(/\/api\/v1.*$/, "") +
        "/bench?d=" +
        encodeURIComponent(text),
    ).catch(() => undefined);
}

function finish(y: number): void {
  scheduleOnUI(() => {
    "worklet";
    on.value = false;
    scheduleOnRN(tell, [...frames.value], y);
  });
}

const seen = (t: number, n: number): void => {
  if (kind != null) drawn.push([t, n]);
};

/** A press on a conversation in the list, at the touch's own time. */
export function benchPress(stamp: number): void {
  begin("open", stamp);
}

/** A message bubble mounted. */
export function useBenchRow(): void {
  useLayoutEffect(() => {
    if (kind == null) return;
    count += 1;
    batch += 1;
    if (!pending) {
      pending = true;
      queueMicrotask(() => {
        const n = batch;
        pending = false;
        batch = 0;
        scheduleOnUI(() => {
          "worklet";
          requestAnimationFrame((t) => {
            scheduleOnRN(seen, t, n);
          });
        });
      });
    }
    if (kind === "open") {
      clearTimeout(quiet);
      quiet = setTimeout(() => {
        finish(0);
      }, 1500);
    }
  }, []);
}

export function benchDrag(y: number, stamp: number, list?: ListState): void {
  startY = y;
  travel = undefined;
  passed = undefined;
  anchor =
    list == null
      ? undefined
      : {
          index: list.start,
          rows: list.data?.length ?? 0,
          at: y - list.positionAtIndex(list.start),
        };
  begin("fling", stamp);
}

export function benchRest(y: number, list?: ListState): void {
  if (kind !== "fling") return;
  if (list != null && anchor != null && anchor.rows === list.data?.length) {
    travel = y - list.positionAtIndex(anchor.index) - anchor.at;
    passed = list.start - anchor.index;
  }
  finish(y);
}

export function ChatBench(): React.ReactElement {
  const [text, setText] = useState("none");
  useEffect(() => {
    publish = setText;
  }, []);
  useFrameCallback((info) => {
    "worklet";
    if (!on.value) return;
    const t = info.timestamp;
    frames.modify((list) => {
      "worklet";
      list.push(t);
      return list;
    }, false);
  });
  return (
    <View
      style={{ position: "absolute", left: 0, top: 40, pointerEvents: "none" }}
    >
      <Text
        testID="chat-bench"
        numberOfLines={1}
        style={{ fontSize: 5, color: "#f0f", maxWidth: 200 }}
      >
        {text}
      </Text>
    </View>
  );
}
