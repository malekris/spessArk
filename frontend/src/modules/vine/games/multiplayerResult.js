export function multiplayerResult(state, userId) {
  const me = Number(userId);
  if (state.forfeit) return { outcome: 'forfeit', title: Number(state.forfeit) === me ? 'You left the match' : 'Your opponent left', detail: 'The match ended early.' };
  const players = state.players.map(Number);
  const winner = state.rulesVersion === 2 ? (state.winner == null ? null : Number(state.winner)) : state.scores[0] === state.scores[1] ? null : players[state.scores[0] > state.scores[1] ? 0 : 1];
  if (winner === null) return { outcome: 'draw', title: 'It’s a draw!', detail: 'A close match. Well played!' };
  return winner === me ? { outcome: 'win', title: 'You won!', detail: 'That’s your victory. Nicely played!' } : { outcome: 'loss', title: 'You lost', detail: 'Good game. There’s always a next round.' };
}
