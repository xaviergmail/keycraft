export interface OfflineState {
  ready: boolean;
  update: boolean;
  message: string;
}

type Boundary = (automatic: boolean) => number | undefined;
type Release = { worker: ServiceWorker; version: string };
type Attempt = { release: Release; automatic: boolean; boundary: number; key: string };
type WorkerMessage = { type?: string; version?: string; scope?: string };

const RELEASE_ID = /^[0-9a-f]{16}$/;
const CHECK_INTERVAL = 60_000;
const STATUS_TIMEOUT = 5_000;
const preparing = 'Preparing offline support…';
const offlineReady = 'Offline practice is ready.';

export function registerOffline(onChange: (state: OfflineState) => void, getBoundary: Boundary) {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    onChange({ ready: false, update: false, message: 'Offline support is unavailable in this browser.' });
    const noop = () => {};
    return { applyUpdate: noop, checkForUpdate: noop, reconsider: noop, dispose: noop };
  }

  const workers = navigator.serviceWorker;
  const script = new URL('./sw.js', document.baseURI);
  const scope = new URL('./', document.baseURI).href;
  const stamp = document.querySelector<HTMLMetaElement>('meta[name="keycraft-release"]')?.content;
  const loaded = stamp && RELEASE_ID.test(stamp) ? stamp : undefined;
  const watching = new Set<ServiceWorker>();
  const inquiries = new Map<ServiceWorker, () => void>();
  const released = new WeakMap<ServiceWorker, Release>();
  let registration: ServiceWorkerRegistration | undefined;
  let candidate: Release | undefined;
  let attempt: Attempt | undefined;
  let state: OfflineState = { ready: false, update: false, message: preparing };
  let anchored = false;
  let checking = false;
  let nextCheck = 0;
  let reloading = false;
  let disposed = false;
  onChange(state);

  function emit(ready: boolean, update: boolean, message: string) {
    if (disposed || (state.ready === ready && state.update === update && state.message === message)) return;
    state = { ready, update, message };
    onChange(state);
  }

  function identify(worker: ServiceWorker): Release | undefined {
    const release = released.get(worker);
    if (release || inquiries.has(worker)) return release;
    const wasActive = worker === registration?.active;
    const { port1, port2 } = new MessageChannel();
    const close = () => {
      clearTimeout(timer);
      port1.close();
      inquiries.delete(worker);
    };
    const timer = setTimeout(close, STATUS_TIMEOUT);
    inquiries.set(worker, close);
    port1.onmessage = (event: MessageEvent<WorkerMessage>) => {
      close();
      const data = event.data;
      if (disposed || data?.type !== 'KEYCRAFT_RELEASE' || data.scope !== scope ||
          typeof data.version !== 'string' || !RELEASE_ID.test(data.version)) return;
      released.set(worker, { worker, version: data.version });
      if (wasActive && data.version === loaded) anchored = true;
      reconsider();
    };
    try {
      worker.postMessage({ type: 'KEYCRAFT_STATUS' }, [port2]);
    } catch {
      port2.close();
      close();
    }
    return undefined;
  }

  function reloadKey(version: string) {
    return `keycraft-update:${scope}:${loaded}:${version}`;
  }

  function recordedAttempt(version: string) {
    try {
      return window.sessionStorage.getItem(reloadKey(version)) === '1';
    } catch {
      return false;
    }
  }

  function finish() {
    if (!attempt) return;
    const { release, automatic, boundary, key } = attempt;
    if (release !== candidate || getBoundary(automatic) !== boundary) {
      attempt = undefined;
      return;
    }
    if (registration?.active !== release.worker || release.worker.state !== 'activated') return;
    attempt = undefined;
    try {
      if (automatic && window.sessionStorage.getItem(key) !== null) return;
      window.sessionStorage.setItem(key, '1');
    } catch {
      if (automatic) return; // Never auto-reload without a guard that survives navigation.
    }
    reloading = true;
    window.location.reload();
  }

  function apply(automatic: boolean) {
    if (disposed || reloading || attempt || !registration || !candidate || (automatic && !anchored)) return;
    const release = candidate;
    const { worker, version } = release;
    const waiting = registration.waiting === worker && worker.state === 'installed';
    if (!waiting && registration.active !== worker) return;
    const boundary = getBoundary(automatic);
    if (boundary === undefined) return;
    const key = reloadKey(version);
    if (automatic) {
      try {
        if (window.sessionStorage.getItem(key) !== null) return;
      } catch {
        return;
      }
    }
    attempt = { release, automatic, boundary, key };
    if (waiting) {
      try {
        worker.postMessage({ type: 'KEYCRAFT_ACTIVATE' });
      } catch {
        attempt = undefined;
      }
    } else finish();
  }

  function watch(worker: ServiceWorker | null) {
    if (!worker || watching.has(worker)) return;
    watching.add(worker);
    worker.addEventListener('statechange', reconsider);
  }

  function inspect() {
    if (disposed || reloading || !registration) return;
    const { active, waiting, installing } = registration;
    for (const worker of watching) {
      if (worker === active || worker === waiting || worker === installing) continue;
      worker.removeEventListener('statechange', reconsider);
      watching.delete(worker);
    }
    watch(active);
    watch(waiting);
    watch(installing);
    const activeRelease = loaded && active && active.state === 'activated' ? identify(active)
      : active?.state === 'activating' ? released.get(active) : undefined;
    if (activeRelease && activeRelease.version === loaded) anchored = true;
    // A fresh tab must see its own release active before accepting a successor.
    // If a reload fetched the old shell, a recorded attempt only proves the
    // exact active target for manual retry. It cannot anchor later candidates.
    const waitingRelease = anchored && waiting?.state === 'installed' ? identify(waiting) : undefined;
    candidate = waitingRelease && waitingRelease.version !== loaded ? waitingRelease : undefined;
    if (!candidate && activeRelease && activeRelease.version !== loaded &&
        (anchored || recordedAttempt(activeRelease.version))) {
      candidate = activeRelease;
    }
    const ready = state.ready || active?.state === 'activated';
    emit(ready, Boolean(candidate), ready ? offlineReady : preparing);
    finish();
  }

  function reconsider() {
    inspect();
    apply(true);
  }

  function checkForUpdate() {
    reconsider();
    if (disposed || reloading || !registration || document.hidden || checking) return;
    const now = performance.now();
    if (now < nextCheck) return;
    nextCheck = now + CHECK_INTERVAL;
    checking = true;
    void registration.update().catch(() => undefined).finally(() => {
      checking = false;
      reconsider();
    });
  }

  const onMessage = (event: MessageEvent<WorkerMessage>) => {
    // Install can send its notification before registration.waiting is set.
    if (event.data?.type === 'KEYCRAFT_UPDATE_READY' || event.data?.type === 'KEYCRAFT_OFFLINE_READY') reconsider();
  };
  workers.addEventListener('message', onMessage);
  workers.addEventListener('controllerchange', reconsider);
  void workers.register(script, { scope, updateViaCache: 'none' }).then(registered => {
    if (disposed || registered.scope !== scope) return;
    registration = registered;
    registration.addEventListener('updatefound', reconsider);
    checkForUpdate();
  }).catch(() => {
    emit(false, false, 'Offline support could not be prepared; practice remains available online.');
  });

  return {
    applyUpdate() {
      inspect();
      apply(false);
    },
    checkForUpdate,
    reconsider,
    dispose() {
      if (disposed) return;
      disposed = true;
      registration?.removeEventListener('updatefound', reconsider);
      workers.removeEventListener('message', onMessage);
      workers.removeEventListener('controllerchange', reconsider);
      for (const worker of watching) worker.removeEventListener('statechange', reconsider);
      for (const close of inquiries.values()) close();
      watching.clear();
    },
  };
}
