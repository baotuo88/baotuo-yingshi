'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const dns = require('node:dns');
const { Readable, PassThrough } = require('node:stream');
const axios = require('axios');
const origins = 'https://media.test,https://cdn.test:8443';
const master = 'https://media.test/master.m3u8';

async function start(t, env = {}, serve) {
    const settings = { PLAY_PROXY_ENABLED: '', PLAY_PROXY_ORIGINS: '', ...env };
    const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
    Object.assign(process.env, settings);
    t.after(() => {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
    });
    // Only HTTP to this test's loopback listener is real. Neither the resolver
    // nor the upstream transport can access an external service.
    t.mock.method(dns.promises, 'lookup', async host => {
        assert.ok(['media.test', 'cdn.test'].includes(host));
        return [{ address: '8.8.8.8', family: 4 }];
    });
    const calls = [];
    t.mock.method(axios, 'request', async opts => {
        calls.push(opts.url);
        assert.equal(opts.proxy, false);
        assert.equal(opts.maxRedirects, 0);
        assert.equal(opts.httpsAgent.options.lookup.name, 'safeLookup');
        assert.ok(serve, 'unexpected upstream request');
        return serve(new URL(opts.url), opts);
    });
    const entry = require.resolve('../server');
    delete require.cache[entry];
    const server = require('../server').listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { delete require.cache[entry]; server.closeAllConnections(); server.close(); });
    const get = path => fetch('http://127.0.0.1:' + server.address().port + path);
    const sign = url => get('/api/play/sign?url=' + encodeURIComponent(url));
    return { get, sign, calls };
}

function response(type, text, status = 200, headers = {}) {
    return { status, headers: { 'content-type': type, ...headers }, data: Readable.from([Buffer.from(text)]) };
}
const enabled = { PLAY_PROXY_ENABLED: '1', PLAY_PROXY_ORIGINS: origins };
for (const [label, env] of Object.entries({ default: {}, disabled: { ...enabled, PLAY_PROXY_ENABLED: '0' },
    'missing origins': { PLAY_PROXY_ENABLED: '1' }, wildcard: { ...enabled, PLAY_PROXY_ORIGINS: origins + ',https://*.test' },
    credentials: { ...enabled, PLAY_PROXY_ORIGINS: 'https://user@media.test' }, path: { ...enabled, PLAY_PROXY_ORIGINS: master } })) {
    test('closed policy: ' + label, async t => {
        const { get, sign, calls } = await start(t, env);
        assert.equal((await (await get('/api/config')).json()).playProxyEnabled, false);
        assert.equal((await sign(master)).status, 404);
        assert.equal((await get('/api/play/proxy')).status, 404);
        assert.deepEqual(calls, []);
    });
}

test('signed playlist follows approved redirect and signs child playlist, key and segment', async t => {
    const { get, sign, calls } = await start(t, enabled, u => {
        if (u.href === master) return response('', '', 302, { location: 'https://cdn.test:8443/root/main.m3u8' });
        if (u.pathname === '/root/main.m3u8') return response('', '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100\nchild.m3u8');
        if (u.pathname === '/root/child.m3u8') return response('', '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXTINF:4,\nclip.ts');
        return response(u.pathname.endsWith('.ts') ? 'video/mp2t' : 'application/octet-stream', 'fixture');
    });
    assert.equal((await (await get('/api/config')).json()).playProxyEnabled, true);
    const token = (await (await sign(master)).json()).url;
    const result = await get(token);
    assert.equal(result.status, 200);
    assert.match(result.headers.get('content-security-policy'), /sandbox/);
    const child = (await result.text()).split('\n').at(-1);
    const playlist = await (await get(child)).text();
    const key = playlist.match(/URI="([^"]+)"/)[1];
    assert.equal(await (await get(key)).text(), 'fixture');
    const segment = await get(playlist.split('\n').at(-1));
    assert.equal(segment.headers.get('content-type'), 'video/mp2t');
    assert.equal(await segment.text(), 'fixture');
    assert.deepEqual(calls.map(u => new URL(u).pathname), ['/master.m3u8', '/root/main.m3u8', '/root/child.m3u8', '/root/key', '/root/clip.ts']);
});

test('rejects unapproved origins, credentials, changed signatures and expiration', async t => {
    const { get, sign, calls } = await start(t, enabled);
    for (const url of ['http://media.test/a', 'https://cdn.test/a', 'https://other.test/a', 'https://user@media.test/a']) {
        assert.equal((await sign(url)).status, 400, url);
    }
    const signed = (await (await sign(master)).json()).url;
    for (const [key, value] of [['url', 'https://media.test/other'], ['exp', '1'], ['sig', '0'.repeat(64)]]) {
        const modified = new URL(signed, 'https://local.test');
        modified.searchParams.set(key, value);
        assert.equal((await get(modified.pathname + modified.search)).status, 403);
    }
    assert.deepEqual(calls, []);
});

test('rejects redirect and playlist references outside policy before use', async t => {
    let body = null;
    const { get, sign, calls } = await start(t, enabled, () => body === null
        ? response('', '', 302, { location: 'https://other.test/a' }) : response('', '#EXTM3U\n' + body));
    const signed = (await (await sign(master)).json()).url;
    for (body of [null, 'https://other.test/child.m3u8', 'https://other.test/segment.ts', '#EXT-X-KEY:METHOD=AES-128,URI="https://other.test/key"']) {
        assert.equal((await get(signed)).status, 502);
    }
    assert.deepEqual(calls, Array(4).fill(master));
});

test('unlisted MIME is only served as sandboxed binary attachment', async t => {
    const { get, sign } = await start(t, enabled, () => response('text/html', 'inert fixture'));
    const res = await get((await (await sign('https://media.test/file')).json()).url);
    assert.equal(res.headers.get('content-type'), 'application/octet-stream');
    assert.match(res.headers.get('content-disposition'), /attachment/);
    assert.match(res.headers.get('content-security-policy'), /sandbox/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

test('signing rate resets after its time window', async t => {
    const { sign } = await start(t, enabled);
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    for (let n = 0; n < 30; n++) assert.equal((await sign(master)).status, 200);
    assert.equal((await sign(master)).status, 429);
    now += 60001;
    assert.equal((await sign(master)).status, 200);
});

test('limits simultaneous streams and releases a slot on finish', async t => {
    const streams = [];
    const { get, sign } = await start(t, enabled, () => {
        const data = new PassThrough();
        streams.push(data);
        data.write('fixture');
        return { status: 200, headers: { 'content-type': 'video/mp4' }, data };
    });
    const signed = (await (await sign('https://media.test/movie')).json()).url;
    const held = await Promise.all(Array.from({ length: 8 }, () => get(signed)));
    assert.ok(held.every(res => res.status === 200));
    assert.equal((await get(signed)).status, 429);
    streams[0].end();
    await held[0].text();
    assert.equal((await get(signed)).status, 200);
    streams.forEach(stream => stream.end());
});
