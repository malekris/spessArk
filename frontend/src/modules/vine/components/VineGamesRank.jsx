import './VineGamesRank.css';

export default function VineGamesRank({ score }) {
  const total = Number(score);
  if (!Number.isFinite(total) || total < 10000) return null;
  const rank = Math.floor(total / 10000);
  const colours = ['emerald', 'gold', 'neon', 'pink', 'blue', 'red', 'cyan'];
  const colour = colours[(rank - 1) % colours.length];
  const label = `${colour[0].toUpperCase() + colour.slice(1)} rank ${rank.toLocaleString()} · ${(rank * 10000).toLocaleString()} arcade points reached`;
  return <span className={`vine-games-rank-badge vine-games-rank-${colour}`} role="img" aria-label={label} title={label}>{rank}</span>;
}
