import type { AchievementDef, AchievementId, AchievementUnlock, MetaState } from '../types/game';

/** PRD 7.3 achievement list (6 entries). */
export const ACHIEVEMENT_DEFS: readonly AchievementDef[] = [
  {
    id: 'glimmer_finale',
    name: '微光终章',
    category: 'rare',
    description: '首次完整走完全部关卡，抵达树顶。',
  },
  {
    id: 'reincarnator_1',
    name: '轮回行者 I',
    category: 'tier',
    description: '重生达到 1 次。',
  },
  {
    id: 'reincarnator_2',
    name: '轮回行者 II',
    category: 'tier',
    description: '重生达到 3 次。',
  },
  {
    id: 'reincarnator_3',
    name: '轮回行者 III',
    category: 'tier',
    description: '重生达到 5 次。',
  },
  {
    id: 'fated_one',
    name: '命运宠儿',
    category: 'hidden',
    description: '从未重生，第一次人生便走到了尽头。',
  },
  {
    id: 'unyielding',
    name: '百折不回',
    category: 'hidden',
    description: '重生 5 次以上之后，终于走完了一生。',
  },
] as const;

export function getAchievementDef(id: AchievementId): AchievementDef | undefined {
  return ACHIEVEMENT_DEFS.find((d) => d.id === id);
}

/**
 * Evaluates which achievements are unlocked by the current meta state.
 *
 * @param meta    current meta (reincarnationCount, achievements, completedRunIds)
 * @param options.clearedNow          true right after a full clear (end OP finished)
 * @param options.reincarnationIndex  reincarnation index of the run that was just cleared
 *                                    (defaults to meta.reincarnationCount)
 * @returns newlyUnlocked ids (in definition order) and the full updated unlock list
 *          (existing unlocks are kept with their original timestamps).
 */
export function evaluateAchievements(
  meta: MetaState,
  options: { clearedNow?: boolean; reincarnationIndex?: number } = {},
): { newlyUnlocked: AchievementId[]; updated: AchievementUnlock[] } {
  const now = Date.now();
  const existing = Array.isArray(meta.achievements) ? meta.achievements : [];
  const have = new Set<AchievementId>(existing.map((a) => a.id));
  const reincarnations = Math.max(0, meta.reincarnationCount | 0);
  const clearedNow = options.clearedNow === true;
  const runReincarnation = Math.max(0, (options.reincarnationIndex ?? reincarnations) | 0);
  const hasEverCleared = clearedNow || (Array.isArray(meta.completedRunIds) && meta.completedRunIds.length > 0);

  const qualifies: Record<AchievementId, boolean> = {
    glimmer_finale: hasEverCleared,
    reincarnator_1: reincarnations >= 1,
    reincarnator_2: reincarnations >= 3,
    reincarnator_3: reincarnations >= 5,
    fated_one: clearedNow && runReincarnation === 0,
    unyielding: clearedNow && runReincarnation >= 5,
  };

  const newlyUnlocked: AchievementId[] = [];
  const updated: AchievementUnlock[] = existing.map((a) => ({ id: a.id, unlockedAt: a.unlockedAt }));
  for (const def of ACHIEVEMENT_DEFS) {
    if (have.has(def.id) || !qualifies[def.id]) continue;
    newlyUnlocked.push(def.id);
    updated.push({ id: def.id, unlockedAt: now });
  }
  return { newlyUnlocked, updated };
}
