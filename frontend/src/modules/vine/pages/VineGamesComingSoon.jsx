import { COMING_SOON_GAMES, isSoloGameAvailable } from '../games/gameAvailability';
import { createClientRequestId } from '../../../utils/requestId';
import RunnerScenery from '../games/RunnerScenery';
import VineGamesRank from '../components/VineGamesRank';
import useGamePoints from '../games/useGamePoints';
import VineGamesVerifiedBadge from '../components/VineGamesVerifiedBadge';
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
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
import SpessSurvival from "../games/SpessSurvival";
import { getFruitSliceCheckpoint } from "../games/fruitSliceLevels";
import menuLoop from "../../../../../Looping sound for menu.mp3";
import { NEW_YEAR_SALE_END_LABEL, isNewYearSaleActive, newYearSalePrice } from "../shop/newYearSale";

const API = import.meta.env.VITE_API_BASE || "http://localhost:5001";
const WORDS = ["APPLE", "BLOOM", "BRAVE", "BREAD", "BRICK", "CLOUD", "DANCE", "DREAM", "EARTH", "FIELD", "FLAME", "FRESH", "FRUIT", "GAMES", "GRACE", "GRASS", "GREEN", "GROVE", "HAPPY", "HEART", "HOUSE", "LIGHT", "MANGO", "MUSIC", "OCEAN", "PEACE", "PLANT", "RIVER", "SHINE", "SMILE", "SPACE", "SPARK", "STARS", "STORY", "SWEET", "TABLE", "TIGER", "TRAIN", "WATER", "WORLD"];
const ICONS = ["🌱", "🌻", "🍄", "🍉", "🦋", "🍓", "🌿", "🐝", "🍋", "🌼", "🍃", "🐞"];
const POWERUPS = [
  { id: 'bomb-shield', walletKey: 'bombShield', name: 'Bomb Shield', icon: '🛡️', price: 500, kind: 'FRUIT SLICE · SAFETY', description: 'Absorbs one bomb hit and keeps your run moving.' },
  { id: 'combo-juice', walletKey: 'comboJuice', name: 'Combo Juice', icon: '🧃', price: 700, kind: 'FRUIT SLICE · SCORE BOOST', description: 'Powers up your combo streak for a bigger score run.' },
  { id: 'fruit-magnet', walletKey: 'fruitMagnet', name: 'Fruit Magnet', icon: '🧲', price: 900, kind: 'FRUIT SLICE · COLLECTION', description: 'Pulls nearby fruit toward your slice zone for easier combos.' },
];
const SPECIAL_ITEMS = [
  { id: 'yigas-dagger', walletKey: 'yigasDagger', name: "Yiga's Dagger", icon: '🗡️', price: 10000, kind: 'PLAYER DEDICATION · 30 SECONDS', description: 'Tap its fruit during a run to score 15 points per slice for 30 seconds.' },
  { id: 'onahs-dagger', walletKey: 'onahsDagger', name: "Onah's Dagger", icon: '⚔️', price: 15000, kind: 'PLAYER DEDICATION · 30 SECONDS', description: 'Tap its fruit during a run to score 16 points per slice for 30 seconds.' },
  { id: 'gideons-rain', walletKey: 'gideonsRain', name: "Gideon's Rain", icon: '🌧️', price: 40000, kind: 'PLAYER DEDICATION · 2 USES', description: 'Tap its fruit to clear every item on screen, including bombs, for 15 points each.' },
];
const formatArcadeScore = (score) => Number(score || 0).toLocaleString();
const arcadeAvatarInitial = (entry) => String(entry.display_name || entry.username || '?').trim().charAt(0).toUpperCase() || '?';
const SURVIVAL_ITEMS = [
  { id: 'kayabwexin', name: 'Kayabwexin', icon: '💊', price: 50000, kind: 'SPESS SURVIVAL · ARMOUR', description: 'A strong pill that absorbs three Zex bites after its collectible is tapped.' },
  { id: 'guardianAngel', name: 'Guardian Angel', icon: '👼', price: 60000, kind: 'SPESS SURVIVAL · 30 SECONDS', description: 'A guardian appears and destroys every Zex for 30 seconds, including new arrivals.' },
  { id: 'spessNuke', name: 'Spess Nuke', icon: '☢️', price: 80000, kind: 'SPESS SURVIVAL · 10 SECONDS', description: 'Tap its collectible to wipe every Zex on the map for 10 seconds.' },
];
function VineShopPrice({ price, saleActive }) {
  const currentPrice = saleActive ? newYearSalePrice(price) : price;
  return saleActive ? <><del>VC$ {price.toLocaleString()}</del><span className="vine-shop-sale-current">VC$ {currentPrice.toLocaleString()}</span><em>50% OFF</em></> : <>VC$ {price.toLocaleString()}</>;
}
const dayKey = () => new Date().toISOString().slice(0, 10);
const dailyWord = (day) => WORDS[Math.floor(Date.parse(`${day}T00:00:00Z`) / 86400000) % WORDS.length];
const makeDeck = (level) => ICONS.slice(0, Math.min(3 + Math.floor((level - 1) / 2), ICONS.length)).flatMap((icon, i) => [{ id: `${i}-a`, icon }, { id: `${i}-b`, icon }]).sort(() => Math.random() - .5);
const markGuess = (guess, answer) => {
  const remaining = answer.split("");
  const marks = guess.split("").map((letter, i) => { if (letter === answer[i]) { remaining[i] = null; return "correct"; } return "absent"; });
  guess.split("").forEach((letter, i) => { if (marks[i] === "correct") return; const index = remaining.indexOf(letter); if (index !== -1) { marks[i] = "present"; remaining[index] = null; } });
  return marks;
};

function VineCrateCelebration({ tier }) {
  const particles = Array.from({ length: 34 }, (_, index) => ({
    id: index,
    color: ['#bef264', '#f9a8d4', '#67e8f9', '#facc15', '#c4b5fd'][index % 5],
    x: `${((index * 37) % 96) + 2}%`,
    drift: `${((index * 23) % 180) - 90}px`,
    delay: `${(index % 8) * 45}ms`,
    rotation: `${(index * 29) % 360}deg`,
  }));
  return <div className="vine-crate-celebration" role="status" aria-live="polite">
    <div className="vine-crate-celebration-card"><span aria-hidden="true">🎁✨</span><strong>{tier} crate opened!</strong><small>Your reward is ready.</small></div>
    <div className="vine-crate-confetti" aria-hidden="true">{particles.map((particle) => <i key={particle.id} style={{ '--confetti-x': particle.x, '--confetti-drift': particle.drift, '--confetti-color': particle.color, '--confetti-delay': particle.delay, '--confetti-rotation': particle.rotation }} />)}</div>
  </div>;
}

function GamesLeaderboard({ token, revision }) {
  const [entries, setEntries] = useState([]);
  const [state, setState] = useState("loading");
  const [retry, setRetry] = useState(0);
  const labels = { word: "Vine Word · wins", memory: "Memory Garden · level", runner: "Vine Runner · points", merge: "Vine Merge · points", scramble: "Word Scramble · level", warfare: "Vine Warfare · levels cleared", garden: "Garden Builder · points", slice: "Fruit Slice · journey points", survival: "SPESS Survival · points", stack: "Vine Stack · floors", hoops: "Vine Hoops · points", blocks: "Vine Blocks · points" };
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
    {state === "loading" ? <p className="vine-leaderboard-empty" role="status">Loading scores…</p> : state === "error" ? <p className="vine-leaderboard-empty" role="status">Couldn’t load scores. <button onClick={() => setRetry((value) => value + 1)}>Try again</button></p> : entries.length === 0 ? <p className="vine-leaderboard-empty">No scores yet. Be the first to play! 🌱</p> : <ol className="vine-leaderboard-list">{entries.map((entry, index) => <li key={entry.username}><span className="vine-leaderboard-rank">{index + 1}</span><Link className="vine-leaderboard-player" to={`/vine/u/${encodeURIComponent(entry.username)}`}><span className={`vine-leaderboard-avatar${entry.avatar_url ? '' : ' is-default'}`}>{entry.avatar_url ? <img src={entry.avatar_url.startsWith("http") ? entry.avatar_url : `${API}${entry.avatar_url}`} alt="" /> : <><span aria-hidden="true">🌿</span><strong aria-hidden="true">{arcadeAvatarInitial(entry)}</strong></>}</span><span><span className="vine-games-player-name"><strong>{entry.display_name || entry.username || 'Vine player'}</strong><VineGamesVerifiedBadge player={entry} /><VineGamesRank score={entry.score} /></span><small>@{entry.username}</small></span></Link><span className="vine-leaderboard-score"><strong>{formatArcadeScore(entry.score)}</strong><small>{entry.game === "all" ? "Total arcade points" : labels[entry.game] || "score"}</small></span></li>)}</ol>}
    <p className="vine-leaderboard-note">Points from every game add to your total. Earn a coloured rank badge for every 10,000 points. Visible public accounts only. Scores are player-reported and not yet verified.</p>
  </section>;
}

export default function VineGames() {
  const location = useLocation();
  useEffect(() => {
    document.title = "Vine — Games";
  }, []);
  const [player, setPlayer] = useState(() => getVineUser() || {});
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [game, setGame] = useState("");
  const [menuSoundOn, setMenuSoundOn] = useState(() => {
    try { return localStorage.getItem("vine_menu_sound") !== "off"; } catch { return true; }
  });
  const menuAudio = useRef(null);
  const [comingSoonOpen, setComingSoonOpen] = useState(false);
  const [tab, setTab] = useState(() => { const params = new URLSearchParams(window.location.search); return params.get('shop') === '1' ? 'shop' : params.get('multiplayer') === '1' ? 'multiplayer' : params.get('settings') === '1' ? 'settings' : 'solo'; });
  const [progress, setProgress] = useState(null);
  const [notice, setNotice] = useState("");
  const [showDedicationAnnouncement, setShowDedicationAnnouncement] = useState(false);
  const [recentPlayError, setRecentPlayError] = useState(false);
  const [pendingSave, setPendingSave] = useState(null);
  const [saving, setSaving] = useState(false);
  const [leaderboardRevision, setLeaderboardRevision] = useState(0);
  const [wallet, setWallet] = useState(null);
  const [walletError, setWalletError] = useState(false);
  const [walletRetry, setWalletRetry] = useState(0);
  const [saleClock, setSaleClock] = useState(() => Date.now());
  const [shopBusy, setShopBusy] = useState(false);
  const [shopMessage, setShopMessage] = useState('');
  const [zombixBuying, setZombixBuying] = useState(false);
  const [powerupBusy, setPowerupBusy] = useState('');
  const [specialItemBusy, setSpecialItemBusy] = useState('');
  const [cosmeticBusy, setCosmeticBusy] = useState('');
  const [rewardBusy, setRewardBusy] = useState(0);
  const [rewardsMessage, setRewardsMessage] = useState('');
  const [crateCelebration, setCrateCelebration] = useState(null);
  const knifeRequests = useRef({});
  const knifePending = useRef(false);
  const zombixRequests = useRef({});
  const zombixPending = useRef(false);
  const powerupRequests = useRef({});
  const powerupPending = useRef(false);
  const specialItemRequests = useRef({});
  const specialItemPending = useRef(false);
  const survivalItemRequests = useRef({});
  const survivalItemPending = useRef(false);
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
  useEffect(() => {
    const audio = new Audio(menuLoop);
    audio.loop = true;
    audio.preload = "auto";
    audio.volume = 0.1;
    menuAudio.current = audio;
    return () => {
      audio.pause();
      audio.currentTime = 0;
      menuAudio.current = null;
    };
  }, []);
  useEffect(() => {
    const audio = menuAudio.current;
    if (!audio) return undefined;
    if (menuSoundOn && !game) audio.play().catch(() => {});
    else audio.pause();
    return undefined;
  }, [menuSoundOn, game]);
  useEffect(() => {
    const resumeMenuAudio = () => {
      const audio = menuAudio.current;
      if (menuSoundOn && !game && audio?.paused) audio.play().catch(() => {});
    };
    window.addEventListener('pointerdown', resumeMenuAudio, { passive: true });
    window.addEventListener('keydown', resumeMenuAudio);
    return () => {
      window.removeEventListener('pointerdown', resumeMenuAudio);
      window.removeEventListener('keydown', resumeMenuAudio);
    };
  }, [menuSoundOn, game]);
  useEffect(() => {
    const sounds = runnerSounds.current;
    let played = false;
    let settled = false;
    const playWelcome = () => {
      if (played || settled) return;
      Promise.resolve(sounds.unlock()).then(() => {
        if (played || settled) return;
        played = true;
        sounds.play('arcadeWelcome');
      }).catch(() => {});
    };
    const onFirstGesture = () => playWelcome();
    window.addEventListener('pointerdown', onFirstGesture, { once: true, passive: true });
    window.addEventListener('keydown', onFirstGesture, { once: true });
    playWelcome();
    return () => {
      settled = true;
      window.removeEventListener('pointerdown', onFirstGesture);
      window.removeEventListener('keydown', onFirstGesture);
    };
  }, []);
  const token = localStorage.getItem("vine_token");
  useEffect(() => {
    if (!token) return;
    void fetch(`${API}/api/vine/games/open`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      keepalive: true,
    }).catch(() => {});
  }, [token]);
  const username = player.username || "";
  const points = useGamePoints({ token, username, progress, onSaved: () => setLeaderboardRevision((value) => value + 1) });
  useEffect(() => {
    const timer = window.setInterval(() => setSaleClock(Date.now()), 60000);
    return () => window.clearInterval(timer);
  }, []);
  const saleActive = isNewYearSaleActive(saleClock) && wallet?.newYearSale?.active !== false;
  const shopPrice = (price) => newYearSalePrice(price, saleClock);
  const dedicationAnnouncementKey = username ? `vine_dedication_collection_announcement_v1:${username.toLowerCase()}` : '';
  useEffect(() => {
    if (!dedicationAnnouncementKey) return;
    try { setShowDedicationAnnouncement(localStorage.getItem(dedicationAnnouncementKey) !== 'seen'); } catch { setShowDedicationAnnouncement(true); }
  }, [dedicationAnnouncementKey]);
  const dismissDedicationAnnouncement = () => {
    if (dedicationAnnouncementKey) {
      try { localStorage.setItem(dedicationAnnouncementKey, 'seen'); } catch { /* Keep the announcement dismissed for this visit. */ }
    }
    setShowDedicationAnnouncement(false);
  };
  useEffect(() => {
    const controller = new AbortController();
    setWalletError(false);
    fetch(`${API}/api/vine/games/wallet`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal, cache: 'no-store',
    }).then(async (response) => {
      if (!response.ok) throw new Error('Could not load wallet');
      setWallet(await response.json());
    }).catch((error) => { if (error.name !== 'AbortError') setWalletError(true); });
    return () => controller.abort();
  }, [token, leaderboardRevision, tab, walletRetry]);
  useEffect(() => {
    if (new URLSearchParams(location.search).get('shop') === '1') { setRunning(false); setGame(''); setTab('shop'); }
  }, [location.key, location.search]);
  const openShop = () => { setRunning(false); setGame(''); setTab('shop'); };
  const openSettings = () => { setRunning(false); setGame(''); setTab('settings'); };
  const toggleMenuSound = () => {
    const next = !menuSoundOn;
    setMenuSoundOn(next);
    try { localStorage.setItem('vine_menu_sound', next ? 'on' : 'off'); } catch { /* Keep the preference for this visit. */ }
  };
  const requestKnife = async (action, requestId) => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(`${API}/api/vine/games/shop/super-knife`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, requestId }), signal: controller.signal,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'Could not update your knife.');
      setWallet(data); setWalletError(false); setWalletRetry((value) => value + 1);
      return data;
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('Knife confirmation timed out. Please try again.');
      throw error;
    } finally { window.clearTimeout(timeout); }
  };
  const updateKnife = async (action) => {
    if (shopBusy || knifePending.current) return;
    knifePending.current = true; setShopBusy(true); setShopMessage('');
    const requestId = knifeRequests.current[action] ||= createClientRequestId(`knife-${action}`);
    try {
      await requestKnife(action, requestId);
      delete knifeRequests.current[action];
      setShopMessage(action === 'buy' ? 'Super Knife equipped! Three boosted rounds are ready.' : action === 'equip' ? 'Super Knife equipped. One use starts with your first fruit.' : 'Standard knife equipped.');
    } catch (error) { setShopMessage(error.message || 'Could not reach Vine Shop. Try again.'); }
    finally { knifePending.current = false; setShopBusy(false); }
  };
  const updateCosmetic = async (id, action) => {
    if (cosmeticBusy) return;
    setCosmeticBusy(id);
    try {
      const response = await fetch(`${API}/api/vine/games/shop/cosmetics`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'Could not update cosmetic.');
      setWallet(data);
      setWalletRetry((value) => value + 1);
      setShopMessage('Cosmetic updated.');
    } catch (error) {
      setShopMessage(error.message || 'Could not update cosmetic.');
    } finally { setCosmeticBusy(''); }
  };
  const openRewardCrate = async (milestone) => {
    if (rewardBusy) return;
    setRewardBusy(milestone);
    setRewardsMessage('');
    try {
      const response = await fetch(`${API}/api/vine/games/rewards/open`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ milestone }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'Could not open this crate.');
      setWallet(data);
      setWalletRetry((value) => value + 1);
      runnerSounds.current.unlock();
      runnerSounds.current.play('crateOpen');
      setCrateCelebration(data.openedCrate);
      window.setTimeout(() => setCrateCelebration(null), 2600);
      setRewardsMessage(`${data.openedCrate.tier} crate opened! You received ${data.openedCrate.reward}.`);
    } catch (error) {
      setRewardsMessage(error.message || 'Could not open this crate.');
    } finally { setRewardBusy(0); }
  };
  const updateZombix = async (action) => {
    if (zombixPending.current) throw new Error('Your potion is being updated.');
    zombixPending.current = true;
    const requestId = zombixRequests.current[action] ||= createClientRequestId(`zombix-${action}`);
    try {
      const response = await fetch(`${API}/api/vine/games/shop/zombix`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, requestId }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'Could not update Zombix.');
      setWallet(data); setWalletError(false); setWalletRetry((value) => value + 1);
      delete zombixRequests.current[action];
      return true;
    } finally { zombixPending.current = false; }
  };
  const buyZombix = async () => {
    if (zombixBuying) return;
    setZombixBuying(true);
    try { await updateZombix('buy'); setShopMessage('Zombix loaded: two revives are ready for your next Fruit Slice run.'); }
    catch (error) { setShopMessage(error.message || 'Could not buy Zombix. Please try again.'); }
    finally { setZombixBuying(false); }
  };
  const buyPowerup = async (item) => {
    const product = POWERUPS.find((powerup) => powerup.id === item);
    if (!product || powerupPending.current) return;
    powerupPending.current = true;
    setPowerupBusy(item);
    setShopMessage('');
    const requestId = powerupRequests.current[`buy:${item}`] ||= createClientRequestId(`powerup-buy-${item}`);
    try {
      const response = await fetch(`${API}/api/vine/games/shop/powerup`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ item, requestId }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || `Could not buy ${product.name}.`);
      setWallet(data); setWalletError(false); setWalletRetry((value) => value + 1);
      delete powerupRequests.current[`buy:${item}`];
      setShopMessage(`${product.name} added to your Fruit Slice loadout.`);
    } catch (error) {
      setShopMessage(error.message || `Could not buy ${product.name}. Please try again.`);
    } finally {
      powerupPending.current = false;
      setPowerupBusy('');
    }
  };
  const usePowerup = async (item) => {
    const product = POWERUPS.find((powerup) => powerup.id === item);
    if (!product || powerupPending.current) return null;
    powerupPending.current = true;
    const requestKey = `use:${item}`;
    const requestId = powerupRequests.current[requestKey] ||= createClientRequestId(`powerup-use-${item}`);
    try {
      const response = await fetch(`${API}/api/vine/games/shop/powerup`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'use', item, requestId }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || `Could not activate ${product.name}.`);
      setWallet(data); setWalletError(false); setWalletRetry((value) => value + 1);
      delete powerupRequests.current[requestKey];
      return data;
    } finally {
      powerupPending.current = false;
    }
  };
  const updateSpecialItem = async (item, action = 'buy', explicitRequestId = '') => {
    const product = SPECIAL_ITEMS.find((specialItem) => specialItem.id === item);
    if (!product || specialItemPending.current) return null;
    specialItemPending.current = true;
    if (action === 'buy') setSpecialItemBusy(item);
    const requestKey = `${action}:${item}`;
    const requestId = explicitRequestId || (specialItemRequests.current[requestKey] ||= createClientRequestId(`special-${action}-${item}`));
    try {
      const response = await fetch(`${API}/api/vine/games/shop/special-item`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, item, requestId }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || `Could not ${action} ${product.name}.`);
      setWallet(data); setWalletError(false); setWalletRetry((value) => value + 1);
      delete specialItemRequests.current[requestKey];
      if (action === 'buy') setShopMessage(`${product.name} added to your Fruit Slice loadout.`);
      return data;
    } finally {
      specialItemPending.current = false;
      if (action === 'buy') setSpecialItemBusy('');
    }
  };
  const buySpecialItem = async (item) => {
    try { await updateSpecialItem(item, 'buy'); }
    catch (error) { setShopMessage(error.message || 'Could not add this item. Please try again.'); }
  };
  const updateSurvivalItem = async (item, action = 'buy', explicitRequestId = '') => {
    const product = SURVIVAL_ITEMS.find((survivalItem) => survivalItem.id === item);
    if (!product || survivalItemPending.current) return null;
    survivalItemPending.current = true;
    if (action === 'buy') setSpecialItemBusy(item);
    const requestKey = `${action}:${item}`;
    const requestId = explicitRequestId || (survivalItemRequests.current[requestKey] ||= createClientRequestId(`survival-${action}-${item}`));
    try {
      const response = await fetch(`${API}/api/vine/games/shop/survival-item`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, item, requestId }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || `Could not ${action} ${product.name}.`);
      setWallet(data); setWalletError(false); setWalletRetry((value) => value + 1);
      delete survivalItemRequests.current[requestKey];
      if (action === 'buy') setShopMessage(`${product.name} loaded for SPESS Survival. Its collectible appears in your next eligible run.`);
      return data;
    } finally {
      survivalItemPending.current = false;
      if (action === 'buy') setSpecialItemBusy('');
    }
  };
  const buySurvivalItem = async (item) => {
    try { await updateSurvivalItem(item, 'buy'); }
    catch (error) { setShopMessage(error.message || 'Could not add this SPESS Survival item. Please try again.'); }
  };
  const cashLabel = wallet ? `VC$ ${wallet.balance.toLocaleString()}` : 'VC$ —';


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
  const currentGameLevel = game === 'memory' ? memoryLevel
    : game === 'slice' ? getFruitSliceCheckpoint(progress || {}).level
      : game === 'scramble' ? Number(progress?.scramble_level || 1)
        : game === 'warfare' ? Number(progress?.warfare_cleared || 0) + 1
          : game === 'survival' ? Number(progress?.arcade?.survival?.state?.level || 1)
          : null;
  useEffect(() => {
    if (!game || !token) return undefined;
    const sendHeartbeat = () => fetch(`${API}/api/vine/games/now-playing`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ game, level: currentGameLevel }), keepalive: true,
    }).catch(() => {});
    void sendHeartbeat();
    const interval = window.setInterval(sendHeartbeat, 20000);
    return () => window.clearInterval(interval);
  }, [game, currentGameLevel, token]);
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
  const startSurvival = () => { recordGamePlay('survival'); setGame('survival'); };
  const [recentMultiplayerGame, setRecentMultiplayerGame] = useState(null);
  const openRecentGame = (selected) => {
    if (selected.startsWith('multi-')) {
      setRecentMultiplayerGame(selected.slice(6));
      setGame(''); setTab('multiplayer');
      return;
    }
    if (!isSoloGameAvailable(selected)) return;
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
      <div className={`vine-games-player frame-${wallet?.cosmetics?.equipped?.frame || 'default'}`}>
        <span className="vine-games-player-identity">
          <span className="vine-games-player-avatar">{avatarSrc && !avatarFailed ? <img src={avatarSrc} alt="" onError={() => setAvatarFailed(true)} /> : <span aria-hidden="true">{displayName.charAt(0).toUpperCase()}</span>}</span>
          <span className="vine-games-player-copy"><small>READY, PLAYER</small><strong className={`vine-games-name name-${wallet?.cosmetics?.equipped?.name || 'default'}`}>{displayName}</strong>{username && <span>@{username}</span>}</span>
        </span>
        {playerLevel ? <div className="vine-games-player-level">
          <div className="vine-games-star-line"><span aria-label={`${playerLevel.level} out of 6 stars`}>{Array.from({ length: 6 }, (_, index) => <span key={index} aria-hidden="true" className={index < playerLevel.level ? "earned" : "unearned"}>★</span>)}</span><strong>Level {playerLevel.level}</strong></div>
          <div className="vine-games-level-bar" role="progressbar" aria-label="Progress to next star" aria-valuemin={0} aria-valuemax={100} aria-valuenow={playerLevel.percent}><span style={{ width: `${playerLevel.percent}%` }} /></div>
          <small>{playerLevel.nextThreshold === null ? `${playerLevel.points} points · Max level` : `${playerLevel.points} points · ${playerLevel.remaining} to next star`}</small>
        </div> : <small className="vine-games-player-loading">Loading level…</small>}
        <button type="button" className="vine-games-cash" onClick={openShop} aria-label={`Vine Cash ${cashLabel}. Open Vine Shop`}>
          <span className="vine-games-cash-icon" aria-hidden="true">VC$</span>
          <span><small>{walletError ? 'Balance unavailable' : 'Vine Cash'}</small><strong>{cashLabel}</strong></span>
          <span aria-hidden="true">↗</span>
        </button>
      </div>
    </header>
    <section className="vine-inventory-card" aria-labelledby="vine-inventory-title">
      <div className="vine-inventory-heading"><div><small>YOUR LOADOUT</small><h2 id="vine-inventory-title">Inventory</h2></div><button type="button" onClick={openShop}>Vine Shop <span aria-hidden="true">↗</span></button></div>
      {walletError ? <p className="vine-inventory-loading">Inventory couldn’t load. Refresh the page to try again.</p> : !wallet ? <p className="vine-inventory-loading">Loading your items…</p> : <div className="vine-inventory-stats">
        <div className="vine-inventory-stat"><span aria-hidden="true">🧪</span><div><strong>{wallet.zombix?.remaining || 0}</strong><small>Zombix revives</small><em>Fruit Slice</em></div></div>
        <div className="vine-inventory-stat"><span aria-hidden="true">🔪</span><div><strong>{wallet.superKnife?.remaining || 0}</strong><small>Knife rounds</small><em>{wallet.superKnife?.equipped ? 'Equipped · Fruit Slice' : 'Fruit Slice'}</em></div></div>
        <div className="vine-inventory-stat"><span aria-hidden="true">✨</span><div><strong>{wallet.cosmetics?.owned?.length || 0}</strong><small>Cosmetics</small><em>{Object.values(wallet.cosmetics?.equipped || {}).filter(Boolean).length} equipped</em></div></div>
        <div className="vine-inventory-powerups" aria-label="Fruit Slice power-ups">
          {POWERUPS.map((item) => <div className="vine-inventory-powerup" key={item.id}><span aria-hidden="true">{item.icon}</span><strong>{wallet.powerups?.[item.walletKey] || 0}</strong><small>{item.name}</small></div>)}
        </div>
        <div className="vine-inventory-specials" aria-label="Fruit Slice dedication items">
          {SPECIAL_ITEMS.map((item) => <div className="vine-inventory-special" key={item.id}><span aria-hidden="true">{item.icon}</span><strong>{wallet.specialItems?.[item.walletKey] || 0}</strong><small>{item.name}</small></div>)}
        </div>
        <div className="vine-inventory-specials" aria-label="SPESS Survival items">
          {SURVIVAL_ITEMS.map((item) => <div className="vine-inventory-special" key={item.id}><span aria-hidden="true">{item.icon}</span><strong>{wallet.survivalItems?.[item.id] || 0}</strong><small>{item.name}</small></div>)}
        </div>
      </div>}
    </section>
    <div className={`vine-games-wrap ${tab === 'solo' && !game ? 'vine-games-home' : ''}`}>
      <div className="vine-games-intro">
        <span>YOUR LITTLE ARCADE</span>
        <h1>Welcome to <br />Vine Games<span aria-hidden="true"> 🌿</span></h1>
        <p>Solo games and friendly challenges, all in one corner of Vine.</p>
        <button type="button" className="vine-menu-sound" onClick={toggleMenuSound} aria-pressed={menuSoundOn}>{menuSoundOn ? '🔊 Arcade ambience on' : '🔇 Arcade ambience off'}</button>
        <details className="vine-games-level-info"><summary>How do stars work?</summary><p>Earn 2 progress points per Vine Word win; 1 per completed Memory Garden, Word Scramble, or Vine Warfare level; 1 per 10 Garden Builder points; and 1 for every 100 points in your Runner and Merge best scores. Stars unlock at 5, 15, 35, 65, and 100 progress points.</p></details>
      </div>
      {showDedicationAnnouncement && <section className="vine-games-news" aria-labelledby="vine-dedication-news-title">
        <div className="vine-games-news-heading"><span aria-hidden="true">✨</span><div><small>NEW FOR ARCADE REGULARS</small><h2 id="vine-dedication-news-title">Three dedication items just dropped</h2><p>Load them from Vine Shop before Fruit Slice. Their pickup fruits appear during your run.</p></div><button type="button" className="vine-games-news-close" onClick={dismissDedicationAnnouncement} aria-label="Dismiss new items announcement">✕</button></div>
        <div className="vine-games-news-items">
          <article><span aria-hidden="true">🗡️</span><div><strong>Yiga’s Dagger</strong><small>VC$ 10,000 · 15 points per slice for 30 seconds</small></div></article>
          <article><span aria-hidden="true">⚔️</span><div><strong>Onah’s Dagger</strong><small>VC$ 15,000 · 16 points per slice for 30 seconds</small></div></article>
          <article><span aria-hidden="true">🌧️</span><div><strong>Gideon’s Rain</strong><small>VC$ 40,000 · 2 uses · clears every item for 15 points each</small></div></article>
        </div>
        <div className="vine-games-news-actions"><button type="button" onClick={openShop}>Open Vine Shop ↗</button><button type="button" className="vine-games-news-dismiss" onClick={dismissDedicationAnnouncement}>Got it</button></div>
      </section>}
      <p className="vine-leaderboard-note">Every game contributes to your lifetime arcade points. Scoring actions count during play, including unfinished rounds. Multiplayer adds the scores you earn on your turns.</p>
      <details className="vine-games-level-help"><summary>How leaderboard points work</summary><p>Fruit Slice, Runner, Merge, Hoops, and Blocks add the points you earn during play. Memory Garden adds one point per matched pair. Vine Word adds one point per newly found correct letter position each day. Word Scramble adds one point per letter in a solved word. Warfare adds one point per dodged bullet. Garden Builder adds one point for planting, watering, or growing, and ten for harvesting. Multiplayer adds your match scores. Existing saved progress gives you a starting balance.</p></details>
      {points.status && <p className="vine-leaderboard-note" role="status">{points.status}</p>}
      {(notice || recentPlayError) && <div className="vine-games-notice" role="status">{notice && <div>{notice} <button disabled={saving} onClick={() => pendingSave ? save(pendingSave) : load().then(() => setNotice("")).catch((error) => setNotice(error.message))}>Retry</button></div>}{recentPlayError && <div>Couldn’t add that play to Recent players. Your game can still be played and its progress saved.</div>}</div>}
      <div className="vine-games-tabs" role="tablist" aria-label="Game modes"><button role="tab" aria-selected={tab === 'solo'} onClick={() => { setTab('solo'); setGame(''); }}><span className="vine-tab-icon" aria-hidden="true">🎮</span><span>Solo games</span></button><button role="tab" aria-selected={tab === 'multiplayer'} disabled aria-label="Multiplayer — Coming soon"><span className="vine-tab-icon" aria-hidden="true">👥</span><span>Multiplayer</span><small>Coming soon</small></button><button role="tab" aria-selected={tab === 'recent'} onClick={() => { setRunning(false); setGame(''); setTab('recent'); }}><span className="vine-tab-icon" aria-hidden="true">🟢</span><span>Recent players</span></button><button role="tab" aria-selected={tab === 'shop'} onClick={openShop}><span className="vine-tab-icon" aria-hidden="true">🛍️</span><span>Vine Shop</span></button><button role="tab" aria-selected={tab === 'rewards'} onClick={() => { setRunning(false); setGame(''); setTab('rewards'); }} className="vine-rewards-tab"><span className="vine-tab-icon" aria-hidden="true">🎁</span><span>Vine Rewards</span>{(wallet?.rewards?.unopenedCount || 0) > 0 && <span className="vine-rewards-count" aria-label={`${wallet.rewards.unopenedCount} unopened crates`}>{wallet.rewards.unopenedCount > 99 ? '99+' : wallet.rewards.unopenedCount}</span>}</button><button role="tab" aria-selected={tab === 'settings'} onClick={openSettings}><span className="vine-tab-icon" aria-hidden="true">⚙️</span><span>Settings</span></button></div>
      {tab === 'multiplayer' ? <section className="vine-multiplayer-coming"><span aria-hidden="true">🏹</span><h2>Multiplayer is coming soon</h2><p>We’re tuning the challenges before opening the lobby again.</p></section> : tab === 'recent' ? <VineRecentPlayers token={token} onOpenGame={openRecentGame} /> : tab === 'settings' ? <section className="vine-games-settings" aria-labelledby="vine-games-settings-title"><div className="vine-settings-heading"><span aria-hidden="true">⚙️</span><div><small>ARCADE CONTROLS</small><h2 id="vine-games-settings-title">Settings</h2><p>Shape how Vine Games feels while you browse and play.</p></div></div><section className="vine-settings-section" aria-labelledby="vine-general-settings-title"><div><small>GENERAL</small><h3 id="vine-general-settings-title">General</h3><p>Control the background ambience that plays across the arcade menus, shop, inventory, and rewards.</p></div><button type="button" className="vine-settings-toggle" role="switch" aria-checked={menuSoundOn} onClick={toggleMenuSound}><span><strong>Background ambience</strong><small>{menuSoundOn ? 'Music is playing while you browse' : 'Muted while you browse'}</small></span><b>{menuSoundOn ? 'On' : 'Off'}</b></button></section><section className="vine-settings-coming"><span aria-hidden="true">✨</span><div><strong>More controls are coming</strong><p>Sound effects, reduced motion, and other arcade preferences can live here next.</p></div></section></section> : tab !== 'solo' ? null : !progress ? <p className="vine-games-loading">Loading your games…</p> : !game ? <div className="vine-games-library">
        <h2 className="vine-games-library-title">Play now</h2>
        <div className="vine-games-grid">
        <button className="vine-game-card slice" onClick={() => { recordGamePlay('slice'); setGame('slice'); }}><span>🍉</span><small>SLICE & DODGE</small><strong>Fruit Slice</strong><p>Slice fruit and level up.</p><b>Level {getFruitSliceCheckpoint(progress).level} · Best: {progress.arcade?.slice?.best || 0} →</b></button>
        <button className="vine-game-card memory" onClick={() => startMemory(progress.memory_level)}><span>🌼</span><small>MATCH & GROW</small><strong>Memory Garden</strong><p>Find the pairs and grow through levels.</p><b>Level {progress.memory_level} →</b></button>
        <button className="vine-game-card runner" onClick={startRunner}><span>🏃</span><small>ONE-TAP ARCADE</small><strong>Vine Runner</strong><p>Jump the obstacles and beat your best.</p><b>Best: {progress.runner_best} →</b></button>
        <button className="vine-game-card garden" onClick={() => { recordGamePlay('garden'); setGame('garden'); }}><span>🌱</span><small>PLANT & GROW</small><strong>Garden Builder</strong><p>Grow flowers and earn garden points.</p><b>{progress.arcade?.garden?.best || 0} points →</b></button>
        <button className="vine-game-card survival" onClick={startSurvival}><span>🧟</span><small>MAZE & SURVIVE</small><strong>SPESS Survival</strong><p>Run the maze, hold the line, and clear the Zex.</p><b>Level {progress.arcade?.survival?.state?.level || 1} · Best: {progress.arcade?.survival?.best || 0} →</b></button>
        </div>
        <details className="vine-games-coming-soon" open={comingSoonOpen} onToggle={(event) => setComingSoonOpen(event.currentTarget.open)}>
          <summary>Coming soon <span>{COMING_SOON_GAMES.length} games · {comingSoonOpen ? 'Tap to collapse' : 'Tap to expand'}</span></summary>
          <p>Getting a little more polish. These games will reopen when they’re ready.</p>
          <div className="vine-games-grid">
            {COMING_SOON_GAMES.map((item) => <button type="button" key={item.id} className={`vine-game-card vine-game-coming-soon ${item.id}`} disabled aria-label={`${item.name} — Coming soon`}><span aria-hidden="true">{item.icon}</span><small>IN THE WORKSHOP</small><strong>{item.name}</strong><p>{item.description}</p><b>🔒 Coming soon</b></button>)}
          </div>
        </details>
      </div> : <section className="vine-game-panel">
        <button className="vine-games-back" disabled={saving || Boolean(pendingSave)} onClick={() => { setRunning(false); setGame(""); }}>← All games</button>
        {game === "word" && <><h2>Vine Word 🔤</h2><p>Guess the daily five-letter word in six tries. A new word arrives at midnight UTC.</p><div className="vine-word-board" aria-label="Your guesses">{Array.from({ length: 6 }, (_, row) => { const guess = guesses[row] || ""; const marks = guess ? markGuess(guess, answer) : []; return <div className="vine-word-row" key={row}>{Array.from({ length: 5 }, (_, col) => <span className={`vine-word-tile ${marks[col] || ""}`} key={col}>{guess[col] || ""}</span>)}</div>; })}</div><div className="vine-word-key"><span>🟩 right place</span><span>🟨 in word</span><span>⬜ not in word</span></div>{wordFinished ? <p className="vine-game-result">{won ? "Lovely! You found today’s word 🌱" : `Today’s word was ${answer}. Try again tomorrow!`}</p> : <form className="vine-word-form" onSubmit={submitWord}><label htmlFor="vine-word-input">Your guess</label><div><input id="vine-word-input" value={input} onChange={(e) => setInput(e.target.value.replace(/[^a-z]/gi, "").toUpperCase().slice(0, 5))} maxLength={5} autoComplete="off" placeholder="ABCDE" /><button disabled={input.length !== 5 || saving || Boolean(pendingSave)}>Guess</button></div></form>}</>}
        {game === "memory" && <><h2>Memory Garden 🌼</h2><p>Level {memoryLevel} · Tap two cards to find each pair.</p><div className="vine-memory-grid">{deck.map((card) => { const open = flipped.includes(card.id) || matched.includes(card.id); return <button key={card.id} className={open ? "open" : ""} onClick={() => flip(card)} aria-label={open ? card.icon : "Hidden card"} disabled={matched.includes(card.id)}>{open ? card.icon : "✿"}</button>; })}</div>{matched.length === deck.length && deck.length > 0 && <div className="vine-game-result">Garden grown! 🌱 <button disabled={saving || Boolean(pendingSave)} onClick={() => startMemory(Math.min(1000, memoryLevel + 1))}>Next level →</button></div>}<button className="vine-games-subtle" disabled={saving || Boolean(pendingSave)} onClick={() => startMemory(memoryLevel)}>Restart level</button></>}
        {game === "runner" && <><div className="vine-runner-heading"><h2>Vine Runner 🏃</h2><button type="button" className="vine-runner-sound" onClick={toggleRunnerSound} aria-pressed={runnerSoundOn} aria-label={runnerSoundOn ? "Mute Runner sounds" : "Turn on Runner sounds"}>{runnerSoundOn ? "🔊 Sound on" : "🔇 Muted"}</button></div><p>Tap the garden or press Space to jump. Every obstacle is worth 10 points.</p><div className="vine-runner-score">{runner.score} <small>POINTS · BEST {Math.max(progress.runner_best, runner.score)}</small></div><button className="vine-runner-track" data-running={running} onClick={jump} aria-label="Jump"><RunnerScenery /><span className="vine-runner-player" style={{ bottom: `${20 + (runner.jumping ? Math.sin((16 - runner.jumping) / 16 * Math.PI) * 75 : 0)}px` }}>🏃</span><span className="vine-runner-obstacle" style={{ left: `${runner.obstacle}%` }}>🪵</span><span className="vine-runner-ground" /></button>{runner.over ? <div className="vine-game-result">Nice run! You scored {runner.score}. <button disabled={saving || Boolean(pendingSave)} onClick={startRunner}>Play again</button></div> : <p className="vine-runner-hint">Tap anywhere in the garden to jump</p>}</>}
        {game === "merge" && <VineMerge points={points} progress={progress} save={save} saving={saving} pendingSave={pendingSave} />}
        {game === "scramble" && <WordScramble points={points} progress={progress} save={save} saving={saving} pendingSave={pendingSave} />}
        {game === "warfare" && <VineWarfare points={points} progress={progress} save={save} saving={saving} pendingSave={pendingSave} />}
        {game === "garden" && <GardenBuilder points={points} progress={progress} save={save} saving={saving} pendingSave={pendingSave} />}
        {game === "survival" && <SpessSurvival progress={progress} save={save} saving={saving} pendingSave={pendingSave} points={points} survivalItems={wallet?.survivalItems || {}} onUseSurvivalItem={async (item) => { const key = `use:${item}`; const requestId = survivalItemRequests.current[key] ||= createClientRequestId(`survival-use-${item}`); const data = await updateSurvivalItem(item, 'use', requestId); if (!data?.usedSurvivalItem) throw new Error('Could not activate this SPESS Survival item.'); return data; }} />}
        {game === "slice" && <FruitSlice points={points} progress={progress} save={save} saving={saving} pendingSave={pendingSave} username={username} sliceTrail={wallet?.cosmetics?.equipped?.trail || ''} superKnife={Boolean(wallet?.superKnife?.equipped)} knifeRemaining={wallet?.superKnife?.remaining || 0} onConsumeKnife={async (roundId) => Boolean((await requestKnife('consume', roundId)).knifeRound?.active)} zombixRemaining={wallet?.zombix?.remaining || 0} onRevive={() => updateZombix('revive')} onPrepareZombix={openShop} specialItems={wallet?.specialItems || {}} onUseSpecialItem={async (item) => { const key = `use:${item}`; const requestId = specialItemRequests.current[key] ||= createClientRequestId(`special-use-${item}`); const data = await updateSpecialItem(item, 'use', requestId); if (!data?.usedSpecialItem) throw new Error('Could not activate this item. Please try again.'); return data; }} powerups={wallet?.powerups || {}} onUsePowerup={usePowerup} onExitGame={() => { setRunning(false); setGame(''); }} />}
        {game === "stack" && <VineStack points={points} progress={progress} save={save} saving={saving} pendingSave={pendingSave} />}
        {game === "hoops" && <VineHoops points={points} progress={progress} save={save} saving={saving} pendingSave={pendingSave} />}
        {game === "blocks" && <VineBlocks points={points} progress={progress} save={save} saving={saving} pendingSave={pendingSave} />}
      </section>}
      {tab === 'shop' && <section className="vine-games-shop" aria-labelledby="vine-shop-title">
        <div className="vine-shop-heading"><span className="vine-shop-icon" aria-hidden="true">🛍️</span><div><h2 id="vine-shop-title">Vine Shop</h2><p>Your play earns a little more.</p></div></div>
        <section className="vine-shop-guide" aria-labelledby="vine-shop-guide-title">
          <div className="vine-shop-guide-heading"><span aria-hidden="true">💡</span><div><small>QUICK START</small><h3 id="vine-shop-guide-title">How to use the Vine Shop</h3></div></div>
          <ol>
            <li><span aria-hidden="true">1</span><div><strong>Earn Vine Cash</strong><p>Every 10 lifetime arcade points gives you VC$10. Your balance is shown below and on your player card.</p></div></li>
            <li><span aria-hidden="true">2</span><div><strong>Choose an item</strong><p>Read the card, check the price, then tap its <b>Buy</b> button. Purchases are added to your Inventory automatically.</p></div></li>
            <li><span aria-hidden="true">3</span><div><strong>Load up before playing</strong><p>Consumables such as Zombix, power-ups, and SPESS Survival items must be purchased before you enter a game.</p></div></li>
            <li><span aria-hidden="true">4</span><div><strong>Use your collectible in-game</strong><p>Fruit Slice items appear as tappable fruits. SPESS Survival items appear as collectibles from Level 5. Tap one to activate it.</p></div></li>
          </ol>
          <p className="vine-shop-guide-footnote">Frames, name effects, and trails are cosmetics. Buy them here, then equip them from their card.</p>
        </section>
        <div className="vine-shop-balance"><span>Your Vine Cash</span><strong>{cashLabel}</strong><small>Every 10 lifetime leaderboard points earns VC$10.</small></div>
        {saleActive && <section className="vine-shop-sale-banner" aria-label="New Year Sale"><span className="vine-shop-sale-burst" aria-hidden="true">🎆</span><div><small>NEW YEAR SALE · LIMITED DROP</small><h3>Power up for half price</h3><p>Every Vine Shop item is 50% off through {NEW_YEAR_SALE_END_LABEL}.</p></div><strong>50%<small>OFF</small></strong></section>}
        {walletError ? <p role="status">Couldn’t load your balance. <button type="button" onClick={() => setWalletRetry((value) => value + 1)}>Retry</button></p> : !wallet ? <p role="status">Loading Vine Cash…</p> : <p>{wallet.score.toLocaleString()} saved arcade points · {10 - wallet.score % 10} points to your next VC$10.</p>}
        <div className="vine-shop-cosmetic-heading"><h3>In Game Items</h3></div>
        <div className="vine-shop-products">
        <article className="vine-shop-item">
          <div className="vine-shop-item-art" aria-hidden="true">🔪<span>×2 · 3 USES</span></div>
          <div className="vine-shop-item-copy"><small>FRUIT SLICE · 3-ROUND BOOST</small><h3>Super Knife</h3><p>Double slice points for three rounds. One use starts with your first fruit; Zombix revives keep the same boost.</p><strong className="vine-shop-item-price"><VineShopPrice price={3000} saleActive={saleActive} /></strong><span className="vine-shop-knife-uses">{wallet?.superKnife?.remaining || 0} / 3 rounds remaining</span></div>
          <button type="button" className="vine-shop-buy" disabled={shopBusy || !wallet || walletError || (!wallet.superKnife?.owned && wallet.balance < shopPrice(3000))} onClick={() => updateKnife(!wallet.superKnife?.owned ? 'buy' : wallet.superKnife.equipped ? 'unequip' : 'equip')}>
            {shopBusy ? 'Saving…' : !wallet?.superKnife?.owned ? 'Buy & equip' : wallet.superKnife.equipped ? '✓ Equipped · Unequip' : 'Equip Super Knife'}
          </button>
          {wallet && !wallet.superKnife?.owned && wallet.balance < shopPrice(3000) && <small className="vine-shop-item-shortfall">Earn VC$ {(shopPrice(3000) - wallet.balance).toLocaleString()} more to unlock.</small>}
        </article>
        <article className="vine-shop-item vine-shop-zombix">
          <div className="vine-shop-item-art" aria-hidden="true">🧪<span>2 LIVES</span></div>
          <div className="vine-shop-item-copy"><small>FRUIT SLICE · PRE-RUN LOADOUT</small><h3>Zombix</h3><p>Load two revives before you start Fruit Slice. Revives keep your score; timed runs get 15 extra seconds. Purchases are disabled during a run.</p><strong className="vine-shop-item-price"><VineShopPrice price={1500} saleActive={saleActive} /></strong><span className="vine-shop-zombix-uses">{wallet?.zombix?.remaining || 0} / 2 revives loaded</span></div>
          <button type="button" className="vine-shop-buy" disabled={shopBusy || zombixBuying || !wallet || walletError || wallet.zombix?.remaining > 0 || wallet.balance < shopPrice(1500)} onClick={buyZombix}>{zombixBuying ? 'Loading…' : wallet?.zombix?.remaining > 0 ? `${wallet.zombix.remaining} revives loaded` : 'Load Zombix · 2 revives'}</button>
          {wallet && !wallet.zombix?.remaining && wallet.balance < shopPrice(1500) && <small className="vine-shop-item-shortfall">Earn VC$ {(shopPrice(1500) - wallet.balance).toLocaleString()} more to unlock.</small>}
        </article>
        </div>
        <div className="vine-shop-cosmetic-heading vine-shop-powerup-heading"><h3>Fruit Slice power-ups</h3><p>Load these before you start a run. Each purchase adds one use to your inventory.</p></div>
        <div className="vine-shop-products vine-shop-powerups">
          {POWERUPS.map((item) => {
            const count = wallet?.powerups?.[item.walletKey] || 0;
            const currentPrice = shopPrice(item.price);
            const canBuy = wallet && !walletError && wallet.balance >= currentPrice;
            return <article className={`vine-shop-item vine-shop-powerup vine-shop-powerup-${item.id}`} key={item.id}>
              <div className="vine-shop-item-art" aria-hidden="true">{item.icon}<span>1 USE</span></div>
              <div className="vine-shop-item-copy"><small>{item.kind}</small><h3>{item.name}</h3><p>{item.description}</p><strong className="vine-shop-item-price"><VineShopPrice price={item.price} saleActive={saleActive} /></strong><span className="vine-shop-powerup-uses">{count} in inventory</span></div>
              <button type="button" className="vine-shop-buy" disabled={!canBuy || Boolean(powerupBusy)} onClick={() => buyPowerup(item.id)}>{powerupBusy === item.id ? 'Adding…' : `Buy ${item.name}`}</button>
              {wallet && !canBuy && wallet.balance < currentPrice && <small className="vine-shop-item-shortfall">Earn VC$ {(currentPrice - wallet.balance).toLocaleString()} more to unlock.</small>}
            </article>;
          })}
        </div>
        <div className="vine-shop-cosmetic-heading vine-shop-special-heading"><h3>Dedication collection</h3><p>Special items for the players already grinding the Vine Arcade. Each one appears as a tappable fruit during Fruit Slice.</p></div>
        <div className="vine-shop-products vine-shop-specials">
          {SPECIAL_ITEMS.map((item) => {
            const count = wallet?.specialItems?.[item.walletKey] || 0;
            const currentPrice = shopPrice(item.price);
            const canBuy = wallet && !walletError && wallet.balance >= currentPrice;
            return <article className={`vine-shop-item vine-shop-special vine-shop-special-${item.id}`} key={item.id}>
              <div className="vine-shop-item-art" aria-hidden="true">{item.icon}<span>{item.id === 'gideons-rain' ? '2 USES' : '1 USE'}</span></div>
              <div className="vine-shop-item-copy"><small>{item.kind}</small><h3>{item.name}</h3><p>{item.description}</p><strong className="vine-shop-item-price"><VineShopPrice price={item.price} saleActive={saleActive} /></strong><span className="vine-shop-special-uses">{count} in inventory</span></div>
              <button type="button" className="vine-shop-buy" disabled={!canBuy || Boolean(specialItemBusy)} onClick={() => buySpecialItem(item.id)}>{specialItemBusy === item.id ? 'Adding…' : `Buy ${item.name}`}</button>
              {wallet && !canBuy && wallet.balance < currentPrice && <small className="vine-shop-item-shortfall">Earn VC$ {(currentPrice - wallet.balance).toLocaleString()} more to unlock.</small>}
            </article>;
          })}
        </div>
        <div className="vine-shop-cosmetic-heading vine-shop-special-heading"><h3>SPESS Survival loadout</h3><p>Unlocks after Survival Level 5. Each purchase becomes a collectible in your next eligible run.</p></div>
        <div className="vine-shop-products vine-shop-specials vine-shop-survival-items">
          {SURVIVAL_ITEMS.map((item) => {
            const count = wallet?.survivalItems?.[item.id] || 0;
            const unlocked = Boolean(wallet?.survival?.unlocked);
            const currentPrice = shopPrice(item.price);
            const canBuy = unlocked && wallet && !walletError && wallet.balance >= currentPrice;
            return <article className={`vine-shop-item vine-shop-special vine-shop-survival-item vine-shop-survival-${item.id}`} key={item.id}>
              <div className="vine-shop-item-art" aria-hidden="true">{item.icon}<span>1 COLLECTIBLE</span></div>
              <div className="vine-shop-item-copy"><small>{item.kind}</small><h3>{item.name}</h3><p>{item.description}</p><strong className="vine-shop-item-price"><VineShopPrice price={item.price} saleActive={saleActive} /></strong><span className="vine-shop-special-uses">{count} in inventory</span></div>
              <button type="button" className="vine-shop-buy" disabled={!canBuy || Boolean(specialItemBusy)} onClick={() => buySurvivalItem(item.id)}>{!unlocked ? 'Unlock at Level 5' : specialItemBusy === item.id ? 'Adding…' : `Buy ${item.name}`}</button>
              {unlocked && wallet && !canBuy && wallet.balance < currentPrice && <small className="vine-shop-item-shortfall">Earn VC$ {(currentPrice - wallet.balance).toLocaleString()} more to unlock.</small>}
            </article>;
          })}
        </div>
        <div className="vine-shop-cosmetic-heading"><h3>Cosmetics</h3><p>Player frames, name effects, and Fruit Slice trails.</p></div>
        <div className="vine-shop-products vine-shop-cosmetics">
          {[
            { id: 'frame-neon', slot: 'frame', name: 'Neon Vine Frame', icon: '🌿', price: 1200, kind: 'PLAYER FRAME' },
            { id: 'frame-chrome', slot: 'frame', name: 'Chrome Frame', icon: '🪞', price: 1800, kind: 'PLAYER FRAME' },
            { id: 'name-glow', slot: 'name', name: 'Arcade Glow', icon: '✨', price: 1000, kind: 'NAME EFFECT' },
            { id: 'name-prism', slot: 'name', name: 'Prism Name', icon: '💠', price: 1600, kind: 'NAME EFFECT' },
            { id: 'trail-leaf', slot: 'trail', name: 'Leaf Trail', icon: '🍃', price: 900, kind: 'FRUIT SLICE TRAIL' },
            { id: 'trail-neon', slot: 'trail', name: 'Neon Trail', icon: '💫', price: 1400, kind: 'FRUIT SLICE TRAIL' },
          ].map((item) => {
            const owned = wallet?.cosmetics?.owned?.includes(item.id);
            const active = wallet?.cosmetics?.equipped?.[item.slot] === item.id;
            const currentPrice = shopPrice(item.price);
            return <article className="vine-shop-item vine-shop-cosmetic" key={item.id}>
              <div className="vine-shop-item-art" aria-hidden="true">{item.icon}</div>
              <div className="vine-shop-item-copy"><small>{item.kind}</small><h3>{item.name}</h3><p>Personalize your Vine Games look.</p><strong className="vine-shop-item-price">{owned ? 'Owned' : <VineShopPrice price={item.price} saleActive={saleActive} />}</strong></div>
              <button type="button" className="vine-shop-buy" disabled={!wallet || walletError || Boolean(cosmeticBusy) || (!owned && wallet.balance < currentPrice)} onClick={() => updateCosmetic(item.id, owned ? active ? 'unequip' : 'equip' : 'buy')}>{cosmeticBusy === item.id ? 'Saving…' : active ? '✓ Equipped · Remove' : owned ? 'Equip' : 'Buy cosmetic'}</button>
            </article>;
          })}
        </div>
        {shopMessage && <p role="status">{shopMessage}</p>}
      </section>}
      {tab === 'rewards' && <section className="vine-games-shop vine-rewards-panel" aria-labelledby="vine-rewards-title">
        <div className="vine-shop-heading"><span className="vine-shop-icon" aria-hidden="true">🎁</span><div><h2 id="vine-rewards-title">Vine Rewards</h2><p>Milestone crates for your lifetime arcade grind.</p></div></div>
        <div className="vine-rewards-summary"><strong>{wallet?.rewards?.unopenedCount || 0}</strong><span>unopened crates</span><small>Every 10,000 lifetime points unlocks a crate with VC$ 10,000 plus game items. Cash goes straight into your Vine Cash balance.</small></div>
        {walletError ? <p role="status">Couldn’t load your rewards. <button type="button" onClick={() => setWalletRetry((value) => value + 1)}>Retry</button></p> : !wallet ? <p role="status">Loading Vine Rewards…</p> : wallet.rewards?.crates?.length ? <div className="vine-rewards-grid">{wallet.rewards.crates.map((crate) => {
          const reward = crate.milestone === 10000 ? 'VC$ 10,000 + Zombix · 2 revives' : crate.milestone === 20000 ? 'VC$ 10,000 + Super Knife · 3 boosted rounds' : 'VC$ 10,000 + Zombix · 2 revives + Super Knife · 3 boosted rounds';
          return <article className={`vine-reward-crate tier-${crate.tier.toLowerCase()} is-unopened`} key={crate.milestone}>
            <div className="vine-reward-crate-art" aria-hidden="true">🎁</div>
            <div className="vine-reward-crate-copy"><small>{crate.tier.toUpperCase()} CRATE</small><h3>{crate.milestone.toLocaleString()} points</h3><p>Contains: {reward}</p></div>
            <button type="button" className="vine-shop-buy" disabled={Boolean(rewardBusy)} onClick={() => openRewardCrate(crate.milestone)}>{rewardBusy === crate.milestone ? 'Opening…' : 'Open crate'}</button>
          </article>;
        })}</div> : <p className="vine-rewards-empty">{wallet.score < 10000 ? `Your first crate unlocks at 10,000 lifetime points. ${Math.max(0, 10000 - wallet.score).toLocaleString()} points to go. 🌱` : `All crates opened. Your next crate unlocks at ${wallet.rewards?.nextMilestone?.toLocaleString() || 'the next'} lifetime points. Keep playing! 🌱`}</p>}
        {rewardsMessage && <p className="vine-rewards-message" role="status">{rewardsMessage}</p>}
      </section>}
      {crateCelebration && <VineCrateCelebration tier={crateCelebration.tier} />}
      {tab === 'solo' && !game && progress && <GamesLeaderboard token={token} revision={leaderboardRevision} />}
    </div>
  </main>;
}
