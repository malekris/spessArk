import { randomInt } from 'node:crypto';

const WORDS = ['APPLE', 'BLOOM', 'BRAVE', 'CLOUD', 'DANCE', 'DREAM', 'EARTH', 'FRUIT', 'GRACE', 'GREEN', 'HEART', 'LIGHT', 'MANGO', 'MUSIC', 'PLANT', 'RIVER', 'SMILE', 'SPARK', 'STORY', 'WATER'];
export const MULTIPLAYER_GAMES = ['archery', 'penalty', 'word'];
export function newMatch(game, players) {
  if (!MULTIPLAYER_GAMES.includes(game) || players.length !== 2 || players[0] === players[1]) throw new Error('Invalid match');
  const word = WORDS[randomInt(WORDS.length)];
  const state = { game, players, turn: players[0], scores: [0, 0], round: 1, status: 'playing', wind: randomInt(-1, 2), word, guesses: {}, shot: null, history: [] };
  if (game === 'archery') Object.assign(state, { rulesVersion: 2, setScores: [0, 0], setWins: [0, 0], setResults: [], arrowsThisTurn: 0, distance: 50, wind: randomInt(-2, 3) });
  return state;
}

export function scoreArcheryShot(x, y, wind, distance) {
  const landingX = Math.round((x + wind * .08 * distance / 50) * 10000) / 10000;
  const landingY = Math.round(y * 10000) / 10000;
  const radius = Math.hypot(landingX, landingY);
  return { x: landingX, y: landingY, points: radius > 1 ? 0 : Math.max(1, 10 - Math.floor(radius * 10)) };
}
export function publicMatch(state, viewer) {
  const { word, guesses, shot, ...visible } = state;
  if (state.game === 'word') {
    visible.scrambled = word.split('').sort().join('');
    visible.guessed = Object.keys(guesses).map(Number);
  }
  if (state.game === 'penalty') visible.awaitingSave = Boolean(shot);
  return visible;
}
export function playTurn(state, userId, input) {
  if (state.status !== 'playing' || state.turn !== userId) throw new Error('It is not your turn');
  const next = structuredClone(state);
  const index = next.players.indexOf(userId);
  const other = next.players[1 - index];
  if (next.game === 'archery') {
    const x = Number(input.x), y = Number(input.y);
    if (next.rulesVersion === 2) {
      if (typeof input.x !== 'number' || typeof input.y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 1 || Math.abs(y) > 1) throw new Error('Choose a valid aim');
      const result = scoreArcheryShot(x, y, next.wind, next.distance);
      next.scores[index] += result.points;
      next.setScores[index] += result.points;
      next.history.push({ player: userId, set: next.round, aimX: x, aimY: y, ...result, wind: next.wind, distance: next.distance });
      next.arrowsThisTurn++;
      if (next.arrowsThisTurn < 3) return next;
      next.arrowsThisTurn = 0;
      if (userId === next.players[0]) { next.turn = next.players[1]; return next; }
      const winner = next.setScores[0] === next.setScores[1] ? null : next.setScores[0] > next.setScores[1] ? next.players[0] : next.players[1];
      if (winner !== null) next.setWins[next.players.indexOf(winner)]++;
      next.setResults.push({ scores: [...next.setScores], winner, distance: next.distance });
      if (next.round === 3 || next.setWins.some((wins) => wins === 2)) {
        next.status = 'finished'; next.turn = null;
        next.winner = next.setWins[0] === next.setWins[1] ? (next.scores[0] === next.scores[1] ? null : next.players[next.scores[0] > next.scores[1] ? 0 : 1]) : next.players[next.setWins[0] > next.setWins[1] ? 0 : 1];
      } else {
        next.round++; next.distance = [50, 70, 90][next.round - 1]; next.setScores = [0, 0]; next.wind = randomInt(-2, 3); next.turn = next.players[0];
      }
      return next;
    }
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < -2 || x > 2 || y < -2 || y > 2) throw new Error('Choose a target');
    const landedX = x + next.wind;
    const distance = Math.max(Math.abs(landedX), Math.abs(y));
    const points = distance > 2 ? 0 : 10 - 3 * distance;
    next.scores[index] += points;
    next.history.push({ player: userId, points, x: landedX, y, wind: next.wind });
  } else if (next.game === 'penalty') {
    if (!['left', 'centre', 'right'].includes(input.direction)) throw new Error('Choose a direction');
    if (!next.shot) { next.shot = { shooter: userId, direction: input.direction }; next.turn = other; return next; }
    const scored = next.shot.direction !== input.direction;
    const shooterIndex = next.players.indexOf(next.shot.shooter);
    if (scored) next.scores[shooterIndex]++;
    next.history.push({ player: next.shot.shooter, shot: next.shot.direction, save: input.direction, points: Number(scored) });
    next.shot = null;
  } else {
    const guess = String(input.guess || '').trim().toUpperCase();
    if (!/^[A-Z]{5}$/.test(guess)) throw new Error('Enter five letters');
    next.guesses[userId] = guess;
    if (Object.keys(next.guesses).length === 2) {
      for (let i = 0; i < 2; i++) if (next.guesses[next.players[i]] === next.word) next.scores[i]++;
      next.history.push({ answer: next.word, guesses: next.guesses });
      next.guesses = {};
      next.word = WORDS[randomInt(WORDS.length)];
    }
  }
  if (next.history.length >= (next.game === 'word' ? 5 : 10)) { next.status = 'finished'; next.turn = null; }
  else if (next.game === 'penalty') { next.turn = userId; next.round = Math.floor(next.history.length / 2) + 1; }
  else { next.turn = other; next.round = Math.floor(next.history.length / (next.game === 'word' ? 1 : 2)) + 1; }
  if (next.game === 'archery' && next.history.length % 2 === 0) next.wind = randomInt(-1, 2);
  return next;
}
