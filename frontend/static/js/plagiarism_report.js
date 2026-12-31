(function () {
    var ratePill = document.getElementById("plag-rate-pill");
    var metaSummaryEl = document.getElementById("plag-meta-summary");
    var emptyBox = document.getElementById("plag-report-empty");
    var annotatedCard = document.getElementById("plag-annotated-card");
    var annotatedEl = document.getElementById("plag-annotated");
    var sourcesCard = document.getElementById("plag-sources-card");
    var sourcesList = document.getElementById("plag-sources-list");
    var reeditBtn = document.getElementById("plag-reedit-btn");
    var sendPolishBtn = document.getElementById("plag-send-polish-btn");

    var reportPayload = null;
    try {
        var raw = sessionStorage.getItem("sloptotal:plagiarism_report");
        if (raw) reportPayload = JSON.parse(raw);
    } catch (e) {}

    function isZh() {
        return ((window.ST_I18N && window.ST_I18N.getLang()) || "en") === "zh";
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
        if (src === "zhwiki") return zh ? "中文维基" : "Chinese Wikipedia";
        if (src === "web") return zh ? "全网检索" : "Web Search";
        if (src === "reference") return zh ? "自定义对照文本" : "Custom Reference";
        if (src === "private") return zh ? "私有参照库" : "Private Ref";
        return src || "";
    }

    function renderAnnotated(rawText, spans) {
        annotatedEl.textContent = "";
        if (!spans || !spans.length) {
            annotatedEl.textContent = rawText;
            return;
        }
        var cursor = 0;
        spans.forEach(function (sp) {
            if (sp.start > cursor) {
                annotatedEl.appendChild(document.createTextNode(rawText.slice(cursor, sp.start)));
            }
            var mark = document.createElement("mark");
            var isPara = sp.match_type === "paraphrase";
            var isHeavy = sp.match_type === "heavy_similar";
            var isCross = sp.match_type === "cross_lingual";
            var bg = isCross
                ? "rgba(99, 102, 241, 0.24)"
                : (isPara ? "rgba(217, 119, 6, 0.24)" : "rgba(220, 38, 38, 0.24)");
            mark.style.cssText = "background:" + bg + ";color:inherit;border-radius:3px;padding:1px 2px;cursor:pointer";
            mark.textContent = rawText.slice(sp.start, sp.end);
            var pctStr = Math.round((sp.similarity || 1.0) * 100) + "%";
            var kindTag = isCross
                ? (isZh() ? "跨语言相似 " + pctStr : "Cross-lingual " + pctStr)
                : (isPara
                    ? (isZh() ? "轻度相似 " + pctStr : "Moderate " + pctStr)
                    : (isHeavy
                        ? (isZh() ? "重度相似 " + pctStr : "Heavy " + pctStr)
                        : (isZh() ? "完全重复" : "Exact match")));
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
            var actRow = document.createElement("div");
            actRow.style.cssText = "margin-top:8px;display:flex;justify-content:flex-end";
            var rwBtn = document.createElement("button");
            rwBtn.type = "button";
            rwBtn.className = "st-btn st-btn--secondary st-btn--sm";
            rwBtn.textContent = zh ? "定向降重命中片段 →" : "Rewrite Flagged Spans →";
            rwBtn.addEventListener("click", function () {
                if (!reportPayload || !reportPayload.rawText) return;
                var spans = ((reportPayload.data && reportPayload.data.spans) || []).filter(function (sp) {
                    return String(sp.doc_id) === String(src.doc_id) || sp.title === src.title;
                });
                var snippets = [];
                spans.forEach(function (sp) {
                    if (sp.query_excerpt && snippets.indexOf(sp.query_excerpt) < 0) snippets.push(sp.query_excerpt);
                });
                if (!snippets.length && src.sample_excerpt) snippets.push(src.sample_excerpt);
                try {
                    sessionStorage.setItem("sloptotal:polish_handoff", JSON.stringify({
                        text: reportPayload.rawText,
                        avoid_snippets: snippets,
                        from: "plagiarism",
                        similarity: Number((reportPayload.data && reportPayload.data.overall_rate) || 0)
                    }));
                } catch (e) {}
                window.location.href = "/polish";
            });
            actRow.appendChild(rwBtn);
            item.appendChild(actRow);
            sourcesList.appendChild(item);
        });
        sourcesCard.hidden = false;
    }

    function render() {
        if (!reportPayload || !reportPayload.rawText || !reportPayload.data) {
            if (emptyBox) emptyBox.hidden = false;
            return;
        }
        var rawText = reportPayload.rawText;
        var data = reportPayload.data;
        var zh = isZh();
        var rate = Number(data.overall_rate || 0);
        if (ratePill) {
            ratePill.textContent = (zh ? "总重复率: " : "Similarity: ") + rate.toFixed(1) + "%";
            ratePill.classList.toggle("is-improved", rate < 10);
            ratePill.hidden = false;
        }
        if (metaSummaryEl) {
            metaSummaryEl.textContent = (zh ? "命中字符 " : "Matched ")
                + (data.matched_chars || 0) + " / " + (data.total_chars || 0)
                + " · " + (data.spans ? data.spans.length : 0) + (zh ? " 处重复片段 · 耗时 " : " spans · ")
                + (data.elapsed_ms || 0) + " ms";
        }
        annotatedCard.hidden = false;
        renderAnnotated(rawText, data.spans || []);
        renderSources(data.matched_sources || []);
        if (reeditBtn) reeditBtn.disabled = false;
        if (sendPolishBtn) sendPolishBtn.disabled = false;
    }

    if (reeditBtn) {
        reeditBtn.addEventListener("click", function () {
            if (!reportPayload || !reportPayload.rawText) {
                window.location.href = "/plagiarism";
                return;
            }
            try {
                sessionStorage.setItem("sloptotal:plagiarism_draft", JSON.stringify({
                    text: reportPayload.rawText,
                    ref: reportPayload.refText || ""
                }));
            } catch (e) {}
            window.location.href = "/plagiarism";
        });
    }

    if (sendPolishBtn) {
        sendPolishBtn.addEventListener("click", function () {
            if (!reportPayload || !reportPayload.rawText) return;
            var snippets = [];
            var spans = (reportPayload.data && reportPayload.data.spans) || [];
            spans.forEach(function (sp) {
                if (sp.query_excerpt && snippets.indexOf(sp.query_excerpt) < 0) {
                    snippets.push(sp.query_excerpt);
                }
            });
            try {
                sessionStorage.setItem("sloptotal:polish_handoff", JSON.stringify({
                    text: reportPayload.rawText,
                    avoid_snippets: snippets.slice(0, 60),
                    from: "plagiarism",
                    similarity: Number((reportPayload.data && reportPayload.data.overall_rate) || 0)
                }));
            } catch (e) {}
            window.location.href = "/polish";
        });
    }

    window.addEventListener("st:langchange", render);
    var qId = "";
    try { qId = new URLSearchParams(location.search).get("id") || ""; } catch (e) {}
    if ((!reportPayload || !reportPayload.rawText || !reportPayload.data) && qId) {
        fetch("/api/plagiarism/report?id=" + encodeURIComponent(qId), { cache: "no-store" })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (d) {
                if (d && d.report) {
                    reportPayload = d.report;
                    try { sessionStorage.setItem("sloptotal:plagiarism_report", JSON.stringify(d.report)); } catch (e) {}
                }
            })
            .catch(function () {})
            .finally(render);
    } else {
        render();
    }
})();
