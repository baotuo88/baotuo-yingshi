'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');
const { controller } = require('../public/library-sync');
const vm = require('node:vm');

// Exercise the homepage's own selection logic, including two results from the same site.
// Capture Vue's options without mounting a DOM or downloading its CDN runtime.
function pageMethods() {
    const page = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const script = page.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
    let methods;
    vm.runInNewContext(script, { Vue: { reactive: v => v, createApp: opts => { methods = opts.methods; return { mount() {} }; } },
        window: { location: { pathname: '/', search: '' }, history: { replaceState() {} } }, clearTimeout,
        fetch: async () => ({ json: async () => ({ ok: false }) }) });
    return methods;
}
function resumeSelection(entry) {
    const methods = pageMethods();
    let selected;
    methods.resumeWatch.call({ openDetail: (group, update, resume) => methods.openDetail.call({
        switchSource: (source, opts) => { selected = [source.site_key, String(source.vod_id), opts.resume.episodeIndex, opts.resume.progress]; }
    }, group, false, resume) }, entry);
    return selected;
}

// Real Express routes + the browser's actual sync controller. Only per-device storage and
// Vue's local view are substituted; no mocked server responses or shared device state.
test('paired browsers resume the saved episode, merge offline changes, and revoke the entire group', async t => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'baotuo-library-e2e-'));
    const env = { DB_PATH: path.join(tmp, 'db.json'), LIBRARY_SYNC_ENABLED: '1' };
    const old = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    Object.assign(process.env, env);
    const entry = require.resolve('../server');
    delete require.cache[entry];
    t.after(() => {
        for (const [key, value] of Object.entries(old)) {
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
        delete require.cache[entry];
        fs.rmSync(tmp, { recursive: true, force: true });
    });
    const server = require('../server').listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    const url = `http://127.0.0.1:${server.address().port}/api/library-sync/`;
    function device() {
        const map = new Map();
        const d = { library: { history: [], favorites: [] }, requests: [], online: true };
        d.sync = controller({ storage: { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, v) },
            local: () => d.library, apply: lib => { d.library = lib; }, status: status => { d.status = status; },
            api: async (route, token, body) => {
                d.requests.push(route);
                if (!d.online) throw Error('offline');
                const headers = { 'Content-Type': 'application/json' };
                if (token) headers.Authorization = 'Bearer ' + token;
                const res = await fetch(url + route, { method: body === undefined ? 'GET' : 'POST', headers, body: JSON.stringify(body) });
                const data = await res.json();
                if (!res.ok) throw Object.assign(Error(data.error || 'request failed'), { status: res.status });
                return data;
            } });
        t.after(() => d.sync.stop());
        d.sync.start();
        return d;
    }
    const pc = device(), phone = device();
    const film = { key: 'primary:42', site_key: 'primary', vod_id: '42', name: '本地测试片', episodeIndex: 2, episodeName: '第3集', progress: 760, duration: 1400, updatedAt: Date.now() };
    film.sources = [{ site_key: 'primary', vod_id: '41', vod_name: '不同线路' }, { site_key: 'primary', vod_id: '42', vod_name: film.name }];
    const favorite = { ...film, year: '2020', key: 'movie:测试片|2020' };
    pc.library = { history: [film], favorites: [favorite] };
    pc.sync.changed('history', film.key, film);
    await pc.sync.refresh();
    assert.deepEqual(pc.requests, []);
    await pc.sync.pair('create', '', true);
    await pc.sync.refresh();
    const { code } = await pc.sync.code();
    await phone.sync.pair('join', code, true);
    assert.deepEqual(phone.library.history.map(x => [x.site_key, String(x.vod_id), x.episodeIndex, x.progress]), [['primary', '42', 2, 760]]);
    assert.deepEqual(resumeSelection(phone.library.history[0]), ['primary', '42', 2, 760]);
    assert.deepEqual(phone.library.favorites.map(x => x.key), [favorite.key]);
    assert.equal(phone.library.favorites[0].year, '2020');
    phone.online = false;
    phone.sync.changed('favorites', favorite.key, { ...favorite, updatedAt: Date.now() + 1 });
    phone.sync.changed('history', film.key, { ...film, progress: 810 });
    await phone.sync.refresh();
    pc.sync.changed('favorites', favorite.key, null);
    await pc.sync.refresh();
    phone.online = true;
    await phone.sync.refresh();
    await pc.sync.refresh();
    assert.equal(pc.library.history[0].progress, 810);
    assert.deepEqual(phone.library.favorites, []);
    // A confirmed source switch writes the new entry and tombstones the old key.
    // On the other browser the same episode can occupy a different index on B.
    const sourceB = { site_key: 'backup', vod_id: '99', vod_name: film.name };
    const episodes = Array.from({length: 6}, (_, i) => ({name: i === 5 ? '第3集' : '其他集', url: 'https://example.test/' + i}));
    const ctx = Object.assign({}, pageMethods(), { currentGroup: { name: film.name, sources: [...film.sources, sourceB] },
        fallbackTrial: { row: { source: sourceB, episodes, index: 5 }, oldKey: film.key, id: 'trial-b', position: 810 },
        activeFrame: 0, $refs: { playerFrame: {} }, watchHistory: pc.library.history.slice(), favorites: [],
        librarySync: pc.sync, saveLibrary() {}, loadSkipMark() {}, watchRoute: () => '/watch' });
    ctx.commitFallback(812, 1400);
    await pc.sync.refresh();
    await phone.sync.refresh();
    assert.deepEqual(phone.library.history.map(row => row.key), ['backup:99']);
    assert.deepEqual(resumeSelection(phone.library.history[0]), ['backup', '99', 5, 812]);
    await phone.sync.unlink();
    await pc.sync.refresh();
    assert.equal(pc.status.linked, false);
    assert.equal(phone.status.linked, false);
    assert.equal(pc.library.history[0].progress, 812);
});
