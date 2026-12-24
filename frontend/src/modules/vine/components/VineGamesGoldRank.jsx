import './VineGamesGoldRank.css';

export default function VineGamesGoldRank({ score }) {
  const total = Number(score);
  if (!Number.isFinite(total) || total < 10000) return null;
  const rank = Math.floor(total / 10000);
  const label = `Gold rank ${rank.toLocaleString()} · ${(rank * 10000).toLocaleString()} arcade points reached`;
  return <span className="vine-games-gold-rank" role="img" aria-label={label} title={label}>{rank}</span>;
}
