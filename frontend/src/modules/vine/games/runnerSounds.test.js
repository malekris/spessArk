import test from 'node:test';
import assert from 'node:assert/strict';
import { createRunnerSounds } from './runnerSounds.js';

test('runner effects play distinct notes and honor mute', () => {
  const notes = [];
  const parameter = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
  class FakeAudioContext {
    state = 'running'; currentTime = 0; destination = {};
    createOscillator() { const note = { frequency: parameter, connect() {}, disconnect() {}, start() { notes.push(this.type); }, stop() {} }; return note; }
    createGain() { return { gain: parameter, connect() {}, disconnect() {} }; }
    close() { this.state = 'closed'; return Promise.resolve(); }
  }
  const originalWindow = globalThis.window;
  globalThis.window = { AudioContext: FakeAudioContext };
  try {
    const sounds = createRunnerSounds();
    sounds.unlock();
    sounds.play('jump'); sounds.play('crash'); sounds.play('milestone');
    assert.deepEqual(notes, ['sine', 'sawtooth', 'triangle', 'triangle', 'triangle']);
    sounds.setEnabled(false); sounds.play('jump');
    assert.equal(notes.length, 5);
    sounds.setEnabled(true);
    for (const effect of ['warfareShot', 'warfareJump', 'warfareHit', 'warfareFruit', 'warfareWin', 'warfareLose']) sounds.play(effect);
    assert.deepEqual(notes.slice(5), ['square', 'sine', 'sawtooth', 'sine', 'sine', 'triangle', 'triangle', 'triangle', 'triangle', 'triangle']);
    sounds.setEnabled(false); sounds.play('warfareShot');
    assert.equal(notes.length, 15);
    sounds.close();
  } finally { globalThis.window = originalWindow; }
});
