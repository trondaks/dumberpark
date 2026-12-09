'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ParkingService } = require('../../shared/parking-service.cjs');

test('shared service persists vehicle selection and refuses an unsigned booking', async () => {
  const saved = [];
  const service = new ParkingService({ token: undefined }, {
    saveVehicles: async vehicles => saved.push(vehicles)
  });
  await service.addVehicle('ab12345');
  await service.addVehicle('cd67890');
  await service.selectVehicle('AB12345');
  assert.equal(service.vehicles.selectedPlate, 'AB12345');
  assert.equal(saved.length, 3);
  assert.deepEqual(await service.atWork('AB12345'), {
    state: 'needs-sign-in', message: 'Sign in to SmartPark to check and book your permit.'
  });
  assert.equal((await service.checkPermit()).state, 'needs-sign-in');
});

test('a normal permit read clears a completed legacy order instead of carrying it into tomorrow', async () => {
  let saved = 0;
  const client = { token: 'test-token', pendingOrderId: 'old-order', uncertainAcquisition: true,
    persistSession: async () => { saved++; },
    getMyPermits: async () => [{ name: 'Tieto Booking Sluppen P40', validFrom: '2026-01-01T00:00:00Z',
      expiresAt: '2099-01-01T00:00:00Z', formFields: [{ name: 'plate_number_1', value: 'AB12345' }] }]
  };
  const service = new ParkingService(client);
  await service.addVehicle('AB12345');
  assert.equal((await service.checkPermit()).state, 'active');
  assert.equal(client.pendingOrderId, undefined);
  assert.equal(client.uncertainAcquisition, false);
  assert.equal(saved, 1);
});

test('an unresolved order is reported during permit checks without blocking a retry', async () => {
  const client = { token: 'test-token', pendingOrderId: 'unconfirmed-order', getMyPermits: async () => [] };
  const service = new ParkingService(client);
  await service.addVehicle('AB12345');
  const result = await service.checkPermit();
  assert.equal(result.state, 'pending');
  assert.match(result.message, /unconfirmed.*try booking again now.*duplicate/);
  assert.notEqual(result.bookingBlocked, true);
  assert.equal(client.pendingOrderId, 'unconfirmed-order');
});

test('shared service reads the active permit without purchasing', async () => {
  let reads = 0;
  const client = {
    token: 'test-token',
    getMyPermits: async () => {
      reads++;
      return [{ name: 'Tieto Booking Sluppen P40',
        validFrom: '2026-01-01T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z',
        formFields: [{ name: 'plate_number_1', value: 'AB12345' }] }];
    }
  };
  const service = new ParkingService(client);
  await service.addVehicle('AB12345');
  assert.equal((await service.checkPermit()).state, 'active');
  assert.equal((await service.atWork('AB12345')).state, 'active');
  assert.equal(reads, 2);
});

test('clearing local status persists cleared flags before retrieving current permits', async () => {
  for (const active of [false, true]) {
    const calls = [];
    const client = { token: 'test-token', refreshToken: 'refresh-token', pendingOrderId: 'old-order',
      uncertainAcquisition: true, bookingAttempt: { startedAt: 1 },
      persistSession: async () => {
        assert.equal(client.pendingOrderId, undefined);
        assert.equal(client.uncertainAcquisition, false);
        assert.equal(client.bookingAttempt, undefined);
        calls.push('save');
      },
      getMyPermits: async () => {
        calls.push('read');
        return active ? [{ name: 'Tieto Booking Sluppen P40', expiresAt: '2099-01-01T00:00:00Z',
          formFields: [{ name: 'plate_number_1', value: 'AB12345' }] }] : [];
      }
    };
    const service = new ParkingService(client);
    await service.addVehicle('AB12345');
    assert.equal((await service.checkPermit()).state, active ? 'active' : 'pending');
    calls.length = 0;
    const result = await service.clearStatusAndRefresh();
    assert.equal(result.state, active ? 'active' : 'missing');
    assert.deepEqual(calls, ['save', 'read']);
    assert.equal(client.token, 'test-token');
    assert.equal(client.refreshToken, 'refresh-token');
    assert.equal(service.vehicles.selectedPlate, 'AB12345');
  }
});

test('clearing local status reports persistence and SmartPark failures explicitly', async () => {
  const client = { token: 'test-token', pendingOrderId: 'old-order',
    persistSession: async () => { throw new Error('Storage failed'); },
    getMyPermits: async () => { throw new Error('Network unavailable'); }
  };
  const service = new ParkingService(client);
  const failedSave = await service.clearStatusAndRefresh();
  assert.equal(failedSave.state, 'error');
  assert.match(failedSave.message, /Storage failed/);
  client.persistSession = async () => {};
  const failedRead = await service.clearStatusAndRefresh();
  assert.equal(failedRead.state, 'unknown');
  assert.match(failedRead.message, /Network unavailable/);
  assert.equal(client.pendingOrderId, undefined);
});
