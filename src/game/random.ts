import type { RandomSource } from "./types";

export const cryptoRandom: RandomSource = {
  int(min, max) {
    const span = max - min + 1;
    const limit = Math.floor(0x100000000 / span) * span;
    const data = new Uint32Array(1);
    do crypto.getRandomValues(data);
    while (data[0] >= limit);
    return min + (data[0] % span);
  },
  shuffle<T>(items: readonly T[]) {
    const copy = [...items];
    for (let index = copy.length - 1; index > 0; index -= 1) {
      const swapWith = this.int(0, index);
      [copy[index], copy[swapWith]] = [copy[swapWith], copy[index]];
    }
    return copy;
  },
};

export function seededRandom(seed: number): RandomSource {
  let state = seed >>> 0;
  const next = () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };

  return {
    int(min, max) {
      return min + Math.floor(next() * (max - min + 1));
    },
    shuffle<T>(items: readonly T[]) {
      const copy = [...items];
      for (let index = copy.length - 1; index > 0; index -= 1) {
        const swapWith = this.int(0, index);
        [copy[index], copy[swapWith]] = [copy[swapWith], copy[index]];
      }
      return copy;
    },
  };
}
