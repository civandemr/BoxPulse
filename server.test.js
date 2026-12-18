const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
process.env.MOCK_MODE = 'true';
const { app, db, pollAll } = require('./server');

let server, base;
before(async () => {
  server = app.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port + '/api/';
});
after(() => { server.close(); db.close(); });

function post(route, body) {
  return fetch(base + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}
async function session() {
  const response = await post('session', {});
  return (await response.json()).sessionId;
}

test('demo queries and scheduled checks never call Trendyol', async t => {
  const request = t.mock.method(axios, 'post', async () => { throw Error('Unexpected request'); });
  const id = await session();
  const { products } = await (await fetch(base + 'products/' + id)).json();
  const barcodes = products.map(p => p.barcode);
  assert.equal(barcodes.length, 25);
  const query = await post('query/' + id, { barcodes: barcodes.slice(0, 10) });
  assert.equal((await query.json()).results.length, 10);
  await post('watch/' + id, { barcodes });
  await pollAll();
  const rows = db.prepare('SELECT * FROM watches WHERE session_id = ?').all(id);
  assert.equal(rows.length, 25);
  assert.ok(rows.every(row => row.last_price > 0 && row.last_order > 0));
  assert.equal(request.mock.callCount(), 0);
});

test('rejects malformed and oversized queries', async () => {
  const id = await session();
  for (const barcodes of [[], [null], ['<tag>'], Array(11).fill('123')])
    assert.equal((await post('query/' + id, { barcodes })).status, 400);
});

test('only rank transitions generate alerts, delivered once per session', async () => {
  const id = await session();
  const alerts = async key => (await (await fetch(base + 'alerts/' + key)).json()).alerts;
  await post('watch/' + id, { barcodes: ['123'] });
  await pollAll();
  await pollAll();
  assert.deepEqual(await alerts(id), []);
  db.prepare('UPDATE watches SET last_order = 3 WHERE session_id = ?').run(id);
  await pollAll();
  assert.deepEqual(await alerts(await session()), []);
  const changes = await alerts(id);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].old_order, 3);
  assert.equal(changes[0].new_order, 1);
  assert.deepEqual(await alerts(id), []);
});

test('logout removes the watch list and invalidates the session', async () => {
  const id = await session();
  await post('watch/' + id, { barcodes: ['123'] });
  await fetch(base + 'session/' + id, { method: 'DELETE' });
  assert.equal(db.prepare('SELECT * FROM watches WHERE session_id = ?').get(id), undefined);
  assert.equal((await post('query/' + id, { barcodes: ['123'] })).status, 404);
});
