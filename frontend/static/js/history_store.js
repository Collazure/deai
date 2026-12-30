// Per-account local browser history for Detect, Polish, and Plagiarism.
// Stored strictly on this device under sloptotal:history:v1:<username> when logged in.
(function () {
    var PREFIX = "sloptotal:history:v1:";
    var MAX_ENTRIES = 80;
    var MAX_TEXT = 25000;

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
        if (!isEnabled()) return;
        var p = location.pathname || "";
        if (!/^\/report\//.test(p)) return;
        var score = null;
        var verdict = "";
        var inputText = "";
        var id = "detect:" + p;
        try {
            if (p === "/report/local") {
                var raw = sessionStorage.getItem("sloptotal:local_report");
                if (raw) {
                    var rep = JSON.parse(raw);
                    if (rep && typeof rep.overall_score === "number") score = Math.round(rep.overall_score * 10) / 10;
                    if (rep && rep.text) inputText = rep.text;
                    if (rep && rep.created_at) id = "detect:local:" + rep.created_at;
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
        save({
            id: id,
            type: "detect",
            status: "completed",
            scoreAfter: score,
            inputText: inputText,
            url: p,
            meta: { verdict: verdict }
        });
    }

    function capturePlagiarismReport() {
        if (!isEnabled()) return;
        var p = location.pathname || "";
        if (p !== "/plagiarism/report") return;
        try {
            var raw = sessionStorage.getItem("sloptotal:plagiarism_result");
            if (!raw) return;
            var res = JSON.parse(raw);
            if (!res) return;
            var sim = typeof res.similarity === "number" ? Math.round(res.similarity * 10) / 10 : null;
            var txt = res.text || res.input_text || "";
            var id = "plag:" + (res.timestamp || (txt ? txt.slice(0, 40) : "latest"));
            save({
                id: id,
                type: "plagiarism",
                status: "completed",
                similarity: sim,
                inputText: txt,
                url: "/plagiarism/report",
                meta: { matched_count: (res.sources || []).length }
            });
        } catch (e) {}
    }

    function runAutoCapture() {
        captureDetectReport();
        capturePlagiarismReport();
    }

    window.ST_HISTORY = {
        isEnabled: isEnabled,
        username: currentUsername,
        save: save,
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
