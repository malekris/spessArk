import './RunnerScenery.css';

const VILLAGE = [
  '🌳', '🏡', '🏪', '🌲', '🏫', '🏢', '🌻', '🏘️',
  '🏨', '🌳', '🏦', '🏥', '🌲', '🏤', '🏰', '🌳',
  '🏭', '🏟️', '🌲', '🗼', '🏠', '🌳', '🏬', '🌻',
];
const FOREGROUND = ['🌱', '🪨', '🌼', '🌾', '🌱', '🌼', '🪨', '🌾'];

export default function RunnerScenery() {
  return <span className="runner-scenery" aria-hidden="true">
    <span className="runner-sun" />
    <span className="runner-clouds runner-scenery-scroll">
      {[0, 1].map((copy) => <span className="runner-scenery-repeat" key={copy}>
        <span className="runner-cloud" /><span className="runner-cloud runner-cloud-small" /><span className="runner-cloud" />
      </span>)}
    </span>
    <span className="runner-hills runner-scenery-scroll">
      {[0, 1].map((copy) => <span className="runner-scenery-repeat" key={copy}><span /><span /><span /></span>)}
    </span>
    <span className="runner-village runner-scenery-scroll">
      {[0, 1].map((copy) => <span className="runner-scenery-repeat" key={copy}>
        {VILLAGE.map((item, index) => <span className={item === '🌻' ? 'runner-small-plant' : undefined} key={index}>{item}</span>)}
      </span>)}
    </span>
    <span className="runner-verge runner-scenery-scroll">
      {[0, 1].map((copy) => <span className="runner-scenery-repeat" key={copy}>
        {FOREGROUND.map((item, index) => <span key={index}>{item}</span>)}
      </span>)}
    </span>
  </span>;
}
