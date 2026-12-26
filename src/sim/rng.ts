export type Rng = () => number;

/** mulberry32: small, fast and seedable, so a scenario replays identically. */
export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const exponential = (rng: Rng, mean: number) => -Math.log(1 - rng()) * mean;

/**
 * Service-time sample with the given mean and coefficient of variation.
 * cv = 0 is deterministic, cv = 1 is exponential (the "M" in M/M/c), anything else is lognormal.
 */
export function sampleService(rng: Rng, mean: number, cv: number): number {
  if (mean <= 0) return 0;
  if (cv <= 0) return mean;
  if (cv === 1) return exponential(rng, mean);
  const sigma2 = Math.log(1 + cv * cv);
  const normal = Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());
  return Math.exp(Math.log(mean) - sigma2 / 2 + Math.sqrt(sigma2) * normal);
}

/** Exponential backoff with equal jitter: half fixed, half random. */
export const backoffMs = (attempt: number, rng: Rng, base = 50, cap = 2000) => {
  const ceiling = Math.min(cap, base * 2 ** attempt);
  return ceiling / 2 + (rng() * ceiling) / 2;
};
