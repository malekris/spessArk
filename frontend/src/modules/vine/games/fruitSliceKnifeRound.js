// One object lives for one round, including its Zombix revives.
export function createFruitSliceKnifeRound(equipped, roundId) {
  let boosted = equipped ? null : false;
  let pending = null;
  return {
    get boosted() { return boosted === true; },
    get needsActivation() { return boosted === null; },
    activate(consume) {
      if (boosted !== null) return Promise.resolve(boosted);
      if (!pending) {
        pending = Promise.resolve().then(() => consume(roundId)).then((active) => {
          boosted = active === true;
          return boosted;
        }).finally(() => { pending = null; });
      }
      return pending;
    },
  };
}
