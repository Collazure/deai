// Per-account full-content history for Detect, Polish, and Plagiarism.
// Stored identically on both the user's device (IndexedDB + localStorage cache) and localsrv MySQL when signed in.
(function () {
    var PREFIX = "sloptotal:history:v1:";
    var IDB_NAME = "sloptotal_history_v2";
    var IDB_STORE = "entries";
    var MAX_ENTRIES = 200;
    var pendingSaves = [];
    var memCache = {}; // username -> array of entries
    var idbLoadedFor = {};
    var syncState = "local"; // local | syncing | synced | error
    var syncPromise = null;
    var lastSyncAt = 0;

    function getAuth() {
        return (window.ST_COMPUTE && window.ST_COMPUTE.getAuth && window.ST_COMPUTE.getAuth()) || { authenticated: false, user: null };
    }

    function currentUsername() {
        var a = getAuth();
        return (a && a.authenticated && a.user && a.user.username) ? String(a.user.username) : "";
    }

    function isEnabled() {
        return !!currentUsername();
    }

    function storageKey() {
        var u = currentUsername();
        return u ? (PREFIX + u) : "";
    }

    function setSyncState(st) {
        syncState = st;
        try {
            window.dispatchEvent(new CustomEvent("st:historychange", { detail: { syncState: syncState, lastSyncAt: lastSyncAt } }));
        } catch (e) {}
    }

    function emitChange() {
        try {
            window.dispatchEvent(new CustomEvent("st:historychange", { detail: { syncState: syncState, lastSyncAt: lastSyncAt } }));
        } catch (e) {}
    }

    function openIDB() {
        return new Promise(function (resolve, reject) {
            if (typeof indexedDB === "undefined") return reject(new Error("no idb"));
            try {
                var req = indexedDB.open(IDB_NAME, 1);
                req.onupgradeneeded = function (ev) {
                    var db = ev.target.result;
                    if (!db.objectStoreNames.contains(IDB_STORE)) {
                        var st = db.createObjectStore(IDB_STORE, { keyPath: "_k" });
                        st.createIndex("by_user", "_u", { unique: false });
                    }
                };
                req.onsuccess = function () { resolve(req.result); };
                req.onerror = function () { reject(req.error || new Error("idb open failed")); };
            } catch (e) {
                reject(e);
            }
        });
    }

    function idbReadUser(username) {
        if (!username) return Promise.resolve([]);
        return openIDB().then(function (db) {
            return new Promise(function (resolve) {
                try {
                    var tx = db.transaction(IDB_STORE, "readonly");
                    var st = tx.objectStore(IDB_STORE);
                    var idx = st.index("by_user");
                    var req = idx.getAll(username);
                    req.onsuccess = function () {
                        var rows = Array.isArray(req.result) ? req.result : [];
                        rows.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
                        resolve(rows.map(function (r) {
                            var copy = Object.assign({}, r);
                            delete copy._k;
                            delete copy._u;
                            return copy;
                        }));
                    };
                    req.onerror = function () { resolve([]); };
                } catch (e) {
                    resolve([]);
                }
            });
        }).catch(function () { return []; });
    }

    function idbWriteUser(username, items) {
        if (!username) return Promise.resolve(false);
        return openIDB().then(function (db) {
            return new Promise(function (resolve) {
                try {
                    var tx = db.transaction(IDB_STORE, "readwrite");
                    var st = tx.objectStore(IDB_STORE);
                    var idx = st.index("by_user");
                    var req = idx.getAllKeys(username);
                    req.onsuccess = function () {
                        var oldKeys = Array.isArray(req.result) ? req.result : [];
                        oldKeys.forEach(function (k) { st.delete(k); });
                        (items || []).slice(0, MAX_ENTRIES).forEach(function (it) {
                            if (!it || !it.id) return;
                            var row = Object.assign({}, it, { _k: username + "::" + it.id, _u: username });
                            st.put(row);
                        });
                    };
                    tx.oncomplete = function () { resolve(true); };
                    tx.onerror = function () { resolve(false); };
                } catch (e) {
                    resolve(false);
                }
            });
        }).catch(function () { return false; });
    }

    function readLocalStorageRaw() {
        var k = storageKey();
        if (!k) return [];
        try {
            var raw = localStorage.getItem(k);
            var arr = raw ? JSON.parse(raw) : [];
            return Array.isArray(arr) ? arr : [];
        } catch (e) {
            return [];
        }
    }

    function writeLocalStorageMirror(arr) {
        var k = storageKey();
        if (!k) return;
        var list = (arr || []).slice(0, 40);
        for (var attempt = 0; attempt < 4; attempt++) {
            try {
                localStorage.setItem(k, JSON.stringify(list));
                return;
            } catch (e) {
                if (list.length <= 1) {
                    try { localStorage.removeItem(k); } catch (e2) {}
                    return;
                }
                list = list.slice(0, Math.max(1, Math.floor(list.length * 0.6)));
            }
        }
    }

    function readAllRaw() {
        var u = currentUsername();
        if (!u) return [];
        if (Array.isArray(memCache[u])) return memCache[u];
        var ls = readLocalStorageRaw();
        memCache[u] = ls;
        return ls;
    }

    function mergeEntryLists(a, b) {
        var byId = {};
        [a || [], b || []].forEach(function (arr) {
            arr.forEach(function (it) {
                if (!it || !it.id) return;
                var prev = byId[it.id];
                if (!prev || (it.updatedAt || 0) >= (prev.updatedAt || 0)) {
                    byId[it.id] = it;
                }
            });
        });
        var merged = Object.keys(byId).map(function (k) { return byId[k]; });
        merged.sort(function (x, y) { return (y.updatedAt || 0) - (x.updatedAt || 0); });
        return merged.slice(0, MAX_ENTRIES);
    }

    function writeAllRaw(arr) {
        var u = currentUsername();
        if (!u) return false;
        var list = (arr || []).slice(0, MAX_ENTRIES);
        memCache[u] = list;
        idbWriteUser(u, list);
        writeLocalStorageMirror(list);
        return true;
    }

    function pushEntryToServer(entry) {
        if (!isEnabled() || !entry || !entry.id) return Promise.resolve(false);
        return fetch("/api/user/history", {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ entry: entry })
        }).then(function (r) {
            if (r.ok) {
                lastSyncAt = Date.now();
                if (syncState !== "syncing") setSyncState("synced");
                return true;
            }
            return false;
        }).catch(function () { return false; });
    }

    function syncWithServer() {
        var u = currentUsername();
        if (!u) return Promise.resolve([]);
        if (syncPromise) return syncPromise;
        setSyncState("syncing");
        syncPromise = idbReadUser(u).then(function (idbItems) {
            var localMerged = mergeEntryLists(memCache[u] || readLocalStorageRaw(), idbItems);
            memCache[u] = localMerged;
            idbLoadedFor[u] = true;
            return fetch("/api/user/history/sync", {
                method: "POST",
                credentials: "same-origin",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ entries: localMerged })
            });
        }).then(function (r) {
            if (!r.ok) throw new Error("HTTP " + r.status);
            return r.json();
        }).then(function (d) {
            var serverItems = Array.isArray(d && d.items) ? d.items : [];
            writeAllRaw(serverItems);
            lastSyncAt = Date.now();
            setSyncState("synced");
            return serverItems;
        }).catch(function () {
            setSyncState("error");
            return readAllRaw();
        }).finally(function () {
            syncPromise = null;
        });
        return syncPromise;
    }

    function ensureHydrated() {
        var u = currentUsername();
        if (!u || idbLoadedFor[u]) return;
        idbLoadedFor[u] = true;
        idbReadUser(u).then(function (idbItems) {
            if (idbItems && idbItems.length) {
                memCache[u] = mergeEntryLists(memCache[u] || readLocalStorageRaw(), idbItems);
                emitChange();
            }
        });
    }

    function save(entry) {
        if (!isEnabled() || !entry || !entry.type) return null;
        var now = Date.now();
        var list = readAllRaw().slice();
        var id = entry.id || (entry.type + "-" + now + "-" + Math.random().toString(36).slice(2, 7));
        var idx = list.findIndex(function (x) { return x && x.id === id; });
        var prev = idx >= 0 ? list[idx] : {};
        var inputText = entry.inputText !== undefined ? String(entry.inputText || "") : (prev.inputText || "");
        var outputText = entry.outputText !== undefined ? String(entry.outputText || "") : (prev.outputText || "");
        var excerpt = entry.excerpt !== undefined
            ? String(entry.excerpt).slice(0, 180)
            : (prev.excerpt || (inputText || outputText).replace(/\s+/g, " ").trim().slice(0, 140));
        var merged = {
            id: id,
            type: entry.type,
            status: entry.status || prev.status || "completed",
            createdAt: prev.createdAt || entry.createdAt || now,
            updatedAt: now,
            title: entry.title !== undefined ? entry.title : (prev.title || ""),
            excerpt: excerpt,
            inputText: inputText,
            outputText: outputText,
            scoreBefore: entry.scoreBefore !== undefined ? entry.scoreBefore : prev.scoreBefore,
            scoreAfter: entry.scoreAfter !== undefined ? entry.scoreAfter : prev.scoreAfter,
            similarity: entry.similarity !== undefined ? entry.similarity : prev.similarity,
            pct: entry.pct !== undefined ? entry.pct : prev.pct,
            url: entry.url !== undefined ? entry.url : (prev.url || ""),
            meta: Object.assign({}, prev.meta || {}, entry.meta || {})
        };
        if (idx >= 0) list.splice(idx, 1);
        list.unshift(merged);
        writeAllRaw(list);
        emitChange();
        pushEntryToServer(merged);
        return merged;
    }

    function saveWhenAuthReady(entry) {
        if (!entry || !entry.type) return;
        if (isEnabled()) {
            save(entry);
            return;
        }
        var idx = entry.id ? pendingSaves.findIndex(function (x) { return x && x.id === entry.id; }) : -1;
        if (idx >= 0) {
            pendingSaves[idx] = Object.assign({}, pendingSaves[idx], entry);
        } else {
            pendingSaves.push(entry);
            if (pendingSaves.length > 30) pendingSaves.shift();
        }
    }

    function flushPending() {
        if (!isEnabled() || !pendingSaves.length) return;
        var items = pendingSaves.splice(0, pendingSaves.length);
        items.forEach(function (entry) { save(entry); });
    }

    function list(typeFilter) {
        ensureHydrated();
        var all = readAllRaw();
        if (!typeFilter || typeFilter === "all") return all;
        return all.filter(function (x) { return x && x.type === typeFilter; });
    }

    function get(id) {
        return readAllRaw().find(function (x) { return x && x.id === id; }) || null;
    }

    function remove(id) {
        var all = readAllRaw().filter(function (x) { return x && x.id !== id; });
        writeAllRaw(all);
        emitChange();
        if (isEnabled() && id) {
            fetch("/api/user/history/" + encodeURIComponent(id), {
                method: "DELETE",
                credentials: "same-origin"
            }).catch(function () {});
        }
        return all;
    }

    function clear() {
        var u = currentUsername();
        var k = storageKey();
        if (u) memCache[u] = [];
        if (k) {
            try { localStorage.removeItem(k); } catch (e) {}
        }
        if (u) idbWriteUser(u, []);
        emitChange();
        if (isEnabled()) {
            fetch("/api/user/history", {
                method: "DELETE",
                credentials: "same-origin"
            }).catch(function () {});
        }
    }

    function exportJson() {
        return JSON.stringify({
            username: currentUsername(),
            exported_at: new Date().toISOString(),
            sync_state: syncState,
            items: readAllRaw()
        }, null, 2);
    }

    function getSyncState() {
        return { state: syncState, lastSyncAt: lastSyncAt };
    }

    function captureDetectReport() {
        var p = location.pathname || "";
        if (!/^\/report\//.test(p)) return;
        var qId = "";
        try { qId = new URLSearchParams(location.search).get("id") || ""; } catch (e) {}
        var reportId = qId || p.replace(/^\/report\//, "");
        var score = null;
        var verdict = "";
        var inputText = "";
        var id = "detect:" + (reportId || p);
        try {
            if (reportId) {
                inputText = sessionStorage.getItem("sloptotal:fulltext:" + reportId) || "";
            }
            if (!inputText && p === "/report/local") {
                var raw = sessionStorage.getItem("sloptotal:local_report");
                if (raw) {
                    var rep = JSON.parse(raw);
                    if (rep && typeof rep.overall_score === "number") score = Math.round(rep.overall_score * 10) / 10;
                    if (rep && rep.text) inputText = rep.text;
                }
            }
        } catch (e) {}
        if (score == null) {
            var scoreEl = document.querySelector(".verdict__score, [data-report-score]");
            if (scoreEl) {
                var m = String(scoreEl.textContent || "").match(/(\d+(?:\.\d+)?)/);
                if (m) score = Number(m[1]);
            }
        }
        var verdEl = document.querySelector(".verdict__band, .verdict__label");
        if (verdEl) verdict = verdEl.textContent.trim();
        if (!inputText) {
            var bodyEl = document.querySelector(".report-text__body");
            if (bodyEl) inputText = bodyEl.textContent.trim();
        }
        if (score == null && !inputText) return;
        saveWhenAuthReady({
            id: id,
            type: "detect",
            status: "completed",
            scoreAfter: score,
            inputText: inputText,
            url: p + (location.search || ""),
            meta: { verdict: verdict }
        });
    }

    function capturePlagiarismReport() {
        var p = location.pathname || "";
        if (p !== "/plagiarism/report") return;
        var qId = "";
        try { qId = new URLSearchParams(location.search).get("id") || ""; } catch (e) {}
        try {
            var raw = sessionStorage.getItem("sloptotal:plagiarism_report");
            if (raw) {
                var res = JSON.parse(raw);
                if (res && res.data) {
                    var rate = Number(res.data.overall_rate || 0);
                    saveWhenAuthReady({
                        id: "plag:" + (qId || "legacy"),
                        type: "plagiarism",
                        status: "completed",
                        pct: 100,
                        similarity: Math.round(rate * 10) / 10,
                        inputText: res.rawText || "",
                        url: p + (location.search || ""),
                        meta: { matched_count: (res.data.sources || []).length, report: res.data }
                    });
                }
            }
        } catch (e) {}
    }

    function installFetchWrapper() {
        if (typeof window.fetch !== "function" || window.__stHistoryFetchWrapped) return;
        var origFetch = window.fetch;
        window.__stHistoryFetchWrapped = true;
        window.fetch = function (input, init) {
            var urlStr = typeof input === "string" ? input : ((input && input.url) || "");
            var reqBody = (init && typeof init.body === "string") ? init.body : "";
            var p = origFetch.apply(this, arguments);
            try {
                var path = urlStr.split("?")[0];
                if (/\/api\/plagiarism\/check\/start$/.test(path)) {
                    p.then(function (resp) {
                        if (!resp || !resp.ok) return;
                        resp.clone().json().then(function (d) {
                            if (!d || !d.job_id) return;
                            var txt = "";
                            try { txt = (JSON.parse(reqBody || "{}").text) || ""; } catch (e) {}
                            saveWhenAuthReady({
                                id: "plag:" + d.job_id,
                                type: "plagiarism",
                                status: "in_progress",
                                pct: 5,
                                inputText: txt,
                                url: "/plagiarism/report?id=" + encodeURIComponent(d.job_id)
                            });
                        }).catch(function () {});
                    }).catch(function () {});
                } else if (/\/api\/plagiarism\/check\/progress$/.test(path)) {
                    p.then(function (resp) {
                        if (!resp || !resp.ok) return;
                        var jid = "";
                        try { jid = new URL(urlStr, location.origin).searchParams.get("id") || ""; } catch (e) {}
                        if (!jid) return;
                        resp.clone().json().then(function (d) {
                            if (!d || d.status === "done") return;
                            saveWhenAuthReady({
                                id: "plag:" + jid,
                                type: "plagiarism",
                                status: d.status === "error" ? "failed" : "in_progress",
                                pct: Number(d.pct || 0)
                            });
                        }).catch(function () {});
                    }).catch(function () {});
                } else if (/\/api\/plagiarism\/report$/.test(path)) {
                    p.then(function (resp) {
                        if (!resp || !resp.ok) return;
                        var jid = "";
                        try { jid = new URL(urlStr, location.origin).searchParams.get("id") || ""; } catch (e) {}
                        resp.clone().json().then(function (d) {
                            var rep = d && d.report;
                            if (!rep || !rep.data) return;
                            var rate = Number(rep.data.overall_rate || 0);
                            var idKey = "plag:" + (jid || rep.job_id || Date.now());
                            saveWhenAuthReady({
                                id: idKey,
                                type: "plagiarism",
                                status: "completed",
                                pct: 100,
                                similarity: Math.round(rate * 10) / 10,
                                inputText: rep.rawText || "",
                                url: "/plagiarism/report" + (jid ? ("?id=" + encodeURIComponent(jid)) : ""),
                                meta: { matched_count: (rep.data.sources || []).length, report: rep.data }
                            });
                        }).catch(function () {});
                    }).catch(function () {});
                } else if (/\/api\/analyze$/.test(path)) {
                    p.then(function (resp) {
                        if (!resp || !resp.ok) return;
                        resp.clone().json().then(function (d) {
                            if (!d || !d.report_id) return;
                            var txt = "";
                            try { txt = (JSON.parse(reqBody || "{}").text) || sessionStorage.getItem("sloptotal:fulltext:" + d.report_id) || ""; } catch (e) {}
                            if (typeof d.overall_score !== "number" && !txt) return;
                            saveWhenAuthReady({
                                id: "detect:" + d.report_id,
                                type: "detect",
                                status: "completed",
                                scoreAfter: typeof d.overall_score === "number" ? Math.round(d.overall_score * 10) / 10 : null,
                                inputText: txt,
                                url: "/report/local?id=" + encodeURIComponent(d.report_id),
                                meta: { verdict: d.band_label || d.band || "" }
                            });
                        }).catch(function () {});
                    }).catch(function () {});
                } else if (/\/api\/reports\/[^/]+$/.test(path)) {
                    p.then(function (resp) {
                        if (!resp || !resp.ok) return;
                        resp.clone().json().then(function (d) {
                            if (!d || !d.id) return;
                            var txt = "";
                            try { txt = sessionStorage.getItem("sloptotal:fulltext:" + d.id) || d.text_excerpt || ""; } catch (e) {}
                            saveWhenAuthReady({
                                id: "detect:" + d.id,
                                type: "detect",
                                status: "completed",
                                scoreAfter: typeof d.overall_score === "number" ? Math.round(d.overall_score * 10) / 10 : null,
                                inputText: txt,
                                url: "/report/local?id=" + encodeURIComponent(d.id),
                                meta: { verdict: d.band_label || d.band || "" }
                            });
                        }).catch(function () {});
                    }).catch(function () {});
                }
            } catch (e) {}
            return p;
        };
    }

    function runAutoCapture() {
        flushPending();
        captureDetectReport();
        capturePlagiarismReport();
        if (isEnabled()) {
            syncWithServer();
        }
    }

    installFetchWrapper();

    window.ST_HISTORY = {
        isEnabled: isEnabled,
        username: currentUsername,
        save: save,
        saveWhenAuthReady: saveWhenAuthReady,
        list: list,
        get: get,
        remove: remove,
        clear: clear,
        exportJson: exportJson,
        sync: syncWithServer,
        getSyncState: getSyncState
    };

    document.addEventListener("DOMContentLoaded", function () {
        if (window.ST_COMPUTE && window.ST_COMPUTE.refreshAuth) {
            window.ST_COMPUTE.refreshAuth().then(runAutoCapture).catch(function () {});
        } else {
            runAutoCapture();
        }
    });
    window.addEventListener("st:authchange", runAutoCapture);
    window.addEventListener("st:computechange", runAutoCapture);
})();
