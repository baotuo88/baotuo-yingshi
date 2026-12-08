'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Hls = require('../public/vendor/hls/hls.min.js');
const script = fs.readFileSync(path.join(__dirname, '../public/player.html'), 'utf8').match(/<script>\s*([\s\S]*?)<\/script>/)[1];
const { ErrorTypes: T, ErrorDetails: D, Events: E } = Hls;
const tick = () => new Promise(r => setImmediate(r));
function iframe(t, query = '', native = false) {
    const messages = [], loads = [], requests = [], seeks = [], events = new Map();
    const on = (name, callback) => events.set(name, [...(events.get(name) || []), callback]);
    const emit = name => (events.get(name) || []).forEach(fn => fn());
    let hls, resolveSign, recoveries = 0;
    const video = { currentTime: 0, duration: 600, seeking: false, paused: false,
        seekable: { length: 1, start: () => 0, end: () => 600 }, addEventListener: on };
    const window = { Hls, parent: { postMessage: msg => messages.push(msg) }, addEventListener() {},
        location: { origin: 'https://local', search: '?url=https://stream.test/a.m3u8&t=30' + query },
        yzmplayer: class {
            constructor() {
                this.video = video;
                if (native) return;
                hls = new window.Hls();
                // Keep the shipped constructor, constants, config and event emitter. No real MSE/network in Node.
                Object.defineProperty(hls, 'media', { get: () => video });
                hls.loadSource = url => { loads.push([url, hls.config.startPosition]); video.currentTime = 0; };
                hls.recoverMediaError = () => { recoveries++; };
            }
            on(name, fn) { on(name, fn); } play() {} seek(pos) { seeks.push(pos); video.currentTime = pos; }
        } };
    const fetch = url => { requests.push(url); return new Promise(resolve => { resolveSign = resolve; }); };
    vm.runInNewContext(script, { window, document: { getElementById: () => ({ classList: { add() {} } }), querySelector: () => null }, URLSearchParams, fetch });
    t.after(() => hls?.destroy());
    return { requests, messages, loads, video, emit, seeks, recoveries: () => recoveries,
        sign: (ok, body) => resolveSign({ ok, json: async () => body }),
        fail(type = T.NETWORK_ERROR, details = D.MANIFEST_LOAD_ERROR, extra = {}) {
            hls.trigger(E.ERROR, { type, details, fatal: true, ...extra });
        } };
}
test('only an opaque fatal Hls network load/timeout can request a signature', t => {
    for (const [type, details, data] of [
        [T.NETWORK_ERROR, D.MANIFEST_LOAD_ERROR, {response:{code:401}}],
        [T.NETWORK_ERROR, D.FRAG_LOAD_ERROR, {response:{code:0},networkDetails:{status:403}}],
        [T.NETWORK_ERROR, D.KEY_LOAD_ERROR, {networkDetails:{status:404}}],
        [T.NETWORK_ERROR, D.MANIFEST_PARSING_ERROR], [T.NETWORK_ERROR, D.LEVEL_PARSING_ERROR],
        [T.MEDIA_ERROR, D.FRAG_PARSING_ERROR], [T.MEDIA_ERROR, D.FRAG_DECRYPT_ERROR],
        [T.MEDIA_ERROR, D.BUFFER_INCOMPATIBLE_CODECS_ERROR], [T.OTHER_ERROR, D.INTERNAL_EXCEPTION],
        [T.NETWORK_ERROR, D.LEVEL_LOAD_TIMEOUT, {fatal:false}]
    ]) {
        const f = iframe(t); f.fail(type, details, data);
        assert.equal(f.requests.length, 0, details); assert.equal(f.recoveries(), 0, details);
    }
    const f = iframe(t, '', true); f.emit('error');
    assert.equal(f.requests.length, 0); assert.equal(f.messages.at(-1).type, 'error');
});
test('pending duplicate events do not race signing; reload preserves actual progress and retries only once', async t => {
    const f = iframe(t); f.emit('loadedmetadata'); f.video.currentTime = 80;
    f.fail(T.NETWORK_ERROR, D.FRAG_LOAD_TIMEOUT); f.fail(); f.emit('error');
    assert.deepEqual(f.requests, ['/api/play/sign?url=https%3A%2F%2Fstream.test%2Fa.m3u8']);
    assert.deepEqual(f.messages.map(m => m.type), ['ready','notice']); assert.match(f.messages.at(-1).message, /无法确定.*CORS/);
    f.sign(true, {url:'/api/play/proxy?signed'}); await tick();
    assert.deepEqual(f.loads, [['/api/play/proxy?signed',80]]); f.emit('timeupdate'); f.emit('loadedmetadata');
    assert.deepEqual(f.seeks,[30]); assert.ok(!f.messages.some(m => m.type === 'progress' || /已切换/.test(m.message)));
    f.fail(); f.emit('error'); assert.equal(f.requests.length,1); assert.equal(f.messages.filter(m=>m.type==='error').length,1);
    assert.match(f.messages.at(-1).message,/代理加载也未成功/);
});
test('disabled or refused signatures never claim proxy playback/failure', async t => {
    const off = iframe(t,'&proxy=0'); off.fail(); assert.equal(off.requests.length,0); assert.match(off.messages.at(-1).message,/未启用/);
    for (const [ok,body] of [[false,{error:'未获准'}],[true,{}]]) {
        const f=iframe(t); f.fail(); f.sign(ok,body); await tick(); f.fail();
        assert.deepEqual(f.loads,[]); assert.match(f.messages.at(-1).message,/未使用代理/); assert.equal(f.requests.length,1);
    }
});
test('recoverable media buffer errors get one local recovery, never a proxy', t => {
    const f=iframe(t); f.fail(T.MEDIA_ERROR,D.BUFFER_APPEND_ERROR); f.fail(T.MEDIA_ERROR,D.BUFFER_APPEND_ERROR); f.fail();
    assert.equal(f.recoveries(),1); assert.equal(f.requests.length,0); assert.equal(f.messages.at(-1).type,'error');
});
test('trial proxy switch requires fresh seek and advancing playback', async t=>{
    const f=iframe(t,'&trial=1'); f.emit('seeked'); f.emit('playing'); f.fail();
    f.video.currentTime=30.6; f.emit('timeupdate'); f.sign(true,{url:'/proxy'}); await tick();
    f.emit('loadedmetadata'); f.emit('playing'); f.video.currentTime=30.5; f.emit('timeupdate');
    assert.ok(!f.messages.some(m=>m.type==='fallback-started'));
    f.emit('seeked'); f.emit('timeupdate'); f.video.currentTime=31; f.emit('timeupdate');
    assert.equal(f.messages.filter(m=>m.type==='fallback-started').length,1);
});
