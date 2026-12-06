'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');

for (const disabled of [true, false]) {
    test(disabled ? 'lite rejects APK mutations but serves the existing package' : 'standard mode retains editable APK settings', async t => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'baotuo-apk-'));
        const db = path.join(dir, 'db.json');
        const settings = { appName: 'Demo', serverUrl: 'http://example.test', versionName: '1.0', versionCode: 1,
            appliedAppName: 'Demo', appliedServerUrl: 'http://example.test', appliedVersionName: '1.0', appliedVersionCode: 1 };
        fs.writeFileSync(db, JSON.stringify({ sites: [], settings: { client: settings } }));
        const clientDir = path.join(dir, 'android-client');
        fs.mkdirSync(clientDir);
        fs.writeFileSync(path.join(clientDir, 'baotuo-video.apk'), 'test-apk');
        const env = { DB_PATH: db, ADMIN_PASSWORD: 'test-login', APK_BUILD_ENABLED: disabled ? '0' : undefined };
        const previous = {};
        for (const [key, value] of Object.entries(env)) {
            previous[key] = process.env[key];
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
        const entry = require.resolve('../server');
        delete require.cache[entry];
        t.after(() => {
            delete require.cache[entry];
            for (const [key, value] of Object.entries(previous)) {
                if (value === undefined) delete process.env[key]; else process.env[key] = value;
            }
            fs.rmSync(dir, { recursive: true, force: true });
        });
        const server = require('../server').listen(0, '127.0.0.1');
        await once(server, 'listening');
        t.after(() => new Promise(resolve => server.close(resolve)));
        const base = `http://127.0.0.1:${server.address().port}`;
        const login = await fetch(base + '/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: env.ADMIN_PASSWORD }) });
        const headers = { Cookie: login.headers.get('set-cookie').split(';')[0], 'Content-Type': 'application/json' };
        const route = base + '/api/admin/client';
        const client = (await (await fetch(route, { headers })).json()).client;
        assert.equal(client.buildEnabled, !disabled);
        if (disabled) {
            assert.equal(client.builderAvailable, false);
            for (const [method, suffix] of [['POST', '/build'], ['PUT', ''], ['POST', '/icon'], ['DELETE', '/icon']]) {
                const response = await fetch(route + suffix, { method, headers, body: JSON.stringify({ appName: 'Changed' }) });
                assert.equal(response.status, 403);
                assert.match((await response.json()).error, /禁用 APK/);
            }
            const after = (await (await fetch(route, { headers })).json()).client;
            assert.equal(after.buildQueued, false);
            assert.equal(after.buildRunning, false);
            assert.equal(after.appName, 'Demo');
            assert.equal(after.downloadUrl, '/api/app/download');
            const apk = await fetch(base + after.downloadUrl);
            assert.equal(apk.status, 200);
            assert.equal(await apk.text(), 'test-apk');
        } else {
            const saved = await fetch(route, { method: 'PUT', headers, body: JSON.stringify({ appName: 'Changed', serverUrl: '' }) });
            assert.equal(saved.status, 200);
            assert.equal((await saved.json()).client.appName, 'Changed');
        }
    });
}
