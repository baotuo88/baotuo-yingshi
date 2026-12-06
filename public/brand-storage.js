'use strict';

// Same-origin upgrade compatibility: read old values, write only the new namespace.
(function () {
    const legacyKeys = {
        baotuo_video_watch_history_v1: 'dg_watch_history_v1',
        baotuo_video_favorites_v1: 'dg_favorites_v1',
        baotuo_video_auto_next_v1: 'dg_auto_next_v1',
        baotuo_video_skip_marks_v1: 'dg_skip_marks_v1',
        baotuo_video_live_favorites_v1: 'dg_live_favorites_v1',
        baotuo_video_live_last_v1: 'dg_live_last_v1'
    };

    function getItem(key) {
        try {
            const storage = window.localStorage;
            const current = storage.getItem(key);
            if (current !== null || !legacyKeys[key]) return current;
            const legacy = storage.getItem(legacyKeys[key]);
            if (legacy !== null) {
                // A full quota must not make an otherwise readable history disappear.
                try { storage.setItem(key, legacy); } catch (error) { }
            }
            return legacy;
        } catch (error) {
            return null;
        }
    }

    window.BaotuoVideoStorage = Object.freeze({
        getItem,
        setItem(key, value) { window.localStorage.setItem(key, value); }
    });
})();
