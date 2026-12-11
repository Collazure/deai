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
    var ratePill = document.getElementById("plag-rate-pill");
    var annotatedEl = document.getElementById("plag-annotated");
    var metaSummaryEl = document.getElementById("plag-meta-summary");
    var sendPolishBtn = document.getElementById("plag-send-polish-btn");
    var sourcesCard = document.getElementById("plag-sources-card");
    var sourcesList = document.getElementById("plag-sources-list");
    if (!inputEl || !runBtn) return;

    var lastResult = null;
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

    function sourceLabel(src) {
        var zh = isZh();
        if (src === "csl") return zh ? "CSL 中文论文" : "CSL Paper";
        if (src === "gov") return zh ? "政府公文/报告" : "Gov Report";
        if (src === "wiki") return zh ? "中文百科/Wiki" : "Chinese Wiki";
        if (src === "arxiv") return "arXiv";
        if (src === "patent") return zh ? "MNBVC 专利" : "MNBVC Patent";
        if (src === "openalex") return zh ? "OpenAlex 学术库" : "OpenAlex Scholarly";
        if (src === "crossref") return "Crossref";
        if (src === "baike") return zh ? "百度百科" : "Baidu Baike";
        if (src === "reference") return zh ? "自定义对照文本" : "Custom Reference";
        return src || "";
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

    function renderAnnotated(rawText, spans) {
        annotatedEl.textContent = "";
        if (!spans || !spans.length) {
            var p = document.createElement("span");
            p.textContent = rawText;
            annotatedEl.appendChild(p);
            return;
        }
        var colors = [
            "rgba(220, 38, 38, 0.22)",
            "rgba(234, 88, 12, 0.22)",
            "rgba(217, 119, 6, 0.24)",
            "rgba(147, 51, 234, 0.20)",
            "rgba(37, 99, 235, 0.20)"
        ];
        var docColor = {};
        var nextColor = 0;
        var cursor = 0;
        spans.forEach(function (sp) {
            if (sp.start > cursor) {
                annotatedEl.appendChild(document.createTextNode(rawText.slice(cursor, sp.start)));
            }
            if (docColor[sp.doc_id] == null) {
                docColor[sp.doc_id] = colors[nextColor % colors.length];
                nextColor++;
            }
            var mark = document.createElement("mark");
            var isPara = sp.match_type === "paraphrase";
            var isHeavy = sp.match_type === "heavy_similar";
            var bg = isPara ? "rgba(217, 119, 6, 0.24)" : "rgba(220, 38, 38, 0.24)";
            mark.style.cssText = "background:" + bg + ";color:inherit;border-radius:3px;padding:1px 2px;cursor:pointer";
            mark.textContent = rawText.slice(sp.start, sp.end);
            var pctStr = Math.round((sp.similarity || 1.0) * 100) + "%";
            var kindTag = isPara
                ? (isZh() ? "轻度相似 " + pctStr : "Moderate " + pctStr)
                : (isHeavy
                    ? (isZh() ? "重度相似 " + pctStr : "Heavy " + pctStr)
                    : (isZh() ? "完全重复" : "Exact match"));
            mark.title = "[" + kindTag + " · " + sourceLabel(sp.source) + "] " + sp.title;
            mark.addEventListener("click", function () {
                var target = document.getElementById("plag-src-" + sp.doc_id);
                if (target) target.scrollIntoView({ behavior: "smooth", block: "center" });
            });
            annotatedEl.appendChild(mark);
            cursor = Math.max(cursor, sp.end);
        });
        if (cursor < rawText.length) {
            annotatedEl.appendChild(document.createTextNode(rawText.slice(cursor)));
        }
    }

    function renderSources(sources) {
        sourcesList.textContent = "";
        if (!sources || !sources.length) {
            sourcesCard.hidden = true;
            return;
        }
        var zh = isZh();
        sources.forEach(function (src, idx) {
            var item = document.createElement("div");
            item.id = "plag-src-" + src.doc_id;
            item.style.cssText = "padding:10px 12px;border-radius:8px;border:1px solid var(--border-subtle, rgba(0,0,0,0.08))";

            var head = document.createElement("div");
            head.style.cssText = "display:flex;justify-content:space-between;align-items:baseline;gap:10px;flex-wrap:wrap";
            var left = document.createElement("div");
            var badge = document.createElement("span");
            badge.className = "polish-card__badge";
            badge.style.marginRight = "8px";
            badge.textContent = "#" + (idx + 1) + " · " + sourceLabel(src.source);
            left.appendChild(badge);
            if (src.url) {
                var a = document.createElement("a");
                a.href = src.url;
                a.target = "_blank";
                a.rel = "noopener";
                a.textContent = src.title;
                left.appendChild(a);
            } else {
                var strong = document.createElement("strong");
                strong.textContent = src.title;
                left.appendChild(strong);
            }
            var right = document.createElement("strong");
            right.textContent = src.coverage_pct + "% (" + src.matched_chars + (zh ? " 字 / " : " chars / ") + src.span_count + (zh ? " 处)" : " spans)");
            head.appendChild(left);
            head.appendChild(right);
            item.appendChild(head);

            if (src.sample_excerpt) {
                var ex = document.createElement("p");
                ex.style.cssText = "margin:6px 0 0;font-size:12.5px;color:var(--text-muted);line-height:1.5";
                ex.textContent = "…" + src.sample_excerpt + "…";
                item.appendChild(ex);
            }
            sourcesList.appendChild(item);
        });
        sourcesCard.hidden = false;
    }

    function renderResult(rawText, data) {
        lastResult = { rawText: rawText, data: data };
        var zh = isZh();
        var rate = Number(data.overall_rate || 0);
        ratePill.textContent = (zh ? "总重复率: " : "Similarity: ") + rate.toFixed(1) + "%";
        ratePill.classList.toggle("is-improved", rate < 10);
        ratePill.hidden = false;

        metaSummaryEl.textContent = (zh ? "命中字符 " : "Matched ")
            + (data.matched_chars || 0) + " / " + (data.total_chars || 0)
            + " · " + (data.spans ? data.spans.length : 0) + (zh ? " 处重复片段 · 耗时 " : " spans · ")
            + (data.elapsed_ms || 0) + " ms";

        renderAnnotated(rawText, data.spans || []);
        renderSources(data.matched_sources || []);
        if (data.corpus_stats) renderStats(data.corpus_stats);
        sendPolishBtn.disabled = !rawText.trim();
    }

    runBtn.addEventListener("click", function () {
        showNotice("");
        var raw = inputEl.value || "";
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
        runBtn.disabled = true;
        runBtn.textContent = zh ? "查重中…" : "Checking…";
        fetch("/api/plagiarism/check", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                text: raw,
                reference_text: (refEl && refEl.value) ? refEl.value : "",
                sources: selectedSources,
                min_match_chars: Number((minCharsSel && minCharsSel.value) || 13),
                enable_online: onlineChk ? !!onlineChk.checked : true
            })
        })
            .then(function (r) {
                return r.json().then(function (d) {
                    if (!r.ok) throw new Error((d && d.error) || ("HTTP " + r.status));
                    return d;
                });
            })
            .then(function (data) {
                renderResult(raw, data);
            })
            .catch(function (err) {
                showNotice((zh ? "查重失败：" : "Plagiarism check failed: ") + (err.message || err));
            })
            .finally(function () {
                runBtn.disabled = false;
                runBtn.textContent = isZh() ? "开始查重" : "Check Plagiarism";
            });
    });

    if (sendPolishBtn) {
        sendPolishBtn.addEventListener("click", function () {
            var raw = (inputEl.value || "").trim();
            if (!raw) return;
            try {
                sessionStorage.setItem("sloptotal:polish_draft", JSON.stringify({ text: raw, autorun: false }));
            } catch (e) {}
            window.location.href = "/polish";
        });
    }

    if (refreshBtn) refreshBtn.addEventListener("click", fetchStats);
    inputEl.addEventListener("input", updateCharCount);
    window.addEventListener("st:langchange", function () {
        updateCharCount();
        if (lastStats) renderStats(lastStats);
        if (lastResult) renderResult(lastResult.rawText, lastResult.data);
    });

    updateCharCount();
    fetchStats();
})();
