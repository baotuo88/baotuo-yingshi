'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { matchEpisode } = require('../public/episode-match');
const testMatch = (label, names, options = {}) => matchEpisode({ title: '测试剧', episodeName: label, ...options.from },
    { title: '测试剧', ...options.to, episodes: names.map(x => typeof x === 'string' ? { name: x } : x) });

test('only the unique matching episode is recommended, not the same index', () => {
    for (const [label, equivalent] of [['第十二集', 'EP12'], ['第两百零一话', '第201集'], ['第２１集', '第二十一集'],
        ['第三回', '03'], ['第〇九集', 'E9'], ['一百一十集', '110集']]) {
        assert.equal(testMatch(label, ['预告', equivalent, '第11集']).index, 1, label);
    }
    assert.equal(testMatch('第12集', ['第十二集', 'EP012']).index, -1);
    assert.equal(testMatch('第3集', [{ name: '第3集', rawName: '' }]).index, -1);
});
test('season can be explicit in program title or episode label but may not be guessed', () => {
    assert.equal(testMatch('第3集', ['S01E03', 'Ｓ０２Ｅ０３'], { from: { title: '测试剧 第二季' } }).index, 1);
    assert.equal(testMatch('S02E03', ['第一季第三集', '第二季 第三集']).index, 1);
    assert.equal(testMatch('2x03', ['第3集'], { to: { title: '测试剧 Season 2' } }).index, 0);
    assert.equal(testMatch('S02E03', ['S02E03', '第3集']).index, -1);
    assert.equal(testMatch('第3集', ['s01e03']).index, -1);
    assert.equal(testMatch('s01e03', ['s01e03'], { from: { title: '测试剧 第二季' } }).index, -1);
    assert.equal(testMatch('第3集', ['第3集'], { from: { title: '测试剧 第二季' }, to: { title: '测试剧 第一季' } }).index, -1);
});
test('different titles, editions, trailers and ambiguous ranges are never silently selected', () => {
    assert.equal(testMatch('第3集', ['EP3'], { to: { title: '测试剧：续篇' } }).index, -1);
    assert.equal(testMatch('第3集', ['EP3'], { from: { year: 2020 }, to: { year: '2024' } }).index, -1);
    for (const variant of ['剪辑版', '预告', '精编版', '花絮', '特别篇', 'Director’s Cut', '官方预告片']) {
        const title = '测试剧 ' + variant;
        assert.equal(testMatch('第3集', ['第3集'], { from: { title }, to: { title } }).index, -1, title);
    }
    for (const label of ['正片','HD','1080p','720','2024','第3-4集','第3集上','第3集（预告）','预告03', 'S0E03','第零集','第三百十二集','十一十集','']) {
        assert.equal(testMatch(label, [label]).index, -1, label);
    }
});
test('incomplete input is rejected; same matcher also loads as a standalone browser global', () => {
    for (const [a,b] of [[null,null],[{},{}],[{}, {episodes: []}],[{title:'a'}, {title:'a',episodes:[null]}]]) {
        assert.equal(matchEpisode(a,b).index, -1);
    }
    const ctx = { window: {} }; vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/episode-match.js'),'utf8'), ctx);
    assert.equal(ctx.window.BaotuoEpisodeMatch.matchEpisode({ title:'X', episodeName:'第十集' }, { title:'X', episodes:[{name:'EP10'}] }).index, 0);
});
