import { Link } from 'react-router-dom';
import controllerImage from '../../../assets/vine-games-promo.jpg';
import { NEW_YEAR_SALE_END_LABEL, isNewYearSaleActive } from '../shop/newYearSale';
import './VineFeedGamesPromo.css';

export default function VineFeedGamesPromo() {
  const saleActive = isNewYearSaleActive();
  return (
    <Link className={`vine-feed-games-promo${saleActive ? ' vine-feed-games-promo-sale' : ''}`} to="/vine/games" aria-label={saleActive ? 'Open the Vine Games New Year Sale' : 'Explore Vine Games'}>
      <img className="vine-feed-games-promo-image" src={controllerImage} alt="" loading="lazy" decoding="async" />
      <div className="vine-feed-games-promo-copy">
        <span className="vine-feed-games-promo-label">{saleActive ? '🎆 Vine Games · New Year Sale' : '🌱 Vine · Promotion'}</span>
        <h2>{saleActive ? 'Power up for half price.' : 'Your next high score is waiting.'}</h2>
        <p>{saleActive ? `Shop every Vine Games item at 50% off through ${NEW_YEAR_SALE_END_LABEL}.` : 'Slice, run, shoot or challenge a friend. Your arcade is right here.'}</p>
        <span className="vine-feed-games-promo-cta">{saleActive ? 'Shop the New Year Sale' : 'Play Vine Games'} <span aria-hidden="true">↗</span></span>
      </div>
      {saleActive && <span className="vine-feed-games-promo-sale-sticker" aria-hidden="true">50%<small>OFF</small></span>}
    </Link>
  );
}
