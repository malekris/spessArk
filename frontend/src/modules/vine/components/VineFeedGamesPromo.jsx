import { Link } from 'react-router-dom';
import feedImage from '../../../assets/vine-splash-feed.jpg';
import communityImage from '../../../assets/vine-splash-community.jpg';
import conversationImage from '../../../assets/vine-splash-chat.jpg';
import { NEW_YEAR_SALE_END_LABEL, isNewYearSaleActive } from '../shop/newYearSale';
import './VineFeedGamesPromo.css';

const controllerImage = '/vine-arcade-promo.svg';

const OTHER_PROMOS = [
  { key: 'community', image: communityImage, target: '/vine/communities', label: '🫶 Vine · Communities', title: 'Find your people on Vine.', copy: 'Learn, share, and grow with communities built around what matters to you.', cta: 'Explore Communities' },
  { key: 'conversations', image: conversationImage, target: '/vine/dms', label: '💬 Vine · Conversations', title: 'Keep the conversation going.', copy: 'Send a quick hello or have a proper catch-up with someone from your Vine circle.', cta: 'Open Conversations' },
  { key: 'feed', image: feedImage, target: '/vine/feed', label: '🌿 Vine · Your feed', title: 'There is always more to discover.', copy: 'Catch fresh stories, shared moments, and voices from your Vine community.', cta: 'Explore the Feed' },
];

export default function VineFeedGamesPromo({ promoIndex = 0 }) {
  const saleActive = isNewYearSaleActive();
  const isGamesPromo = promoIndex % 2 === 0;
  const promo = isGamesPromo
    ? { key: 'games', image: controllerImage, target: '/vine/games', label: '🌱 Vine · Promotion', title: 'Your next high score is waiting.', copy: 'Slice, run, shoot or challenge a friend. Your arcade is right here.', cta: 'Play Vine Games' }
    : OTHER_PROMOS[Math.floor(promoIndex / 2) % OTHER_PROMOS.length];
  const salePromo = isGamesPromo && saleActive;
  return (
    <Link className={`vine-feed-games-promo vine-feed-games-promo-${promo.key}${salePromo ? ' vine-feed-games-promo-sale' : ''}`} to={salePromo ? '/vine/games?shop=1' : promo.target} aria-label={salePromo ? 'Open the Vine Games New Year Sale' : promo.title}>
      <img className="vine-feed-games-promo-image" src={promo.image} alt="" loading="lazy" decoding="async" />
      <div className="vine-feed-games-promo-copy">
        <span className="vine-feed-games-promo-label">{salePromo ? '🎆 Vine Games · New Year Sale' : promo.label}</span>
        <h2>{salePromo ? 'Power up for half price.' : promo.title}</h2>
        <p>{salePromo ? `Shop every Vine Games item at 50% off through ${NEW_YEAR_SALE_END_LABEL}.` : promo.copy}</p>
        <span className="vine-feed-games-promo-cta">{salePromo ? 'Shop the New Year Sale' : promo.cta} <span aria-hidden="true">↗</span></span>
      </div>
      {salePromo && <span className="vine-feed-games-promo-sale-sticker" aria-hidden="true">50%<small>OFF</small></span>}
    </Link>
  );
}
