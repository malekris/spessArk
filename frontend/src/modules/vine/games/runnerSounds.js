// Short synthesized effects keep Runner lightweight and work without audio downloads.
export function createRunnerSounds() {
  let context = null;
  let enabled = true;
  const unlock = () => {
    if (!enabled) return Promise.resolve();
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) return Promise.resolve();
      if (!context || context.state === 'closed') context = new AudioContext();
      if (context.state === 'suspended') return context.resume().catch(() => {});
    } catch { /* Sound is optional; gameplay must still work. */ }
    return Promise.resolve();
  };
  const play = (effect) => {
    if (!enabled || !context || context.state !== 'running') return;
    try {
      const patterns = {
        jump: [{ frequency: 420, end: 660, delay: 0, duration: .12, type: 'sine' }],
        crash: [{ frequency: 190, end: 55, delay: 0, duration: .28, type: 'sawtooth' }],
        milestone: [
          { frequency: 523, end: 523, delay: 0, duration: .11, type: 'triangle' },
          { frequency: 659, end: 659, delay: .11, duration: .11, type: 'triangle' },
          { frequency: 784, end: 784, delay: .22, duration: .18, type: 'triangle' },
        ],
        arcadeWelcome: [
          { frequency: 523, end: 523, delay: 0, duration: .12, type: 'sine' },
          { frequency: 659, end: 659, delay: .12, duration: .12, type: 'sine' },
          { frequency: 784, end: 1047, delay: .24, duration: .24, type: 'triangle' },
        ],
        crateOpen: [
          { frequency: 392, end: 523, delay: 0, duration: .1, type: 'triangle' },
          { frequency: 523, end: 659, delay: .1, duration: .1, type: 'triangle' },
          { frequency: 659, end: 1047, delay: .2, duration: .28, type: 'sine' },
        ],
        warfareShot: [{ frequency: 220, end: 90, delay: 0, duration: .07, type: 'square' }],
        warfareJump: [{ frequency: 340, end: 640, delay: 0, duration: .13, type: 'sine' }],
        warfareHit: [{ frequency: 180, end: 65, delay: 0, duration: .2, type: 'sawtooth' }],
        warfareFruit: [
          { frequency: 660, end: 660, delay: 0, duration: .09, type: 'sine' },
          { frequency: 880, end: 880, delay: .09, duration: .14, type: 'sine' },
        ],
        warfareWin: [
          { frequency: 523, end: 523, delay: 0, duration: .12, type: 'triangle' },
          { frequency: 659, end: 659, delay: .12, duration: .12, type: 'triangle' },
          { frequency: 784, end: 784, delay: .24, duration: .23, type: 'triangle' },
        ],
        warfareLose: [
          { frequency: 300, end: 220, delay: 0, duration: .16, type: 'triangle' },
          { frequency: 220, end: 130, delay: .16, duration: .3, type: 'triangle' },
        ],
        survivalFire: [
          { frequency: 150, end: 72, delay: 0, duration: .055, type: 'square' },
          { frequency: 280, end: 105, delay: .035, duration: .09, type: 'sawtooth' },
        ],
      };
      for (const note of patterns[effect] || []) {
        const start = context.currentTime + note.delay;
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.type = note.type;
        oscillator.frequency.setValueAtTime(note.frequency, start);
        oscillator.frequency.exponentialRampToValueAtTime(note.end, start + note.duration);
        gain.gain.setValueAtTime(.0001, start);
        gain.gain.exponentialRampToValueAtTime(effect.startsWith('warfare') ? .04 : effect.startsWith('survival') ? .06 : effect === 'crash' ? .055 : .085, start + .015);
        gain.gain.exponentialRampToValueAtTime(.0001, start + note.duration);
        oscillator.connect(gain); gain.connect(context.destination);
        oscillator.start(start); oscillator.stop(start + note.duration + .01);
        oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
      }
    } catch { /* Audio errors should never interrupt a run. */ }
  };
  return {
    unlock,
    play,
    setEnabled(value) { enabled = value; },
    close() { if (context && context.state !== 'closed') void context.close().catch(() => {}); context = null; },
  };
}
