import { useEffect, useRef, useState } from 'react';

const API = import.meta.env.VITE_API_BASE || 'http://localhost:5001';

export default function useGamePoints({ token, username, progress, onSaved }) {
  const key = `vine_arcade_pending:${username}:`;
  const [pending] = useState(() => {
    const restored = {};
    try {
      for (const storedKey of Object.keys(localStorage)) {
        if (!storedKey.startsWith(key)) continue;
        const id = storedKey.slice(key.length);
        const points = Number(localStorage.getItem(storedKey));
        if (/^[a-z0-9:_-]+$/i.test(id) && Number.isSafeInteger(points) && points >= 0) restored[id] = points;
      }
    } catch { /* Start with an in-memory queue when storage is unavailable. */ }
    return restored;
  });
  const session = useRef(crypto.randomUUID());
  const sessionPoints = useRef({});
  const baseline = useRef(null);
  if (progress && baseline.current === null) baseline.current = { ...progress.game_totals };
  const [earned, setEarned] = useState({});
  const [status, setStatus] = useState('');
  const flushRef = useRef(() => {});
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;

  useEffect(() => {
    if (!progress) return undefined;
    let active = true;
    let saving = false;
    const flush = async () => {
      if (saving) return;
      const sessions = Object.entries(pending).slice(0, 100).map(([key, points]) => { const [game, ...parts] = key.split(':'); return { game, id: parts.join(':'), points }; });
      if (!sessions.length) return;
      saving = true;
      if (active) setStatus('Saving points…');
      try {
        const response = await fetch(`${API}/api/vine/games/points`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessions }),
          keepalive: true,
        });
        if (!response.ok) throw new Error('Save failed');
        for (const item of sessions) {
          if (pending[item.game + ':' + item.id] === item.points) {
            delete pending[item.game + ':' + item.id];
            try {
              if (Number(localStorage.getItem(key + item.game + ':' + item.id)) === item.points) localStorage.removeItem(key + item.game + ':' + item.id);
            } catch { /* Retrying a stored session is safe. */ }
          }
        }
        if (active) {
          setStatus(Object.keys(pending).length ? 'Saving points…' : 'Points saved');
          onSavedRef.current?.();
        }
      } catch {
        if (active) setStatus('Points awaiting sync. Retrying automatically.');
      } finally {
        saving = false;
      }
    };
    flushRef.current = flush;
    const timer = setInterval(flush, 5000);
    const onHidden = () => { if (document.visibilityState === 'hidden') void flush(); };
    window.addEventListener('online', flush);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onHidden);
    void flush();
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('online', flush);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onHidden);
      void flush();
    };
  }, [key, pending, token, Boolean(progress)]);

  const add = (game, points, eventId) => {
    if (!Number.isFinite(points) || points <= 0) return;
    const id = eventId || session.current;
    const entry = game + ':' + id;
    const previous = sessionPoints.current[entry] ?? pending[entry] ?? 0;
    const next = eventId ? Math.max(previous, points) : previous + points;
    const gained = next - previous;
    if (!gained) return;
    sessionPoints.current[entry] = next;
    pending[entry] = next;
    try { localStorage.setItem(key + entry, String(next)); } catch { /* Keep unsaved points in memory. */ }
    setEarned((value) => ({ ...value, [game]: (value[game] || 0) + gained }));
    setStatus('Saving points…');
  };
  const totalFor = (game) => Number(baseline.current?.[game] || 0) + (earned[game] || 0);
  return { totalFor, add, flush: () => flushRef.current(), status };
}
