import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {test} from 'node:test';
import assert from 'node:assert/strict';

const page = readFileSync(new URL('../monitor.py', import.meta.url), 'utf8');
const script = page.match(/<script>([\s\S]*?)<\/script>/)[1].replace(/refresh\(\);setInterval\(refresh,2000\);$/, '');

function setup() {
  const rows = [];
  const more = {};
  const pending = [];
  const document = {
    querySelector: selector => selector === '#more' ? more : {append: button => rows.push(button.textContent)},
    createElement: () => ({}),
  };
  const fetch = url => new Promise((resolve, reject) => pending.push({url, resolve, reject}));
  const load = runInNewContext(script + ';loadHistory', {document, fetch});
  return {load, rows, more, pending};
}

const pageOf = (id, next) => ({ok: true, json: async () => ({
  status: 'ok', rounds: [{started_at: 1, run_id: id}], next_before: next,
})});

test('rapid history clicks do not append a page twice', async () => {
  const {load, rows, more, pending} = setup();
  const first = load();
  const second = load();
  assert.equal(pending.length, 1);
  assert.equal(more.disabled, true);
  pending.shift().resolve(pageOf('aaaaaaaa', null));
  await Promise.all([first, second]);
  await load();
  assert.equal(rows.length, 1);
  assert.equal(pending.length, 0);
  assert.equal(more.disabled, true);
});

for (const [kind, fail] of [
  ['network error', request => request.reject(new Error('offline'))],
  ['HTTP error', request => request.resolve({ok: false})],
  ['invalid JSON', request => request.resolve({ok: true, json: async () => { throw new SyntaxError(); }})],
  ['API error', request => request.resolve({ok: true, json: async () => ({status: 'error'})})],
]) {
  test(`history retries the same cursor after ${kind}`, async () => {
    const {load, rows, more, pending} = setup();
    const first = load();
    pending.shift().resolve(pageOf('aaaaaaaa', 90));
    await first;

    const failed = load();
    const failedRequest = pending.shift();
    assert.equal(failedRequest.url, '/api/history?before=90');
    fail(failedRequest);
    await failed;
    assert.equal(more.disabled, false);
    assert.equal(rows.length, 1);

    const retry = load();
    const retryRequest = pending.shift();
    assert.equal(retryRequest.url, failedRequest.url);
    retryRequest.resolve(pageOf('bbbbbbbb', null));
    await retry;
    assert.equal(rows.length, 2);
    assert.match(rows[1], /bbbbbbbb$/);
    assert.equal(more.disabled, true);
  });
}
