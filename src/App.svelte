<script lang="ts">
  import { onMount, tick } from 'svelte';
  import Catalog from './Catalog.svelte';
  import Piano from './Piano.svelte';
  import RunHistory from './RunHistory.svelte';
  import { answerText, exampleKeys } from './answer-display.ts';
  import { LESSONS, LESSON_BY_ID } from './catalog.ts';
  import { CANONICAL_KEYS, MODES, midiName, pretty } from './domain.ts';
  import type { Difficulty, Key, Mode, RunType, Scope } from './domain.ts';
  import { Game } from './game.ts';
  import type { GameView } from './game.ts';
  import { createInput } from './input.ts';
  import type { MidiStatus } from './input.ts';
  import { registerOffline } from './offline.ts';
  import type { OfflineState } from './offline.ts';
  import { SAVE_KEY } from './progress-authority.ts';
  import { BADGES, QUESTS, levelFor } from './results.ts';
  import { admissionStatus, MASTERY } from './schedule.ts';
  import { exportProgress, exportSaveRecovery, openProgress, parseProgressBackup, type ProgressBackupPreview } from './storage.ts';
  import { createVoice } from './voice.ts';
  import type { VoiceState } from './voice.ts';

  const local = openProgress();
  const progress = local.progress;
  let input: ReturnType<typeof createInput> | undefined;
  let voice: ReturnType<typeof createVoice> | undefined;
  let offline: ReturnType<typeof registerOffline> | undefined;
  let mounted = false;
  let wake: ReturnType<typeof setTimeout> | undefined;
  let midnight: ReturnType<typeof setTimeout> | undefined;
  let revision = $state(0);
  let storage = $state.raw(local.status);
  const initialMode: Mode = 'chords';
  let mode = $state<Mode>(initialMode);
  let modeType = $state<RunType>('practice');
  let midi = $state.raw<MidiStatus>({ text: 'Checking MIDI availability…', canConnect: false, connecting: false, connected: false });
  let midiSetupRequested = $state(false);
  let piano = $state.raw<{ held: ReadonlySet<number>; latched: ReadonlySet<number>; base: number }>({ held: new Set(), latched: new Set(), base: 60 });
  let heldNames = $state('No notes held');
  let voiceStatus = $state.raw<VoiceState>();
  let offlineStatus = $state.raw<OfflineState>();
  let teachingDialog = $state<HTMLDialogElement>();
  let advanceDialog = $state<HTMLDialogElement>();
  let restoreDialog = $state<HTMLDialogElement>();
  let backupInput = $state<HTMLInputElement>();
  let restorePreview = $state.raw<ProgressBackupPreview>();
  let restoreStatus = $state.raw<{ message: string; error: boolean }>();
  let restoreRequest: { revision: number } | undefined;
  const restoreDiscardsPending = $derived(storage.blocked && local.hasPending);
  let restoring = $state(false);
  let playHeading = $state<HTMLElement>();
  let drillHeading = $state<HTMLElement>();
  let pathOpen = $state(false);
  let updateEpoch = 0;
  let autoUpdateArmed = true;
  const previewMode = import.meta.env.MODE === 'pr-preview';
  const updateInteractions = ['pointerdown', 'keydown', 'click', 'change', 'wheel'] as const;

  function formatVoiceBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  const previewInfo = previewMode && document.querySelector('meta[name="keycraft-preview"]')?.getAttribute('content')
    ?.match(/^([1-9]\d*) ([0-9a-f]{40}) ([0-9a-f]{40})$/);
  const game = new Game(progress, {
    changed: draw,
    save: local.save,
    clearVirtual: () => { input?.releaseVirtual(); },
    speech: (text, next) => {
      if (!voice) return;
      if (text) voice.play(text);
      else voice.stop();
      if (next) voice.prepare([next]);
    },
  });
  const initialSettings = { ...game.settings };
  let initialRegister: number;

  let view = $state.raw(game.view());
  const currentLesson = $derived(view.prompt?.lessonId ? LESSON_BY_ID.get(view.prompt.lessonId) : undefined);
  const stage = $derived(view.prompt?.kind === 'stack' ? view.prompt.stages[view.stage] : undefined);
  const continuous = $derived(view.scope?.kind === 'guided' && view.scope.entry === 'continuous');
  const noteTargets = $derived(view.hint && view.prompt ? exampleKeys(view.prompt, view.stage) : undefined);
  const setupBlocked = $derived(
    voiceStatus?.downloading ? 'Wait for voice catalog download to finish.'
      : piano.held.size ? 'Release held notes to switch versions.'
      : midiSetupRequested && midi.connecting ? 'Wait for MIDI setup to finish.' : undefined,
  );
  const updateBlocked = $derived(
    view.phase !== 'ready' ? 'Return to Ready to play to switch versions.'
      : restoring ? 'Wait for progress restore to finish.'
      : storage.blocked ? storage.message : setupBlocked,
  );
  const history = $derived.by(() => {
    revision;
    return progress.exerciseHistory;
  });
  const stats = $derived.by(() => {
    revision;
    return {
      ...levelFor(progress.xp), xp: progress.xp, clears: progress.correct,
      date: progress.daily.date, daily: progress.daily, earned: new Set(progress.achievements),
      keys: CANONICAL_KEYS.map(key => ({ key, ...progress.keyStats[key] })),
    };
  });
  let cooldownRefresh = $state(0);
  const guidance = $derived.by(() => {
    revision;
    cooldownRefresh;
    return admissionStatus(progress.curriculum.courseV3, Date.now());
  });
  const deficientKeys = $derived(guidance.kind === 'blocked'
    ? guidance.keys.filter(key => key.streak < MASTERY.streak) : []);

  $effect(() => {
    if (guidance.kind !== 'cooldown') return;
    const delay = Math.min(2_147_483_647, Math.max(1, guidance.until - Date.now()));
    const timer = setTimeout(() => { cooldownRefresh += 1; }, delay);
    return () => clearTimeout(timer);
  });

  function draw() {
    if (!mounted) return;
    const previous = view;
    view = game.view();
    if (view.phase === 'playing' &&
        (previous.scope !== view.scope || (previous.phase !== 'playing' && previous.phase !== 'feedback'))) {
      void tick().then(() => { if (view.phase === 'playing') playHeading?.focus(); });
    } else if (view.phase === 'summary' && previous.phase !== 'summary') {
      void tick().then(() => { if (view.phase === 'summary') drillHeading?.focus(); });
    }
    clearTimeout(wake);
    const delay = game.wakeAfter();
    if (delay !== undefined) wake = setTimeout(() => game.tick(), Math.ceil(delay));
  }

  function scheduleMidnight() {
    clearTimeout(midnight);
    const next = new Date();
    next.setHours(24, 0, 0, 0);
    midnight = setTimeout(() => {
      game.maintenance();
      revision += 1;
      void local.refresh();
      scheduleMidnight();
    }, Math.max(1, next.getTime() - Date.now()));
  }

  function noteInteraction() {
    autoUpdateArmed = false;
    updateEpoch += 1;
  }

  function setupChanged() {
    const { key, difficulty, runType } = game.settings;
    return mode !== initialMode || key !== initialSettings.key || difficulty !== initialSettings.difficulty ||
      runType !== initialSettings.runType || piano.base !== initialRegister;
  }

  function getUpdateBoundary(automatic: boolean) {
    if (!mounted || document.hidden || updateBlocked || (automatic && (!autoUpdateArmed || setupChanged()))) return;
    return updateEpoch;
  }

  function start(scope: Scope) {
    if (restoring) return;
    if (restoreRequest) clearRestore('Choose the backup again when you return to Ready to play.');
    noteInteraction();
    game.start(scope);
  }

  function stopToReady() {
    const wasPracticing = game.phase !== 'ready';
    noteInteraction();
    game.stop();
    if (wasPracticing && !document.hidden && !setupBlocked && !setupChanged()) {
      autoUpdateArmed = true;
      offline?.reconsider();
    }
  }

  function clearRestore(message?: string, error = false) {
    restoreRequest = undefined;
    restorePreview = undefined;
    restoreStatus = message ? { message, error } : undefined;
  }

  function staleRestore() {
    clearRestore('Progress changed after you chose the backup. Choose it again to review the replacement.', true);
  }

  async function chooseBackup(event: Event & { currentTarget: HTMLInputElement }) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (game.phase !== 'ready' || restoring) return;
    clearRestore();
    if (!file) return;
    const expected = local.persistedRevision;
    if (expected === undefined) {
      clearRestore('Saved progress is not available yet. Retry saving, then choose the backup again.', true);
      return;
    }
    const request = { revision: expected };
    restoreRequest = request;
    restoreStatus = { message: 'Reading backup…', error: false };
    try {
      const contents = await file.text();
      if (restoreRequest !== request || game.phase !== 'ready') return;
      if (request.revision !== local.persistedRevision) { staleRestore(); return; }
      const result = parseProgressBackup(contents);
      if (!result.ok) { clearRestore(result.message, true); return; }
      restorePreview = result.preview;
      restoreStatus = undefined;
    } catch {
      if (restoreRequest === request) clearRestore('The backup file could not be read. Choose it again.', true);
    }
  }

  async function confirmRestore() {
    const request = restoreRequest;
    const preview = restorePreview;
    if (!request || !preview || game.phase !== 'ready' || restoring) return;
    if (local.persistedRevision !== request.revision) { staleRestore(); return; }
    noteInteraction();
    restoring = true;
    try {
      const result = await local.replaceProgress(request.revision, preview.progress);
      if (!result.ok) {
        clearRestore(`Progress was not restored. ${result.reason} Choose the backup again to retry.`, true);
        return;
      }
      game.resetSavedFocus();
      clearRestore(result.warning
        ? 'Progress restored. The compatibility copy still needs repair. Use Retry saving.'
        : 'Progress restored.');
    } finally {
      restoring = false;
      offline?.reconsider();
    }
  }

  function cancelRestore(event?: Event) {
    event?.preventDefault();
    if (!restoring) clearRestore('Restore canceled. Your progress was not replaced.');
  }

  function playVirtual(note: number) { input?.toggleVirtual(note); }

  function chooseRunType(type: RunType) {
    modeType = type;
    game.settings.runType = type;
  }

  function connectMidi() {
    if (!input) return;
    midiSetupRequested = true;
    input.connectMidi();
  }

  function toggleVoice() {
    if (!voice) return;
    const enable = !voice.state.enabled;
    voice.setEnabled(enable);
    if (enable) game.replay();
  }

  onMount(() => {
    mounted = true;
    let commits: BroadcastChannel | undefined;
    try {
      commits = new BroadcastChannel(`${SAVE_KEY}:committed`);
      commits.onmessage = () => { void local.refresh(); };
    } catch {
      // The stable-key storage event still signals ordinary projected saves.
    }
    local.watch((state, progressChanged) => {
      const unblocked = storage.blocked && !state.blocked;
      storage = state;
      if (progressChanged) revision += 1;
      if (restoreRequest && !restoring &&
          (progressChanged || local.persistedRevision !== restoreRequest.revision)) staleRestore();
      if (unblocked) offline?.reconsider();
    }, () => {
      try { commits?.postMessage(null); } catch { /* Closing tab. */ }
    });
    const onStorage = (event: StorageEvent) => {
      if (event.key === SAVE_KEY || event.key === null) void local.refresh();
    };
    const onPageHide = (event: PageTransitionEvent) => {
      if (!event.persisted) void local.dispose();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('pagehide', onPageHide);
    function refreshPiano() {
      if (!input) return;
      piano = { held: input.held, latched: input.virtualHeld, base: input.baseNote };
      heldNames = input.held.size ? [...input.held].sort((a, b) => a - b).map(midiName).join(', ') : 'No notes held';
    }
    input = createInput(event => {
      if (event.kind === 'attack') noteInteraction();
      if (!restoring) game.input(event);
    }, status => {
      midi = status;
      if (!status.connecting) midiSetupRequested = false;
    }, refreshPiano);
    initialRegister = input.baseNote;
    voice = createVoice(state => { voiceStatus = state; }, active => game.setSpeaking(active));
    voiceStatus = voice.state;
    refreshPiano();
    const onVisibility = () => {
      const day = progress.daily.date;
      game.setHidden(document.hidden);
      if (progress.daily.date !== day) revision += 1;
      scheduleMidnight();
      if (!document.hidden) {
        void local.refresh();
        offline?.checkForUpdate();
      }
    };
    const onBlur = () => game.invalidateTiming();
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibility);
    onVisibility();
    input.start();
    if (import.meta.env.PROD && !previewMode) {
      for (const type of updateInteractions) window.addEventListener(type, noteInteraction, { capture: true, passive: true });
      offline = registerOffline(state => { offlineStatus = state; }, getUpdateBoundary);
    }

    return () => {
      mounted = false;
      clearTimeout(wake);
      clearTimeout(midnight);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('pagehide', onPageHide);
      commits?.close();
      void local.dispose();
      if (import.meta.env.PROD && !previewMode) {
        for (const type of updateInteractions) window.removeEventListener(type, noteInteraction, true);
      }
      offline?.dispose();
      game.stop();
      input?.dispose();
      voice?.dispose();
    };
  });

  $effect(() => {
    if (!teachingDialog || !advanceDialog) return;
    const teaching = view.phase === 'teaching';
    const advancing = view.phase === 'advance';
    if (!teaching && teachingDialog.open) teachingDialog.close();
    if (!advancing && advanceDialog.open) advanceDialog.close();
    if (teaching && !teachingDialog.open) teachingDialog.showModal();
    if (advancing && !advanceDialog.open) advanceDialog.showModal();
  });

  $effect(() => {
    if (!restoreDialog) return;
    if (restorePreview && !restoreDialog.open) restoreDialog.showModal();
    if (!restorePreview && restoreDialog.open) restoreDialog.close();
  });
</script>

{#snippet keyboardRegister()}
  <div class="controls register" role="group" aria-label="Computer keyboard register">
    <button type="button" class="small" onclick={() => input?.shift(-1)} aria-label="Shift computer keyboard down one octave" disabled={piano.base <= 0}>Octave down</button>
    <span>{midiName(piano.base)}–{midiName(piano.base + 12)}</span>
    <button type="button" class="small" onclick={() => input?.shift(1)} aria-label="Shift computer keyboard up one octave" disabled={piano.base >= 108}>Octave up</button>
  </div>
{/snippet}

{#snippet workedExample(example: NonNullable<GameView['preview']>, label: string)}
  <p class="answer-text">{answerText(example.prompt)}</p>
  {#if example.prompt.kind === 'scale'}
    <p>Ascending · {example.step} of {example.prompt.steps.length} notes</p>
  {:else if example.prompt.kind === 'stack' && example.prompt.stages.length > 1}
    <p>Stage {example.stage + 1}/{example.prompt.stages.length}: {example.prompt.stages[example.stage].label}</p>
  {/if}
  <Piano {label} keys={piano} targets={exampleKeys(example.prompt, example.stage)} play={playVirtual} />
  <p role="status" class="feedback">{example.message}</p>
{/snippet}

{#if previewInfo}
  <aside class="preview-banner" role="status" aria-label="Preview warning">
    <strong>Preview</strong> · PR {previewInfo[1]} · head {previewInfo[2]} · merge {previewInfo[3]}.
    This preview shares browser data with production. Use a separate browser profile.
  </aside>
{/if}

<header class="masthead">
  <div class="brand">
    <span class="brand-mark" aria-hidden="true">K</span>
    <div>
      <h1>KeyCraft</h1>
      <p class="brand-sub">The piano theory room</p>
    </div>
  </div>
  <p class="room-stamp">Blue Note Room</p>
  <div class="controls header-status">
    <span id="midi-status" class="signal" class:connected={midi.connected} role="status">{midi.text}</span>
    {#if midi.canConnect && !midi.connected}
      <button type="button" disabled={midi.connecting} onclick={connectMidi}>Connect MIDI</button>
    {/if}
  </div>
</header>

<nav class="controls room-links" aria-label="Practice routes">
  <button type="button" id="just-practice" class="primary" aria-pressed={continuous} disabled={restoring}
    onclick={() => continuous ? stopToReady() : start({ kind: 'guided', entry: 'continuous' })}>{continuous ? 'Stop practice' : 'Just Practice'}</button>
  <a class="route-link" href="#catalog-title">Free Play</a>
  <span class="update-status" class:visually-hidden={!offlineStatus?.update} role="status">{offlineStatus?.update
    ? `Update ready. ${updateBlocked ?? 'Reloading resets temporary drill settings.'}` : ''}</span>
  {#if offlineStatus?.update}
    <button type="button" class="small" disabled={Boolean(updateBlocked)} onclick={() => offline?.applyUpdate()}>Reload to update</button>
  {/if}
</nav>

<div class="layout">
  <main class="stage">
    {#if view.prompt && !view.summary}
      <div class="drill-strip">
        <p class="eyebrow">
          {#if view.scope?.kind === 'guided' || (view.scope?.kind === 'rotation' && view.scope.section)}{view.label} · {/if}
          {MODES[view.prompt.mode]} · {currentLesson ? currentLesson.title + ' · ' : ''}{pretty(view.prompt.key)}{view.role ? ` · ${view.role === 'focus' ? 'Focus' : 'Review'}` : ''}
        </p>
        <p class="controls clock">
          <strong id="round-label">Round {view.round}/{view.total}</strong>
          <span>{view.seconds === undefined ? 'Untimed Practice' : `${view.seconds} s remaining`}</span>
          {#if view.hearts !== undefined}<span>{view.hearts} {view.hearts === 1 ? 'heart' : 'hearts'} remaining</span>{/if}
          <span>{view.points} pts · Combo {view.combo}</span>
        </p>
      </div>
    {/if}

    <section class="panel drill cue" aria-labelledby={view.prompt && !view.summary ? 'challenge-title' : 'drill-title'}>
      <span class="cue-mark" aria-hidden="true">♩</span>
      <div class="section-heading">
        <div>
          {#if view.prompt && !view.summary}<p class="eyebrow">Your cue</p>{/if}
          <h2 id="drill-title" tabindex="-1" bind:this={drillHeading} class:visually-hidden={Boolean(view.prompt && !view.summary)}>
            {view.summary ? 'Exercise complete' : view.phase === 'ready' ? 'Ready to play' : 'Current drill'}
          </h2>
        </div>
        {#if view.phase !== 'ready' && !continuous}
          <button type="button" class="small" onclick={stopToReady}>{view.summary ? 'Back to ready' : 'End drill'}</button>
        {/if}
      </div>
      {#if view.phase === 'ready'}
        <p>Start {MODES[mode]}, choose a Free Play lesson, or follow Just Practice.</p>
      {:else if view.summary}
        {@const result = view.summary}
        <p>Exercise {result.number} · {result.label}</p>
        <dl class="run-totals">
          <div><dt>Clears</dt><dd>{result.clears}/{result.planned}</dd></div>
          <div><dt>Points</dt><dd>{result.points}</dd></div>
          <div><dt>Accuracy</dt><dd>{result.accuracy}%</dd></div>
          <div><dt>XP earned</dt><dd>+{result.xp}</dd></div>
          <div><dt>Best combo</dt><dd>{result.bestCombo}</dd></div>
          <div><dt>Best score for this drill</dt><dd>{result.bestScore}</dd></div>
        </dl>
        {#if result.responseAverageMs !== undefined}
          <p>Average response: {(result.responseAverageMs / 1_000).toFixed(2)} s across {result.responseCount} timed rounds.</p>
        {/if}
        <RunHistory {history} />
        {#if view.preview}
          <section aria-labelledby="preview-title" class="preview">
            <h3 id="preview-title">Play {view.preview.prompt.title.replace(/^Play /, '')} to continue</h3>
            <p class="muted">Unscored example · {view.preview.prompt.instruction}</p>
            {@render workedExample(view.preview, 'Continuation piano')}
            {@render keyboardRegister()}
            <div class="controls">
              <button type="button" class="primary" onclick={() => game.continue()}>Continue</button>
              {#if voiceStatus?.enabled}<button type="button" onclick={() => game.replay()}>Replay prompt</button>{/if}
            </div>
          </section>
        {/if}
      {:else if view.prompt}
        {@const prompt = view.prompt}
        <h3 id="challenge-title" tabindex="-1" bind:this={playHeading} aria-live="polite">{prompt.kind === 'stack' && prompt.stages.length > 1 ? stage?.label : prompt.title}</h3>
        <p class="instruction">{prompt.instruction}</p>
        {#if prompt.kind === 'scale'}
          <ol class="steps scale-steps" aria-label="Scale progress">
            {#each prompt.tones as tone, index}
              <li class:reached={index < view.step} aria-current={index === view.step ? 'step' : undefined}>
                <span class="step-number">{String(index + 1).padStart(2, '0')}</span>
                {#if index < view.step || view.hint}{pretty(tone.name)}{index < view.step ? ' ✓' : ''}{/if}
                {#if index === view.step}<span class="step-now">Now</span>{/if}
              </li>
            {/each}
          </ol>
        {:else if prompt.kind === 'stack' && prompt.stages.length > 1}
          <ol class="steps" aria-label="Progression stages">
            {#each prompt.stages as item, index}
              {@const completed = index < view.stage || (view.phase === 'feedback' && !view.error)}
              <li class:reached={completed} aria-current={!completed && index === view.stage ? 'step' : undefined}>
                {item.label}{completed ? ' ✓' : ''}
                {#if !completed && index === view.stage}<span class="step-now">Now</span>{/if}
              </li>
            {/each}
          </ol>
        {/if}
        {#if view.hint}
          <aside class="hint" aria-label="Answer hint"><strong>How to build it</strong><p>{prompt.theory}</p><p>{answerText(prompt)}</p></aside>
        {/if}
        <p class="feedback" class:error={view.error} role="status">{view.message}</p>
        <div class="controls transport">
          {#if voiceStatus?.enabled}<button type="button" onclick={() => game.replay()} disabled={view.phase !== 'playing'}>Replay prompt</button>{/if}
          <button type="button" class="hint-toggle" onclick={() => game.toggleHint()} disabled={view.phase !== 'playing'}>{view.hint ? 'Hide hint' : 'Show hint (less XP)'}</button>
          <button type="button" onclick={() => game.skip()} disabled={view.phase !== 'playing'}>Skip</button>
        </div>
      {/if}
    </section>

    {#if !view.summary}
      <section class="monitor" aria-labelledby="input-title">
        <div class="practice-strip">
          <h2 id="input-title">Piano &amp; input</h2>
          <p class="note-readout">Last note: <strong>{view.lastNote === undefined ? '—' : midiName(view.lastNote)}</strong> · Held: {heldNames}</p>
        </div>
        <Piano label="On-screen piano" keys={piano} targets={noteTargets} play={playVirtual} />
        {@render keyboardRegister()}
        <p class="muted">Click or focus a piano key and press Space to latch it. Computer keys: A W S E D F T G Y H U J K.</p>
      </section>
    {/if}

    {#if view.prompt && !view.summary}
      <section class="panel" aria-labelledby="theory-title">
        <h2 id="theory-title">Theory Lens</h2>
        <p>{view.prompt.theory}</p>
      </section>
    {/if}

    <section class="panel" aria-labelledby="settings-title">
      <h2 id="settings-title">Standalone drills</h2>
      <div class="controls">
        <label>Mode<select value={mode} onchange={event => { mode = event.currentTarget.value as Mode; game.stop(); }}>
          {#each Object.entries(MODES) as [id, title] (id)}<option value={id}>{title}</option>{/each}
        </select></label>
        <label>Key focus<select value={game.settings.key} onchange={event => { game.settings.key = event.currentTarget.value as Key | 'auto'; }}>
          <option value="auto">Automatic · all keys</option>
          {#each CANONICAL_KEYS as key}<option value={key}>{pretty(key)} major</option>{/each}
        </select></label>
        <label>Difficulty<select value={game.settings.difficulty} onchange={event => { game.settings.difficulty = event.currentTarget.value as Difficulty; }}>
          <option value="foundation">Foundation</option><option value="intermediate">Intermediate</option><option value="jazz">Jazz</option>
        </select></label>
        <button type="button" class="primary" id="start-game" disabled={restoring} onclick={() => start({ kind: 'standalone', mode })}>Start training</button>
      </div>
      <div class="controls" role="group" aria-label="Scored run type">
        <button type="button" aria-pressed={modeType === 'practice'} onclick={() => chooseRunType('practice')}>Practice</button>
        <button type="button" aria-pressed={modeType === 'arcade'} onclick={() => chooseRunType('arcade')}>Arcade</button>
        <span class="muted">Arcade applies to standalone and fixed-key runs.</span>
      </div>
    </section>
  </main>

  <aside class="insights" aria-label="Progress and app status">
    <section class="panel progress-card" aria-labelledby="progress-title">
      <h2 id="progress-title">Progress</h2>
      <p class="rank">{stats.rank}</p>
      <p class="level-marker">Level {stats.level}</p>
      <p class="xp-label">To next level <strong>{stats.progress}/500 XP</strong></p>
      <progress max="500" value={stats.progress} aria-label="XP toward next level"></progress>
      <dl class="progress-totals">
        <div><dt>Clears</dt><dd>{stats.clears}</dd></div>
        <div><dt>Lifetime XP</dt><dd>{stats.xp}</dd></div>
      </dl>
      <div class="controls">
        <button type="button" id="export-progress" onclick={() => exportProgress(progress)}>Export progress</button>
        <button type="button" id="restore-progress" disabled={view.phase !== 'ready' || restoring}
          onclick={() => { if (game.phase === 'ready' && !restoring) backupInput?.click(); }}>Restore progress</button>
        <input type="file" id="restore-file" accept="application/json,.json" hidden bind:this={backupInput}
          disabled={view.phase !== 'ready' || restoring} onchange={chooseBackup} />
      </div>
      <p class="muted">Export a JSON backup or restore one at Ready to play. Voice clips stay on this site.</p>
      <p id="restore-status" role="status" class:error={Boolean(restoreStatus?.error)} class:visually-hidden={!restoreStatus}>{restoreStatus?.message ?? ''}</p>
      <p id="save-status" role="status" class:error={storage.problem}>
        {storage.message}
        {#if storage.recovery && !storage.blocked}An older or conflicting save was kept separately; it was not merged.{/if}
      </p>
      {#if storage.retryable}
        <button type="button" class="small" onclick={() => void local.refresh()}>Retry saving</button>
      {/if}
      {#if storage.recovery}
        <button type="button" class="small" onclick={() => void local.recovery().then(exportSaveRecovery)}>Export save recovery</button>
      {/if}
      <details>
        <summary>Accuracy by key</summary>
        <ul class="accuracy">
          {#each stats.keys as key (key.key)}
            <li><strong>{pretty(key.key)}</strong> · {key.attempts ? `${key.correct ?? 0}/${key.attempts} first try (${Math.round((key.correct ?? 0) / key.attempts * 100)}%)${key.attempts >= 4 && (key.correct ?? 0) / key.attempts >= 0.8 ? ' · Strong' : ''}` : 'Not yet practiced'}</li>
          {/each}
        </ul>
      </details>
    </section>
    <section class="panel" aria-labelledby="voice-title">
      <h2 id="voice-title">Spoken prompts</h2>
      {#if voiceStatus && (voiceStatus.browserAvailable || voiceStatus.neuralAvailable)}
        <div class="controls">
          <button type="button" aria-pressed={voiceStatus.enabled} onclick={toggleVoice}>{voiceStatus.enabled ? 'Mute spoken prompts' : 'Enable spoken prompts'}</button>
          {#if voiceStatus.neuralAvailable}
            <label>Voice engine<select value={voiceStatus.engine} onchange={event => voice?.setEngine(event.currentTarget.value as VoiceState['engine'])}>
              <option value="neural">Recorded voice</option><option value="browser">Browser voice</option>
            </select></label>
          {/if}
          {#if voiceStatus.enabled && voiceStatus.engine === 'neural' && voiceStatus.neuralAvailable && voiceStatus.catalog}
            <button type="button" onclick={() => voice?.downloadCatalog()} disabled={voiceStatus.downloading}>
              Download voice catalog ({formatVoiceBytes(voiceStatus.catalog.totalBytes)})
            </button>
          {/if}
        </div>
        {#if voiceStatus.catalog}
          <p class="muted">Recorded voice: {formatVoiceBytes(voiceStatus.catalog.totalBytes)} total · {voiceStatus.catalog.attribution}</p>
          {#if voiceStatus.downloading}
            <progress value={voiceStatus.catalog.saved} max={voiceStatus.catalog.total} aria-label="Downloaded voice clips"></progress>
          {/if}
          <p class="muted" role="status">Saved {voiceStatus.catalog.saved}/{voiceStatus.catalog.total} clips · {formatVoiceBytes(voiceStatus.catalog.bytesSaved)} downloaded</p>
        {/if}
        <p class="signal" role="status">{voiceStatus.message}</p>
      {:else}
        <p>Speech is unavailable. Follow the written prompts.</p>
      {/if}
    </section>
    <section class="panel" aria-labelledby="quests-title">
      <h2 id="quests-title">Daily quests</h2>
      <p class="muted">{stats.date}</p>
      <ul class="quests">
        {#each QUESTS as quest (quest.id)}
          <li><strong>{quest.title}</strong>: {quest.description} · {Math.min(stats.daily[quest.id], quest.target)}/{quest.target}</li>
        {/each}
      </ul>
      <button type="button" disabled={restoring || stats.daily.claimed || QUESTS.some(quest => stats.daily[quest.id] < quest.target)}
        onclick={() => { if (!restoring) game.claimReward(); }}>
        {stats.daily.claimed ? 'Reward claimed' : 'Claim daily reward (+200 XP)'}
      </button>
    </section>
    <section class="panel" aria-labelledby="badges-title">
      <h2 id="badges-title">Achievements</h2>
      <ul class="badges">
        {#each BADGES as badge (badge.id)}
          <li><strong>{badge.title}</strong> · {stats.earned.has(badge.id) ? 'Earned' : 'Not yet earned'}<br><small>{badge.description}</small></li>
        {/each}
      </ul>
    </section>
    {#if offlineStatus}
      <section class="panel" aria-labelledby="offline-title">
        <h2 id="offline-title">Offline practice</h2>
        <p role="status">{offlineStatus.message}</p>
      </section>
    {/if}
  </aside>

  <aside class="rail" aria-label="Curriculum">
    <Catalog {progress} {view} {revision} {start} />
    <section class="panel guided" aria-labelledby="guided-title">
      <h2 id="guided-title">Guided curriculum</h2>
      <button type="button" id="start-suggested" disabled={restoring} onclick={() => start({ kind: 'guided', entry: 'suggested' })}>Start suggested drill</button>
      <div class="muted" role="status">
        {#if guidance.kind === 'blocked'}
          <p><strong>{guidance.lesson.title}</strong> is not ready for the next lesson.</p>
          <ul class="mastery-needs">
            {#if guidance.score < MASTERY.score}
              <li>Lesson score: {guidance.score}/100 ({MASTERY.score} required)</li>
            {/if}
            {#if guidance.recorded < MASTERY.recorded || guidance.unaided < MASTERY.unaided}
              <li>Recent outcomes: {guidance.recorded} recorded ({MASTERY.recorded} required); {guidance.unaided} unaided successes ({MASTERY.unaided} required)</li>
            {/if}
            {#if deficientKeys.length}
              <li>{MASTERY.streak} consecutive unaided clears required per key: {deficientKeys.map(({ key, streak }) => `${pretty(key)} ${streak}/${MASTERY.streak}`).join(', ')}</li>
            {/if}
          </ul>
        {:else if guidance.kind === 'cooldown'}
          <p>{guidance.next.title} is eligible for the next offer. You declined the previous offer; new offers resume after {new Date(guidance.until).toLocaleString()}.</p>
        {:else if guidance.kind === 'ready'}
          <p>{guidance.next.title} is eligible to be offered after the next exercise and its continuation.</p>
        {:else}
          <p>All lessons are admitted. {guidance.unfinished ? `Keep practicing ${guidance.unfinished.title} and reviewing earlier lessons.` : 'Guided practice continues as review.'}</p>
        {/if}
      </div>
      <details bind:open={pathOpen}>
        <summary>View learning path</summary>
        {#if pathOpen}
          <ol class="learning-path">
            {#each LESSONS as lesson, index (lesson.id)}
              <li aria-current={view.scope?.kind === 'guided' && currentLesson?.id === lesson.id ? 'step' : undefined}>
                {lesson.title} · {view.scope?.kind === 'guided' && currentLesson?.id === lesson.id && view.prompt
                  ? `${view.role === 'review' ? 'Review' : 'Focus'} · ${pretty(view.prompt.key)}`
                  : index < progress.curriculum.courseV3.admitted.length ? 'Admitted' : 'Upcoming'}
              </li>
            {/each}
          </ol>
        {/if}
      </details>
    </section>
  </aside>
</div>

<dialog bind:this={teachingDialog} aria-labelledby="teaching-title" oncancel={event => { event.preventDefault(); game.dismissTeaching(); }}>
  {#if view.teaching}
    <div class="eyebrow">{view.teaching.title}</div>
    <h2 id="teaching-title">{currentLesson?.title ?? view.teaching.prompt.title} · {pretty(view.teaching.prompt.key)}</h2>
    <p>{view.teaching.prompt.theory}</p>
    <p class="muted">Play the example or continue to the scored round.</p>
    <button type="button" class="primary" onclick={() => game.dismissTeaching()}>Continue to drill</button>
    {@render workedExample(view.teaching, 'Teaching piano')}
    {@render keyboardRegister()}
  {/if}
</dialog>

<dialog bind:this={advanceDialog} aria-labelledby="advance-title" oncancel={event => { event.preventDefault(); game.answerOffer(false); }}>
  {#if view.offer}
    <div class="eyebrow">NEXT GUIDED LESSON</div>
    <h2 id="advance-title">Try {view.offer.title}?</h2>
    <p>All admitted lessons meet the current mastery gate. You can start the new lesson or keep reviewing.</p>
    <div class="controls">
      <button type="button" class="primary" onclick={() => game.answerOffer(true)}>Start next lesson</button>
      <button type="button" onclick={() => game.answerOffer(false)}>Keep practicing</button>
    </div>
  {/if}
</dialog>

<dialog bind:this={restoreDialog} aria-labelledby="restore-title"
  aria-describedby={restoreDiscardsPending ? 'restore-summary restore-warning' : 'restore-summary'}
  aria-busy={restoring} oncancel={cancelRestore}>
  {#if restorePreview}
    {@const summary = restorePreview.summary}
    <h2 id="restore-title">Replace saved progress?</h2>
    <p id="restore-summary">Backup from {new Date(restorePreview.exportedAt).toLocaleString()}. Restoring replaces all progress on this site; it does not merge records.</p>
    <dl class="progress-totals">
      <div><dt>Lifetime XP</dt><dd>{summary.xp}</dd></div>
      <div><dt>Guided lessons admitted</dt><dd>{summary.admitted}</dd></div>
      <div><dt>Exercise history</dt><dd>{summary.historyRows}</dd></div>
      <div><dt>Spelled-key records</dt><dd>{summary.spelledKeys}</dd></div>
      <div><dt>Classified records</dt><dd>{summary.classified}</dd></div>
    </dl>
    {#if restoreDiscardsPending}
      <p id="restore-warning" class="error">This tab has unsaved progress. A successful replacement will discard it. You can export your current work first.</p>
    {/if}
    {#if restoring}<p role="status">Restoring progress…</p>{/if}
    <div class="controls">
      <button type="button" disabled={restoring} onclick={() => cancelRestore()}>Cancel</button>
      <button type="button" disabled={restoring} onclick={() => exportProgress(progress)}>Export current progress</button>
      <button type="button" class="primary" disabled={restoring} onclick={confirmRestore}>Replace progress</button>
    </div>
  {/if}
</dialog>
