import { describe, test, beforeEach, afterEach, mock } from 'node:test';
import { strict as assert } from 'node:assert';

// Limit by the socket address, whatever the dev shell sets
delete process.env.TRUST_PROXY;
const { isRateLimited, isProxyRateLimited, isBackupRateLimited, isCreateRateLimited, mcpLimits } = await import('../../server/rate-limit.js');

// The limiters keep their counts for the whole run, so every test uses its own IP
let ipCounter = 0;
const newClient = () => ({ socket: { remoteAddress: `198.51.100.${++ipCounter}` }, headers: {} });

const sendRequests = (limiter, req, count) =>
  Array.from({ length: count }, () => limiter(req));

describe('rate limits', () => {
  beforeEach(() => mock.timers.enable({ apis: ['Date'], now: 1_000_000 }));
  afterEach(() => mock.timers.reset());

  test('allows 60 API requests a minute, then limits', () => {
    const req = newClient();
    assert.ok(sendRequests(isRateLimited, req, 60).every(limited => !limited));
    assert.equal(isRateLimited(req), true);
  });

  test('allows 10 proxy requests a minute, then limits', () => {
    const req = newClient();
    assert.ok(sendRequests(isProxyRateLimited, req, 10).every(limited => !limited));
    assert.equal(isProxyRateLimited(req), true);
  });

  test('allows requests again once the minute has passed', () => {
    const req = newClient();
    sendRequests(isProxyRateLimited, req, 10);
    assert.equal(isProxyRateLimited(req), true);
    mock.timers.tick(59_999);
    assert.equal(isProxyRateLimited(req), true, 'still limited just before the minute is up');
    mock.timers.tick(1);
    assert.equal(isProxyRateLimited(req), false);
  });

  test('limited requests do not count towards the limit', () => {
    const req = newClient();
    sendRequests(isProxyRateLimited, req, 10);
    mock.timers.tick(30_000);
    sendRequests(isProxyRateLimited, req, 10);
    mock.timers.tick(30_000);
    assert.equal(isProxyRateLimited(req), false, 'only the first 10 requests were counted');
  });

  test('each client IP has its own limit', () => {
    const busy = newClient();
    sendRequests(isProxyRateLimited, busy, 10);
    assert.equal(isProxyRateLimited(busy), true);
    assert.equal(isProxyRateLimited(newClient()), false);
  });

  test('allows 10 new maps a minute, then limits', () => {
    const req = newClient();
    assert.ok(sendRequests(isCreateRateLimited, req, 10).every(limited => !limited));
    assert.equal(isCreateRateLimited(req), true);
    mock.timers.tick(60_000);
    assert.equal(isCreateRateLimited(req), false, 'a minute later it can create again');
  });

  test('allows 500 new maps a day, even when spread out', () => {
    const req = newClient();
    for (let i = 0; i < 500; i++) {
      assert.equal(isCreateRateLimited(req), false, `map ${i + 1}`);
      mock.timers.tick(60_000);
    }
    assert.equal(isCreateRateLimited(req), true, 'the 501st map that day is refused');
    mock.timers.tick(24 * 60 * 60_000);
    assert.equal(isCreateRateLimited(req), false, 'the next day it can create again');
  });

  test('a refused request does not use up the other limit', () => {
    const req = newClient();
    for (let i = 0; i < 50; i++) {
      sendRequests(isCreateRateLimited, req, 10);
      mock.timers.tick(60_000);
    }
    // 500 counted against the day; more attempts are refused without being counted against the minute
    sendRequests(isCreateRateLimited, req, 20);
    mock.timers.tick(24 * 60 * 60_000);
    assert.ok(sendRequests(isCreateRateLimited, req, 10).every(limited => !limited));
  });

  test('allows 60 backups a minute, then limits', () => {
    const req = newClient();
    assert.ok(sendRequests(isBackupRateLimited, req, 60).every(limited => !limited));
    assert.equal(isBackupRateLimited(req), true);
  });

  // A class behind one address making a backup each must not use up the allowance for locking,
  // which is also the limit on guessing a lock password
  test('backups and the proxy limit are counted separately', () => {
    const req = newClient();
    sendRequests(isBackupRateLimited, req, 60);
    assert.equal(isBackupRateLimited(req), true);
    assert.equal(isProxyRateLimited(req), false);
    sendRequests(isProxyRateLimited, req, 9);
    assert.equal(isProxyRateLimited(req), true, 'locking still stops after 10');
  });

  test('the API and proxy limits are counted separately', () => {
    const req = newClient();
    sendRequests(isProxyRateLimited, req, 10);
    assert.equal(isProxyRateLimited(req), true);
    assert.equal(isRateLimited(req), false);
  });
});

// Last in the file: it uses up the whole site allowance for new story maps from AI chat
describe('limits for AI chat', () => {
  const from = (n) => ({ socket: { remoteAddress: `203.0.${Math.floor(n / 250)}.${n % 250 + 1}` }, headers: {} });

  test('failed lookups block the address until they age out, and nobody else', () => {
    const guesser = from(60_000);
    assert.equal(mcpLimits.request(guesser), false);
    for (let i = 0; i < 20; i++) mcpLimits.miss(guesser);
    assert.equal(mcpLimits.request(guesser), 'misses');
    assert.equal(mcpLimits.request(from(60_001)), false);
  });

  test('a story map takes 120 reads and 60 changes a minute, counted apart', () => {
    for (let i = 0; i < 120; i++) assert.equal(mcpLimits.read('unitmap1'), false);
    assert.equal(mcpLimits.read('unitmap1'), 'reads');
    assert.equal(mcpLimits.read('unitmap2'), false);
    for (let i = 0; i < 60; i++) assert.equal(mcpLimits.change('unitmap1'), false);
    assert.equal(mcpLimits.change('unitmap1'), 'changes');
  });

  test('new story maps from AI chat stop at 5000 a day across every address', () => {
    // 20 from each of 250 addresses, under the allowance of any one of them
    for (let n = 0; n < 250; n++) for (let i = 0; i < 20; i++) assert.equal(mcpLimits.create(from(n)), false);
    assert.equal(mcpLimits.create(from(9_999)), 'createSite');
  });
});
