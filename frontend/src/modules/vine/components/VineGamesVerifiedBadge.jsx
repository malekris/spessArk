import './VineGamesVerifiedBadge.css';
import VineVerificationBadge from './VineVerificationBadge';

export default function VineGamesVerifiedBadge({ player }) {
  const special = ['vine guardian', 'vine_guardian', 'vine news', 'vine_news']
    .includes(String(player.username || '').toLowerCase());
  const arcade =
    ['vine arcade', 'vine_arcade'].includes(String(player.username || '').toLowerCase()) ||
    String(player.display_name || '').toLowerCase() === 'vine arcade' ||
    String(player.badge_type || '').toLowerCase() === 'arcade';
  if (!special && !arcade && Number(player.is_verified) !== 1) return null;
  return (
    <VineVerificationBadge
      variant={arcade ? 'arcade' : special ? 'guardian' : 'verified'}
      size={16}
      label={arcade ? 'Vine Arcade verified' : 'Verified'}
    />
  );
}
