/* Optional, same-origin browser library sync. Local playback never depends on the network. */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.BaotuoLibrarySync = api;
})(typeof window === 'undefined' ? globalThis : window, function () {
    'use strict';
    const STORAGE_KEY = 'baotuo_video_library_sync_v1';
    const kinds = ['history', 'favorites'];
    const limits = { history: 40, favorites: 80 };
    const empty = () => ({ revision: 0, history: [], favorites: [] });
    const copy = value => JSON.parse(JSON.stringify(value));
    const sameKey = (a, b) => a.kind === b.kind && a.key === b.key;
    function view(state, pending) {
        const out = {};
        for (const kind of kinds) {
            const values = new Map(state[kind].map(item => [item.key, item]));
            for (const c of pending) if (c.kind === kind) {
                if (c.value) values.set(c.key, c.value); else values.delete(c.key);
            }
            out[kind] = [...values.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, limits[kind]);
        }
        return out;
    }
    function valid(state) {
        if (!state || !Number.isSafeInteger(state.revision) || !kinds.every(k => Array.isArray(state[k]))) throw Error('站点返回了无效的同步数据');
        return state;
    }
    function put(q, kind, key, value, baseRevision) {
        const i = q.findIndex(c => c.kind === kind && c.key === key);
        const change = { kind, key, value: value == null ? null : copy(value), baseRevision: i < 0 ? baseRevision : q[i].baseRevision,
            id: Date.now().toString(36) + Math.random().toString(36).slice(2) };
        if (i < 0) q.push(change); else q[i] = change;
    }
    async function request(path, token, body) {
        const headers = { Accept: 'application/json' };
        if (token) headers.Authorization = 'Bearer ' + token;
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        try {
            const response = await fetch('/api/library-sync/' + path, { method: body === undefined ? 'GET' : 'POST', headers,
                body: body === undefined ? undefined : JSON.stringify(body), signal: controller.signal, credentials: 'omit', cache: 'no-store', redirect: 'error' });
            const result = await response.json().catch(() => ({}));
            if (!response.ok) throw Object.assign(Error(result.error || '服务器暂时不可用'), { status: response.status });
            return result;
        } finally { clearTimeout(timer); }
    }
    function controller({ storage, local, apply, status, api = request }) {
        // A single journal write commits revision, credentials and dirty keys together. Re-read after
        // awaits so in-flight requests cannot overwrite later edits, another tab's queue, or an unlink.
        const read = () => {
            try { const s = JSON.parse(storage.getItem(STORAGE_KEY) || 'null');
                if (!s || typeof s.token !== 'string' || !Array.isArray(s.queue)) return null;
                valid(s.state); return s;
            } catch (_) { return null; }
        };
        const write = s => storage.setItem(STORAGE_KEY, JSON.stringify(s));
        let busy = false, joining = false, disposed = false, enabled = true, timer, stoppedToken = '';
        function report(message) {
            const s = read();
            status({ linked: !!s && !s.unlinking, unlinking: !!s && s.unlinking === true, busy: busy || joining,
                pending: s ? s.queue.length : 0, message });
        }
        function active(s, token) { return !disposed && enabled && s && !s.unlinking && s.token === token && token !== stoppedToken; }
        function display(s) { apply(view(s.state, [...(s.localOnly || []), ...s.queue])); }
        function schedule() {
            if (!timer && !disposed && enabled) timer = setTimeout(() => { timer = null; refresh().catch(() => {}); }, 1800);
        }
        function changed(kind, key, value) {
            const s = read();
            if (!s || disposed || s.unlinking || s.token === stoppedToken) return;
            s.localOnly = (s.localOnly || []).filter(c => c.kind !== kind || c.key !== key);
            put(s.queue, kind, key, value, s.state.revision);
            write(s); report('本机变更等待同步'); schedule();
        }
        async function pair(path, code, consent) {
            if (consent !== true) throw Error('请先同意同步观看记录和收藏');
            if (!enabled || joining || read()) throw Error('无法重复配对');
            // Verify persistent storage is usable before creating a remote group.
            write(null); joining = true; report('正在连接…');
            try {
                const r = await api(path, null, path === 'join' ? { code } : {});
                if (disposed || !enabled || read()) throw Error('设备状态已改变，请重新打开同步设置');
                if (!r.token) throw Error('服务器没有返回设备凭据');
                const s = { token: r.token, state: valid(r.state), queue: [], unlinking: false };
                const mine = local();
                // Import only missing keys. A cloud record, even at a smaller progress, wins on pairing.
                for (const k of kinds) for (const item of mine[k]) if (!s.state[k].some(e => e.key === item.key)) put(s.queue, k, item.key, item, s.state.revision);
                write(s); display(s); schedule();
            } finally { joining = false; report(); }
        }
        function invalid(token, err) {
            const s = read();
            if (s && s.token === token && err.status === 401) { write(null); report('配对已失效；本机副本已保留'); return true; }
            return false;
        }
        async function code() {
            const s = read(); if (!s || !active(s, s.token)) throw Error('本机尚未配对');
            try { const r = await api('code', s.token, {}); if (!active(read(), s.token)) throw Error('配对已解除'); return r; }
            catch (err) { invalid(s.token, err); throw err; }
        }
        async function refresh() {
            let s = read();
            if (!s || busy || disposed || !enabled) return;
            if (s.unlinking) return unlink();
            const token = s.token;
            if (!active(s, token)) return;
            busy = true; report('正在同步…');
            let message, batchSize = 8;
            try {
                do {
                    const sent = s.queue.slice(0, batchSize);
                    let r;
                    try {
                        r = sent.length ? await api('changes', token, { changes: sent.map(({ id, ...change }) => change) }) : await api('state', token);
                    } catch (err) {
                        if (!sent.length || ![400, 413].includes(err.status)) throw err;
                        s = read(); if (!active(s, token)) return;
                        if (sent.length > 1) { batchSize = 1; continue; }
                        const idx = s.queue.findIndex(c => c.id === sent[0].id);
                        if (idx >= 0) {
                            const failed = s.queue.splice(idx, 1)[0];
                            s.localOnly = (s.localOnly || []).filter(c => !sameKey(c, failed)).concat(failed);
                            write(s); display(s);
                        }
                        continue;
                    }
                    s = read(); if (!active(s, token)) return;
                    const state = valid(r.state);
                    if (state.revision < s.state.revision) break; // a different tab has already advanced the journal
                    for (const c of sent) {
                        const i = s.queue.findIndex(p => sameKey(p, c));
                        if (i < 0) continue;
                        if (s.queue[i].id === c.id) s.queue.splice(i, 1);
                        else {
                            // A second edit was made during this POST. Only rebase if the first write landed.
                            const remote = state[c.kind].find(e => e.key === c.key);
                            if (c.value ? remote && remote.updatedAt === c.value.updatedAt : !remote) s.queue[i].baseRevision = state.revision;
                        }
                    }
                    s.state = state; write(s); display(s);
                } while (s.queue.length && active(s, token));
                message = '已同步 · ' + new Date().toLocaleTimeString() + (s.localOnly?.length ? `（${s.localOnly.length} 项超出限制，仅保存在本机）` : '');
            } catch (err) {
                if (!invalid(token, err)) message = '同步暂停，本机记录保留。' + (err.status ? err.message : '联网后自动重试');
            } finally { busy = false; if (!disposed && active(read(), token)) report(message); else if (!disposed) report(); }
        }
        let revoking = false;
        async function unlink() {
            const s = read(); if (!s || revoking) return;
            // Persist a revocation-only credential BEFORE network I/O; never resume changes after offline unlink.
            stoppedToken = s.token; s.unlinking = true; s.queue = []; write(s); clearTimeout(timer); timer = null;
            revoking = true; report('本机已停止同步，正在解除整组配对…');
            try {
                try { await api('unlink', s.token, {}); } catch (err) { if (err.status !== 401) throw err; }
                if (read()?.token === s.token) write(null);
                report('已解除整组配对；本机副本已保留');
            } catch (err) { report('本机已停止同步；联网后重试解除整组配对'); }
            finally { revoking = false; }
        }
        return { changed, pair, code, refresh, unlink,
            start() { const s = read(); if (s && !s.unlinking) display(s); report(); },
            storageChanged() { const s = read(); if (s && active(s, s.token)) display(s); report(); },
            setEnabled(value) { enabled = value; if (value) refresh().catch(() => {}); },
            stop() { disposed = true; clearTimeout(timer); } };
    }
    return { controller, STORAGE_KEY };
});
