(function () {
    var inputEl = document.getElementById("plag-input");
    var refEl = document.getElementById("plag-ref-input");
    var runBtn = document.getElementById("plag-run-btn");
    var refreshBtn = document.getElementById("plag-refresh-stats-btn");
    var minCharsSel = document.getElementById("plag-min-chars");
    var corpusStatusEl = document.getElementById("plag-corpus-status");
    var charCountEl = document.getElementById("plag-char-count");
    var noticeBox = document.getElementById("plag-notice");
    var noticeText = document.getElementById("plag-notice-text");
    if (!inputEl || !runBtn) return;

    var lastStats = null;

    function isZh() {
        return ((window.ST_I18N && window.ST_I18N.getLang()) || "en") === "zh";
    }

    function showNotice(msg) {
        if (!noticeBox || !noticeText) return;
        if (!msg) { noticeBox.hidden = true; noticeText.textContent = ""; return; }
        noticeText.textContent = msg;
        noticeBox.hidden = false;
    }

    function renderStats(st) {
        lastStats = st;
        if (!corpusStatusEl) return;
        var zh = isZh();
        if (!st) {
            corpusStatusEl.textContent = zh ? "查重服务离线" : "Service offline";
            return;
        }
        var s = st.sources || {};
        var parts = [];
        if (s.csl) parts.push((zh ? "中文论文 " : "CSL ") + s.csl.toLocaleString());
        if (s.gov) parts.push((zh ? "公文 " : "Gov ") + s.gov.toLocaleString());
        if (s.wiki) parts.push((zh ? "百科 " : "Wiki ") + s.wiki.toLocaleString());
        if (s.arxiv) parts.push("arXiv " + s.arxiv.toLocaleString());
        if (s.patent) parts.push((zh ? "专利 " : "Patents ") + s.patent.toLocaleString());
        var totalStr = (st.docs_count || 0).toLocaleString();
        var indexingTag = st.indexing_active ? (zh ? " · 后台持续建索引中" : " · Indexing in background") : "";
        corpusStatusEl.textContent = (zh ? "已索引 " + totalStr + " 篇" : totalStr + " docs")
            + (parts.length ? " (" + parts.join(" / ") + ")" : "")
            + indexingTag;
    }

    function fetchStats() {
        fetch("/api/plagiarism/stats", { cache: "no-store" })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (d) { renderStats(d); })
            .catch(function () { renderStats(null); });
    }

    function updateCharCount() {
        if (!charCountEl) return;
        var n = (inputEl.value || "").trim().length;
        charCountEl.textContent = n.toLocaleString() + (isZh() ? " 字" : " chars");
    }

    // Pre-fill if returning from /plagiarism/report via "Edit & Re-check"
    try {
        var draftRaw = sessionStorage.getItem("sloptotal:plagiarism_draft");
        if (draftRaw) {
            var draft = JSON.parse(draftRaw);
            if (draft && draft.text) inputEl.value = draft.text;
            if (draft && draft.ref && refEl) refEl.value = draft.ref;
            sessionStorage.removeItem("sloptotal:plagiarism_draft");
        }
    } catch (e) {}

    runBtn.addEventListener("click", function () {
        showNotice("");
        var raw = inputEl.value || "";
        var refText = (refEl && refEl.value) ? refEl.value : "";
        var zh = isZh();
        if (raw.trim().length < 20) {
            showNotice(zh ? "请输入至少 20 个字符再进行查重。" : "Please enter at least 20 characters to check.");
            return;
        }
        var selectedSources = [];
        document.querySelectorAll(".plag-src-chk:checked").forEach(function (el) {
            selectedSources.push(el.value);
        });
        var onlineChk = document.getElementById("plag-online-chk");
        var crossChk = document.getElementById("plag-cross-chk");
        runBtn.disabled = true;
        runBtn.textContent = zh ? "查重中…" : "Checking…";
        fetch("/api/plagiarism/check", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                text: raw,
                reference_text: refText,
                sources: selectedSources,
                min_match_chars: Number((minCharsSel && minCharsSel.value) || 13),
                enable_online: onlineChk ? !!onlineChk.checked : true,
                cross_lingual: crossChk ? !!crossChk.checked : true
            })
        })
            .then(function (r) {
                return r.json().then(function (d) {
                    if (!r.ok) throw new Error((d && d.error) || ("HTTP " + r.status));
                    return d;
                });
            })
            .then(function (data) {
                try {
                    sessionStorage.setItem("sloptotal:plagiarism_report", JSON.stringify({
                        rawText: raw,
                        refText: refText,
                        data: data
                    }));
                } catch (e) {}
                window.location.href = "/plagiarism/report";
            })
            .catch(function (err) {
                showNotice((zh ? "查重失败：" : "Plagiarism check failed: ") + (err.message || err));
            })
            .finally(function () {
                runBtn.disabled = false;
                runBtn.textContent = isZh() ? "开始查重" : "Check Plagiarism";
            });
    });

    if (refreshBtn) refreshBtn.addEventListener("click", fetchStats);
    inputEl.addEventListener("input", updateCharCount);
    window.addEventListener("st:langchange", function () {
        updateCharCount();
        if (lastStats) renderStats(lastStats);
    });

    updateCharCount();
    fetchStats();
})();
