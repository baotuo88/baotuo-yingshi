'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
function page(fetch) {
    let options;
    const document = { activeElement: null };
    vm.runInNewContext(html.match(/<script>\s*([\s\S]*?)<\/script>/)[1], {
        Vue: { reactive: x => x, createApp: o => { options = o; return { mount() {} }; } },
        document, navigator: { language: 'zh-CN', onLine: true }, window: {}, fetch, AbortController, setTimeout, clearTimeout
    });
    return { ctx: Object.assign(options.data(), options.methods), document };
}
test('recommendation failure settles loading without discarding search state; empty results settle too', async () => {
    for (const response of [{ ok: false }, { ok: true, json: async () => ({results: []}) }]) {
        const {ctx} = page(async () => response);
        ctx.keyword = '测试片名'; ctx.$nextTick = () => {}; ctx.loadHeroLogos = () => {};
        await ctx.fetchHero();
        assert.equal(ctx.heroLoading, false);
        assert.equal(ctx.heroError, !response.ok);
        assert.equal(ctx.keyword, '测试片名');
        assert.equal(ctx.heroList.length, 0);
    }
});
test('native dialog uses showModal and restores launcher focus on close, with search fallback', () => {
    const {ctx, document} = page();
    let opened = 0, closed = 0, restored = 0, fallback = 0;
    const launcher = { isConnected: true, focus() { restored++; } };
    document.activeElement = launcher;
    ctx.$refs = { syncDialog: { open: false, showModal() { opened++; this.open = true; }, close() { closed++; this.open = false; } },
        searchInput: { focus() { fallback++; } } };
    ctx.openSyncDialog(); ctx.openSyncDialog();
    assert.equal(opened, 1);
    ctx.closeSyncDialog(); ctx.onSyncDialogClose();
    assert.equal(closed, 1); assert.equal(restored, 1);
    ctx.openSyncDialog(); launcher.isConnected = false;
    ctx.onSyncDialogClose(); assert.equal(fallback, 1);
});
test('failed recommendation rows can be retried without reloading successful rows', async () => {
    const calls = []; let retry = false;
    const {ctx} = page(async url => {
        calls.push(url);
        const fail = url.includes('/trending/tv/') && !retry;
        return { ok: !fail, json: async () => ({ results: [{ id: 1, poster_path: '/poster.jpg' }] }) };
    });
    ctx.refreshHotRows = () => {};
    await ctx.fetchAllLists();
    assert.equal(calls.length, 8);
    assert.equal(ctx.listStatus.tvList, 'error');
    assert.equal(ctx.listStatus.movieList, 'ready');
    const movies = ctx.movieList;
    retry = true;
    await ctx.fetchAllLists(true);
    assert.equal(calls.length, 9);
    assert.equal(ctx.listStatus.tvList, 'ready');
    assert.equal(ctx.movieList, movies);
});

test('a modal interior click does not dismiss, backdrop click does', () => {
    const {ctx} = page(); let closed = 0;
    const modal = { getBoundingClientRect: () => ({left: 10, right: 90, top: 10, bottom: 90}) };
    ctx.$refs = { syncDialog: modal }; ctx.closeSyncDialog = () => { closed++; };
    ctx.dismissSyncBackdrop({target: {}, clientX: 0, clientY: 0});
    ctx.dismissSyncBackdrop({target: modal, clientX: 20, clientY: 20});
    assert.equal(closed, 0);
    ctx.dismissSyncBackdrop({target: modal, clientX: 5, clientY: 20});
    assert.equal(closed, 1);
});
