/** Closed-form M/M/c results. The inspector shows them and the tests hold the simulator to them. */

/** Offered utilisation: arrival rate x service time / servers. Above 1 the queue grows without bound. */
export const utilisation = (lambdaPerSec: number, serviceMs: number, servers: number) =>
  servers > 0 ? (lambdaPerSec * serviceMs) / 1000 / servers : Infinity;

/** Erlang C: probability that an arrival has to wait. Uses the Erlang B recursion, so large c is safe. */
export function erlangC(lambdaPerSec: number, serviceMs: number, servers: number): number {
  const a = (lambdaPerSec * serviceMs) / 1000;
  const rho = a / servers;
  if (rho >= 1) return 1;
  if (a <= 0) return 0;
  let b = 1;
  for (let k = 1; k <= servers; k++) b = (a * b) / (k + a * b);
  return b / (1 - rho * (1 - b));
}

/** Mean time in queue (ms), excluding service. Infinity when overloaded. */
export function meanWaitMs(lambdaPerSec: number, serviceMs: number, servers: number): number {
  const rho = utilisation(lambdaPerSec, serviceMs, servers);
  if (rho >= 1) return Infinity;
  return (erlangC(lambdaPerSec, serviceMs, servers) * serviceMs) / (servers * (1 - rho));
}

/** Little's law: items in system = arrival rate x time in system. */
export const littlesLaw = (lambdaPerSec: number, timeInSystemMs: number) =>
  (lambdaPerSec * timeInSystemMs) / 1000;
