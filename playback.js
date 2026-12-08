'use strict';

const dns = require('dns');
const http = require('http');
const https = require('https');
const net = require('net');
const axios = require('axios');

const BLOCKED_HOSTS = new Set([
    'localhost',
    'metadata',
    'metadata.google.internal',
    'instance-data',
    'instance-data.ec2.internal'
]);
const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'];

function normalizeIp(value) {
    return String(value || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
}

function ipv4Parts(value) {
    const parts = normalizeIp(value).split('.');
    if (parts.length !== 4) return null;
    const nums = parts.map(part => Number(part));
    if (nums.some(num => !Number.isInteger(num) || num < 0 || num > 255)) return null;
    return nums;
}

function isPrivateIpv4(value) {
    const parts = ipv4Parts(value);
    if (!parts) return false;
    const [a, b, c] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
    if (a === 192 && b === 168) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 198 && b === 51 && c === 100) return true;
    if (a === 203 && b === 0 && c === 113) return true;
    if (a >= 224) return true;
    return false;
}

function isPrivateIpv6(value) {
    const ip = normalizeIp(value);
    if (!net.isIPv6(ip)) return false;
    if (ip === '::' || ip === '::1') return true;
    if (/^f[cd][0-9a-f]{2}:/.test(ip)) return true;
    if (/^fe[89ab][0-9a-f]:/.test(ip)) return true;
    if (/^2001:db8:/.test(ip)) return true;
    const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIpv4(mapped[1]);
    const mappedHex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
        const high = parseInt(mappedHex[1], 16);
        const low = parseInt(mappedHex[2], 16);
        return isPrivateIpv4([(high >> 8) & 255, high & 255, (low >> 8) & 255, low & 255].join('.'));
    }
    return false;
}

function isPrivateIp(value) {
    const ip = normalizeIp(value);
    return net.isIPv4(ip) ? isPrivateIpv4(ip) : (net.isIPv6(ip) ? isPrivateIpv6(ip) : false);
}

function isBlockedHostname(value) {
    const host = normalizeIp(value).replace(/\.$/, '');
    if (!host) return true;
    if (BLOCKED_HOSTS.has(host)) return true;
    if (BLOCKED_SUFFIXES.some(suffix => host.endsWith(suffix))) return true;
    if (net.isIP(host)) return isPrivateIp(host);
    return false;
}

function normalizeTarget(raw) {
    let value = String(raw == null ? '' : raw).trim();
    if (!value) throw new Error('缺少播放地址');
    if (value.startsWith('//')) value = 'https:' + value;
    let url;
    try { url = new URL(value); } catch (error) { throw new Error('播放地址格式不正确'); }
    if (!/^https?:$/.test(url.protocol)) throw new Error('只允许 http/https 播放地址');
    if (url.username || url.password) throw new Error('播放地址不能包含账号密码');
    if (!url.hostname) throw new Error('播放地址缺少域名');
    return url;
}

// A malformed entry disables the whole VOD policy; never broaden a typo.
function parseVodOrigins(raw) {
    const origins = new Set();
    for (const item of String(raw || '').split(',')) {
        const value = item.trim();
        if (!/^https:\/\/[^\s\\/@*?#%]+\/?$/i.test(value)) return new Set();
        try {
            const url = new URL(value);
            if (isBlockedHostname(url.hostname)) return new Set();
            origins.add(url.origin);
        } catch { return new Set(); }
    }
    return origins;
}

function vodTarget(raw, origins, base) {
    if (typeof raw !== 'string' || !raw || raw.length > 4096 || /[\x00-\x20\x7f\\]|\{\$/.test(raw)) throw new Error('播放地址格式不正确');
    if ((!base && !/^https:\/\//i.test(raw)) || /^(?:[a-z][\w+.-]*:)?\/\/[^/?#]*@/i.test(raw)) throw new Error('只允许无凭据的 HTTPS 地址');
    const url = new URL(raw, base);
    if (url.href.length > 4096 || url.protocol !== 'https:' || url.username || url.password || !origins.has(url.origin)) throw new Error('播放地址不在允许名单');
    return url;
}

async function assertPublicUrl(raw) {
    const url = normalizeTarget(raw);
    const host = normalizeIp(url.hostname);
    if (isBlockedHostname(host)) throw new Error('禁止代理内网或本机地址');
    if (net.isIP(host)) {
        if (isPrivateIp(host)) throw new Error('禁止代理内网或本机地址');
        return url;
    }
    const records = await dns.promises.lookup(host, { all: true, verbatim: true });
    if (!records.length) throw new Error('播放地址无法解析');
    if (records.some(record => isPrivateIp(record.address))) throw new Error('禁止代理内网或本机地址');
    return url;
}

function safeLookup(hostname, options, callback) {
    const wantsAll = options && typeof options === 'object' && options.all;
    dns.lookup(hostname, { all: true, verbatim: true }, (error, records) => {
        if (error) return callback(error);
        if (!records || !records.length) return callback(new Error('播放地址无法解析'));
        if (records.some(record => isPrivateIp(record.address))) return callback(new Error('禁止代理内网或本机地址'));
        if (wantsAll) return callback(null, records);
        callback(null, records[0].address, records[0].family);
    });
}

const httpAgent = new http.Agent({ keepAlive: true, lookup: safeLookup });
const httpsAgent = new https.Agent({ keepAlive: true, lookup: safeLookup });

function upstreamHeaders(site, range) {
    const headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        'Accept': '*/*',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'Accept-Encoding': 'identity'
    };
    const originSource = site && (site.api || site.baseUrl);
    if (originSource) {
        try {
            const siteUrl = new URL(originSource);
            headers.Referer = siteUrl.origin + '/';
            headers.Origin = siteUrl.origin;
        } catch (error) { }
    }
    if (range) headers.Range = String(range);
    return headers;
}

async function openStream(raw, options) {
    const opts = options || {};
    const checked = (value, base) => assertPublicUrl(opts.vodOrigins
        ? vodTarget(value, opts.vodOrigins, base).href : new URL(value, base).href);
    let current = opts.vodOrigins ? await checked(raw) : await assertPublicUrl(raw);
    let response = null;
    for (let hop = 0; hop < 6; hop++) {
        response = await axios.request({
            url: current.href,
            method: opts.method || 'GET',
            headers: upstreamHeaders(opts.site, opts.range),
            responseType: 'stream',
            validateStatus: () => true,
            maxRedirects: 0,
            timeout: opts.timeout || 20000,
            httpAgent,
            httpsAgent,
            ...(opts.vodOrigins ? { proxy: false, signal: opts.signal } : {}),
            decompress: false
        });
        if (response.status >= 300 && response.status < 400 && response.headers.location) {
            if (response.data && response.data.destroy) response.data.destroy();
            current = await checked(response.headers.location, current.href);
            continue;
        }
        return { response, finalUrl: current.href };
    }
    if (response && response.data && response.data.destroy) response.data.destroy();
    throw new Error('播放地址重定向次数过多');
}

function isPlaylistRequest(targetUrl, contentType) {
    let pathname = '';
    try { pathname = new URL(targetUrl).pathname.toLowerCase(); } catch (error) { }
    const type = String(contentType || '').toLowerCase();
    return pathname.endsWith('.m3u8') || pathname.endsWith('.m3u') || /mpegurl|vnd\.apple/.test(type);
}

function collectStream(stream, maxBytes) {
    const limit = maxBytes || 4 * 1024 * 1024;
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        stream.on('data', chunk => {
            size += chunk.length;
            if (size > limit) {
                stream.destroy();
                reject(new Error('播放列表超过大小限制'));
                return;
            }
            chunks.push(chunk);
        });
        stream.on('end', () => resolve(Buffer.concat(chunks)));
        stream.on('close', () => { if (!stream.readableEnded) reject(new Error('播放列表传输中断')); });
        stream.on('error', reject);
    });
}

function rewriteHlsPlaylist(text, baseUrl, makeProxyUrl) {
    const source = String(text || '').replace(/^\uFEFF/, '');
    const absolute = uri => {
        const value = String(uri || '').trim();
        if (!value) return value;
        if (value.startsWith('/api/play/proxy')) return value;
        try { return new URL(value, baseUrl).href; } catch (error) { return value; }
    };
    return source.split(/\r?\n/).map(line => {
        const trimmed = line.trim();
        if (!trimmed) return line;
        if (trimmed.startsWith('#')) {
            return line.replace(/(URI\s*=\s*")([^"]+)(")/gi, (match, before, uri, after) => before + makeProxyUrl(absolute(uri)) + after)
                .replace(/(URI\s*=\s*')([^']+)(')/gi, (match, before, uri, after) => before + makeProxyUrl(absolute(uri)) + after);
        }
        return makeProxyUrl(absolute(trimmed));
    }).join('\n');
}

// VOD accepts a conservative HLS subset. New tags that can direct a player to
// fetch other resources must not pass through as opaque text.
const scalarTags = new Set(('EXTM3U EXTINF EXT-X-VERSION EXT-X-TARGETDURATION EXT-X-MEDIA-SEQUENCE EXT-X-DISCONTINUITY-SEQUENCE EXT-X-ENDLIST EXT-X-PLAYLIST-TYPE EXT-X-I-FRAMES-ONLY EXT-X-BYTERANGE EXT-X-DISCONTINUITY EXT-X-PROGRAM-DATE-TIME EXT-X-GAP EXT-X-INDEPENDENT-SEGMENTS EXT-X-BITRATE').split(' '));
const attributeTags = new Set(('EXT-X-MEDIA EXT-X-STREAM-INF EXT-X-I-FRAME-STREAM-INF EXT-X-KEY EXT-X-MAP EXT-X-SESSION-KEY EXT-X-SESSION-DATA EXT-X-START EXT-X-PART-INF EXT-X-SERVER-CONTROL EXT-X-PART EXT-X-PRELOAD-HINT EXT-X-RENDITION-REPORT EXT-X-SKIP').split(' '));
function rewriteVodPlaylist(text, base, origins, sign) {
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
    const invalid = () => { throw new Error('不支持的 HLS 播放列表'); };
    if (lines[0] !== '#EXTM3U' || lines.length > 100000) invalid();
    let references = 0, signedBytes = 0;
    const wrap = uri => {
        if (++references > 20000) invalid();
        const signed = sign(vodTarget(uri, origins, base).href);
        signedBytes += signed.length;
        if (signedBytes > 8 * 1024 * 1024) invalid();
        return signed;
    };
    return lines.map(line => {
        if (/[\x00-\x1f\x7f]/.test(line)) invalid();
        line = line.trim();
        if (!line) return '';
        if (!line.startsWith('#')) return wrap(line);
        if (!line.startsWith('#EXT')) return ''; // Drop comments, not media instructions.
        const colon = line.indexOf(':');
        const tag = line.slice(1, colon === -1 ? undefined : colon);
        if (scalarTags.has(tag)) return line;
        if (!attributeTags.has(tag) || colon < 0) invalid();
        const attrs = line.slice(colon + 1);
        const pattern = /([A-Z0-9-]+)=(?:"([^"\r\n]*)"|([^,"\s]+))(,|$)/gy;
        const output = [], seen = new Set();
        while (pattern.lastIndex < attrs.length) {
            const m = pattern.exec(attrs);
            if (!m || seen.has(m[1])) invalid();
            seen.add(m[1]);
            if (m[1] === 'URI') {
                if (!m[2]) invalid();
                output.push('URI="' + wrap(m[2]) + '"' + m[4]);
            } else {
                if (m[1].endsWith('URI') || m[1].endsWith('URL')) invalid();
                output.push(m[0]);
            }
        }
        return '#' + tag + ':' + output.join('');
    }).join('\n');
}

module.exports = {
    parseVodOrigins, vodTarget, rewriteVodPlaylist,
    assertPublicUrl,
    isPrivateIp,
    isBlockedHostname,
    isPlaylistRequest,
    rewriteHlsPlaylist,
    openStream,
    collectStream
};
