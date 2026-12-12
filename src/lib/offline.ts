import { useSyncExternalStore } from "react";
import type { Note } from "./apkg";
import { downloadNotes, loadUnitEntries, prefetchAudio, audioKey, type FetchOutcome } from "./cloud";
import { loadGrammar } from "./grammar";
import { loadReading } from "./reading";
import { loadDeck, loadOfflineInfo, saveDeck, saveOfflineInfo, storedKeys, type Level, type OfflineInfo } from "./store";

/**
 * Saves everything a level needs onto the device, so it works without a connection:
 * the word list, the rewritten entries, every word and example recording and, with a token,
 * the neural readings, grammar and reading. Files already on the device are skipped,
 * so running it again only fetches what is new or failed last time.
 */

export interface OfflineOptions {
  levels: Level[];
  /** The neural reading of every word, not only of words that have no other recording. */
  neural: boolean;
  /** Grammar and reading live in the private repository. */
  privateBooks: boolean;
}

export type OfflineState =
  | { status: "idle" }
  | { status: "preparing"; level: Level }
  | { status: "running" | "stopped" | "done"; total: number; done: number; skipped: number; missing: number; failed: number }
  | { status: "error"; message: string };

let state: OfflineState = { status: "idle" };
let cancelled = false;
const listeners = new Set<() => void>();
const emit = (next: OfflineState) => {
  state = next;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const useOffline = () => useSyncExternalStore(subscribe, () => state);
export const stopOffline = () => {
  cancelled = true;
};

/** A few at a time: phones drop connections when hundreds of requests start together. */
const PARALLEL = 6;

type Task = { kind: keyof typeof audioKey; name: string };

async function notesOf(level: Level) {
  const saved = (await loadDeck(level)).notes;
  if (saved) return saved;
  const { name, notes } = await downloadNotes(level);
  await saveDeck({ name, notes, audio: new Map() }, level);
  return notes;
}

async function tasksFor(notes: Note[], neural: boolean): Promise<Task[]> {
  const tasks: Task[] = [];
  for (const note of notes) {
    if (note.audio) tasks.push({ kind: "word", name: note.audio });
    // Words outside the deck only have the neural reading; textbook words only have their own recordings.
    if (!note.audio || (neural && !note.audio.includes("/"))) tasks.push({ kind: "neural", name: note.id });
  }
  const units = await Promise.all([...new Set(notes.map((n) => n.unit))].map(loadUnitEntries));
  for (const unit of units) {
    for (const entry of Object.values(unit)) {
      // The exam list has no example recordings, the same rule the word card follows.
      if (entry.sittings) continue;
      entry.senses.forEach((sense, i) =>
        sense.examples.forEach((example, j) => {
          // Textbook examples carry their own recording, and those without one have none to fetch.
          if (example.audio) tasks.push({ kind: "word", name: example.audio });
          else if (!example.from) tasks.push({ kind: "example", name: `${entry.id}-${i}-${j}` });
        }),
      );
    }
  }
  return tasks;
}

export async function startOffline(options: OfflineOptions) {
  if (state.status === "preparing" || state.status === "running") return;
  cancelled = false;
  if (!navigator.onLine) return emit({ status: "error", message: "现在没有网络，联网后再下载。" });
  try {
    // Phones may evict site data under storage pressure; this asks the browser to keep it.
    await navigator.storage?.persist?.().catch(() => false);
    const plan: { level: Level; tasks: Task[] }[] = [];
    for (const level of options.levels) {
      emit({ status: "preparing", level });
      plan.push({ level, tasks: await tasksFor(await notesOf(level), options.neural) });
      if (cancelled) return emit({ status: "idle" });
    }
    if (options.privateBooks) await Promise.all([loadGrammar(), loadReading()]);

    const have = await storedKeys();
    const seen = new Set<string>();
    const counts = { total: 0, done: 0, skipped: 0, missing: 0, failed: 0 };
    const perLevel = new Map<Level, { total: number; missing: number; failed: number }>();
    const queue: { level: Level; task: Task }[] = [];
    for (const { level, tasks } of plan) {
      const own = { total: 0, missing: 0, failed: 0 };
      perLevel.set(level, own);
      for (const task of tasks) {
        const key = `audio:${audioKey[task.kind](task.name)}`;
        own.total++;
        if (seen.has(key)) continue;
        seen.add(key);
        counts.total++;
        if (have.has(key)) {
          counts.done++;
          counts.skipped++;
        } else queue.push({ level, task });
      }
    }

    let last = 0;
    const report = (force = false) => {
      // Thousands of files would otherwise re-render the page thousands of times.
      if (!force && Date.now() - last < 200) return;
      last = Date.now();
      emit({ status: "running", ...counts });
    };
    report(true);
    let next = 0;
    const worker = async () => {
      while (!cancelled && next < queue.length) {
        const { level, task } = queue[next++];
        const outcome: FetchOutcome = await prefetchAudio(task.kind, task.name);
        counts.done++;
        if (outcome !== "ok") {
          counts[outcome]++;
          perLevel.get(level)![outcome]++;
        }
        report();
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    if (cancelled) return emit({ status: "stopped", ...counts });

    const info: Record<string, OfflineInfo> = { ...(await loadOfflineInfo()) };
    for (const [level, own] of perLevel) info[level] = { at: new Date().toISOString(), ...own };
    await saveOfflineInfo(info);
    emit({ status: "done", ...counts });
  } catch (e) {
    emit({ status: "error", message: e instanceof Error ? e.message : "下载失败" });
  }
}
