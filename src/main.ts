import './ui/styles.css';

import {
  GAME_CONSTANTS,
  type FootprintRecord,
  type LeaderboardEntry,
  type LevelData,
  type MetaState,
  type RunRecord,
} from './types/game';
import { generateId, generateSeed } from './core/prng';
import { generateRunLevels } from './core/mazeGenerator';
import { evaluateAchievements } from './core/achievements';
import {
  clearLevelFootprints,
  clearRunFootprints,
  loadCompletedRuns,
  loadCurrentRun,
  loadFootprints,
  loadLeaderboard,
  loadMeta,
  runToLeaderboardEntry,
  saveCurrentRun,
  saveFootprints,
  saveMeta,
  submitClearedRun,
  updateRunVisibility,
} from './core/storage';
import {
  NARRATIVE_CONFIG,
  pickEndingThreeQuestions,
  pickGlobalEventText,
  pickIntervalQuestion,
} from './data/narrative';
import { SoundEngine } from './engine/audio';
import { TreeBackdrop } from './engine/treeBackdrop';
import { GameplayController } from './engine/gameplayController';
import { OPPlayer } from './engine/opPlayer';
import { GlobalEventToastBus } from './ui/toastBus';
import { renderMainMenu } from './ui/mainMenu';
import { renderNamingScreen } from './ui/namingScreen';
import { renderGameHUD } from './ui/hud';
import { renderLeaderboardScreen } from './ui/leaderboardScreen';
import { renderArchiveReplayScreen } from './ui/archiveReplayScreen';
import { renderAboutScreen } from './ui/aboutScreen';

class DarkMazeApp {
  private readonly root: HTMLElement;
  private readonly sound = new SoundEngine();
  private readonly toastBus = new GlobalEventToastBus();
  private readonly opPlayer = new OPPlayer();
  private readonly backdrop = new TreeBackdrop();

  private meta!: MetaState;
  private currentRun: RunRecord | null = null;

  private cleanupView: (() => void) | null = null;
  private gameplay: GameplayController | null = null;
  private hud: { update(l: number, t: number, e: number): void; destroy(): void } | null = null;
  private backdropMounted = false;
  private busy = false;

  constructor(root: HTMLElement) {
    this.root = root;
  }

  async init(): Promise<void> {
    this.meta = await loadMeta();
    this.currentRun = await loadCurrentRun();
    this.sound.setEnabled(this.meta.soundEnabled);

    const unlockOnce = () => {
      this.sound.unlock();
      window.removeEventListener('pointerdown', unlockOnce);
      window.removeEventListener('keydown', unlockOnce);
    };
    window.addEventListener('pointerdown', unlockOnce, { passive: true });
    window.addEventListener('keydown', unlockOnce, { passive: true });

    this.toastBus.mount(document.body);
    this.toastBus.startAmbientFeed((type) => pickGlobalEventText(type));

    // Silently retry any pending upload from a previous cleared run
    if (this.currentRun?.isCleared && this.currentRun.uploadState === 'pending') {
      void this.trySilentUpload(this.currentRun);
    }

    this.showMainMenu();
  }

  private clearActiveScreen(): void {
    this.cleanupView?.();
    this.cleanupView = null;

    this.hud?.destroy();
    this.hud = null;

    this.gameplay?.destroy();
    this.gameplay = null;
  }

  private ensureBackdrop(visible: boolean): void {
    if (visible && !this.backdropMounted) {
      this.backdrop.mount(this.root);
      this.backdropMounted = true;
    } else if (!visible && this.backdropMounted) {
      this.backdrop.destroy();
      this.backdropMounted = false;
    }
  }

  private showMainMenu(): void {
    this.clearActiveScreen();
    this.ensureBackdrop(true);

    this.cleanupView = renderMainMenu(this.root, {
      run: this.currentRun,
      reincarnationCount: this.meta.reincarnationCount,
      onStartNew: () => this.showNaming(false),
      onContinue: () => void this.continueCurrentRun(),
      onReincarnate: () => this.showNaming(true),
      onReview: () => void this.showOwnArchive(),
      onLeaderboard: () => void this.showLeaderboard(),
      onAbout: () => this.showAbout(),
    });
  }

  private showNaming(isReincarnation: boolean): void {
    if (this.busy) return;
    this.clearActiveScreen();
    this.ensureBackdrop(true);

    this.cleanupView = renderNamingScreen(this.root, {
      isReincarnation,
      reincarnationCount: this.meta.reincarnationCount,
      onConfirm: (name) => void this.startNewLife(name, isReincarnation),
      onCancel: () => this.showMainMenu(),
    });
  }

  private async startNewLife(name: string, isReincarnation: boolean): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.sound.unlock();

    try {
      const oldRun = this.currentRun;

      if (isReincarnation) {
        this.meta.reincarnationCount += 1;
        const evalRes = evaluateAchievements(this.meta, {
          clearedNow: false,
          reincarnationIndex: this.meta.reincarnationCount,
        });
        this.meta.achievements = evalRes.updated;
        await saveMeta(this.meta);

        if (oldRun) {
          await clearRunFootprints(oldRun.runId);
        }

        // PRD 7.2 & 9: In-game reincarnation broadcasts global event (not shown to self)
        this.toastBus.broadcastSelfEvent('reincarnate', pickGlobalEventText('reincarnate'));
      }

      const seed = generateSeed();
      const totalLevels = this.meta.totalLevelsConfig;
      const levels = generateRunLevels(seed, totalLevels);
      const run: RunRecord = {
        runId: generateId('run'),
        playerId: this.meta.playerId,
        name,
        seed,
        totalLevels,
        currentLevelIndex: 1,
        reincarnationIndex: this.meta.reincarnationCount,
        startedAt: Date.now(),
        clearedAt: null,
        totalMs: 0,
        isCleared: false,
        hasSeenOpening: false,
        usedIntervalIds: [],
        endingQuestionIds: [],
        uploadState: 'none',
        isPublic: true,
        levels,
      };

      this.currentRun = run;
      await saveCurrentRun(run);

      this.clearActiveScreen();
      this.ensureBackdrop(false);

      const openingLine = NARRATIVE_CONFIG.openings[0]?.text ?? '要上去么？';
      await this.opPlayer.playOpening(this.root, {
        lineText: openingLine,
        captionsEnabled: this.meta.captionsEnabled,
        sound: this.sound,
      });

      run.hasSeenOpening = true;
      await saveCurrentRun(run);

      await this.enterLevel(1);
    } finally {
      this.busy = false;
    }
  }

  private async continueCurrentRun(): Promise<void> {
    if (this.busy || !this.currentRun || this.currentRun.isCleared) return;
    this.busy = true;
    this.sound.unlock();

    try {
      const run = this.currentRun;
      this.clearActiveScreen();
      this.ensureBackdrop(false);

      if (!run.hasSeenOpening) {
        const openingLine = NARRATIVE_CONFIG.openings[0]?.text ?? '要上去么？';
        await this.opPlayer.playOpening(this.root, {
          lineText: openingLine,
          captionsEnabled: this.meta.captionsEnabled,
          sound: this.sound,
        });
        run.hasSeenOpening = true;
        await saveCurrentRun(run);
      }

      await this.enterLevel(run.currentLevelIndex);
    } finally {
      this.busy = false;
    }
  }

  private async enterLevel(levelIndex: number): Promise<void> {
    const run = this.currentRun;
    if (!run) {
      this.showMainMenu();
      return;
    }

    const level = run.levels[levelIndex - 1];
    if (!level) {
      this.showMainMenu();
      return;
    }

    this.clearActiveScreen();
    this.ensureBackdrop(false);

    const initialFootprints = await loadFootprints(run.runId, level.index);

    const controller = new GameplayController();
    this.gameplay = controller;

    let saveQueued = false;
    const persistProgress = (lv: LevelData, fps: FootprintRecord[]) => {
      run.totalMs = run.levels.reduce((acc, item) => acc + item.elapsedMs, 0);
      if (saveQueued) return;
      saveQueued = true;
      queueMicrotask(() => {
        saveQueued = false;
        void saveCurrentRun(run);
        void saveFootprints(run.runId, lv.index, fps);
      });
    };

    const hud = renderGameHUD(this.root, {
      levelIndex: level.index,
      totalLevels: run.totalLevels,
      enterCount: level.enterCount + 1,
      onExitToMenu: () => {
        if (controller.isCleared() || this.busy) return;
        run.totalMs = run.levels.reduce((acc, item) => acc + item.elapsedMs, 0);
        void saveCurrentRun(run);
        this.showMainMenu();
      },
    });
    this.hud = hud;

    controller.start(this.root, {
      level,
      totalLevels: run.totalLevels,
      initialFootprints,
      sound: this.sound,
      callbacks: {
        onHudUpdate: ({ levelIndex: idx, totalLevels: total, enterCount }) => {
          this.hud?.update(idx, total, enterCount);
        },
        onProgressSave: (lv, fps) => {
          persistProgress(lv, fps);
        },
        onLevelCleared: (lv) => {
          void this.handleLevelCleared(lv);
        },
        onRequestExit: () => {
          run.totalMs = run.levels.reduce((acc, item) => acc + item.elapsedMs, 0);
          void saveCurrentRun(run);
          this.showMainMenu();
        },
      },
    });
  }

  private async handleLevelCleared(clearedLevel: LevelData): Promise<void> {
    if (this.busy || !this.currentRun) return;
    this.busy = true;

    try {
      const run = this.currentRun;
      run.totalMs = run.levels.reduce((acc, item) => acc + item.elapsedMs, 0);

      // PRD 5.6: Footprints do not carry over across levels
      await clearLevelFootprints(run.runId, clearedLevel.index);

      this.clearActiveScreen();

      if (clearedLevel.index < run.totalLevels) {
        const nextIndex = clearedLevel.index + 1;
        run.currentLevelIndex = nextIndex;

        // PRD 3.6 & 6.1: Interval OP every 3 cleared levels
        if (clearedLevel.index % GAME_CONSTANTS.INTERVAL_OP_EVERY === 0) {
          const prompt = pickIntervalQuestion(run.usedIntervalIds);
          if (!run.usedIntervalIds.includes(prompt.id)) {
            run.usedIntervalIds.push(prompt.id);
          }
          await saveCurrentRun(run);

          await this.opPlayer.playInterval(this.root, {
            questionText: prompt.text,
            sound: this.sound,
          });
        } else {
          await saveCurrentRun(run);
        }

        await this.enterLevel(nextIndex);
      } else {
        // Final level cleared -> Ending OP (3 questions) -> silent upload -> menu switch
        this.toastBus.setSuppressed(true);

        const endingQuestions = pickEndingThreeQuestions(run.reincarnationIndex);
        run.endingQuestionIds = endingQuestions.map((q) => q.id);
        await saveCurrentRun(run);

        await this.opPlayer.playEnding(this.root, {
          questions: endingQuestions.map((q) => q.text),
          sound: this.sound,
        });

        run.isCleared = true;
        run.clearedAt = Date.now();
        run.uploadState = 'pending';
        await saveCurrentRun(run);

        // Evaluate achievements and record completed run
        if (!this.meta.completedRunIds.includes(run.runId)) {
          this.meta.completedRunIds.push(run.runId);
        }
        const evalRes = evaluateAchievements(this.meta, {
          clearedNow: true,
          reincarnationIndex: run.reincarnationIndex,
        });
        this.meta.achievements = evalRes.updated;
        await saveMeta(this.meta);

        // Silent upload without any confirmation dialog (PRD 3.9 & 7.1)
        await this.trySilentUpload(run);

        this.toastBus.setSuppressed(false);
        this.showMainMenu();
      }
    } finally {
      this.busy = false;
    }
  }

  private async trySilentUpload(run: RunRecord): Promise<void> {
    try {
      const res = await submitClearedRun(run);
      if (res.accepted) {
        run.uploadState = 'uploaded';
        await saveCurrentRun(run);
        this.toastBus.broadcastSelfEvent('clear', pickGlobalEventText('clear'));
      } else {
        run.uploadState = 'rejected';
        await saveCurrentRun(run);
      }
    } catch {
      // Remain 'pending' for silent retry next launch (PRD 7.1)
    }
  }

  private async showLeaderboard(): Promise<void> {
    if (this.busy) return;
    this.clearActiveScreen();
    this.ensureBackdrop(false);

    const entries = await loadLeaderboard();
    this.cleanupView = renderLeaderboardScreen(this.root, {
      entries,
      onSelectEntry: (entry) => this.showArchive(entry, entry.playerId === this.meta.playerId, undefined, 'leaderboard'),
      onBack: () => this.showMainMenu(),
    });
  }

  private async showOwnArchive(selectedRunId?: string): Promise<void> {
    if (this.busy) return;
    this.clearActiveScreen();
    this.ensureBackdrop(false);

    let ownRuns = await loadCompletedRuns();
    if (ownRuns.length === 0 && this.currentRun?.isCleared) {
      ownRuns = [runToLeaderboardEntry(this.currentRun)];
    }

    if (ownRuns.length === 0) {
      this.showMainMenu();
      return;
    }

    const target = ownRuns.find((r) => r.runId === selectedRunId) ?? ownRuns[0];
    this.showArchive(target, true, ownRuns, 'menu');
  }

  private showArchive(
    entry: LeaderboardEntry,
    isOwnRecord: boolean,
    ownRuns: LeaderboardEntry[] | undefined,
    returnTo: 'menu' | 'leaderboard',
  ): void {
    this.clearActiveScreen();
    this.ensureBackdrop(false);

    this.cleanupView = renderArchiveReplayScreen(this.root, {
      entry,
      isOwnRecord,
      ownRuns,
      onSelectOwnRun: (runId) => void this.showOwnArchive(runId),
      onToggleVisibility: (runId, isPublic) => {
        void updateRunVisibility(runId, isPublic);
        entry.isPublic = isPublic;
        if (this.currentRun && this.currentRun.runId === runId) {
          this.currentRun.isPublic = isPublic;
          void saveCurrentRun(this.currentRun);
        }
      },
      onBack: () => {
        if (returnTo === 'leaderboard') {
          void this.showLeaderboard();
        } else {
          this.showMainMenu();
        }
      },
    });
  }

  private showAbout(): void {
    if (this.busy) return;
    this.clearActiveScreen();
    this.ensureBackdrop(false);

    this.cleanupView = renderAboutScreen(this.root, {
      meta: this.meta,
      onToggleSound: (enabled) => {
        this.meta.soundEnabled = enabled;
        this.sound.setEnabled(enabled);
        void saveMeta(this.meta);
      },
      onToggleCaptions: (enabled) => {
        this.meta.captionsEnabled = enabled;
        void saveMeta(this.meta);
      },
      onChangeTotalLevels: (count) => {
        this.meta.totalLevelsConfig = count;
        void saveMeta(this.meta);
      },
      onBack: () => this.showMainMenu(),
    });
  }
}

const appRoot = document.getElementById('app');
if (appRoot) {
  const app = new DarkMazeApp(appRoot);
  void app.init();
}
