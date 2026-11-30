import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import type { TestContext } from 'node:test';
import type { MessagePort } from 'node:worker_threads';
import { registerOffline } from '../src/offline.ts';
import type { OfflineState } from '../src/offline.ts';

const scope = 'https://keycraft.test/keycraft/';
const first = 'eeeeeeeeeeeeeeee';
const second = '1111111111111111';
const third = 'aaaaaaaaaaaaaaaa';

class Worker extends EventTarget {
  readonly version: string;
  state: ServiceWorkerState;
  activations = 0;
  #ports: MessagePort[] = [];

  constructor(version: string, state: ServiceWorkerState) {
    super();
    this.version = version;
    this.state = state;
  }

  move(state: ServiceWorkerState) {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }

  postMessage({ type }: { type: string }, [port]: MessagePort[] = []) {
    if (type === 'KEYCRAFT_ACTIVATE') this.activations += 1;
    if (type === 'KEYCRAFT_STATUS') this.#ports.push(port);
  }

  async verify() {
    const port = this.#ports.shift();
    assert.ok(port, 'the client must ask this worker for its release');
    const delivered = once(port, 'close');
    port.postMessage({ type: 'KEYCRAFT_RELEASE', version: this.version, scope });
    await delivered;
  }
}

class Registration extends EventTarget {
  readonly scope = scope;
  active: Worker | null = new Worker(first, 'activated');
  waiting: Worker | null = null;
  installing: Worker | null = null;
  checks = 0;
  network = Promise.withResolvers<void>();

  update() {
    this.checks += 1;
    return this.network.promise;
  }

  install(version: string) {
    const worker = new Worker(version, 'installing');
    this.installing = worker;
    this.dispatchEvent(new Event('updatefound'));
    return worker;
  }

  installed(worker: Worker) {
    this.waiting = worker;
    this.installing = null;
    worker.move('installed');
  }

  activate(worker: Worker) {
    this.active = worker;
    if (this.waiting === worker) this.waiting = null;
    worker.move('activating');
    worker.move('activated');
  }
}

function fixture(t: TestContext, loaded: string | null = first) {
  const registration = new Registration();
  const workers = Object.assign(new EventTarget(), { async register() { return registration; } });
  const attempts = new Map<string, string>();
  let state: OfflineState;
  const tab = {
    ready: true, armed: true, epoch: 0, reloads: 0, storageWritable: true,
    get offline() { return state; },
    async open() {
      const offline = registerOffline(next => { state = next; }, automatic =>
        tab.ready && (tab.armed || !automatic) ? tab.epoch : undefined);
      t.after(offline.dispose);
      await Promise.resolve();
      return offline;
    },
    signal() {
      workers.dispatchEvent(new MessageEvent('message', { data: { type: 'KEYCRAFT_UPDATE_READY' } }));
    },
    controllerChanged() { workers.dispatchEvent(new Event('controllerchange')); },
  };
  const globals = {
    navigator: { serviceWorker: workers },
    document: { baseURI: scope, hidden: false, querySelector: () => loaded ? { content: loaded } : null },
    window: {
      location: { reload: () => { tab.reloads += 1; } },
      sessionStorage: {
        getItem: (key: string) => attempts.get(key) ?? null,
        setItem: (key: string, value: string) => {
          if (!tab.storageWritable) throw new Error('Session storage is full');
          attempts.set(key, value);
        },
      },
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  return { tab, registration };
}

test('first install and reinstalling the loaded release do not prompt or reload', async t => {
  const { tab, registration } = fixture(t);
  registration.active = null;
  await tab.open();
  const initial = registration.install(first);
  tab.signal();
  registration.installed(initial);
  assert.equal(tab.offline.ready, false);
  assert.equal(tab.offline.update, false);
  registration.activate(initial);
  await initial.verify();
  assert.equal(tab.offline.ready, true);
  const duplicate = registration.install(first);
  registration.installed(duplicate);
  await duplicate.verify();
  assert.equal(tab.offline.update, false);
  assert.equal(duplicate.activations, 0);
  assert.equal(tab.reloads, 0);
});

test('one verified successor activates once and a reload that still serves the old page cannot loop', async t => {
  const { tab, registration } = fixture(t);
  const offline = await tab.open();
  await registration.active!.verify();
  const update = registration.install(second);
  tab.signal();
  assert.equal(tab.offline.update, false);
  assert.equal(update.activations, 0);
  registration.installed(update);
  await update.verify();
  assert.equal(tab.offline.update, true);
  tab.signal();
  tab.controllerChanged();
  assert.equal(update.activations, 1);
  assert.equal(tab.reloads, 0);
  registration.activate(update);
  tab.controllerChanged();
  assert.equal(tab.reloads, 1);

  offline.dispose();
  registration.active = new Worker(first, 'activated');
  const retry = new Worker(second, 'installed');
  registration.waiting = retry;
  const reopened = await tab.open();
  await registration.active.verify();
  await retry.verify();
  assert.equal(tab.offline.update, true);
  assert.equal(retry.activations, 0);
  reopened.applyUpdate();
  registration.activate(retry);
  assert.equal(tab.reloads, 2);
});

for (const automatic of [true, false]) {
  test(`${automatic ? 'automatic' : 'manual'} reload leaving the old shell keeps the exact active successor available`, async t => {
    const { tab, registration } = fixture(t);
    tab.armed = automatic;
    const offline = await tab.open();
    await registration.active!.verify();
    const update = registration.install(second);
    registration.installed(update);
    await update.verify();
    if (!automatic) offline.applyUpdate();
    registration.activate(update);
    assert.equal(tab.reloads, 1);
    offline.dispose();

    // Navigation loaded the old page again, but the successor is still active.
    tab.armed = true;
    const reopened = await tab.open();
    await update.verify();
    assert.equal(tab.offline.update, true);
    assert.equal(tab.reloads, 1);
    reopened.applyUpdate();
    assert.equal(tab.reloads, 2);
    reopened.dispose();

    registration.active = new Worker(third, 'activated');
    await tab.open();
    await registration.active.verify();
    assert.equal(tab.offline.update, false, 'the record only identifies the exact accepted successor');
    assert.equal(tab.reloads, 2);
  });
}

test('starting practice during activation keeps the old page until its own deliberate return', async t => {
  const { tab, registration } = fixture(t);
  const offline = await tab.open();
  await registration.active!.verify();
  const update = registration.install(second);
  registration.installed(update);
  await update.verify();
  assert.equal(update.activations, 1);
  tab.ready = tab.armed = false;
  tab.epoch += 1;
  registration.activate(update);
  assert.equal(tab.reloads, 0);
  assert.equal(tab.offline.update, true);
  offline.applyUpdate();
  assert.equal(tab.reloads, 0, 'manual updates are also gated while playing');
  tab.ready = tab.armed = true;
  tab.epoch += 1;
  offline.reconsider();
  assert.equal(tab.reloads, 1);
});

test('a tab recognizes a replacement activated elsewhere without reloading a busy page', async t => {
  const { tab, registration } = fixture(t);
  tab.ready = tab.armed = false;
  const offline = await tab.open();
  await registration.active!.verify();
  const replacement = new Worker(second, 'activating');
  registration.active = replacement;
  tab.controllerChanged();
  replacement.move('activated');
  await replacement.verify();
  assert.equal(tab.offline.update, true);
  assert.equal(tab.reloads, 0);
  tab.ready = true;
  offline.reconsider();
  assert.equal(tab.reloads, 0);
  offline.applyUpdate();
  assert.equal(tab.reloads, 1);
});

test('an activation request cannot reload after its target has been superseded', async t => {
  const { tab, registration } = fixture(t);
  tab.armed = false;
  const offline = await tab.open();
  await registration.active!.verify();
  const previous = registration.install(second);
  registration.installed(previous);
  await previous.verify();
  offline.applyUpdate();
  assert.equal(previous.activations, 1);
  const replacement = registration.install(third);
  registration.installed(replacement);
  previous.move('redundant');
  await replacement.verify();
  registration.activate(replacement);
  assert.equal(tab.reloads, 0);
  assert.equal(tab.offline.update, true);
  offline.applyUpdate();
  assert.equal(tab.reloads, 1);
});

test('a tab that cannot persist its reload guard still offers a manual switch', async t => {
  const { tab, registration } = fixture(t);
  tab.storageWritable = false;
  const offline = await tab.open();
  await registration.active!.verify();
  const update = registration.install(second);
  registration.installed(update);
  await update.verify();
  registration.activate(update);
  assert.equal(tab.reloads, 0);
  assert.equal(tab.offline.update, true);
  offline.applyUpdate();
  assert.equal(tab.reloads, 1);
});

for (const [name, loaded] of [['a newer network-loaded page', third], ['an unstamped page', null]] as const) {
  test(`${name} does not offer the older active or waiting worker`, async t => {
    const { tab, registration } = fixture(t, loaded);
    const offline = await tab.open();
    if (loaded) await registration.active!.verify();
    const older = registration.install(second);
    registration.installed(older);
    tab.signal();
    assert.equal(tab.offline.update, false);
    registration.activate(older);
    if (loaded) await older.verify();
    offline.applyUpdate();
    assert.equal(older.activations, 0);
    assert.equal(tab.offline.update, false);
    assert.equal(tab.reloads, 0);
  });
}

test('foreground checks share one in-flight request and stay throttled after it settles', async t => {
  const { tab, registration } = fixture(t);
  const offline = await tab.open();
  offline.checkForUpdate();
  offline.checkForUpdate();
  assert.equal(registration.checks, 1);
  registration.network.resolve();
  await registration.active!.verify();
  offline.checkForUpdate();
  assert.equal(registration.checks, 1);
});
