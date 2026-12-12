import { Moon, Settings as SettingsIcon, Sun } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { parseApkg, type Note } from "./lib/apkg";
import { checkToken, downloadNotes, syncProgress } from "./lib/cloud";
import { PERSONAL } from "./lib/edition";
import { mergeProgress, stampChanges } from "./lib/sync";
import {
  buildGroups,
  clearAll,
  clearToken,
  dayKey,
  defaultSettings,
  emptyProgress,
  grade,
  loadDeck,
  loadProgress,
  loadSettings,
  loadSyncSha,
  LEVEL_TITLE,
  LEVELS,
  loadToken,
  Rating,
  saveDeck,
  saveProgress,
  saveSettings,
  saveSyncSha,
  saveToken,
  STATUS_LABEL,
  statusOf,
  type Grade,
  type Group,
  type Level,
  type Progress,
  type Settings,
  type Status,
} from "./lib/store";
import { GrammarPage } from "./Grammar";
import { loadGrammar, type GrammarBook } from "./lib/grammar";
import { loadReading, type PassageType, type ReadingBook } from "./lib/reading";
import { ReadingPage } from "./Reading";
import { GroupsPage, Segmented, SettingsPanel, StatsPage, TodayPage, WordsPage, type WordFilter } from "./pages";
import { Quiz, type QuizMode } from "./Quiz";
import { Sprint } from "./Sprint";
import { FullscreenButton, WordCard } from "./WordCard";

const SYNC_DELAY = 15000;
/** A word still due within a day comes back after this many other words in the same round. */
const RETRY_GAP = 5;
const DAY_MS = 86400000;
export const TOKEN_URL = "https://github.com/settings/personal-access-tokens/new";

type SyncState =
  | { status: "idle" | "syncing"; at?: Date }
  | { status: "ok"; at: Date }
  | { status: "error"; message: string };

function syncLabel(sync: SyncState) {
  if (!navigator.onLine) return "离线中，联网后自动同步";
  if (sync.status === "error") return "同步失败";
  if (sync.status === "syncing") return "同步中…";
  if (sync.status === "ok") {
    return `已同步 ${sync.at.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`;
  }
  return "云同步已连接";
}

type Tab = "today" | "groups" | "words" | "grammar" | "reading" | "stats";

/** Units and the word list share one tab, switched at the top of the page. */
const TABS: { value: Tab; label: string; also?: Tab }[] = [
  { value: "today", label: "今日" },
  { value: "groups", label: "单词", also: "words" },
  // The grammar content lives in the private repository, so only the owner's site has the tabs.
  ...(PERSONAL ? [{ value: "grammar" as Tab, label: "文法" }, { value: "reading" as Tab, label: "读解" }] : []),
  { value: "stats", label: "统计" },
];

const PAGE_TITLE: Partial<Record<Tab, string>> = { today: "合格線", grammar: "N1 文法", reading: "N1 读解", stats: "学习统计" };

interface StudySession {
  title: string;
  ids: string[];
  index: number;
  again: number;
  familiar: number;
}

type Open = { mode: "browse"; id: string; list: string[] } | { mode: "study"; session: StudySession };

interface Summary {
  title: string;
  total: number;
  again: number;
  familiar: number;
}

function Importer({ level, needsToken, hasDeck, onDone, onBack }: { level: Level; needsToken: boolean; hasDeck: boolean; onDone: (token?: string) => void; onBack: () => void }) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [token, setToken] = useState("");
  const started = useRef(false);

  const fail = (e: unknown) => {
    setError(e instanceof Error ? e.message : "加载失败");
    setBusy("");
  };
  const onFile = async (file?: File) => {
    if (!file) return;
    setBusy("正在解析牌组…");
    setError("");
    try {
      await saveDeck(await parseApkg(file.name, new Uint8Array(await file.arrayBuffer())), level);
      onDone();
    } catch (e) {
      fail(e);
    }
  };
  const load = async () => {
    setBusy("正在加载词库…");
    setError("");
    try {
      const { name, notes } = await downloadNotes(level);
      await saveDeck({ name, notes, audio: new Map() }, level);
      onDone();
    } catch (e) {
      fail(e);
    }
  };
  const connect = async () => {
    setBusy("正在验证令牌…");
    setError("");
    try {
      await checkToken(token.trim());
      if (!hasDeck) {
        const { name, notes } = await downloadNotes(level);
        await saveDeck({ name, notes, audio: new Map() }, level);
      }
      await saveToken(token.trim());
      onDone(token.trim());
    } catch (e) {
      fail(e);
    }
  };
  useEffect(() => {
    if (needsToken || started.current) return;
    started.current = true;
    void load();
    // Runs once when a device has no deck yet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <main className="importer">
      <h1 lang="ja">合格線</h1>
      {needsToken && (
        <section className="connect">
          <h2>填写访问令牌</h2>
          <p>每台设备只需填一次，令牌只保存在这台设备上。</p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (token.trim()) void connect();
            }}
          >
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="粘贴 GitHub 访问令牌"
              aria-label="GitHub 访问令牌"
              value={token}
              disabled={!!busy}
              onChange={(e) => setToken(e.target.value)}
            />
            <button className="solid" disabled={!!busy || !token.trim()}>进入</button>
          </form>
          <a href={TOKEN_URL} target="_blank" rel="noreferrer">去 GitHub 生成令牌</a>
        </section>
      )}
      {busy && <p aria-live="polite">{busy}</p>}
      {error && <p className="error">{error}</p>}
      {error && !needsToken && (
        <>
          <button className="solid" onClick={() => void load()}>重试</button>
          {level !== "N1" && <button className="ghost" onClick={onBack}>返回 N1</button>}
          {PERSONAL && (
            <label className="ghost file">
              或选择本机 .apkg 文件
              <input type="file" accept=".apkg" onChange={(e) => void onFile(e.target.files?.[0])} />
            </label>
          )}
        </>
      )}
    </main>
  );
}

export default function App() {
  const [ready, setReady] = useState(false);
  // Due counts are worked out while rendering, so a minute tick keeps them current on an idle page.
  const [, setMinute] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setMinute((m) => m + 1), 60000);
    return () => window.clearInterval(timer);
  }, []);
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [progress, setProgress] = useState<Progress>(emptyProgress);
  const [settings, setSettings] = useState<Settings>(defaultSettings);
  const [tab, setTab] = useState<Tab>("today");
  /** Where 今日 sends the grammar or reading page; a new key reopens the page there. */
  const [jump, setJump] = useState<{ key: number; grammar?: string; reading?: "lesson" | PassageType }>({ key: 0 });
  const [grammar, setGrammar] = useState<GrammarBook | null>(null);
  const [reading, setReading] = useState<ReadingBook | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [quiz, setQuiz] = useState<{ group: Group; mode: QuizMode } | null>(null);
  const [sprint, setSprint] = useState<{ title: string; notes: Note[] } | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [filter, setFilter] = useState<WordFilter>("all");
  const [groupKey, setGroupKey] = useState("");
  const progressRef = useRef(progress);
  const undoStack = useRef<{ progress: Progress; session: StudySession }[]>([]);

  const [token, setToken] = useState<string | undefined>();
  const [sync, setSync] = useState<SyncState>({ status: "idle" });
  const shaRef = useRef<string | null>(null);
  const syncing = useRef(false);
  const syncTimer = useRef<number | undefined>(undefined);

  const refresh = async (nextToken?: string) => {
    const s = await loadSettings();
    const [deck, p, savedToken, sha] = await Promise.all([loadDeck(s.level), loadProgress(), loadToken(), loadSyncSha()]);
    setNotes(deck.notes ?? null);
    setProgress(p);
    progressRef.current = p;
    setSettings(s);
    shaRef.current = sha ?? null;
    setToken(nextToken ?? savedToken);
    setReady(true);
  };
  useEffect(() => void refresh(), []);

  const runSync = async () => {
    if (!token || syncing.current) return;
    syncing.current = true;
    setSync((s) => ({ ...s, status: "syncing" }));
    const snapshot = progressRef.current;
    try {
      const result = await syncProgress(token, snapshot, shaRef.current);
      shaRef.current = result.sha;
      void saveSyncSha(result.sha);
      // Words graded while the request ran stay local and go out with the next sync.
      const latest = progressRef.current;
      const next = latest === snapshot ? result.progress : { ...mergeProgress(latest, result.progress), dirty: true };
      progressRef.current = next;
      setProgress(next);
      void saveProgress(next);
      setSync({ status: "ok", at: new Date() });
      if (next.dirty) schedule();
    } catch (e) {
      setSync({ status: "error", message: e instanceof Error ? e.message : "同步失败" });
    } finally {
      syncing.current = false;
    }
  };
  const runSyncRef = useRef(runSync);
  runSyncRef.current = runSync;
  const schedule = () => {
    window.clearTimeout(syncTimer.current);
    syncTimer.current = window.setTimeout(() => void runSyncRef.current(), SYNC_DELAY);
  };

  useEffect(() => {
    if (!token) return;
    void runSyncRef.current();
    const onVisibility = () => void runSyncRef.current();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onVisibility);
    };
  }, [token]);

  useEffect(() => {
    if (!PERSONAL || !token) return;
    loadGrammar().then(setGrammar, () => undefined);
    loadReading().then(setReading, () => undefined);
  }, [token]);

  const update = (fn: (p: Progress) => Progress) => {
    const prev = progressRef.current;
    const next = stampChanges(prev, fn(prev));
    progressRef.current = next;
    setProgress(next);
    void saveProgress(next);
    if (token) schedule();
  };
  const [systemDark, setSystemDark] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setSystemDark(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  const dark = settings.theme === "system" ? systemDark : settings.theme === "dark";

  useEffect(() => {
    if (settings.theme === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = settings.theme;
  }, [settings.theme]);

  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const onChange = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const toggleFullscreen = () => {
    void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => undefined);
  };

  const changeSettings = (patch: Partial<Settings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    void saveSettings(next);
  };

  const changeLevel = async (level: Level) => {
    await saveSettings({ ...settings, level });
    setGroupKey("");
    setFilter("all");
    await refresh();
  };

  const groups = useMemo(() => buildGroups(notes ?? [], settings), [notes, settings.groupBy, settings.groupSize]);
  const byId = useMemo(() => new Map((notes ?? []).map((n) => [n.id, n])), [notes]);

  if (!ready) return null;
  const needsToken = PERSONAL && !token;
  if (!notes || needsToken) {
    return (
      <Importer
        level={settings.level}
        needsToken={needsToken}
        hasDeck={!!notes}
        onDone={(value) => void refresh(value)}
        onBack={() => void changeLevel("N1")}
      />
    );
  }

  const startStudy = (title: string, ids: string[]) => {
    if (!ids.length) return;
    undoStack.current = [];
    setOpen({ mode: "study", session: { title, ids, index: 0, again: 0, familiar: 0 } });
  };

  /** Moves past the current card, or closes the session with its summary after the last one. */
  const advance = (session: StudySession) => {
    if (session.index + 1 < session.ids.length) {
      setOpen({ mode: "study", session: { ...session, index: session.index + 1 } });
      return;
    }
    setOpen(null);
    setSummary({
      title: session.title,
      total: new Set(session.ids).size,
      again: session.again,
      familiar: session.familiar,
    });
  };

  const onGrade = (session: StudySession, id: string, rating: Grade) => {
    undoStack.current.push({ progress: progressRef.current, session });
    const now = new Date();
    const card = grade(progressRef.current.cards[id], rating, settings.retention, now);
    update((p) => {
      const isNew = !p.cards[id];
      const key = dayKey(now);
      const day = p.log[key] ?? { new: 0, review: 0, again: 0 };
      return {
        ...p,
        cards: { ...p.cards, [id]: card },
        learned: isNew ? { ...p.learned, [key]: [...(p.learned[key] ?? []), id] } : p.learned,
        log: {
          ...p.log,
          [key]: {
            new: day.new + (isNew ? 1 : 0),
            review: day.review + (isNew ? 0 : 1),
            again: day.again + (!isNew && rating === Rating.Again ? 1 : 0),
          },
        },
      };
    });
    // Until the schedule moves a word a day or more ahead, it comes back later in this round:
    // a new word known once is asked again before it leaves, and a forgotten one until it is known.
    const retry = new Date(card.due).getTime() - now.getTime() < DAY_MS;
    const ids = [...session.ids];
    if (retry) ids.splice(Math.min(session.index + 1 + RETRY_GAP, ids.length), 0, id);
    advance({
      ...session,
      ids,
      again: session.again + (rating === Rating.Again ? 1 : 0),
    });
  };

  const onFamiliar = (session: StudySession, id: string) => {
    undoStack.current.push({ progress: progressRef.current, session });
    update((p) => ({ ...p, familiar: { ...p.familiar, [id]: true } }));
    const ids = session.ids.filter((other, i) => i <= session.index || other !== id);
    advance({ ...session, ids, familiar: session.familiar + 1 });
  };

  const onUndo = () => {
    const last = undoStack.current.pop();
    if (!last) return;
    update(() => last.progress);
    setSummary(null);
    setOpen({ mode: "study", session: last.session });
  };

  const onStatus = (id: string, status: Status) =>
    update((p) => {
      const cards = { ...p.cards };
      const familiar = { ...p.familiar };
      delete familiar[id];
      if (status === "new") delete cards[id];
      if (status === "familiar") familiar[id] = true;
      if (status === "learning" && !cards[id]) cards[id] = grade(undefined, Rating.Hard, settings.retention);
      return { ...p, cards, familiar };
    });

  const toggleStar = (id: string) =>
    update((p) => {
      const starred = { ...p.starred };
      if (starred[id]) delete starred[id];
      else starred[id] = true;
      return { ...p, starred };
    });

  const session = open?.mode === "study" ? open.session : null;
  const openNote = open ? byId.get(session ? session.ids[session.index] : (open as { id: string }).id) : undefined;
  const browseIndex = open?.mode === "browse" ? open.list.indexOf(open.id) : -1;
  const moveBrowse = (step: number) => {
    if (open?.mode !== "browse") return;
    const id = open.list[(browseIndex + step + open.list.length) % open.list.length];
    if (id) setOpen({ ...open, id });
  };
  const noteStatus = openNote ? statusOf(openNote.id, progress) : "new";

  return (
    <div className="page">
      <header className="top-bar">
        <div>
          <h1 lang={PERSONAL && tab === "today" ? "ja" : undefined}>{PERSONAL ? (PAGE_TITLE[tab] ?? LEVEL_TITLE[settings.level]) : LEVEL_TITLE[settings.level]}</h1>
          <p>{tab === "groups" || tab === "words" || !PERSONAL ? `${notes.length.toLocaleString()} 词` : LEVEL_TITLE[settings.level]}{token ? ` · ${syncLabel(sync)}` : ""}</p>
        </div>
        <nav className="tabs" aria-label="页面">
          {TABS.map((t) => {
            const active = tab === t.value || tab === t.also;
            return (
              <button key={t.value} className={active ? "active" : ""} aria-current={active ? "page" : undefined}
                onClick={() => {
                  setTab(t.value);
                  // Tapping the open tab again goes back to its start, as on phones.
                  setJump((j) => ({ key: tab === t.value ? j.key + 1 : j.key }));
                }}
              >
                {t.label}
              </button>
            );
          })}
        </nav>
        <div className="top-actions">
          <FullscreenButton active={fullscreen} onClick={toggleFullscreen} />
          <button
            className="round"
            aria-label={dark ? "切换到浅色模式" : "切换到深色模式"}
            title={dark ? "切换到浅色模式" : "切换到深色模式"}
            onClick={() => changeSettings({ theme: dark ? "light" : "dark" })}
          >
            {dark ? <Sun size={18} aria-hidden /> : <Moon size={18} aria-hidden />}
          </button>
          <button className="round" onClick={() => setShowSettings(true)} aria-label="设置"><SettingsIcon size={18} aria-hidden /></button>
        </div>
      </header>

      {tab === "today" && (
        <TodayPage
          notes={notes}
          groups={groups}
          progress={progress}
          settings={settings}
          grammar={grammar}
          reading={reading}
          onStudy={startStudy}
          onLevel={(level) => void changeLevel(level)}
          onGrammar={(cat) => {
            setJump({ key: jump.key + 1, grammar: cat });
            setTab("grammar");
          }}
          onReading={(start) => {
            setJump({ key: jump.key + 1, reading: start });
            setTab("reading");
          }}
        />
      )}
      {(tab === "groups" || tab === "words") && (
        <div className="sub-tabs">
          <Segmented
            label="单词页面"
            value={tab}
            options={[{ value: "groups", label: "单元" }, { value: "words", label: "词表" }]}
            onChange={setTab}
          />
          {LEVELS.length > 1 && (
            <Segmented label="词库" value={settings.level} options={LEVELS.map((value) => ({ value, label: value }))} onChange={(level) => void changeLevel(level)} />
          )}
        </div>
      )}
      {tab === "groups" && (
        <GroupsPage
          groups={groups}
          progress={progress}
          settings={settings}
          onSettings={changeSettings}
          onStudy={startStudy}
          onQuiz={(group, mode) => setQuiz({ group, mode })}
          onSprint={(title, list) => setSprint({ title, notes: list })}
          onBrowse={(group) => {
            setGroupKey(group.key);
            setFilter("all");
            setTab("words");
          }}
        />
      )}
      {tab === "words" && (
        <WordsPage
          notes={notes}
          groups={groups}
          progress={progress}
          filter={filter}
          groupKey={groupKey}
          onFilter={setFilter}
          onGroup={setGroupKey}
          onOpen={(id, list) => setOpen({ mode: "browse", id, list })}
          onStudy={startStudy}
          onSprint={(title, list) => setSprint({ title, notes: list })}
          onStar={toggleStar}
          onUnfamiliar={(id) => onStatus(id, progress.cards[id] ? "learning" : "new")}
        />
      )}
      {tab === "grammar" && (
        <GrammarPage
          key={jump.key}
          start={jump.grammar}
          results={progress.quiz}
          onAnswer={(id, ok) => update((p) => ({ ...p, quiz: { ...p.quiz, [id]: { ok, at: Date.now() } } }))}
        />
      )}
      {tab === "reading" && (
        <ReadingPage
          key={jump.key}
          start={jump.reading}
          results={progress.quiz}
          onAnswer={(id, ok) => update((p) => ({ ...p, quiz: { ...p.quiz, [id]: { ok, at: Date.now() } } }))}
        />
      )}
      {tab === "stats" && <StatsPage notes={notes} progress={progress} grammar={grammar} reading={reading} />}

      {open && openNote && (
        <WordCard
          extras={!!token}
          key={session ? `${openNote.id}-${session.index}` : "browse"}
          note={openNote}
          index={session ? session.index : browseIndex}
          total={session ? session.ids.length : open.mode === "browse" ? open.list.length : 0}
          progress={progress}
          settings={settings}
          study={!!session}
          tag={[session?.title ?? openNote.unit, STATUS_LABEL[noteStatus]].filter(Boolean).join(" · ")}
          canUndo={undoStack.current.length > 0}
          onPrev={() => moveBrowse(-1)}
          onNext={() => moveBrowse(1)}
          onClose={() => setOpen(null)}
          onGrade={(r) => session && onGrade(session, openNote.id, r)}
          onStatus={(s) => onStatus(openNote.id, s)}
          onNote={(text) => update((p) => ({ ...p, notes: { ...p.notes, [openNote.id]: text } }))}
          onVoice={(voice) => changeSettings({ voice })}
          onCardScale={(cardScale) => changeSettings({ cardScale })}
          fullscreen={fullscreen}
          onFullscreen={toggleFullscreen}
          onSettings={() => setShowSettings(true)}
          onStar={() => toggleStar(openNote.id)}
          onFamiliar={() => session && onFamiliar(session, openNote.id)}
          onUndo={onUndo}
        />
      )}

      {summary && (
        <div className="overlay" onClick={() => setSummary(null)}>
          <section className="sheet" role="dialog" aria-label="本轮完成" onClick={(e) => e.stopPropagation()}>
            <p className="sheet-meta">{summary.title} · 本轮完成</p>
            <h2 className="sheet-title">背完 {summary.total} 个词</h2>
            <p className="sheet-note">忘记 {summary.again} 次 · 标记已熟悉 {summary.familiar} 个</p>
            <div className="sheet-actions">
              {undoStack.current.length > 0 && <button className="ghost" onClick={onUndo}>撤销上一步</button>}
              <button className="solid" onClick={() => setSummary(null)}>完成</button>
            </div>
          </section>
        </div>
      )}

      {sprint && <Sprint title={sprint.title} notes={sprint.notes} onClose={() => setSprint(null)} />}

      {quiz && (
        <Quiz
          title={quiz.group.title}
          mode={quiz.mode}
          scope={quiz.group.notes}
          pool={notes}
          results={progress.quiz}
          onAnswer={(id, ok) => update((p) => ({ ...p, quiz: { ...p.quiz, [id]: { ok, at: Date.now() } } }))}
          onClose={() => setQuiz(null)}
          fontScale={settings.quizScale}
          onFontScale={(quizScale) => changeSettings({ quizScale })}
          onStarWrong={(ids) =>
            update((p) => ({ ...p, starred: { ...p.starred, ...Object.fromEntries(ids.map((id) => [id, true])) } }))
          }
        />
      )}

      {showSettings && (
        <SettingsPanel
          settings={settings}
          privateData={!!token}
          progress={progress}
          cloud={{
            connected: !!token,
            label: syncLabel(sync),
            error: sync.status === "error" ? sync.message : undefined,
            onConnect: (value) => {
              void saveToken(value);
              setToken(value);
            },
            onSyncNow: () => void runSync(),
            onDisconnect: () => {
              void clearToken();
              setToken(undefined);
              setSync({ status: "idle" });
            },
          }}
          onChange={changeSettings}
          onRestore={(p) => {
            update(() => p);
            setShowSettings(false);
          }}
          onResetProgress={() => {
            if (!confirm(`确定重置学习进度吗？复习安排、已熟悉、学习记录和统计都会清空${PERSONAL ? "，已连接的设备也会同步清空" : ""}。牌组、生词本和笔记保留。这一步不能撤销，建议先导出进度。`)) return;
            undoStack.current = [];
            setOpen(null);
            setSummary(null);
            update((p) => ({ ...emptyProgress(), starred: p.starred, notes: p.notes, changedAt: p.changedAt, resetAt: Date.now() }));
            void runSyncRef.current();
            setShowSettings(false);
          }}
          onReset={() => {
            if (!confirm("确定清空牌组和全部学习进度吗？这一步不能撤销，建议先导出进度。")) return;
            void clearAll().then(() => location.reload());
          }}
          onClose={() => setShowSettings(false)}
        />
      )}
    </div>
  );
}
