import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import "./VineGames.css";
import { VineMerge, WordScramble } from "../games/ExtraGames";

const API = import.meta.env.VITE_API_BASE || "http://localhost:5001";
const WORDS = ["APPLE", "BLOOM", "BRAVE", "BREAD", "BRICK", "CLOUD", "DANCE", "DREAM", "EARTH", "FIELD", "FLAME", "FRESH", "FRUIT", "GAMES", "GRACE", "GRASS", "GREEN", "GROVE", "HAPPY", "HEART", "HOUSE", "LIGHT", "MANGO", "MUSIC", "OCEAN", "PEACE", "PLANT", "RIVER", "SHINE", "SMILE", "SPACE", "SPARK", "STARS", "STORY", "SWEET", "TABLE", "TIGER", "TRAIN", "WATER", "WORLD"];
const ICONS = ["🌱", "🌻", "🍄", "🍉", "🦋", "🍓", "🌿", "🐝", "🍋", "🌼", "🍃", "🐞"];
const dayKey = () => new Date().toISOString().slice(0, 10);
const dailyWord = (day) => WORDS[Math.floor(Date.parse(`${day}T00:00:00Z`) / 86400000) % WORDS.length];
const makeDeck = (level) => ICONS.slice(0, Math.min(3 + Math.floor((level - 1) / 2), ICONS.length)).flatMap((icon, i) => [{ id: `${i}-a`, icon }, { id: `${i}-b`, icon }]).sort(() => Math.random() - .5);
const markGuess = (guess, answer) => {
  const remaining = answer.split("");
  const marks = guess.split("").map((letter, i) => { if (letter === answer[i]) { remaining[i] = null; return "correct"; } return "absent"; });
  guess.split("").forEach((letter, i) => { if (marks[i] === "correct") return; const index = remaining.indexOf(letter); if (index !== -1) { marks[i] = "present"; remaining[index] = null; } });
  return marks;
};

function GamesLeaderboard({ token, revision }) {
  const [entries, setEntries] = useState([]);
  const [state, setState] = useState("loading");
  const [retry, setRetry] = useState(0);
  const labels = { word: "Vine Word · wins", memory: "Memory Garden · level", runner: "Vine Runner · points", merge: "Vine Merge · points", scramble: "Word Scramble · level" };
  useEffect(() => {
    const controller = new AbortController();
    setState("loading");
    fetch(`${API}/api/vine/games/leaderboard`, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal, cache: "no-store" })
      .then((response) => { if (!response.ok) throw new Error(); return response.json(); })
      .then((data) => { setEntries(Array.isArray(data.entries) ? data.entries : []); setState("ready"); })
      .catch((error) => { if (error.name !== "AbortError") setState("error"); });
    return () => controller.abort();
  }, [token, revision, retry]);
  return <section className="vine-games-leaderboard" aria-labelledby="vine-leaderboard-title">
    <div className="vine-leaderboard-heading"><div><span>THE VINE ARCADE</span><h2 id="vine-leaderboard-title">Leaderboard 🏆</h2><p>Each player’s highest number across Vine Games.</p></div><span className="vine-leaderboard-badge">TOP 20</span></div>
    {state === "loading" ? <p className="vine-leaderboard-empty" role="status">Loading scores…</p> : state === "error" ? <p className="vine-leaderboard-empty" role="status">Couldn’t load scores. <button onClick={() => setRetry((value) => value + 1)}>Try again</button></p> : entries.length === 0 ? <p className="vine-leaderboard-empty">No scores yet. Be the first to play! 🌱</p> : <ol className="vine-leaderboard-list">{entries.map((entry, index) => <li key={entry.username}><span className="vine-leaderboard-rank">{index + 1}</span><Link className="vine-leaderboard-player" to={`/vine/u/${encodeURIComponent(entry.username)}`}><span className="vine-leaderboard-avatar">{entry.avatar_url ? <img src={entry.avatar_url.startsWith("http") ? entry.avatar_url : `${API}${entry.avatar_url}`} alt="" /> : (entry.display_name || entry.username).charAt(0).toUpperCase()}</span><span><strong>{entry.display_name}</strong><small>@{entry.username}</small></span></Link><span className="vine-leaderboard-score"><strong>{entry.score}</strong><small>{labels[entry.game] || "score"}</small></span></li>)}</ol>}
    <p className="vine-leaderboard-note">Games use different units: points, wins, and levels aren’t equivalent. Visible public accounts only. Scores are player-reported and not yet verified.</p>
  </section>;
}

export default function VineGames() {
  const [game, setGame] = useState("");
  const [progress, setProgress] = useState(null);
  const [notice, setNotice] = useState("");
  const [pendingSave, setPendingSave] = useState(null);
  const [saving, setSaving] = useState(false);
  const [leaderboardRevision, setLeaderboardRevision] = useState(0);
  const [input, setInput] = useState("");
  const [deck, setDeck] = useState([]);
  const [flipped, setFlipped] = useState([]);
  const [matched, setMatched] = useState([]);
  const [memoryLevel, setMemoryLevel] = useState(1);
  const [running, setRunning] = useState(false);
  const [runner, setRunner] = useState({ score: 0, obstacle: 100, jumping: 0, over: false });
  const runnerRef = useRef(runner);
  const token = localStorage.getItem("vine_token");
  const load = useCallback(async () => {
    const response = await fetch(`${API}/api/vine/games/progress`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
    if (!response.ok) throw new Error("Could not load your game progress. Please try again.");
    setProgress(await response.json());
  }, [token]);
  useEffect(() => { load().catch((error) => setNotice(error.message)); }, [load]);
  const save = async (data) => {
    setPendingSave(data);
    setSaving(true);
    try {
      const response = await fetch(`${API}/api/vine/games/progress`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(data) });
      if (!response.ok) throw new Error();
      setPendingSave(null); setNotice(""); await load(); setLeaderboardRevision((value) => value + 1);
    } catch { setNotice("Could not save your progress. Check your connection and try again."); }
    finally { setSaving(false); }
  };
  const day = dayKey();
  const answer = dailyWord(day);
  const guesses = progress?.word_day === day ? progress.word_guesses : [];
  const won = guesses.includes(answer);
  const wordFinished = won || guesses.length >= 6;
  const submitWord = (event) => {
    event.preventDefault(); const guess = input.toUpperCase();
    if (!/^[A-Z]{5}$/.test(guess) || wordFinished || saving || pendingSave) return;
    const next = [...guesses, guess]; setProgress((current) => ({ ...current, word_day: day, word_guesses: next })); setInput("");
    save({ game: "word", day, guesses: next, won: guess === answer });
  };
  const startMemory = (level) => { setMemoryLevel(level); setDeck(makeDeck(level)); setFlipped([]); setMatched([]); setGame("memory"); };
  const flip = (card) => { if (flipped.length < 2 && !flipped.includes(card.id) && !matched.includes(card.id)) setFlipped((current) => [...current, card.id]); };
  useEffect(() => {
    if (flipped.length !== 2) return undefined;
    const [first, second] = flipped.map((id) => deck.find((card) => card.id === id));
    const timeout = window.setTimeout(() => {
      if (first?.icon === second?.icon) { const next = [...matched, ...flipped]; setMatched(next); if (next.length === deck.length) save({ game: "memory", level: Math.min(1000, memoryLevel + 1) }); }
      setFlipped([]);
    }, 650);
    return () => window.clearTimeout(timeout);
  }, [flipped]);
  const startRunner = () => { const initial = { score: 0, obstacle: 100, jumping: 0, over: false }; runnerRef.current = initial; setRunner(initial); setRunning(true); setGame("runner"); };
  const jump = () => { if (running && runnerRef.current.jumping === 0) runnerRef.current = { ...runnerRef.current, jumping: 16 }; };
  useEffect(() => {
    if (!running || game !== "runner") return undefined;
    const timer = window.setInterval(() => {
      const previous = runnerRef.current; let obstacle = previous.obstacle - (2.1 + Math.min(previous.score / 250, 2));
      const jumping = Math.max(0, previous.jumping - 1); let score = previous.score;
      const over = obstacle < 14 && obstacle > 5 && jumping < 4;
      if (obstacle < -5) { obstacle = 100; score += 10; }
      const next = { score, obstacle, jumping, over }; runnerRef.current = next; setRunner(next);
      if (over) { setRunning(false); save({ game: "runner", score }); }
    }, 45);
    return () => window.clearInterval(timer);
  }, [running, game]);
  useEffect(() => { const onKey = (event) => { if (game === "runner" && (event.code === "Space" || event.code === "ArrowUp")) { event.preventDefault(); jump(); } }; window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey); }, [game, running]);

  return <main className="vine-games-page">
    <header className="vine-games-header"><Link to="/vine/feed">← Vine feed</Link><span>🌱 VINE GAMES</span></header>
    <div className="vine-games-wrap">
      <div className="vine-games-intro"><span>YOUR LITTLE ARCADE</span><h1>Play a little. 🌿</h1><p>Five games, one cozy corner of Vine. Your progress stays with your account.</p></div>
      {notice && <div className="vine-games-notice" role="status">{notice} <button disabled={saving} onClick={() => pendingSave ? save(pendingSave) : load().then(() => setNotice("")).catch((error) => setNotice(error.message))}>Retry</button></div>}
      {!progress ? <p className="vine-games-loading">Loading your games…</p> : !game ? <div className="vine-games-grid">
        <button className="vine-game-card word" onClick={() => setGame("word")}><span>🔤</span><small>DAILY WORD</small><strong>Vine Word</strong><p>Six tries. One five-letter word.</p><b>{progress.word_day === day && progress.word_guesses.length ? "Continue today’s word →" : "Play today’s word →"}</b></button>
        <button className="vine-game-card memory" onClick={() => startMemory(progress.memory_level)}><span>🌼</span><small>MATCH & GROW</small><strong>Memory Garden</strong><p>Find the pairs and grow through levels.</p><b>Level {progress.memory_level} →</b></button>
        <button className="vine-game-card runner" onClick={startRunner}><span>🏃</span><small>ONE-TAP ARCADE</small><strong>Vine Runner</strong><p>Jump the obstacles and beat your best.</p><b>Best: {progress.runner_best} →</b></button>
        <button className="vine-game-card merge" onClick={() => setGame("merge")}><span>🍃</span><small>COMBINE & GROW</small><strong>Vine Merge</strong><p>Match tiles and grow your score.</p><b>Best: {progress.merge_best || 0} →</b></button>
        <button className="vine-game-card scramble" onClick={() => setGame("scramble")}><span>🔠</span><small>UNSCRAMBLE</small><strong>Word Scramble</strong><p>Untangle words and unlock levels.</p><b>Level {progress.scramble_level || 1} →</b></button>
      </div> : <section className="vine-game-panel">
        <button className="vine-games-back" disabled={saving || Boolean(pendingSave)} onClick={() => { setRunning(false); setGame(""); }}>← All games</button>
        {game === "word" && <><h2>Vine Word 🔤</h2><p>Guess the daily five-letter word in six tries. A new word arrives at midnight UTC.</p><div className="vine-word-board" aria-label="Your guesses">{Array.from({ length: 6 }, (_, row) => { const guess = guesses[row] || ""; const marks = guess ? markGuess(guess, answer) : []; return <div className="vine-word-row" key={row}>{Array.from({ length: 5 }, (_, col) => <span className={`vine-word-tile ${marks[col] || ""}`} key={col}>{guess[col] || ""}</span>)}</div>; })}</div><div className="vine-word-key"><span>🟩 right place</span><span>🟨 in word</span><span>⬜ not in word</span></div>{wordFinished ? <p className="vine-game-result">{won ? "Lovely! You found today’s word 🌱" : `Today’s word was ${answer}. Try again tomorrow!`}</p> : <form className="vine-word-form" onSubmit={submitWord}><label htmlFor="vine-word-input">Your guess</label><div><input id="vine-word-input" value={input} onChange={(e) => setInput(e.target.value.replace(/[^a-z]/gi, "").toUpperCase().slice(0, 5))} maxLength={5} autoComplete="off" placeholder="ABCDE" /><button disabled={input.length !== 5 || saving || Boolean(pendingSave)}>Guess</button></div></form>}</>}
        {game === "memory" && <><h2>Memory Garden 🌼</h2><p>Level {memoryLevel} · Tap two cards to find each pair.</p><div className="vine-memory-grid">{deck.map((card) => { const open = flipped.includes(card.id) || matched.includes(card.id); return <button key={card.id} className={open ? "open" : ""} onClick={() => flip(card)} aria-label={open ? card.icon : "Hidden card"} disabled={matched.includes(card.id)}>{open ? card.icon : "✿"}</button>; })}</div>{matched.length === deck.length && deck.length > 0 && <div className="vine-game-result">Garden grown! 🌱 <button disabled={saving || Boolean(pendingSave)} onClick={() => startMemory(Math.min(1000, memoryLevel + 1))}>Next level →</button></div>}<button className="vine-games-subtle" disabled={saving || Boolean(pendingSave)} onClick={() => startMemory(memoryLevel)}>Restart level</button></>}
        {game === "runner" && <><h2>Vine Runner 🏃</h2><p>Tap the garden or press Space to jump. Every obstacle is worth 10 points.</p><div className="vine-runner-score">{runner.score} <small>POINTS · BEST {Math.max(progress.runner_best, runner.score)}</small></div><button className="vine-runner-track" onClick={jump} aria-label="Jump"><span className="vine-runner-sky">☀️　☁️　🌿</span><span className="vine-runner-player" style={{ bottom: `${20 + (runner.jumping ? Math.sin((16 - runner.jumping) / 16 * Math.PI) * 75 : 0)}px` }}>🏃</span><span className="vine-runner-obstacle" style={{ left: `${runner.obstacle}%` }}>🪵</span><span className="vine-runner-ground" /></button>{runner.over ? <div className="vine-game-result">Nice run! You scored {runner.score}. <button disabled={saving || Boolean(pendingSave)} onClick={startRunner}>Play again</button></div> : <p className="vine-runner-hint">Tap anywhere in the garden to jump</p>}</>}
        {game === "merge" && <VineMerge progress={progress} save={save} saving={saving} pendingSave={pendingSave} />}
        {game === "scramble" && <WordScramble progress={progress} save={save} saving={saving} pendingSave={pendingSave} />}
      </section>}
      {!game && progress && <GamesLeaderboard token={token} revision={leaderboardRevision} />}
    </div>
  </main>;
}
