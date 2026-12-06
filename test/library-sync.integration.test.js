'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { createLibrarySyncRouter } = require('../sync-library');

async function fixture(t, opts = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'baotuo-sync-'));
    let server, base, time = Date.now();
    const close = async () => {
        if (!server) return;
        await new Promise(resolve => server.close(resolve)); server = null;
    };
    async function start() {
        await close();
        const app = express();
        app.use('/api/library-sync', createLibrarySyncRouter({ dir, now: () => time, ...opts }));
        server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
        base = 'http://127.0.0.1:' + server.address().port + '/api/library-sync/';
    }
    t.after(async () => { await close(); fs.rmSync(dir, { force: true, recursive: true }); });
    await start();
    async function call(route, body, token, expected = 200) {
        const res = await fetch(base + route, { method: body === undefined ? 'GET' : 'POST',
            headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
            body: body === undefined ? undefined : JSON.stringify(body) });
        const answer = await res.json();
        assert.equal(res.status, expected, JSON.stringify(answer));
        assert.equal(res.headers.get('cache-control'), 'no-store');
        return answer;
    }
    return { call, dir, restart: start, advance: ms => time += ms };
}
const update = (key, progress, baseRevision = 0, kind = 'history') => ({ kind, key, baseRevision,
    value: progress === null ? null : { key, name: 'Movie', site_key: 'site', vod_id: 5, progress, updatedAt: progress } });

test('group state is private and persists; unlink revokes every token and outstanding code', async t => {
    const { call, restart, dir } = await fixture(t);
    const a = await call('create', {}), separate = await call('create', {});
    assert.deepEqual(a.state, { revision: 0, history: [], favorites: [] });
    await call('state', undefined, undefined, 401);
    await call('changes', { changes: [] }, 'untrusted', 401);
    const challenge = await call('code', {}, a.token);
    assert.match(challenge.code, /^\d{8}$/);
    const b = await call('join', { code: challenge.code });
    assert.notEqual(a.token, b.token);
    await call('join', { code: challenge.code }, null, 400);
    await call('changes', { changes: [update('__proto__', 50)] }, b.token);
    assert.equal((await call('state', undefined, separate.token)).state.history.length, 0);
    for (const file of fs.readdirSync(dir)) {
        const onDisk = fs.readFileSync(path.join(dir, file), 'utf8');
        assert.ok(!onDisk.includes(a.token) && !onDisk.includes(b.token) && !onDisk.includes(challenge.code));
    }
    await restart();
    assert.equal((await call('state', undefined, a.token)).state.history[0].progress, 50);
    const fresh = await call('code', {}, b.token);
    assert.deepEqual(await call('unlink', {}, a.token), { ok: true });
    await call('join', { code: fresh.code }, null, 400);
    await call('state', undefined, a.token, 401);
    await call('state', undefined, b.token, 401);
    assert.equal(fs.readdirSync(dir).length, 1);
});

test('per-key server wins including tombstones; other keys and different kinds still merge', async t => {
    const { call } = await fixture(t);
    const { token } = await call('create', {});
    const write = async changes => (await call('changes', { changes }, token)).state;
    const a = await write([update('abc', 10)]);
    const b = await write([update('abc', 99), update('b', 22), update('abc', 45, 0, 'favorites')]);
    assert.deepEqual(b.history.map(v => v.progress), [22, 10]);
    assert.equal(b.favorites[0].progress, 45);
    const c = await write([update('abc', null, a.revision)]);
    const d = await write([update('abc', 70, b.revision)]);
    assert.deepEqual(c, d);
    assert.equal(c.favorites.length, 1);
    await call('changes', { changes: [update('ok', 1), update('bad', 1, d.revision + 1)] }, token, 400);
    assert.deepEqual((await call('state', undefined, token)).state, d);
    assert.equal((await write([update('abc', 80, c.revision)])).history[0].progress, 80);
});

test('capacity, eviction tombstones, expiry, parser bounds and rate limits', async t => {
    const { call, advance } = await fixture(t, { maxGroups: 1 });
    const { token } = await call('create', {});
    await call('create', {}, null, 507);
    const first = await call('code', {}, token);
    const second = await call('code', {}, token);
    await call('join', { code: first.code }, null, 400);
    advance(5 * 60_000);
    await call('join', { code: second.code }, null, 400);
    const changes = Array.from({ length: 41 }, (_, i) => update('k' + i, i));
    await call('changes', { changes: changes.slice(0, 30) }, token);
    const full = await call('changes', { changes: changes.slice(30) }, token);
    assert.equal(full.state.history.length, 40);
    assert.equal(full.state.history[0].key, 'k40');
    assert.deepEqual(await call('changes', { changes: [update('k0', 1000)] }, token), full);
    await call('changes', { changes: [{ ...update('k1', 1), value: { pic: 'x'.repeat(17_000) } }] }, token, 413);
    await call('changes', { changes: [update('x'.repeat(513), 1)] }, token, 400);
    await call('changes', { changes: [], big: 'x'.repeat(513 * 1024) }, token, 413);
    for (let i = 0; i < 19; i++) await call('join', { code: 'invalid' }, null, 400);
    await call('join', { code: 'invalid' }, null, 429);
});

test('site switch denies all sync API operations', async t => {
    const { call, dir } = await fixture(t, { enabled: false });
    for (const route of ['state','create','code','join','changes','unlink']) {
        await call(route, route === 'state' ? undefined : {}, null, 503);
    }
    assert.equal(fs.readdirSync(dir).length, 0);
});
