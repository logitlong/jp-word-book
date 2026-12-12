import { strFromU8, strToU8 } from "fflate";
import type { Note } from "./apkg";
import type { ExamType } from "./examBank";
import { DECK_VERSION, loadAudio, loadEntries, loadToken, saveAudio, saveEntries, type Level } from "./store";
import { mergeProgress, type Progress } from "./sync";

const API = "https://api.github.com/repos/logitlong/jp-word-book-data/contents";
/** The N1 and N5 word lists, entries and audio are served with the site itself; everything else needs a token. */
const PUBLIC_DECK = `${import.meta.env.BASE_URL}deck`;
const NEURAL_DIR = "deck/neural";
const EXAM_DIR = "deck/exam-words";
/** Private word lists by level; each folder holds notes.json, entries.json and its own audio. */
const PRIVATE_DIR: Partial<Record<Level, string>> = { "N1 真题": EXAM_DIR, 综合2: "deck/zonghe-b2" };
/** Bump when entry files change, so devices fetch them again. */
const ENTRIES_VERSION = 2;
const PROGRESS_FILE = "progress.json";

export class CloudError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const describe = (status: number) => {
  if (status === 401) return "令牌无效或已过期";
  if (status === 403) return "令牌没有这个仓库的读写权限，或 GitHub 暂时限制了请求";
  if (status === 404) return "找不到私有仓库或文件，请确认令牌选择了 jp-word-book-data";
  return `GitHub 返回错误 ${status}`;
};

async function request(token: string, path: string, accept: string, init?: RequestInit) {
  const res = await fetch(`${API}/${path}`, {
    ...init,
    cache: "no-store",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: accept,
      "X-GitHub-Api-Version": "2022-11-28",
      ...init?.headers,
    },
  });
  return res;
}

/** Rejects a token that cannot read the private repository. */
export async function checkToken(token: string) {
  const res = await request(token, "README.md", "application/vnd.github.object+json");
  if (!res.ok) throw new CloudError(res.status, describe(res.status));
}

export async function downloadNotes(level: Level) {
  const dir = PRIVATE_DIR[level];
  if (dir) return JSON.parse(await readPrivateText(`${dir}/notes.json`)) as { name: string; notes: Note[] };
  const path = level === "N1" ? "notes.json" : `${level.toLowerCase()}/notes.json`;
  const res = await fetch(`${PUBLIC_DECK}/${path}?v=${DECK_VERSION}`).catch(() => {
    throw new CloudError(0, "词库没有加载到，请检查网络后重试。");
  });
  if (!res.ok) throw new CloudError(res.status, `词库加载失败（${res.status}）`);
  return (await res.json()) as { name: string; notes: Note[] };
}

export async function readPrivateText(path: string) {
  const token = await loadToken();
  if (!token) throw new CloudError(401, "这个词库需要先填写访问令牌");
  const res = await request(token, path, "application/vnd.github.raw+json").catch(() => {
    throw new CloudError(0, "词库没有加载到，请检查网络后重试。");
  });
  if (!res.ok) throw new CloudError(res.status, describe(res.status));
  return res.text();
}

/** Audio is fetched the first time a word plays, then kept on the device. */
export const loadWordAudio = (name: string) =>
  // Private decks name their audio by path inside the private deck folder, e.g. `zonghe-b2/audio/x.mp3`.
  name.includes("/") ? fetchPrivateAudio(name, `deck/${name}`) : fetchPublicAudio(name, `audio/${encodeURIComponent(name)}`);

/** The generated neural reading of a word, stored by note id. */
export const loadNeuralAudio = (id: string) => fetchPrivateAudio(`neural:${id}`, `${NEURAL_DIR}/${id}.mp3`);

/** Example sentences are stored as `<note id>-<sense>-<example>`. */
export const loadExampleAudio = (name: string) => fetchPublicAudio(`example:${name}`, `examples/${name}.mp3`);

async function fetchPublicAudio(key: string, path: string) {
  const cached = await loadAudio(key);
  if (cached) return cached;
  return (await storeAudio(key, () => fetch(`${PUBLIC_DECK}/${path}`))).blob;
}

async function fetchPrivateAudio(key: string, path: string) {
  const cached = await loadAudio(key);
  if (cached) return cached;
  const token = await loadToken();
  if (!token) return undefined;
  return (await storeAudio(key, () => request(token, path, "application/vnd.github.raw+json"))).blob;
}

/** A file the deck does not have is "missing"; one that could not be reached is "failed" and worth retrying. */
export type FetchOutcome = "ok" | "missing" | "failed";

async function storeAudio(key: string, get: () => Promise<Response>): Promise<{ outcome: FetchOutcome; blob?: Blob }> {
  const res = await get().catch(() => null);
  if (!res) return { outcome: "failed" };
  if (res.status === 404) return { outcome: "missing" };
  if (!res.ok) return { outcome: "failed" };
  const blob = new Blob([await res.arrayBuffer()], { type: "audio/mpeg" });
  await saveAudio(key, blob);
  return { outcome: "ok", blob };
}

/** Audio for the offline download, under the same keys the player reads. */
export const audioKey = {
  word: (name: string) => name,
  example: (name: string) => `example:${name}`,
  neural: (id: string) => `neural:${id}`,
};

export async function prefetchAudio(kind: keyof typeof audioKey, name: string): Promise<FetchOutcome> {
  const key = audioKey[kind](name);
  // Neural readings and private deck recordings (named by their path, like `zonghe-b2/audio/x.mp3`) need the token.
  const privatePath = kind === "neural" ? `${NEURAL_DIR}/${name}.mp3` : kind === "word" && name.includes("/") ? `deck/${name}` : "";
  if (privatePath) {
    const token = await loadToken();
    if (!token) return "failed";
    return (await storeAudio(key, () => request(token, privatePath, "application/vnd.github.raw+json"))).outcome;
  }
  const path = kind === "word" ? `audio/${encodeURIComponent(name)}` : `examples/${name}.mp3`;
  return (await storeAudio(key, () => fetch(`${PUBLIC_DECK}/${path}`))).outcome;
}

export interface Sense {
  pos: string;
  zh: string;
  ja: string;
  /** Textbook examples carry their own recording (a path like word audio) and where in the book they come from. */
  examples: { ja: string; zh: string; audio?: string; from?: string }[];
}

export interface WordEntry {
  id: string;
  word: string;
  senses: Sense[];
  exams: { type: ExamType; stem: string; options: string[] }[];
  /** Exam word list only: sittings the word appeared in, and whether it was the word tested. */
  sittings?: string[];
  tested?: boolean;
}

type UnitEntries = Record<string, WordEntry>;
const unitEntries = new Map<string, Promise<UnitEntries>>();

/** N1 files are `u01`, cached by number since before levels existed; other levels are `n5-a1`. */
async function fetchUnitEntries(id: string) {
  const key = `${ENTRIES_VERSION}:${id}`;
  const cached = await loadEntries<UnitEntries>(key);
  if (cached) return cached;
  const res = await fetch(`${PUBLIC_DECK}/entries/${/^\d/.test(id) ? `u${id.padStart(2, "0")}` : id}.json`);
  if (!res.ok) return {};
  const list = (await res.json()) as WordEntry[];
  const entries = Object.fromEntries(list.map((entry) => [entry.id, entry]));
  await saveEntries(key, entries);
  return entries;
}

/** Private word lists keep all their entries in one file. */
async function fetchPrivateEntries(dir: string) {
  const key = `${ENTRIES_VERSION}:${dir.replace(/^deck\//, "")}`;
  const cached = await loadEntries<UnitEntries>(key);
  if (cached) return cached;
  const list = JSON.parse(await readPrivateText(`${dir}/entries.json`)) as WordEntry[];
  const entries = Object.fromEntries(list.map((entry) => [entry.id, entry]));
  await saveEntries(key, entries);
  return entries;
}

/** Rewritten entries for a deck unit; units without them yet resolve to nothing. */
export function loadUnitEntries(unit: string) {
  const dir = /^\d{4}\.\d{2}/.test(unit) ? EXAM_DIR : /^综合2-/.test(unit) ? PRIVATE_DIR.综合2! : "";
  if (dir) {
    if (!unitEntries.has(dir)) {
      unitEntries.set(dir, fetchPrivateEntries(dir).catch(() => {
        unitEntries.delete(dir);
        return {};
      }));
    }
    return unitEntries.get(dir)!;
  }
  const [, level, part] = unit.match(/(N\d)-(\w+)$/) ?? [];
  if (!part) return Promise.resolve<UnitEntries>({});
  const id = level === "N1" ? part : `${level}-${part}`.toLowerCase();
  if (!unitEntries.has(id)) {
    const pending = fetchUnitEntries(id).catch(() => {
      unitEntries.delete(id);
      return {};
    });
    unitEntries.set(id, pending);
  }
  return unitEntries.get(id)!;
}

/** Files over 1MB come back without content from the JSON view, so the sha and the body are separate calls. */
async function remoteSha(token: string) {
  const res = await request(token, PROGRESS_FILE, "application/vnd.github.object+json");
  if (res.status === 404) return null;
  if (!res.ok) throw new CloudError(res.status, describe(res.status));
  return (await res.json()).sha as string;
}

async function readRemote(token: string) {
  const res = await request(token, PROGRESS_FILE, "application/vnd.github.raw+json");
  if (!res.ok) throw new CloudError(res.status, describe(res.status));
  return JSON.parse(strFromU8(new Uint8Array(await res.arrayBuffer()))) as Partial<Progress>;
}

function toBase64(text: string) {
  const bytes = strToU8(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

async function writeRemote(token: string, progress: Progress, sha: string | null) {
  const res = await request(token, PROGRESS_FILE, "application/vnd.github+json", {
    method: "PUT",
    body: JSON.stringify({
      message: "Update study progress",
      content: toBase64(JSON.stringify(progress)),
      ...(sha ? { sha } : {}),
    }),
  });
  if (!res.ok) throw new CloudError(res.status, describe(res.status));
  return (await res.json()).content.sha as string;
}

export interface SyncResult {
  progress: Progress;
  sha: string;
}

/**
 * Merges the cloud copy into `local` and writes the result back when it holds anything new.
 * Another device can write between the read and the write, so a sha conflict restarts once.
 */
export async function syncProgress(token: string, local: Progress, lastSha: string | null, retry = true): Promise<SyncResult> {
  const sha = await remoteSha(token);
  if (sha && sha === lastSha && !local.dirty) return { progress: local, sha };
  const merged = sha ? mergeProgress(local, await readRemote(token)) : { ...local };
  const clean = { ...merged, dirty: false };
  // A device with nothing new only takes the cloud copy, so two devices never trade empty commits.
  if (sha && !local.dirty) return { progress: clean, sha };
  try {
    const nextSha = await writeRemote(token, clean, sha);
    return { progress: clean, sha: nextSha };
  } catch (e) {
    if (retry && e instanceof CloudError && (e.status === 409 || e.status === 422)) {
      return syncProgress(token, local, null, false);
    }
    throw e;
  }
}
