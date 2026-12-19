"use client";

/**
 * Power play effects on the trivia answers, after the Android reference
 * (TriviaAnsweringFragment + Ice/Gloop/Nibblers/Bombles/Disco overlay views):
 * - Freeze: each answer is encased in ice; 5 taps per stack to shatter it before it can be chosen.
 * - Gloop: each answer is covered in goo; swipe across it to wipe ~65% away (one pass per stack).
 *   A tap still chooses the answer underneath, as on Android.
 * - Nibblers: bites are taken out of the answer text.
 * - Bombles: bombs drift over the answers; touching one blows up and blocks answering for 1.9 s.
 * - Disco: flashing coloured lights over the answers (they do not block taps).
 * Double Trouble (10/11/12) is the two component effects together.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

export type PowerStack = { PowerType: number; Count: number; Culprits?: number[] };

export type Effects = {
  freeze: number;
  gloop: number;
  nibblers: number;
  bombles: number;
  disco: number;
};

const COMPONENTS: Record<number, (keyof Effects)[]> = {
  4: ["freeze"],
  5: ["bombles"],
  6: ["nibblers"],
  7: ["gloop"],
  // 8 (POINTS_PARTY) and 1 (BET) only change the score on the console: Android
  // TriviaAnsweringFragment draws nothing over the answers for them.
  10: ["freeze", "gloop"],
  11: ["freeze", "bombles"],
  12: ["nibblers", "gloop"],
  29: ["disco"],
};

export function effectsFrom(powers: PowerStack[]): Effects {
  const effects: Effects = { freeze: 0, gloop: 0, nibblers: 0, bombles: 0, disco: 0 };
  for (const power of powers) {
    const count = Math.max(1, Number(power.Count) || 1);
    for (const part of COMPONENTS[power.PowerType] ?? []) effects[part] += count;
  }
  return effects;
}

export const PENALTY_MS = 1900;
const ICE_TAPS_PER_STACK = 5;
const GLOOP_COLS = 8;
const GLOOP_ROWS = 3;
const GLOOP_CLEAR_SHARE = 0.65;
const SWIPE_SLOP_PX = 20;

function seeded(seed: number) {
  let state = (seed * 2654435761) >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) % 100000) / 100000;
  };
}

type AnswerItem = { id: number; label: string };

type AnswerState = {
  iceLeft: number;
  gloopLayers: number;
  gloopCells: boolean[];
};

function freshState(effects: Effects): AnswerState {
  return {
    iceLeft: effects.freeze * ICE_TAPS_PER_STACK,
    gloopLayers: effects.gloop,
    gloopCells: new Array(GLOOP_COLS * GLOOP_ROWS).fill(false),
  };
}

type Bomb = { id: number; x: number; y: number; vx: number; vy: number; size: number };

/**
 * The answer buttons with every active effect. Touches are handled on the board itself, so a
 * swipe can wipe gloop across several answers and bombs can be hit anywhere.
 */
export function EffectAnswerBoard({
  answers,
  effects,
  disabled,
  selected,
  seed,
  onSelect,
  onBombExploded,
  testIdPrefix = "answer",
}: {
  answers: AnswerItem[];
  effects: Effects;
  disabled: boolean;
  selected: number | null;
  seed: number;
  onSelect: (id: number) => void;
  onBombExploded: () => void;
  testIdPrefix?: string;
}) {
  const boardRef = useRef<HTMLDivElement>(null);
  const answerRefs = useRef(new Map<number, HTMLDivElement>());
  const [states, setStates] = useState<Record<number, AnswerState>>({});
  const [bombs, setBombs] = useState<Bomb[]>([]);
  const bombsRef = useRef<Bomb[]>([]);
  const gesture = useRef<{ x: number; y: number; moved: boolean; id: number } | null>(null);
  const answerKey = answers.map((a) => a.id).join(",");

  useEffect(() => {
    const next: Record<number, AnswerState> = {};
    for (const answer of answers) next[answer.id] = freshState(effects);
    setStates(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed, answerKey, effects.freeze, effects.gloop]);

  // Bombles drift and bounce inside the board.
  useEffect(() => {
    const board = boardRef.current;
    if (!board || effects.bombles <= 0) {
      bombsRef.current = [];
      setBombs([]);
      return;
    }
    const random = seeded(seed + 77);
    const rect = board.getBoundingClientRect();
    const count = Math.min(10, Math.max(6, effects.bombles * 2 + 4));
    const created: Bomb[] = [];
    for (let i = 0; i < count; i += 1) {
      const size = 46 * (0.85 + random() * 0.3);
      const speed = 90 + random() * 120;
      const angle = random() * Math.PI * 2;
      created.push({
        id: i,
        size,
        x: random() * Math.max(1, rect.width - size),
        y: random() * Math.max(1, rect.height - size),
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
      });
    }
    bombsRef.current = created;
    setBombs(created);
    let last = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const box = board.getBoundingClientRect();
      bombsRef.current = bombsRef.current.map((bomb) => {
        let { x, y, vx, vy } = bomb;
        x += vx * dt;
        y += vy * dt;
        if (x < 0) { x = 0; vx = Math.abs(vx); }
        if (y < 0) { y = 0; vy = Math.abs(vy); }
        if (x > box.width - bomb.size) { x = Math.max(0, box.width - bomb.size); vx = -Math.abs(vx); }
        if (y > box.height - bomb.size) { y = Math.max(0, box.height - bomb.size); vy = -Math.abs(vy); }
        return { ...bomb, x, y, vx, vy };
      });
      setBombs(bombsRef.current);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [effects.bombles, seed]);

  const answerAt = useCallback((clientX: number, clientY: number): number | null => {
    for (const [id, element] of answerRefs.current) {
      const r = element.getBoundingClientRect();
      if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) return id;
    }
    return null;
  }, []);

  const wipe = useCallback((clientX: number, clientY: number) => {
    const id = answerAt(clientX, clientY);
    if (id == null) return;
    const element = answerRefs.current.get(id);
    if (!element) return;
    const r = element.getBoundingClientRect();
    const col = Math.min(GLOOP_COLS - 1, Math.max(0, Math.floor(((clientX - r.left) / r.width) * GLOOP_COLS)));
    const row = Math.min(GLOOP_ROWS - 1, Math.max(0, Math.floor(((clientY - r.top) / r.height) * GLOOP_ROWS)));
    setStates((prev) => {
      const current = prev[id];
      if (!current || current.gloopLayers <= 0) return prev;
      const cells = current.gloopCells.slice();
      // A finger is wider than one cell: wipe the neighbours too.
      for (let dc = -1; dc <= 1; dc += 1) {
        for (let dr = -1; dr <= 1; dr += 1) {
          const c = col + dc;
          const rr = row + dr;
          if (c >= 0 && c < GLOOP_COLS && rr >= 0 && rr < GLOOP_ROWS && (dc === 0 || dr === 0)) cells[rr * GLOOP_COLS + c] = true;
        }
      }
      const cleared = cells.filter(Boolean).length;
      if (cleared >= cells.length * GLOOP_CLEAR_SHARE) {
        return { ...prev, [id]: { ...current, gloopLayers: current.gloopLayers - 1, gloopCells: new Array(cells.length).fill(false) } };
      }
      return { ...prev, [id]: { ...current, gloopCells: cells } };
    });
  }, [answerAt]);

  const hitBomb = useCallback((clientX: number, clientY: number): boolean => {
    const board = boardRef.current;
    if (!board || bombsRef.current.length === 0) return false;
    const box = board.getBoundingClientRect();
    const x = clientX - box.left;
    const y = clientY - box.top;
    const hit = bombsRef.current.find((bomb) => {
      const cx = bomb.x + bomb.size / 2;
      const cy = bomb.y + bomb.size / 2;
      return (x - cx) ** 2 + (y - cy) ** 2 <= (bomb.size / 2 + 6) ** 2;
    });
    if (!hit) return false;
    bombsRef.current = bombsRef.current.filter((bomb) => bomb.id !== hit.id);
    setBombs(bombsRef.current);
    onBombExploded();
    return true;
  }, [onBombExploded]);

  const tap = useCallback((clientX: number, clientY: number) => {
    const id = answerAt(clientX, clientY);
    if (id == null) return;
    const current = states[id];
    if (current && current.iceLeft > 0) {
      setStates((prev) => ({ ...prev, [id]: { ...prev[id], iceLeft: Math.max(0, prev[id].iceLeft - 1) } }));
      return;
    }
    onSelect(id);
  }, [answerAt, onSelect, states]);

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (disabled) return;
    if (hitBomb(event.clientX, event.clientY)) {
      gesture.current = null;
      return;
    }
    gesture.current = { x: event.clientX, y: event.clientY, moved: false, id: event.pointerId };
    if (effects.gloop > 0) wipe(event.clientX, event.clientY);
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const current = gesture.current;
    if (!current || current.id !== event.pointerId || disabled) return;
    if ((event.clientX - current.x) ** 2 + (event.clientY - current.y) ** 2 > SWIPE_SLOP_PX ** 2) current.moved = true;
    if (effects.gloop > 0) wipe(event.clientX, event.clientY);
    if (effects.bombles > 0 && current.moved && hitBomb(event.clientX, event.clientY)) gesture.current = null;
  }

  function onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const current = gesture.current;
    gesture.current = null;
    if (!current || current.id !== event.pointerId || disabled) return;
    if (!current.moved) tap(event.clientX, event.clientY);
  }

  return (
    <div
      ref={boardRef}
      className="relative mt-4 grid select-none gap-2"
      style={{ touchAction: effects.gloop > 0 || effects.bombles > 0 ? "none" : "manipulation" }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        gesture.current = null;
      }}
    >
      {answers.map((answer, index) => {
        const state = states[answer.id] ?? freshState(effects);
        const active = selected === answer.id;
        return (
          <div
            key={answer.id}
            ref={(element) => {
              if (element) answerRefs.current.set(answer.id, element);
              else answerRefs.current.delete(answer.id);
            }}
            role="button"
            aria-disabled={disabled}
            data-testid={`${testIdPrefix}-${answer.id}`}
            className={`relative min-h-16 overflow-hidden border px-4 py-3 text-left text-base font-medium transition ${
              active ? "border-coral-400 bg-coral-500/20 text-coral-100" : "border-slate-600 bg-slate-900 text-slate-50"
            } ${disabled && !active ? "opacity-50" : ""}`}
          >
            <span className="relative z-0 inline-block">
              {answer.label}
              {/* Bites sit on the words themselves, as Android punches them along the text lines. */}
              {effects.nibblers > 0 ? <Bites seed={seed * 13 + index} stacks={effects.nibblers} /> : null}
            </span>
            {state.gloopLayers > 0 ? <Gloop cells={state.gloopCells} layers={state.gloopLayers} /> : null}
            {state.iceLeft > 0 ? <Ice left={state.iceLeft} total={effects.freeze * ICE_TAPS_PER_STACK} seed={seed + index} /> : null}
          </div>
        );
      })}
      {effects.disco > 0 ? <Disco /> : null}
      {bombs.map((bomb) => (
        <span
          key={bomb.id}
          aria-hidden
          className="pointer-events-none absolute z-20 flex items-center justify-center"
          style={{ left: bomb.x, top: bomb.y, width: bomb.size, height: bomb.size, fontSize: bomb.size * 0.8, lineHeight: 1 }}
        >
          💣
        </span>
      ))}
    </div>
  );
}

function Bites({ seed, stacks }: { seed: number; stacks: number }) {
  const bites = useMemo(() => {
    const random = seeded(seed + 1);
    const list: { left: number; top: number; size: number }[] = [];
    const count = 2 + stacks * 2;
    for (let i = 0; i < count; i += 1) {
      const left = 5 + random() * 90;
      const top = 20 + random() * 60;
      const clusters = 2 + Math.floor(random() * 3);
      for (let j = 0; j < clusters; j += 1) {
        list.push({ left: left + (random() - 0.5) * 8, top: top + (random() - 0.5) * 40, size: 7 + random() * 8 });
      }
    }
    return list;
  }, [seed, stacks]);
  return (
    <span aria-hidden className="pointer-events-none absolute inset-0 z-10">
      {bites.map((bite, index) => (
        <span
          key={index}
          className="absolute rounded-full bg-slate-900"
          style={{ left: `${bite.left}%`, top: `${bite.top}%`, width: bite.size, height: bite.size, transform: "translate(-50%, -50%)" }}
        />
      ))}
    </span>
  );
}

function Gloop({ cells, layers }: { cells: boolean[]; layers: number }) {
  const shade = layers > 1 ? "#2f8f3a" : "#47b04f";
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-0 z-10 grid"
      style={{ gridTemplateColumns: `repeat(${GLOOP_COLS}, 1fr)`, gridTemplateRows: `repeat(${GLOOP_ROWS}, 1fr)` }}
    >
      {cells.map((cleared, index) => (
        <span
          key={index}
          style={{
            background: cleared ? "transparent" : shade,
            borderRadius: cleared ? 0 : "40%",
            transform: cleared ? "scale(0.6)" : "scale(1.25)",
            transition: "background 120ms, transform 120ms",
          }}
        />
      ))}
      <span className="absolute bottom-1 right-2 text-[10px] font-semibold uppercase tracking-wide text-green-950/80">
        Zetrzyj glut{layers > 1 ? ` ×${layers}` : ""}
      </span>
    </span>
  );
}

function Ice({ left, total, seed }: { left: number; total: number; seed: number }) {
  const done = total - left;
  const cracks = useMemo(() => {
    const random = seeded(seed + 9);
    return Array.from({ length: total }, () => {
      const x = 10 + random() * 80;
      const y = 10 + random() * 80;
      const points = [`${x},${y}`];
      let cx = x;
      let cy = y;
      for (let i = 0; i < 3; i += 1) {
        cx += (random() - 0.5) * 30;
        cy += (random() - 0.5) * 40;
        points.push(`${cx},${cy}`);
      }
      return points.join(" ");
    });
  }, [seed, total]);
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-0 z-10 flex items-end justify-end p-1"
      style={{
        background: "linear-gradient(135deg, rgba(220,245,255,0.95), rgba(150,215,245,0.9) 55%, rgba(200,240,255,0.95))",
        boxShadow: "inset 0 0 12px rgba(255,255,255,0.9)",
      }}
    >
      <svg className="absolute inset-0 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none">
        {cracks.slice(0, done).map((points, index) => (
          <polyline key={index} points={points} fill="none" stroke="white" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
      <span className="relative text-[11px] font-semibold uppercase tracking-wide text-sky-900">Stukaj, żeby rozbić lód · {left}</span>
    </span>
  );
}

const DISCO_COLORS = ["#ff3cac", "#784ba0", "#2b86c5", "#ffd400", "#00e5a0", "#ff6a00"];

function Disco() {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setTick((value) => value + 1), 280);
    return () => window.clearInterval(id);
  }, []);
  const random = seeded(tick + 5);
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 z-10 grid grid-cols-4 grid-rows-6 opacity-80 mix-blend-screen">
      {Array.from({ length: 24 }, (_, index) => (
        <span key={index} style={{ background: random() < 0.55 ? DISCO_COLORS[Math.floor(random() * DISCO_COLORS.length)] : "transparent" }} />
      ))}
    </div>
  );
}

/** Full-screen flash while a penalty (bomb or wrong final answer) blocks answering. */
export function PenaltyOverlay({ kind }: { kind: "bomb" | "wrong" }) {
  return (
    <div
      className={`pointer-events-none fixed inset-0 z-50 flex flex-col items-center justify-center ${
        kind === "bomb" ? "bg-orange-600/70" : "bg-rose-700/70"
      }`}
    >
      <span className="text-7xl">{kind === "bomb" ? "💥" : "✖"}</span>
      <span className="mt-3 text-2xl font-bold text-white">{kind === "bomb" ? "BUM!" : "Zła odpowiedź!"}</span>
    </div>
  );
}
