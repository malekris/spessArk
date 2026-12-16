import './VineGamesVerifiedBadge.css';

export default function VineGamesVerifiedBadge({ player }) {
  const special = ['vine guardian', 'vine_guardian', 'vine news', 'vine_news']
    .includes(String(player.username || '').toLowerCase());
  if (!special && Number(player.is_verified) !== 1) return null;
  return <span className={`vine-games-verified${special ? ' vine-games-verified-special' : ''}`} role="img" aria-label="Verified">✓</span>;
}
