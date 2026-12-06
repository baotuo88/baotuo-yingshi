'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

const MINUTE = 60_000;
const LIMITS = { history: 40, favorites: 80 };
const hash = s => crypto.createHash('sha256').update(s).digest('hex');
const plain = o => o !== null && typeof o === 'object' && !Array.isArray(o);
const fail = (status, message) => { throw Object.assign(new Error(message), { publicStatus: status }); };
const invalid = () => fail(400, '同步数据格式无效');
const unauthorized = () => fail(401, '设备未绑定或绑定已失效');

function cleanEntry(key, value) {
    if (!plain(value) || (value.key !== undefined && value.key !== key)) invalid();
    if (Buffer.byteLength(JSON.stringify(value)) > 16 * 1024) fail(413, '单条同步记录超过 16 KiB');
    const copyFields = (src, dst, fields) => {
        for (const field of fields) {
            const v = src[field];
            if (v === null || v === undefined) continue;
            if (typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))) dst[field] = v;
            else invalid();
        }
        return dst;
    };
    const sourceFields = ['site_key', 'site_name', 'vod_id', 'vod_name', 'vod_pic', 'latency'];
    const entry = copyFields(value, { key }, [...sourceFields, 'name', 'pic', 'year', 'episodeName']);
    for (const field of ['episodeIndex', 'duration', 'progress', 'percent', 'updatedAt']) {
        if (value[field] == null) continue;
        if (!Number.isFinite(value[field]) || value[field] < 0) invalid();
        entry[field] = value[field];
    }
    if (value.finished !== undefined) {
        if (typeof value.finished !== 'boolean') invalid();
        entry.finished = value.finished;
    }
    if (value.sources !== undefined) {
        if (!Array.isArray(value.sources) || value.sources.length > 12) invalid();
        entry.sources = value.sources.map(src => plain(src) ? copyFields(src, {}, sourceFields) : invalid());
    }
    return entry;
}

function liveRows(group, kind) {
    return Object.values(group[kind]).filter(r => r.value).sort((a, b) =>
        (b.value.updatedAt || 0) - (a.value.updatedAt || 0) || b.rev - a.rev);
}
function state(group) {
    return { revision: group.revision, history: liveRows(group, 'history').map(r => r.value),
        favorites: liveRows(group, 'favorites').map(r => r.value) };
}

// Synchronous transactions match the rest of this single-process server. Persist
// each group independently by atomic rename; a failed batch never changes disk.
function createLibrarySyncRouter({ dir, enabled = true, now = Date.now, maxGroups = 256 }) {
    const router = express.Router();
    const tickets = new Map(); // pair codes deliberately expire across restarts
    const rates = new Map();
    const filename = id => path.join(dir, id + '.json');
    function read(id) {
        try { return JSON.parse(fs.readFileSync(filename(id), 'utf8')); }
        catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    }
    function save(id, group) {
        const tmp = filename(id) + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(group), { mode: 0o600 });
        fs.renameSync(tmp, filename(id));
    }
    function limit(key, count, window) {
        const t = now();
        let r = rates.get(key);
        if (!r || r.until <= t) {
            if (rates.size >= 4096) {
                for (const [k, v] of rates) if (v.until <= t) rates.delete(k);
                if (rates.size >= 4096 && !rates.has(key)) fail(429, '请求过多，请稍后再试');
            }
            r = { until: t + window, count: 0 };
            rates.set(key, r);
        }
        if (++r.count > count) fail(429, '请求过于频繁，请稍后再试');
    }
    function device(id, group) {
        const token = id + '.' + crypto.randomBytes(32).toString('base64url');
        group.devices.push(hash(token));
        return token;
    }
    function requireDevice(req, res, next) {
        const m = /^Bearer ([a-f0-9]{32}\.[A-Za-z0-9_-]{43})$/i.exec(req.get('authorization') || '');
        if (!m) unauthorized();
        const token = m[1], id = token.slice(0, 32), group = read(id), digest = hash(token);
        if (!group || !group.devices.includes(digest)) unauthorized();
        req.library = { id, group, digest };
        next();
    }
    function discardTickets(id) {
        for (const [k, v] of tickets) if (v.id === id || v.until <= now()) tickets.delete(k);
    }

    router.use((req, res, next) => {
        res.set('Cache-Control', 'no-store');
        if (!enabled) fail(503, '站点已关闭跨设备同步');
        limit('ip:' + req.ip, 240, MINUTE);
        limit('all', 2400, MINUTE);
        next();
    });
    const json = express.json({ limit: '512kb', inflate: false });
    router.post('/create', json, (req, res) => {
        if (!req.is('application/json')) fail(415, '请使用 JSON 请求');
        limit('create:' + req.ip, 6, 60 * MINUTE);
        limit('create-global', 48, 60 * MINUTE);
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        if (fs.readdirSync(dir).filter(f => /^[a-f0-9]{32}\.json$/.test(f)).length >= maxGroups) fail(507, '同步组已达站点容量上限');
        const id = crypto.randomBytes(16).toString('hex');
        const group = { revision: 0, devices: [], history: {}, favorites: {} };
        const token = device(id, group);
        save(id, group);
        res.json({ token, state: state(group) });
    });
    router.post('/code', requireDevice, (req, res) => {
        const { id, group } = req.library;
        if (group.devices.length >= 8) fail(409, '每个同步组最多绑定 8 台设备');
        limit('issue:' + id, 8, 5 * MINUTE);
        discardTickets(id);
        let code;
        do { code = String(crypto.randomInt(100_000_000)).padStart(8, '0'); } while (tickets.has(code));
        const expiresAt = now() + 5 * MINUTE;
        tickets.set(code, { id, until: expiresAt });
        res.json({ code, expiresAt });
    });
    router.post('/join', (req, res, next) => {
        limit('join:' + req.ip, 20, 5 * MINUTE);
        limit('join-global', 120, 5 * MINUTE);
        next();
    }, json, (req, res) => {
        const code = req.body?.code;
        const ticket = typeof code === 'string' && /^\d{8}$/.test(code) && tickets.get(code);
        if (!ticket || ticket.until <= now()) fail(400, '配对码错误或已过期');
        const group = read(ticket.id);
        if (!group || group.devices.length >= 8) fail(400, '配对码错误或已过期');
        const token = device(ticket.id, group);
        save(ticket.id, group);
        tickets.delete(code);
        res.json({ token, state: state(group) });
    });
    router.get('/state', requireDevice, (req, res) => res.json({ state: state(req.library.group) }));
    router.post('/changes', requireDevice, json, (req, res) => {
        const { id, digest } = req.library;
        limit('write:' + digest, 90, MINUTE);
        // Body parsing may yield. Recheck credentials and reload current data
        // before committing so concurrent requests or unlink cannot race us.
        const group = read(id);
        if (!group || !group.devices.includes(digest)) unauthorized();
        const changes = req.body?.changes;
        if (!Array.isArray(changes) || changes.length > 32) invalid();
        const base = group.revision, rev = base + 1, seen = new Set();
        let dirty = false;
        for (const change of changes) {
            if (!plain(change)) invalid();
            const { kind, key, baseRevision, value } = change;
            if (typeof kind !== 'string' || !Object.hasOwn(LIMITS, kind) || typeof key !== 'string' || !key.trim() || key.length > 512 ||
                !Number.isSafeInteger(baseRevision) || baseRevision < 0 || baseRevision > base) invalid();
            const keyHash = hash(key), slot = kind + keyHash;
            if (seen.has(slot)) invalid();
            seen.add(slot);
            const entry = value === null ? null : cleanEntry(key, value);
            if ((group[kind][keyHash]?.rev || 0) > baseRevision) continue;
            group[kind][keyHash] = { rev, value: entry };
            dirty = true;
        }
        if (dirty) {
            for (const kind of Object.keys(LIMITS)) {
                // Retain tombstones for explicit deletes AND evictions. Never
                // silently drop them: old offline edits could resurrect a key.
                if (Object.keys(group[kind]).length > 4096) fail(507, '同步组不同记录数已达上限，请解绑后重新配对');
                for (const row of liveRows(group, kind).slice(LIMITS[kind])) { row.rev = rev; row.value = null; }
            }
            group.revision = rev;
            save(id, group);
        }
        res.json({ state: state(group) });
    });
    router.post('/unlink', requireDevice, (req, res) => {
        const { id } = req.library;
        fs.unlinkSync(filename(id));
        discardTickets(id);
        res.json({ ok: true });
    });
    router.use((req, res) => res.status(404).json({ error: '未知同步接口' }));
    router.use((err, req, res, next) => {
        if (res.headersSent) return next(err);
        const status = err.publicStatus || (err.type === 'entity.too.large' ? 413 :
            err.type === 'entity.parse.failed' ? 400 : err.status === 415 ? 415 : 500);
        if (status === 500) console.error('[LibrarySync] storage error:', err.code || err.name);
        res.status(status).json({ error: err.publicStatus ? err.message : status === 413 ? '同步请求过大' : status === 500 ? '同步存储暂不可用' : '无效的同步请求' });
    });
    return router;
}
module.exports = { createLibrarySyncRouter };
