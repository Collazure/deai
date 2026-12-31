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
    var privInput = document.getElementById("plag-private-files");
    var privChips = document.getElementById("plag-private-chips");
    var privCount = document.getElementById("plag-private-count");
    if (!inputEl || !runBtn) return;

    var lastStats = null;
    var privateRefs = []; // [{title, text, chars}]

    function isZh() {
        return ((window.ST_I18N && window.ST_I18N.getLang()) || "en") === "zh";
    }

    function showNotice(msg) {
        if (!noticeBox || !noticeText) return;
        if (!msg) { noticeBox.hidden = true; noticeText.textContent = ""; return; }
        noticeText.textContent = msg;
        noticeBox.hidden = false;
    }

    function renderPrivateChips() {
        if (!privChips) return;
        var zh = isZh();
        privChips.textContent = "";
        if (privCount) {
            privCount.textContent = privateRefs.length
                ? (zh ? ("已载入 " + privateRefs.length + " 份私有参照（仅本次内存比对，不入公共库）") : (privateRefs.length + " private ref(s) loaded (in-memory only)"))
                : "";
        }
        privateRefs.forEach(function (pr, idx) {
            var chip = document.createElement("span");
            chip.className = "st-prog__chip";
            chip.style.cssText = "display:inline-flex;align-items:center;gap:6px";
            chip.textContent = pr.title + " (" + pr.chars.toLocaleString() + (zh ? "字" : "c") + ")";
            var rm = document.createElement("button");
            rm.type = "button";
            rm.textContent = "×";
            rm.style.cssText = "border:none;background:none;color:inherit;cursor:pointer;font-weight:700;padding:0 2px";
            rm.addEventListener("click", function () {
                privateRefs.splice(idx, 1);
                renderPrivateChips();
            });
            chip.appendChild(rm);
            privChips.appendChild(chip);
        });
    }

    function readFileBase64(file) {
        return new Promise(function (resolve, reject) {
            var reader = new FileReader();
            reader.onload = function () {
                var res = String(reader.result || "");
                var comma = res.indexOf(",");
                resolve(comma >= 0 ? res.slice(comma + 1) : res);
            };
            reader.onerror = function () { reject(new Error("read failed")); };
            reader.readAsDataURL(file);
        });
    }

    if (privInput) {
        privInput.addEventListener("change", function () {
            var files = Array.prototype.slice.call(privInput.files || []);
            if (!files.length) return;
            var zh = isZh();
            showNotice("");
            Promise.all(files.map(function (f) {
                var name = f.name || "ref.txt";
                if (!/\.docx$/i.test(name)) {
                    return f.text().then(function (txt) {
                        return { title: name, text: txt, chars: txt.length };
                    });
                }
                return readFileBase64(f).then(function (b64) {
                    return fetch("/api/plagiarism/extract-file", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ filename: name, content_b64: b64 })
                    }).then(function (r) {
                        return r.json().then(function (d) {
                            if (!r.ok) throw new Error((d && d.error) || ("HTTP " + r.status));
                            return { title: d.filename || name, text: d.text || "", chars: (d.text || "").length };
                        });
                    });
                });
            })).then(function (loaded) {
                loaded.forEach(function (it) {
                    if (it && it.text && it.text.trim().length >= 15) {
                        privateRefs.push(it);
                    }
                });
                renderPrivateChips();
            }).catch(function (err) {
                showNotice((zh ? "私有文件解析失败：" : "Private file parse failed: ") + (err.message || err));
            }).finally(function () {
                privInput.value = "";
            });
        });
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

    function pollProgress(jobId, raw, refText) {
        var zh = isZh();
        return new Promise(function (resolve, reject) {
            function tick() {
                fetch("/api/plagiarism/check/progress?id=" + encodeURIComponent(jobId), { cache: "no-store" })
                    .then(function (r) { return r.json(); })
                    .then(function (p) {
                        if (p.status === "error") {
                            reject(new Error(p.error || "Check failed"));
                            return;
                        }
                        if (p.status === "done") {
                            resolve(jobId);
                            return;
                        }
                        var pct = Math.max(0, Math.min(99, Math.round(Number(p.pct || 0))));
                        runBtn.textContent = (isZh() ? "查重中 " : "Checking ") + pct + "%…";
                        setTimeout(tick, 1200);
                    })
                    .catch(function () { setTimeout(tick, 1500); });
            }
            tick();
        }).then(function () {
            return fetch("/api/plagiarism/report?id=" + encodeURIComponent(jobId), { cache: "no-store" })
                .then(function (r) { return r.json(); })
                .then(function (d) {
                    if (d && d.report) {
                        try {
                            sessionStorage.setItem("sloptotal:plagiarism_report", JSON.stringify(d.report));
                        } catch (e) {}
                    }
                    window.location.href = "/plagiarism/report?id=" + encodeURIComponent(jobId);
                });
        });
    }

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
        fetch("/api/plagiarism/check/start", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                text: raw,
                reference_text: refText,
                private_refs: privateRefs.map(function (pr) { return { title: pr.title, text: pr.text }; }),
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
            .then(function (d) {
                if (!d || !d.job_id) throw new Error("No job_id returned");
                return pollProgress(d.job_id, raw, refText);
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
        renderPrivateChips();
        if (lastStats) renderStats(lastStats);
    });

    updateCharCount();
    fetchStats();
})();
