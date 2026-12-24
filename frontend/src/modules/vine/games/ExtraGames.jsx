import { useEffect, useRef, useState } from 'react';
import { addMergeTile, mergeHasMoves, moveMerge, scrambleWord, SCRAMBLE_WORDS, validMergeState } from './gameLogic';

const freshBoard = () => addMergeTile(addMergeTile(Array(16).fill(0)));

export function VineMerge({ progress, save, saving, pendingSave, points }) {
  const saved = validMergeState(progress.merge_state) ? progress.merge_state : null;
  const [state, setState] = useState(() => saved || { board: freshBoard(), score: 0 });
  const [confirmReset, setConfirmReset] = useState(false);
  const touchStart = useRef(null);
  const busy = saving || Boolean(pendingSave);
  const over = !mergeHasMoves(state.board);
  const move = (direction) => {
    if (busy || over) return;
    const result = moveMerge(state.board, direction);
    if (!result.changed) return;
    const next = { board: addMergeTile(result.board), score: state.score + result.score };
    points.add('merge', result.score);
    setState(next);
    save({ game: 'merge', ...next });
  };
  useEffect(() => {
    const onKey = (event) => {
      const directions = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
      if (!directions[event.key]) return;
      event.preventDefault(); move(directions[event.key]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return <>
    <h2>Vine Merge 🍃</h2><p>Swipe or use the arrows to combine matching tiles. Your garden saves after each move.</p>
    <div className="vine-merge-scores"><span>Score <strong>{state.score}</strong></span><span>Best <strong>{Math.max(progress.merge_best || 0, state.score)}</strong></span></div>
    <div className="vine-merge-board" aria-label="Merge game board" onTouchStart={(event) => { const touch = event.touches[0]; touchStart.current = { x: touch.clientX, y: touch.clientY }; }} onTouchEnd={(event) => {
      if (!touchStart.current) return;
      const touch = event.changedTouches[0]; const dx = touch.clientX - touchStart.current.x; const dy = touch.clientY - touchStart.current.y; touchStart.current = null;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 25) return;
      move(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up'));
    }}>
      {state.board.map((value, index) => <div className={`vine-merge-tile ${value ? 'filled' : ''}`} key={index} aria-label={value ? String(value) : 'empty'}>{value || ''}</div>)}
    </div>
    <div className="vine-merge-controls" aria-label="Move tiles">{[['up','↑'],['left','←'],['down','↓'],['right','→']].map(([direction, symbol]) => <button type="button" key={direction} disabled={busy || over} onClick={() => move(direction)} aria-label={`Move ${direction}`}>{symbol}</button>)}</div>
    {over && <p className="vine-game-result">No moves left. Nice growing! 🌱</p>}
    {confirmReset ? <div className="vine-game-result">Start a new board? Your current board will be replaced. <button type="button" disabled={busy} onClick={() => { const next = { board: freshBoard(), score: 0 }; setState(next); setConfirmReset(false); save({ game: 'merge', ...next }); }}>Start new game</button><button type="button" onClick={() => setConfirmReset(false)}>Cancel</button></div> : <button type="button" className="vine-games-subtle" disabled={busy} onClick={() => setConfirmReset(true)}>New game</button>}
  </>;
}

export function WordScramble({ progress, save, saving, pendingSave, points }) {
  const [level, setLevel] = useState(progress.scramble_level || 1);
  const [guess, setGuess] = useState('');
  const [message, setMessage] = useState('');
  const [showHint, setShowHint] = useState(false);
  const [solved, setSolved] = useState(false);
  const busy = saving || Boolean(pendingSave);
  const word = SCRAMBLE_WORDS[level - 1];
  const submit = (event) => {
    event.preventDefault();
    if (!word || busy || solved) return;
    if (guess.trim().toUpperCase() !== word) { setShowHint(true); setMessage('Not quite. Give it another try!'); return; }
    points.add('scramble', word.length);
    setSolved(true); setMessage('You got it! 🌱'); save({ game: 'scramble', level: level + 1 });
  };
  if (!word) return <><h2>Word Scramble 🔠</h2><p className="vine-game-result">You finished all {SCRAMBLE_WORDS.length} words! More are coming soon. 🌟</p></>;
  return <>
    <h2>Word Scramble 🔠</h2><p>Level {level} of {SCRAMBLE_WORDS.length} · Unscramble the letters to grow your streak.</p>
    <div className="vine-scramble-letters" aria-label={`Scrambled letters: ${scrambleWord(word).split('').join(' ')}`}>{scrambleWord(word).split('').map((letter, index) => <span key={index}>{letter}</span>)}</div>
    <form className="vine-word-form" onSubmit={submit}><label htmlFor="vine-scramble-input">Your answer</label><div><input id="vine-scramble-input" autoComplete="off" value={guess} disabled={solved} onChange={(event) => { setGuess(event.target.value.replace(/[^a-z]/gi, '').toUpperCase().slice(0, word.length)); setMessage(''); }} placeholder="Type the word" /><button disabled={busy || solved || guess.length !== word.length}>Check</button></div></form>
    {message && <p className="vine-scramble-message" role="status">{message}</p>}
    {showHint && !solved && <p className="vine-scramble-hint" role="status">💡 Hint: The word starts with <strong>{word[0]}</strong>.</p>}
    {solved && <div className="vine-game-result">Level complete! <button type="button" disabled={busy} onClick={() => { setLevel(level + 1); setGuess(''); setMessage(''); setShowHint(false); setSolved(false); }}>Next word →</button></div>}
  </>;
}
