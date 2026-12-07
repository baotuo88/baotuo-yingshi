/* A recommendation is an exact metadata match, never an index/URL guess. */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.BaotuoEpisodeMatch = factory();
})(typeof window === 'undefined' ? globalThis : window, function () {
    'use strict';
    const unsafeEdition = /剪辑|剪輯|剪版|剪辑版|剪輯版|删减|刪減|预告|預告|花絮|解说|解說|精[编編彩]|纯享|純享|导演版|導演版|剧场版|劇場版|特别篇|特別篇|番外|先导|先導|加长|加長|重制|重製|合集|合辑|合輯|\b(?:trailer|teaser|recap|preview|highlights?|special|ova|oad|uncut|extended|remaster(?:ed)?|cut)\b/i;
    const numeral = '[0-9零〇一二两兩三四五六七八九十百]+';
    const cnSeasonSuffix = new RegExp('\\s*第\\s*(' + numeral + ')\\s*季$');
    const enSeasonSuffix = /(?:season\s*|s)(\d{1,2})$/i;
    const cnSeasonEpisode = new RegExp('^第\\s*(' + numeral + ')\\s*季\\s*第\\s*(' + numeral + ')\\s*[集話话回]$');
    const cnEpisode = new RegExp('^(?:第\\s*)?(' + numeral + ')\\s*[集話话回]$');
    const digits = '零一二三四五六七八九';
    const text = v => typeof v === 'string' ? v.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase() : '';
    function number(s) {
        if (/^\d{1,4}$/.test(s)) return Number(s) || null;
        s = s.replace(/〇/g, '零').replace(/[两兩]/g, '二');
        if (/^[零一二三四五六七八九]{1,3}$/.test(s)) return Number([...s].map(d => digits.indexOf(d)).join('')) || null;
        // Reject ambiguous colloquial abbreviations (一百二) and malformed units.
        const m = /^(?:([一二三四五六七八九])百)?(?:([一二三四五六七八九]?)十([一二三四五六七八九])?|零([一二三四五六七八九]))?$/.exec(s);
        if (!m || (!m[1] && m[4]) || (m[1] && m[2] === '')) return null;
        return (m[1] ? digits.indexOf(m[1]) * 100 : 0) + (m[2] === undefined ? 0 : (m[2] ? digits.indexOf(m[2]) : 1) * 10) + (m[3] || m[4] ? digits.indexOf(m[3] || m[4]) : 0) || null;
    }
    function titleInfo(value) {
        const full = text(value);
        if (!full || unsafeEdition.test(full)) return null;
        const en = enSeasonSuffix.exec(full);
        const m = cnSeasonSuffix.exec(full) || (en && (en.index === 0 || /[\s\u3400-\u9fff]/.test(full[en.index - 1])) ? en : null);
        const base = (m ? full.slice(0, m.index) : full).trim();
        const season = m ? number(m[1]) : null;
        // Do not collapse mixed/range seasons into a single show identifier.
        if (!base || (m && !season) || /第\s*[\d零〇一二三四五六七八九十百两兩]+\s*季|\b(?:season\s*\d+|s\d{1,2}\b)/i.test(base)) return null;
        return { base, season };
    }
    function episodeInfo(name, titleSeason) {
        const label = text(name);
        if (!label || unsafeEdition.test(label)) return null;
        const seasonEpisode = cnSeasonEpisode.exec(label) || /^s(\d{1,2})\s*[-. ]?\s*ep?\s*(\d{1,4})$/.exec(label) || /^(\d{1,2})x(\d{1,3})$/.exec(label);
        const single = cnEpisode.exec(label) || /^(?:ep(?:isode)?|e)\s*[. ]?\s*(\d{1,4})$/.exec(label) || /^(\d{1,3})$/.exec(label);
        if (!seasonEpisode && !single) return null;
        if (/^(?:360|480|576|720)$/.test(label)) return null; // possible resolution rather than episode
        const season = seasonEpisode ? number(seasonEpisode[1]) : titleSeason;
        if (seasonEpisode && (!season || (titleSeason !== null && titleSeason !== season))) return null;
        const episode = number(seasonEpisode ? seasonEpisode[2] : single[1]);
        return episode ? { season, episode } : null;
    }
    const reject = reason => ({ index: -1, reason });
    function matchEpisode(current, candidate) {
        if (!current || !candidate || !Array.isArray(candidate.episodes)) return reject('缺少剧集信息，请手动选集');
        const source = titleInfo(current.title), target = titleInfo(candidate.title);
        if (!source || !target || source.base !== target.base) return reject('片名或版本无法确认，请手动核对');
        const year = value => value == null ? '' : text(String(value));
        const a = year(current.year), b = year(candidate.year);
        if (a && b && (a !== b || !/^\d{4}$/.test(a))) return reject('影片年份无法确认，请手动核对');
        const from = episodeInfo(current.episodeName, source.season);
        if (!from) return reject('当前集数无法确认，请手动选集');
        const hits = [];
        let ambiguousSeason = false;
        for (let i = 0; i < candidate.episodes.length; i++) {
            const row = candidate.episodes[i];
            // rawName, including an empty value, takes precedence over presentation fallbacks.
            const ep = row && episodeInfo(row.rawName !== undefined ? row.rawName : row.name, target.season);
            if (!ep || ep.episode !== from.episode) continue;
            if (ep.season === from.season) hits.push(i);
            else if (ep.season === null || from.season === null) ambiguousSeason = true;
        }
        if (ambiguousSeason) return reject('季数不明确，请手动选集');
        if (hits.length > 1) return reject('同一集有多个候选，请手动选择');
        return hits.length === 1 ? { index: hits[0], reason: '片名和集数匹配' } : reject('没有找到能确认的同一集');
    }
    return Object.freeze({ matchEpisode });
});
