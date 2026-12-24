import { Link } from 'react-router-dom';
import controllerImage from '../../../assets/vine-games-promo.jpg';
import './VineFeedGamesPromo.css';

export default function VineFeedGamesPromo() {
  return (
    <Link className="vine-feed-games-promo" to="/vine/games" aria-label="Explore Vine Games">
      <img className="vine-feed-games-promo-image" src={controllerImage} alt="" loading="lazy" decoding="async" />
      <div className="vine-feed-games-promo-copy">
        <span className="vine-feed-games-promo-label">🌱 Vine · Promotion</span>
        <h2>Your next high score is waiting.</h2>
        <p>Slice, run, shoot or challenge a friend. Your arcade is right here.</p>
        <span className="vine-feed-games-promo-cta">Play Vine Games <span aria-hidden="true">↗</span></span>
      </div>
    </Link>
  );
}
