export const COMING_SOON_GAMES = [
  { id: 'hoops', name: 'Vine Hoops', icon: '🏀', description: 'Time your shots and chase a new best.' },
  { id: 'blocks', name: 'Vine Blocks', icon: '🧩', description: 'Place shapes and clear the board.' },
  { id: 'stack', name: 'Vine Stack', icon: '🧱', description: 'Time your drops and build a tower.' },
  { id: 'warfare', name: 'Vine Warfare', icon: '🎯', description: 'Dodge shots and survive the challenge.' },
  { id: 'scramble', name: 'Word Scramble', icon: '🔠', description: 'Untangle words and unlock levels.' },
  { id: 'merge', name: 'Vine Merge', icon: '🍃', description: 'Match tiles and grow your score.' },
  { id: 'word', name: 'Vine Word', icon: '🔤', description: 'Six tries. One five-letter word.' },
];

export const isSoloGameAvailable = (game) => ['memory', 'runner', 'garden', 'slice', 'survival'].includes(game);
