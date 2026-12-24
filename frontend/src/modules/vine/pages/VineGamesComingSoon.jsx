import RunnerScenery from '../games/RunnerScenery';
import VineGamesRank from '../components/VineGamesRank';
import useGamePoints from '../games/useGamePoints';
import VineGamesVerifiedBadge from '../components/VineGamesVerifiedBadge';
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import "./VineGames.css";
import { VineMerge, WordScramble } from "../games/ExtraGames";
import { createRunnerSounds } from "../games/runnerSounds";
import { getVineUser } from "../utils/vineAuth";
import { getPlayerLevel } from "../games/playerLevel";
import VineWarfare from "../games/VineWarfare";
import { WARFARE_MAX_LEVEL } from "../games/warfareLogic";
import VineMultiplayer from "../games/VineMultiplayer";
import VineRecentPlayers from "../games/VineRecentPlayers";
import { GardenBuilder, FruitSlice, VineStack, VineHoops, VineBlocks } from "../games/VineArcadeGames";
import { getFruitSliceCheckpoint } from "../games/fruitSliceLevels";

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
  const labels = { word: "Vine Word · wins", memory: "Memory Garden · level", runner: "Vine Runner · points", merge: "Vine Merge · points", scramble: "Word Scramble · level", warfare: "Vine Warfare · levels cleared", garden: "Garden Builder · points", slice: "Fruit Slice · journey points", stack: "Vine Stack · floors", hoops: "Vine Hoops · points", blocks: "Vine Blocks · points" };
  useEffect(() => {
    const controller = new AbortController();
    setState("loading");
    fetch(`${API}/api/vine/games/leaderboard`, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal, cache: "no-store" })
      .then((response) => { if (!response.ok) throw new Error(); return response.json(); })
      .then((data) => { setEntries(Array.isArray(data.entries) ? data.entries : []); setState("ready"); })
      .catch((error) => { if (error.name !== "AbortError") setState("error"); });
    return () => controller.abort();
  }, [token, revision, retry]);
  return <section className="vine-games-leaderboard" aria-labelledby="vine-leaderboard-title" tabIndex={0}>
    <div className="vine-leaderboard-heading"><div><span>THE VINE ARCADE</span><h2 id="vine-leaderboard-title">Leaderboard 🏆</h2><p>Lifetime points earned across all Vine Games.</p></div><span className="vine-leaderboard-badge">TOP 20</span></div>
    {state === "loading" ? <p className="vine-leaderboard-empty" role="status">Loading scores…</p> : state === "error" ? <p className="vine-leaderboard-empty" role="status">Couldn’t load scores. <button onClick={() => setRetry((value) => value + 1)}>Try again</button></p> : entries.length === 0 ? <p className="vine-leaderboard-empty">No scores yet. Be the first to play! 🌱</p> : <ol className="vine-leaderboard-list">{entries.map((entry, index) => <li key={entry.username}><span className="vine-leaderboard-rank">{index + 1}</span><Link className="vine-leaderboard-player" to={`/vine/u/${encodeURIComponent(entry.username)}`}><span className="vine-leaderboard-avatar">{entry.avatar_url ? <img src={entry.avatar_url.startsWith("http") ? entry.avatar_url : `${API}${entry.avatar_url}`} alt="" /> : (entry.display_name || entry.username).charAt(0).toUpperCase()}</span><span><span className="vine-games-player-name"><strong>{entry.display_name}</strong><VineGamesVerifiedBadge player={entry} /><VineGamesRank score={entry.score} /></span><small>@{entry.username}</small></span></Link><span className="vine-leaderboard-score"><strong>{entry.score}</strong><small>{entry.game === "all" ? "Total arcade points" : labels[entry.game] || "score"}</small></span></li>)}</ol>}
    <p className="vine-leaderboard-note">Points from every game add to your total. Earn a coloured rank badge for every 10,000 points. Visible public accounts only. Scores are player-reported and not yet verified.</p>
  </section>;
}

export default function VineGames() {
  useEffect(() => {
    document.title = "Vine — Games";
  }, []);
  const [player, setPlayer] = useState(() => getVineUser() || {});
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [game, setGame] = useState("");
  const [tab, setTab] = useState(() => new URLSearchParams(window.location.search).get('multiplayer') === '1' ? 'multiplayer' : 'solo');
  const [progress, setProgress] = useState(null);
  const [notice, setNotice] = useState("");
  const [recentPlayError, setRecentPlayError] = useState(false);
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
  const runnerSounds = useRef(null);
  const [runnerSoundOn, setRunnerSoundOn] = useState(() => {
    try { return localStorage.getItem("vine_runner_sound") !== "off"; } catch { return true; }
  });
  if (!runnerSounds.current) runnerSounds.current = createRunnerSounds();
  useEffect(() => { const sounds = runnerSounds.current; return () => sounds.close(); }, []);
  const token = localStorage.getItem("vine_token");
  const username = player.username || "";
  const points = useGamePoints({ token, username, progress, onSaved: () => setLeaderboardRevision((value) => value + 1) });

  useEffect(() => {
    if (!username || !token) return undefined;
    const controller = new AbortController();
    fetch(`${API}/api/vine/users/${encodeURIComponent(username)}/header`, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal })
      .then((response) => response.ok ? response.json() : null)
      .then((data) => { const user = data?.user || data; if (user) { setPlayer((current) => ({ ...current, ...user })); setAvatarFailed(false); } })
      .catch(() => {});
    return () => controller.abort();
  }, [username, token]);
  const displayName = String(player.display_name || username || "Vine player").trim();
  const avatarUrl = player.avatar_url || player.profile_picture || player.profile_image || player.profile_picture_url || player.photo_url || player.image_url || "";
  const avatarSrc = avatarUrl ? (/^https?:\/\//i.test(avatarUrl) ? avatarUrl : `${API}${avatarUrl.startsWith("/") ? "" : "/"}${avatarUrl}`) : "";
  const playerLevel = progress ? getPlayerLevel(progress) : null;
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
      const response = await fetch(`${API}/api/vine/games/progress`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ ...data, points_tracked: true }) });
      if (!response.ok) throw new Error();
      setPendingSave(null); setNotice(""); await load(); setLeaderboardRevision((value) => value + 1);
    } catch { setNotice("Could not save your progress. Check your connection and try again."); }
    finally { setSaving(false); }
  };
  const recordGamePlay = (gameName) => {
    void fetch(`${API}/api/vine/games/recent-plays`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ game: gameName }), keepalive: true })
      .then((response) => { if (!response.ok) throw new Error('Could not record game activity'); setRecentPlayError(false); })
      .catch(() => setRecentPlayError(true));
  };
  const day = dayKey();
  const answer = dailyWord(day);
  const guesses = progress?.word_day === day ? progress.word_guesses : [];
  const won = guesses.includes(answer);
  const wordFinished = won || guesses.length >= 6;
  const submitWord = (event) => {
    event.preventDefault(); const guess = input.toUpperCase();
    if (!/^[A-Z]{5}$/.test(guess) || wordFinished || saving || pendingSave) return;
    markGuess(guess, answer).forEach((mark, index) => {
      if (mark === 'correct' && !guesses.some((previous) => previous[index] === answer[index])) {
        points.add('word', 1, `word:${day}:${index}`);
      }
    });
    const next = [...guesses, guess]; setProgress((current) => ({ ...current, word_day: day, word_guesses: next })); setInput("");
    save({ game: "word", day, guesses: next, won: guess === answer });
  };
  const startMemory = (level) => { recordGamePlay('memory'); setMemoryLevel(level); setDeck(makeDeck(level)); setFlipped([]); setMatched([]); setGame("memory"); };
  const flip = (card) => { if (flipped.length < 2 && !flipped.includes(card.id) && !matched.includes(card.id)) setFlipped((current) => [...current, card.id]); };
  useEffect(() => {
    if (flipped.length !== 2) return undefined;
    const [first, second] = flipped.map((id) => deck.find((card) => card.id === id));
    const timeout = window.setTimeout(() => {
      if (first?.icon === second?.icon) { points.add('memory', 1); const next = [...matched, ...flipped]; setMatched(next); if (next.length === deck.length) save({ game: "memory", level: Math.min(1000, memoryLevel + 1) }); }
      setFlipped([]);
    }, 650);
    return () => window.clearTimeout(timeout);
  }, [flipped]);
  const startRunner = () => { recordGamePlay('runner'); runnerSounds.current.setEnabled(runnerSoundOn); runnerSounds.current.unlock(); const initial = { score: 0, obstacle: 100, jumping: 0, over: false }; runnerRef.current = initial; setRunner(initial); setRunning(true); setGame("runner"); };
  const [recentMultiplayerGame, setRecentMultiplayerGame] = useState(null);
  const openRecentGame = (selected) => {
    if (selected.startsWith('multi-')) {
      setRecentMultiplayerGame(selected.slice(6));
      setGame(''); setTab('multiplayer');
      return;
    }
    setTab('solo');
    if (!progress) return;
    if (selected === 'memory') startMemory(progress.memory_level || 1);
    else if (selected === 'runner') startRunner();
    else { recordGamePlay(selected); setGame(selected); }
  };
  const jump = () => { if (running && runnerRef.current.jumping === 0) { runnerSounds.current.unlock(); runnerSounds.current.play('jump'); runnerRef.current = { ...runnerRef.current, jumping: 16 }; } };
  const toggleRunnerSound = () => { const next = !runnerSoundOn; setRunnerSoundOn(next); runnerSounds.current.setEnabled(next); if (next) runnerSounds.current.unlock(); try { localStorage.setItem("vine_runner_sound", next ? "on" : "off"); } catch { /* Sound preference remains active for this session. */ } };
  useEffect(() => {
    if (!running || game !== "runner") return undefined;
    const timer = window.setInterval(() => {
      const previous = runnerRef.current; let obstacle = previous.obstacle - (2.1 + Math.min(previous.score / 250, 2));
      const jumping = Math.max(0, previous.jumping - 1); let score = previous.score;
      const over = obstacle < 14 && obstacle > 5 && jumping < 4;
      if (obstacle < -5) { obstacle = 100; score += 10; points.add('runner', 10); if (score > 0 && score % 100 === 0) runnerSounds.current.play('milestone'); }
      const next = { score, obstacle, jumping, over }; runnerRef.current = next; setRunner(next);
      if (over) { runnerSounds.current.play('crash'); setRunning(false); save({ game: "runner", score }); }
    }, 45);
    return () => window.clearInterval(timer);
  }, [running, game]);
  useEffect(() => { const onKey = (event) => { if (game === "runner" && (event.code === "Space" || event.code === "ArrowUp")) { event.preventDefault(); jump(); } }; window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey); }, [game, running]);

  return <main className="vine-games-page">
    <header className="vine-games-header">
      <Link to="/vine/feed">← Vine feed</Link>
      <div className="vine-games-player">
        <span className="vine-games-player-identity">
          <span className="vine-games-player-avatar">{avatarSrc && !avatarFailed ? <img src={avatarSrc} alt="" onError={() => setAvatarFailed(true)} /> : <span aria-hidden="true">{displayName.charAt(0).toUpperCase()}</span>}</span>
          <span className="vine-games-player-copy"><small>READY, PLAYER</small><strong>{displayName}</strong>{username && <span>@{username}</span>}</span>
        </span>
        {playerLevel ? <div className="vine-games-player-level">
          <div className="vine-games-star-line"><span aria-label={`${playerLevel.level} out of 6 stars`}>{Array.from({ length: 6 }, (_, index) => <span key={index} aria-hidden="true" className={index < playerLevel.level ? "earned" : "unearned"}>★</span>)}</span><strong>Level {playerLevel.level}</strong></div>
          <div className="vine-games-level-bar" role="progressbar" aria-label="Progress to next star" aria-valuemin={0} aria-valuemax={100} aria-valuenow={playerLevel.percent}><span style={{ width: `${playerLevel.percent}%` }} /></div>
          <small>{playerLevel.nextThreshold === null ? `${playerLevel.points} points · Max level` : `${playerLevel.points} points · ${playerLevel.remaining} to next star`}</small>
        </div> : <small className="vine-games-player-loading">Loading level…</small>}
      </div>
    </header>
    <div className={`vine-games-wrap ${tab === 'solo' && !game ? 'vine-games-home' : ''}`}>
      <div className="vine-games-intro">
        <span>YOUR LITTLE ARCADE</span>
        <h1>Welcome to <br />Vine Games<span aria-hidden="true"> 🌿</span></h1>
        <p>Solo games and friendly challenges, all in one corner of Vine.</p>
        <details className="vine-games-level-info"><summary>How do stars work?</summary><p>Earn 2 progress points per Vine Word win; 1 per completed Memory Garden, Word Scramble, or Vine Warfare level; 1 per 10 Garden Builder points; and 1 for every 100 points in your Runner and Merge best scores. Stars unlock at 5, 15, 35, 65, and 100 progress points.</p></details>
      </div>
      <p className="vine-leaderboard-note">Every game contributes to your lifetime arcade points. Scoring actions count during play, including unfinished rounds. Multiplayer adds the scores you earn on your turns.</p>
      <details className="vine-games-level-help"><summary>How leaderboard points work</summary><p>Fruit Slice, Runner, Merge, Hoops, and Blocks add the points you earn during play. Memory Garden adds one point per matched pair. Vine Word adds one point per newly found correct letter position each day. Word Scramble adds one point per letter in a solved word. Warfare adds one point per dodged bullet. Garden Builder adds one point for planting, watering, or growing, and ten for harvesting. Multiplayer adds your match scores. Existing saved progress gives you a starting balance.</p></details>
      {points.status && <p className="vine-leaderboard-note" role="status">{points.status}</p>}
      {(notice || recentPlayError) && <div className="vine-games-notice" role="status">{notice && <div>{notice} <button disabled={saving} onClick={() => pendingSave ? save(pendingSave) : load().then(() => setNotice("")).catch((error) => setNotice(error.message))}>Retry</button></div>}{recentPlayError && <div>Couldn’t add that play to Recent players. Your game can still be played and its progress saved.</div>}</div>}
      <div className="vine-games-tabs" role="tablist" aria-label="Game modes"><button role="tab" aria-selected={tab === 'solo'} onClick={() => { setTab('solo'); setGame(''); }}>Solo games</button><button role="tab" aria-selected={tab === 'multiplayer'} onClick={() => { setRunning(false); setGame(''); setRecentMultiplayerGame(null); setTab('multiplayer'); }}>Multiplayer</button><button role="tab" aria-selected={tab === 'recent'} onClick={() => { setRunning(false); setGame(''); setTab('recent'); }}>Recent players</button></div>
      {tab === 'recent' ? <VineRecentPlayers token={token} onOpenGame={openRecentGame} /> : tab === 'multiplayer' ? <VineMultiplayer token={token} initialGame={recentMultiplayerGame || 'archery'} openLobby={Boolean(recentMultiplayerGame)} /> : !progress ? <p className="vine-games-loading">Loading your games…</p> : !game ? <div className="vine-games-grid">
        <button className="vine-game-card word" onClick={() => { recordGamePlay('word'); setGame("word"); }}><span>🔤</span><small>DAILY WORD</small><strong>Vine Word</strong><p>Six tries. One five-letter word.</p><b>{progress.word_day === day && progress.word_guesses.length ? "Continue today’s word →" : "Play today’s word →"}</b></button>
        <button className="vine-game-card memory" onClick={() => startMemory(progress.memory_level)}><span>🌼</span><small>MATCH & GROW</small><strong>Memory Garden</strong><p>Find the pairs and grow through levels.</p><b>Level {progress.memory_level} →</b></button>
        <button className="vine-game-card runner" onClick={startRunner}><span>🏃</span><small>ONE-TAP ARCADE</small><strong>Vine Runner</strong><p>Jump the obstacles and beat your best.</p><b>Best: {progress.runner_best} →</b></button>
        <button className="vine-game-card merge" onClick={() => { recordGamePlay('merge'); setGame("merge"); }}><span>🍃</span><small>COMBINE & GROW</small><strong>Vine Merge</strong><p>Match tiles and grow your score.</p><b>Best: {progress.merge_best || 0} →</b></button>
        <button className="vine-game-card scramble" onClick={() => { recordGamePlay('scramble'); setGame("scramble"); }}><span>🔠</span><small>UNSCRAMBLE</small><strong>Word Scramble</strong><p>Untangle words and unlock levels.</p><b>Level {progress.scramble_level || 1} →</b></button>
        <button className="vine-game-card warfare" onClick={() => { recordGamePlay('warfare'); setGame("warfare"); }}><span>🎯</span><small>DODGE & SURVIVE</small><strong>Vine Warfare</strong><p>Dodge the shots, collect fruit, and clear 50 levels.</p><b>{progress.warfare_cleared >= WARFARE_MAX_LEVEL ? "All levels cleared" : `Level ${Math.min(WARFARE_MAX_LEVEL, (progress.warfare_cleared || 0) + 1)}`} →</b></button>
        <button className="vine-game-card garden" onClick={() => { recordGamePlay('garden'); setGame('garden'); }}><span>🌱</span><small>PLANT & GROW</small><strong>Garden Builder</strong><p>Grow flowers and earn garden points.</p><b>{progress.arcade?.garden?.best || 0} points →</b></button>
        <button className="vine-game-card slice" onClick={() => { recordGamePlay('slice'); setGame('slice'); }}><span>🍉</span><small>SLICE & DODGE</small><strong>Fruit Slice</strong><p>Slice fruit and level up.</p><b>Level {getFruitSliceCheckpoint(progress).level} · Best: {progress.arcade?.slice?.best || 0} →</b></button>
        <button className="vine-game-card stack" onClick={() => { recordGamePlay('stack'); setGame('stack'); }}><span>🧱</span><small>STACK IT UP</small><strong>Vine Stack</strong><p>Time your drops and build a tower.</p><b>Best: {progress.arcade?.stack?.best || 0} floors →</b></button>
        <button className="vine-game-card hoops" onClick={() => { recordGamePlay('hoops'); setGame('hoops'); }}><span>🏀</span><small>SHOOT YOUR SHOT</small><strong>Vine Hoops</strong><p>Time ten shots and beat your best.</p><b>Best: {progress.arcade?.hoops?.best || 0} →</b></button>
        <button className="vine-game-card blocks" onClick={() => { recordGamePlay('blocks'); setGame('blocks'); }}><span>🧩</span><small>PLACE & CLEAR</small><strong>Vine Blocks</strong><p>Place shapes and clear the board.</p><b>Best: {progress.arcade?.blocks?.best || 0} →</b></button>
      </div> : <section className="vine-game-panel">
        <button className="vine-games-back" disabled={saving || Boolean(pendingSave)} onClick={() => { setRunning(false); setGame(""); }}>← All games</button>
        {game === "word" && <><h2>Vine Word 🔤</h2><p>Guess the daily five-letter word in six tries. A new word arrives at midnight UTC.</p><div className="vine-word-board" aria-label="Your guesses">{Array.from({ length: 6 }, (_, row) => { const guess = guesses[row] || ""; const marks = guess ? markGuess(guess, answer) : []; return <div className="vine-word-row" key={row}>{Array.from({ length: 5 }, (_, col) => <span className={`vine-word-tile ${marks[col] || ""}`} key={col}>{guess[col] || ""}</span>)}</div>; })}</div><div className="vine-word-key"><span>🟩 right place</span><span>🟨 in word</span><span>⬜ not in word</span></div>{wordFinished ? <p className="vine-game-result">{won ? "Lovely! You found today’s word 🌱" : `Today’s word was ${answer}. Try again tomorrow!`}</p> : <form className="vine-word-form" onSubmit={submitWord}><label htmlFor="vine-word-input">Your guess</label><div><input id="vine-word-input" value={input} onChange={(e) => setInput(e.target.value.replace(/[^a-z]/gi, "").toUpperCase().slice(0, 5))} maxLength={5} autoComplete="off" placeholder="ABCDE" /><button disabled={input.length !== 5 || saving || Boolean(pendingSave)}>Guess</button></div></form>}</>}
        {game === "memory" && <><h2>Memory Garden 🌼</h2><p>Level {memoryLevel} · Tap two cards to find each pair.</p><div className="vine-memory-grid">{deck.map((card) => { const open = flipped.includes(card.id) || matched.includes(card.id); return <button key={card.id} className={open ? "open" : ""} onClick={() => flip(card)} aria-label={open ? card.icon : "Hidden card"} disabled={matched.includes(card.id)}>{open ? card.icon : "✿"}</button>; })}</div>{matched.length === deck.length && deck.length > 0 && <div className="vine-game-result">Garden grown! 🌱 <button disabled={saving || Boolean(pendingSave)} onClick={() => startMemory(Math.min(1000, memoryLevel + 1))}>Next level →</button></div>}<button className="vine-games-subtle" disabled={saving || Boolean(pendingSave)} onClick={() => startMemory(memoryLevel)}>Restart level</button></>}
        {game === "runner" && <><div className="vine-runner-heading"><h2>Vine Runner 🏃</h2><button type="button" className="vine-runner-sound" onClick={toggleRunnerSound} aria-pressed={runnerSoundOn} aria-label={runnerSoundOn ? "Mute Runner sounds" : "Turn on Runner sounds"}>{runnerSoundOn ? "🔊 Sound on" : "🔇 Muted"}</button></div><p>Tap the garden or press Space to jump. Every obstacle is worth 10 points.</p><div className="vine-runner-score">{runner.score} <small>POINTS · BEST {Math.max(progress.runner_best, runner.score)}</small></div><button className="vine-runner-track" data-running={running} onClick={jump} aria-label="Jump"><RunnerScenery /><span className="vine-runner-player" style={{ bottom: `${20 + (runner.jumping ? Math.sin((16 - runner.jumping) / 16 * Math.PI) * 75 : 0)}px` }}>🏃</span><span className="vine-runner-obstacle" style={{ left: `${runner.obstacle}%` }}>🪵</span><span className="vine-runner-ground" /></button>{runner.over ? <div className="vine-game-result">Nice run! You scored {runner.score}. <button disabled={saving || Boolean(pendingSave)} onClick={startRunner}>Play again</button></div> : <p className="vine-runner-hint">Tap anywhere in the garden to jump</p>}</>}
        {game === "merge" && <VineMerge points={points} progress={progress} save={save} saving={saving} pendingSave={pendingSave} />}
        {game === "scramble" && <WordScramble points={points} progress={progress} save={save} saving={saving} pendingSave={pendingSave} />}
        {game === "warfare" && <VineWarfare points={points} progress={progress} save={save} saving={saving} pendingSave={pendingSave} />}
        {game === "garden" && <GardenBuilder points={points} progress={progress} save={save} saving={saving} pendingSave={pendingSave} />}
        {game === "slice" && <FruitSlice points={points} progress={progress} save={save} saving={saving} pendingSave={pendingSave} username={username} />}
        {game === "stack" && <VineStack points={points} progress={progress} save={save} saving={saving} pendingSave={pendingSave} />}
        {game === "hoops" && <VineHoops points={points} progress={progress} save={save} saving={saving} pendingSave={pendingSave} />}
        {game === "blocks" && <VineBlocks points={points} progress={progress} save={save} saving={saving} pendingSave={pendingSave} />}
      </section>}
      {tab === 'solo' && !game && progress && <GamesLeaderboard token={token} revision={leaderboardRevision} />}
    </div>
  </main>;
}
