// Per-account local browser history for Detect, Polish, and Plagiarism.
// Stored strictly on this device under sloptotal:history:v1:<username> when logged in.
(function () {
    var PREFIX = "sloptotal:history:v1:";
    var MAX_ENTRIES = 80;
    var MAX_TEXT = 25000;
    var pendingSaves = [];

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

    function capText(s) {
        if (s == null) return "";
        var str = String(s);
        return str.length > MAX_TEXT ? str.slice(0, MAX_TEXT) : str;
    }

    function readAllRaw() {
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

    function writeAllRaw(arr) {
        var k = storageKey();
        if (!k) return false;
        var list = arr.slice(0, MAX_ENTRIES);
        for (var attempt = 0; attempt < 5; attempt++) {
            try {
                localStorage.setItem(k, JSON.stringify(list));
                return true;
            } catch (e) {
                if (list.length <= 1) return false;
                list = list.slice(0, Math.max(1, Math.floor(list.length * 0.7)));
            }
        }
        return false;
    }

    function save(entry) {
        if (!isEnabled() || !entry || !entry.type) return null;
        var now = Date.now();
        var list = readAllRaw();
        var id = entry.id || (entry.type + "-" + now + "-" + Math.random().toString(36).slice(2, 7));
        var idx = list.findIndex(function (x) { return x && x.id === id; });
        var prev = idx >= 0 ? list[idx] : {};
        var inputText = entry.inputText !== undefined ? capText(entry.inputText) : (prev.inputText || "");
        var outputText = entry.outputText !== undefined ? capText(entry.outputText) : (prev.outputText || "");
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
        return all;
    }

    function clear() {
        var k = storageKey();
        if (!k) return;
        try { localStorage.removeItem(k); } catch (e) {}
    }

    function exportJson() {
        return JSON.stringify({
            username: currentUsername(),
            exported_at: new Date().toISOString(),
            items: readAllRaw()
        }, null, 2);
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
                        meta: { matched_count: (res.data.sources || []).length }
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
                                meta: { matched_count: (rep.data.sources || []).length }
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
        exportJson: exportJson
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
