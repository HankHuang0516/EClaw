/**
 * XP shown on an entity card: progress inside the current level.
 *
 * Same curve as the backend (`calculateLevel` / `xpForLevel` in backend/index.js),
 * the Web dashboard (`getXpDisplay`) and Android (`EntityCardAdapter`): level N
 * starts at (N-1)^2 * 100 XP and there is no top level. The API only sends the
 * lifetime `xp` and `level`, so every client derives the rest.
 * backend/tests/jest/ios-xp-and-text-contrast.test.js keeps them in step.
 */
export function xpForLevel(level: number): number {
  return Math.pow(level - 1, 2) * 100;
}

export function getXpProgress(rawXp?: number, rawLevel?: number) {
  const xp = Math.max(0, rawXp || 0);
  // Level 0 / missing means "not sent"; the lowest real level is 1.
  const level = rawLevel || Math.floor(Math.sqrt(xp / 100)) + 1;
  const xpInLevel = Math.max(0, xp - xpForLevel(level));
  const xpNeeded = xpForLevel(level + 1) - xpForLevel(level);
  return { level, xpInLevel, xpNeeded, progress: Math.min(xpInLevel / xpNeeded, 1) };
}
