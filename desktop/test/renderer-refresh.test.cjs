'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function dashboard({ checkPermit, clearStatusAndRefresh, atWork, canSignIn = true }) {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      dataset: {}, classList: { toggle() {} }, listeners: {},
      addEventListener(event, callback) { this.listeners[event] = callback; },
      replaceChildren() {}, append() {}, textContent: '', hidden: false, value: ''
    });
    return elements.get(id);
  };
  const callbacks = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', '..', 'ui', 'renderer.js'), 'utf8'), {
    window: { dumbPark: {
      capabilities: { canSignIn }, checkPermit, clearStatusAndRefresh, atWork,
      onSessionState: callback => { callbacks.session = callback; },
      onVehiclePlateState() {}, onDashboardFocus() {}, onLoginState() {}
    } },
    document: { getElementById: element, createElement: () => ({}) }
  });
  return { element, callbacks };
}

test('clear status button clears local state and displays freshly retrieved status', async () => {
    let clears = 0;
    let finish;
    const { element, callbacks } = dashboard({
      checkPermit: async () => ({ state: 'pending', message: 'Previous order unconfirmed.' }),
      clearStatusAndRefresh: () => {
        clears++;
        return new Promise(resolve => { finish = resolve; });
      },
      atWork: () => { assert.fail('Clearing status must not book'); }
    });
    callbacks.session({ signedIn: true });
    await new Promise(setImmediate);
    const button = element('clear-status');
    assert.equal(button.disabled, false);
    const refresh = button.listeners.click();
    assert.equal(button.disabled, true);
    assert.equal(element('refresh-status').disabled, true);
    assert.equal(element('result').dataset.state, 'checking');
    await button.listeners.click();
    assert.equal(clears, 1);
    finish({ state: 'missing', message: 'No current permit.' });
    await refresh;
    assert.equal(element('result').textContent, 'No current permit.');
    assert.equal(button.disabled, false);
});

test('manual refresh fetches current SmartPark status without booking and prevents repeated clicks', async () => {
  let reads = 0;
  let finish;
  const { element, callbacks } = dashboard({
    checkPermit: () => {
      reads++;
      return reads === 1 ? Promise.resolve({ state: 'active', message: 'Old permit.' })
        : new Promise(resolve => { finish = resolve; });
    },
    atWork: () => { assert.fail('Refreshing must not book'); }
  });
  callbacks.session({ signedIn: true });
  await new Promise(setImmediate);
  const button = element('refresh-status');
  assert.equal(button.disabled, false);
  const refresh = button.listeners.click();
  assert.equal(button.disabled, true);
  assert.equal(element('result').dataset.state, 'checking');
  await button.listeners.click();
  assert.equal(reads, 2);
  finish({ state: 'missing', message: 'No current permit.' });
  await refresh;
  assert.equal(element('result').textContent, 'No current permit.');
  assert.equal(button.disabled, false);
});

test('manual refresh surfaces errors and permits another refresh', async () => {
  const { element, callbacks } = dashboard({
    checkPermit: async () => { throw new Error('SmartPark unavailable'); }
  });
  callbacks.session({ signedIn: true });
  await new Promise(setImmediate);
  await element('refresh-status').listeners.click();
  assert.equal(element('result').dataset.state, 'error');
  assert.equal(element('result').textContent, 'SmartPark unavailable');
  assert.equal(element('refresh-status').disabled, false);
});

test('refresh is unavailable when signed out or using the web preview', async () => {
  for (const canSignIn of [true, false]) {
    const { element, callbacks } = dashboard({
      canSignIn, checkPermit: () => { assert.fail('Must not fetch while signed out'); }
    });
    callbacks.session({ signedIn: false });
    assert.equal(element('refresh-status').disabled, true);
    await element('refresh-status').listeners.click();
  }
});

test('refresh remains disabled throughout booking and is restored afterwards', async () => {
  let finish;
  const { element, callbacks } = dashboard({
    checkPermit: async () => ({ state: 'missing', message: 'No permit.' }),
    atWork: () => new Promise(resolve => { finish = resolve; })
  });
  callbacks.session({ signedIn: true });
  await new Promise(setImmediate);
  const booking = element('at-work').listeners.click();
  assert.equal(element('refresh-status').disabled, true);
  await element('refresh-status').listeners.click();
  finish({ state: 'booked', message: 'Permit booked.' });
  await booking;
  assert.equal(element('refresh-status').disabled, false);
});
