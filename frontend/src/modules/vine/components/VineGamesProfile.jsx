import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import "./VineGamesProfile.css";

const API = import.meta.env.VITE_API_BASE || "http://localhost:5001";
export default function VineGamesProfile() {
  const [progress, setProgress] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`${API}/api/vine/games/progress`, { headers: { Authorization: `Bearer ${localStorage.getItem("vine_token") || ""}` }, signal: controller.signal })
      .then((response) => response.ok ? response.json() : null).then(setProgress).catch(() => {});
    return () => controller.abort();
  }, []);
  return <section className="vine-games-profile" aria-label="Your Vine Games">
    <div><span>YOUR ARCADE</span><h3>Vine Games 🌱</h3><p>Pick up where you left off.</p></div>
    {progress && <div className="vine-games-profile-stats"><span><b>{progress.word_wins}</b> word wins</span><span><b>{progress.memory_level}</b> memory level</span><span><b>{progress.runner_best}</b> runner best</span><span><b>{progress.merge_best || 0}</b> merge best</span><span><b>{progress.scramble_level || 1}</b> scramble level</span><span><b>{progress.warfare_cleared || 0}</b> warfare levels</span><span><b>{progress.arcade?.garden?.best || 0}</b> garden points</span><span><b>{progress.arcade?.slice?.best || 0}</b> slice best</span><span><b>{progress.arcade?.survival?.best || 0}</b> SPESS Survival best</span><span><b>{progress.arcade?.stack?.best || 0}</b> stack floors</span><span><b>{progress.arcade?.hoops?.best || 0}</b> hoops best</span><span><b>{progress.arcade?.blocks?.best || 0}</b> blocks best</span></div>}
    <Link to="/vine/games">Play games →</Link>
  </section>;
}
