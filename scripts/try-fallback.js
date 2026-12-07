'use strict';
// Manual media acceptance fixture. Only this process sees the disposable database.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const { spawnSync } = require('node:child_process');
const express = require('express');

const host = process.argv[2] || '127.0.0.1';
if (!net.isIPv4(host) || host === '0.0.0.0' || !Object.values(os.networkInterfaces()).flat().some(i => i && i.address === host)) {
    throw Error('请使用本机网卡上的 IPv4 地址；不填时仅监听 127.0.0.1');
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'baotuo-media-check-'));
let server;
function cleanup() {
    // Only remove the exact private directory allocated for this invocation.
    if (path.dirname(dir) === os.tmpdir() && /^baotuo-media-check-[\w-]+$/.test(path.basename(dir))) fs.rmSync(dir, { recursive: true, force: true });
}
process.once('exit', cleanup);
async function main() {
    const video = path.join(dir, 'fixture.mp4');
    const gen = spawnSync('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=96x64:rate=2', '-t', '780', '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '4', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', video], { stdio: 'inherit' });
    if (gen.error || gen.status !== 0) throw Error('未能生成验收视频：请确认 ffmpeg 支持 lavfi 和 libx264');
    const db = path.join(dir, 'db.json');
    Object.assign(process.env, { DB_PATH: db, HEALTH_CHECK: '0', ADMIN_PASSWORD: crypto.randomBytes(32).toString('hex'),
        BACKUP_DIR: path.join(dir, 'backups'), ADAPTER_DIR: path.join(dir, 'adapters'), LIBRARY_SYNC_ENABLED: '1',
        TMDB_API_KEY: '', TMDB_READ_TOKEN: '', PANSOU_URL: '', API_ALLOWED_ORIGINS: '', TRUST_PROXY: '0', NO_PROXY: host, no_proxy: host });
    const app = express();
    const title = '换源验收第一季';
    let origin;
    app.get('/fixture/video.mp4', (req, res) => res.sendFile(video));
    app.get('/fixture/:site/api', (req, res) => {
        const site = req.params.site;
        if (!['a','b','bad'].includes(site)) return res.sendStatus(404);
        const order = site === 'a' ? [1,2,3] : [3,1,2];
        const media = site === 'bad' ? '/fixture/unavailable.mp4' : '/fixture/video.mp4';
        res.json({ list: [{ vod_id: site, vod_name: title, vod_year: '2025', type_name: '电视剧', vod_play_from: 'mp4',
            vod_play_url: order.map(n => `第${n}集$${origin}${media}?site=${site}&ep=${n}`).join('#') }] });
    });
    app.get('/fixture/unavailable.mp4', (_, res) => res.sendStatus(404));
    server = app.listen(0, host);
    await require('node:events').once(server, 'listening');
    origin = `http://${host}:${server.address().port}`;
    fs.writeFileSync(db, JSON.stringify({ sites: ['a','b','bad'].map(key => ({ key, name: key === 'bad' ? '故障线路' : '线路 ' + key.toUpperCase(), api: `${origin}/fixture/${key}/api`, active: true })), settings: {} }));
    app.use(require('../server'));
    console.log(`独立测试站：${origin}/   搜索：${title}\nA/B 的第三集排序不同；故障线路返回 404。视频总长 13 分钟。\n请勿导入私人记录；按 Ctrl+C 结束并删除本次测试数据。`);
    for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => { server.close(); process.exit(0); });
}
main().catch(err => { console.error(err.message); if (server) server.close(); process.exitCode = 1; });
