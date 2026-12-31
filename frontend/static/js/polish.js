(function () {
    var inputEl = document.getElementById("polish-input");
    var outputEl = document.getElementById("polish-output");
    if (!inputEl || !outputEl) return;

    var runBtn = document.getElementById("polish-run-btn");
    var pendingAvoidSnippets = [];
    var twoStageChk = document.getElementById("polish-two-stage");
    var plagAvoidChk = document.getElementById("polish-plag-avoid");
    var stopBtn = document.getElementById("polish-stop-btn");
    var activePolishAbort = null;
    var activePolishCancelled = false;
    var copyBtn = document.getElementById("polish-copy-btn");
    var fullReportBtn = document.getElementById("polish-recheck-page-btn");
    var thresholdSel = document.getElementById("polish-threshold");
    var autoRecheckChk = document.getElementById("polish-auto-recheck");
    var noThinkChk = document.getElementById("polish-no-think");
    var parallelChk = document.getElementById("polish-parallel");
    var pivotChk = document.getElementById("polish-pivot");
    var restructureChk = document.getElementById("polish-restructure");
    var crossModelChk = document.getElementById("polish-cross-model");
    var crossModelWrap = document.getElementById("polish-cross-model-wrap");
    var registerSel = document.getElementById("polish-register");
    var anchorsInput = document.getElementById("polish-anchors-input");
    var anchorsExtractBtn = document.getElementById("polish-anchors-extract");
    var anchorsClearBtn = document.getElementById("polish-anchors-clear");
    var slopScanBtn = document.getElementById("polish-slop-scan-btn");
    var slopRecheckBtn = document.getElementById("polish-slop-recheck-btn");
    var slopPanel = document.getElementById("polish-slop-panel");
    var scalpelBtn = document.getElementById("polish-scalpel-btn");
    var scalpelAutoBtn = document.getElementById("polish-scalpel-auto-btn");
    var autoScalpelChk = document.getElementById("polish-auto-scalpel");
    var autoScalpelWrap = document.getElementById("polish-auto-scalpel-wrap");
    var scalpelPanel = document.getElementById("polish-scalpel-panel");
    var beforePill = document.getElementById("polish-before-pill");
    var strengthLabel = document.getElementById("polish-strength-label");
    var strengthPresets = document.getElementById("polish-strength-presets");
    var runsSel = document.getElementById("polish-runs");
    var roundsSel = document.getElementById("polish-rounds");

    var OPTS_KEY = "sloptotal:polish_opts_v1";
    function loadPolishOpts() {
        var def = { noThink: true, parallel: true, pivot: false, restructure: false, autoScalpel: false, crossModel: false, register: "auto" };
        try {
            var raw = localStorage.getItem(OPTS_KEY);
            if (raw) {
                var parsed = JSON.parse(raw);
                if (parsed && typeof parsed.register === "string") def.register = parsed.register;
            }
        } catch (e) {}
        return def;
    }
    function savePolishOpts() {
        var opts = {
            noThink: true,
            parallel: true,
            pivot: false,
            restructure: false,
            autoScalpel: false,
            crossModel: false,
            register: registerSel ? registerSel.value : "auto"
        };
        try { localStorage.setItem(OPTS_KEY, JSON.stringify(opts)); } catch (e) {}
        return opts;
    }
    function getPolishOpts() {
        return {
            noThink: true,
            parallel: true,
            pivot: false,
            restructure: false,
            autoScalpel: false,
            crossModel: false,
            register: registerSel ? registerSel.value : "auto"
        };
    }
    (function initPolishOpts() {
        var opts = loadPolishOpts();
        if (noThinkChk) { noThinkChk.checked = opts.noThink; noThinkChk.addEventListener("change", savePolishOpts); }
        if (parallelChk) { parallelChk.checked = opts.parallel; parallelChk.addEventListener("change", savePolishOpts); }
        if (pivotChk) { pivotChk.checked = opts.pivot; pivotChk.addEventListener("change", savePolishOpts); }
        if (restructureChk) { restructureChk.checked = !!opts.restructure; restructureChk.addEventListener("change", savePolishOpts); }
        if (autoScalpelChk) { autoScalpelChk.checked = !!opts.autoScalpel; autoScalpelChk.addEventListener("change", savePolishOpts); }
        if (crossModelChk) { crossModelChk.checked = opts.crossModel; crossModelChk.addEventListener("change", savePolishOpts); }
        if (registerSel) { registerSel.value = opts.register || "auto"; registerSel.addEventListener("change", savePolishOpts); }
    })();

    // ---- Discrete 3-level constraint strength: Safe (0.2) / Balanced (0.55) / Strong (0.85) ----
    var STRENGTH_KEY = "sloptotal:polish_strength";
    var DEFAULT_STRENGTH = 0.55;
    var STRENGTH_LEVELS = [0.2, 0.55, 0.85];
    var currentStrength = DEFAULT_STRENGTH;
    function snapStrength(v) {
        var n = Number(v);
        if (!isFinite(n)) return DEFAULT_STRENGTH;
        var best = STRENGTH_LEVELS[1];
        var bestDist = Infinity;
        STRENGTH_LEVELS.forEach(function (lvl) {
            var d = Math.abs(lvl - n);
            if (d < bestDist) { bestDist = d; best = lvl; }
        });
        return best;
    }
    function getStrength() {
        return currentStrength;
    }
    function strengthModeLabel(v) {
        var zh = polishLang() === "zh";
        if (v <= 0.35) return zh ? "安全" : "Safe";
        if (v >= 0.70) return zh ? "强力" : "Strong";
        return zh ? "平衡" : "Balanced";
    }
    function strengthHint(v) {
        var zh = polishLang() === "zh";
        if (v <= 0.35) return zh ? "保原文骨架，只洗套话与微调句长" : "keep structure, wash clichés only";
        if (v >= 0.70) return zh ? "允许重排句序与结构，仍锁事实" : "reorder sentences boldly, facts locked";
        return zh ? "默认平衡档，可合并/拆分句子（±20%）" : "default balance, merge/split clauses (±20%)";
    }
    function applyStrength(v, persist) {
        var s = snapStrength(v);
        currentStrength = s;
        if (strengthLabel) {
            strengthLabel.textContent = strengthModeLabel(s) + " · " + strengthHint(s);
        }
        if (strengthPresets) {
            Array.prototype.forEach.call(strengthPresets.querySelectorAll("button[data-strength]"), function (btn) {
                var active = Math.abs(Number(btn.getAttribute("data-strength")) - s) < 0.001;
                btn.classList.toggle("st-btn--primary", active);
                btn.classList.toggle("st-btn--ghost", !active);
                btn.setAttribute("aria-pressed", active ? "true" : "false");
            });
        }
        if (persist) {
            try { localStorage.setItem(STRENGTH_KEY, String(s)); } catch (e) {}
        }
        return s;
    }
    function initStrength() {
        var saved = null;
        try { saved = localStorage.getItem(STRENGTH_KEY); } catch (e) {}
        applyStrength(saved !== null ? saved : DEFAULT_STRENGTH, false);
        if (strengthPresets) {
            Array.prototype.forEach.call(strengthPresets.querySelectorAll("button[data-strength]"), function (btn) {
                btn.addEventListener("click", function () { applyStrength(btn.getAttribute("data-strength"), true); });
            });
        }
    }

    // ---- Keyword Anchors & Pure-JS AI Fingerprint Scanner (Section 01 & 07) ----
    function parseAnchors() {
        if (!anchorsInput || !anchorsInput.value) return [];
        var parts = anchorsInput.value.split(/[,，、;；\n]+/);
        var out = [];
        parts.forEach(function (item) {
            var t = item.trim();
            if (t.length >= 2 && out.indexOf(t) === -1) out.push(t);
        });
        return out.slice(0, 12);
    }

    function autoExtractAnchors(text) {
        var t = String(text || "");
        var found = [];
        function addTerm(s) {
            var clean = String(s || "").trim();
            if (clean.length < 2 || clean.length > 24 || found.indexOf(clean) !== -1) return;
            if (/^(综上所述|值得注意的是|不仅如此|与此同时|然而|从而|研究表明|首先|其次|最后|一方面|另一方面)$/.test(clean)) return;
            found.push(clean);
        }
        var m;
        var reBook = /《([^《》]{2,20})》/g;
        while ((m = reBook.exec(t)) !== null) addTerm(m[1]);
        var reQuote = /[“"]([^“”"]{2,12})[”"]/g;
        while ((m = reQuote.exec(t)) !== null) addTerm(m[1]);
        var freq = {};
        var reTerms = /[\u4e00-\u9fff]{3,6}|[A-Za-z][A-Za-z0-9\-]{2,14}/g;
        while ((m = reTerms.exec(t)) !== null) {
            var w = m[0];
            freq[w] = (freq[w] || 0) + 1;
        }
        Object.keys(freq)
            .filter(function (w) { return freq[w] >= 2; })
            .sort(function (a, b) { return freq[b] - freq[a] || b.length - a.length; })
            .slice(0, 10)
            .forEach(addTerm);
        return found.slice(0, 10);
    }

    function scanAiFingerprints(text) {
        var t = String(text || "").trim();
        var zh = polishLang() === "zh";
        var rules = [
            { cat: zh ? "纯填充删词" : "Filler adverbs", re: /(?:极大地|深刻地|显著地|全面地|有效地|进一步|持续|不可忽视|毋庸置疑|众所周知|显而易见|总的来说)/g, hint: zh ? "建议直接删除，不损失信息量" : "Delete directly; carries no information" },
            { cat: zh ? "AI 高频过渡套话" : "Stock transitions", re: /(?:综上所述|值得注意的是|不仅如此|与此同时|由此可见|研究表明|随着[^，。；]{1,16}不断发展|在[^，。；]{1,16}背景下|具有重要(?:的)?(?:理论|现实)?意义|发挥着重要作用|面临着诸多挑战)/g, hint: zh ? "建议删掉或换成“概括地说 / 这几年 / 具体起到……”" : "Replace with concrete phrasing" },
            { cat: zh ? "AI+公文高频词" : "Buzzwords", re: /(?:赋能|助力|抓手|闭环|底层逻辑|深度融合|范式|生态|维度)/g, hint: zh ? "整段最多保留 1 个，其余换为具体动作" : "Keep at most 1 per paragraph" },
            { cat: zh ? "模板关联句式" : "Template syntax", re: /(?:不仅[^，。；]{2,25}而且|既要[^，。；]{2,25}又要|一方面[^，。；]{2,25}另一方面|对[^，。；]{2,20}起到了[^，。；]{2,16}作用)/g, hint: zh ? "拆成独立因果或动作句，如“X 把 Y 推到了……”" : "Split into direct action/causal clauses" },
            { cat: zh ? "四字格三连排比" : "4-char triples", re: /[\u4e00-\u9fff]{4}[、，][\u4e00-\u9fff]{4}[、，][\u4e00-\u9fff]{4}/g, hint: zh ? "砍掉重复修辞，只留最贴切的一个" : "Trim to 1 concrete phrase" }
        ];
        var hits = [];
        var total = 0;
        rules.forEach(function (r) {
            var matches = t.match(r.re) || [];
            if (matches.length) {
                var uniq = matches.filter(function (v, i, a) { return a.indexOf(v) === i; });
                total += matches.length;
                hits.push({ cat: r.cat, count: matches.length, samples: uniq.slice(0, 6), hint: r.hint });
            }
        });
        var sents = t.split(/[。！？!?]+/).map(function (s) { return s.replace(/\s+/g, ""); }).filter(function (s) { return s.length >= 4; });
        var lens = sents.map(function (s) { return s.length; });
        var avgLen = lens.length ? (lens.reduce(function (a, b) { return a + b; }, 0) / lens.length) : 0;
        var stdLen = 0;
        if (lens.length >= 2) {
            var variance = lens.reduce(function (acc, n) { return acc + Math.pow(n - avgLen, 2); }, 0) / lens.length;
            stdLen = Math.sqrt(variance);
        }
        var midRatio = lens.length ? (lens.filter(function (n) { return n >= 22 && n <= 38; }).length / lens.length) : 0;
        var uniformFlag = lens.length >= 3 && stdLen < 7.0 && midRatio >= 0.65;
        return { total: total, hits: hits, sentCount: lens.length, avgLen: avgLen, stdLen: stdLen, uniformFlag: uniformFlag };
    }

    function escHtml(s) {
        return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    }

    function multisetDiff(srcArr, dstArr) {
        var srcMap = {};
        var dstMap = {};
        srcArr.forEach(function (x) { srcMap[x] = (srcMap[x] || 0) + 1; });
        dstArr.forEach(function (x) { dstMap[x] = (dstMap[x] || 0) + 1; });
        var missing = [];
        var added = [];
        Object.keys(srcMap).forEach(function (k) {
            if ((dstMap[k] || 0) < srcMap[k]) missing.push(k);
        });
        Object.keys(dstMap).forEach(function (k) {
            if ((srcMap[k] || 0) < dstMap[k]) added.push(k);
        });
        return { missing: missing, added: added };
    }

    function auditAcademicQuality(src, dst, anchors) {
        var s = String(src || "");
        var d = String(dst || "");
        var numRe = /\d+(?:[.,]\d+)*(?:[%％])?/g;
        var citRe = /\[\d+(?:[-–,，]\s*\d+)*\]|\([A-Z][A-Za-z\-]+(?: et al\.)?,?\s*(?:19|20)\d{2}[a-z]?\)/g;
        var numDiff = multisetDiff(s.match(numRe) || [], d.match(numRe) || []);
        var citDiff = multisetDiff(s.match(citRe) || [], d.match(citRe) || []);

        var anchorList = (anchors && anchors.length) ? anchors : autoExtractAnchors(s);
        var activeAnchors = anchorList.filter(function (a) { return s.indexOf(a) !== -1; });
        var missingAnchors = activeAnchors.filter(function (a) { return d.indexOf(a) === -1; });

        var isZh = /[\u4e00-\u9fff]/.test(d || s);
        var colloRe = isZh
            ? /(?:其实|说白了|挺好|挺不错|牛逼|卧槽|咱们|我们来看看|不难发现|小伙伴们|讲真|老实说)/g
            : /(?:\b\w+(?:n't|'re|'ve|'ll|'d|'m)\b|\bgonna\b|\bwanna\b|\bstuff\b|\bkinda\b)/gi;
        var colloHits = (d.match(colloRe) || []).filter(function (v, i, a) { return a.indexOf(v) === i; });

        var lenRatio = s.length > 0 ? (d.length / s.length) : 1.0;
        var lenOk = lenRatio >= 0.80 && lenRatio <= 1.20;
        return {
            numOk: numDiff.missing.length === 0 && numDiff.added.length === 0,
            numMissing: numDiff.missing,
            numAdded: numDiff.added,
            citOk: citDiff.missing.length === 0 && citDiff.added.length === 0,
            citMissing: citDiff.missing,
            citAdded: citDiff.added,
            anchorTotal: activeAnchors.length,
            anchorMissing: missingAnchors,
            colloHits: colloHits,
            lenRatio: lenRatio,
            lenOk: lenOk
        };
    }

    function renderSlopPanel(focusTarget) {
        if (!slopPanel) return;
        var zh = polishLang() === "zh";
        var src = (inputEl.value || "").trim();
        var dst = (outputEl.value || "").trim();
        var isResult = (focusTarget === "result" && !!dst);
        var target = isResult ? dst : src;
        if (!target) {
            slopPanel.hidden = true;
            return;
        }
        var res = scanAiFingerprints(target);
        var srcRes = (isResult && src && dst) ? scanAiFingerprints(src) : null;
        var title = isResult
            ? (zh ? "改后结果 · 学术质量与 AI 痕迹体检" : "Polished Result · Academic Quality & AI Audit")
            : (zh ? "原文 · 学术质量与 AI 痕迹体检（纯本地规则，零算力）" : "Source · Academic Quality & AI Audit (local, instant)");
        var html = "<div style=\"display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px\">"
            + "<strong>" + title + "</strong>"
            + "<span>"
            + (srcRes
                ? (zh ? "套话命中：" + srcRes.total + " → " + res.total + " 处 · 句长标准差：" + srcRes.stdLen.toFixed(1) + " → " + res.stdLen.toFixed(1)
                    : "Clichés: " + srcRes.total + " → " + res.total + " · Sent-len SD: " + srcRes.stdLen.toFixed(1) + " → " + res.stdLen.toFixed(1))
                : (zh ? "套话命中：" + res.total + " 处 · 句数 " + res.sentCount + " · 均长 " + res.avgLen.toFixed(1) + " 字 · 句长标准差 " + res.stdLen.toFixed(1)
                    : "Clichés: " + res.total + " · Sentences: " + res.sentCount + " · Avg len: " + res.avgLen.toFixed(1) + " · SD: " + res.stdLen.toFixed(1)))
            + "</span></div>";

        if (isResult && src) {
            var q = auditAcademicQuality(src, dst, parseAnchors());
            function badge(ok, label, detail, warnOnly) {
                var bg = ok ? "rgba(21,128,61,0.10)" : (warnOnly ? "rgba(180,83,9,0.12)" : "rgba(185,28,28,0.12)");
                var fg = ok ? "#15803d" : (warnOnly ? "#b45309" : "#b91c1c");
                var icon = ok ? "✓" : (warnOnly ? "!" : "✕");
                return "<span style=\"display:inline-flex;align-items:center;gap:4px;padding:3px 9px;border-radius:999px;font-size:12px;background:" + bg + ";color:" + fg + "\">"
                    + "<strong>" + icon + " " + escHtml(label) + "</strong>"
                    + (detail ? ("<span>· " + escHtml(detail) + "</span>") : "")
                    + "</span>";
            }
            var numDetail = q.numOk ? "" : ((q.numMissing.length ? ((zh ? "缺:" : "miss:") + q.numMissing.slice(0, 3).join(",")) : "") + (q.numAdded.length ? ((zh ? " 增:" : " +:") + q.numAdded.slice(0, 3).join(",")) : ""));
            var citDetail = q.citOk ? "" : (q.citMissing.concat(q.citAdded)).slice(0, 3).join(",");
            var ancDetail = q.anchorTotal === 0 ? (zh ? "未设" : "none") : (q.anchorMissing.length ? ((zh ? "缺:" : "miss:") + q.anchorMissing.slice(0, 3).join("、")) : ((q.anchorTotal - q.anchorMissing.length) + "/" + q.anchorTotal));
            var colDetail = q.colloHits.length ? q.colloHits.slice(0, 3).join("、") : "";
            var lenPct = (q.lenRatio * 100).toFixed(0) + "%";
            html += "<div style=\"display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px\">"
                + badge(q.numOk, zh ? "数字/年份" : "Numbers", numDetail, false)
                + badge(q.citOk, zh ? "引用角标" : "Citations", citDetail, false)
                + badge(q.anchorMissing.length === 0, zh ? "关键词锚点" : "Anchors", ancDetail, true)
                + badge(q.colloHits.length === 0, zh ? "口语滑坡" : "Colloquial", colDetail, true)
                + badge(q.lenOk, zh ? "篇幅比例" : "Length", lenPct, true)
                + "</div>";
        }

        if (res.uniformFlag) {
            html += "<div style=\"color:#b45309;margin-bottom:6px\">⚠ "
                + (zh ? "检测到“均值句长指纹”（多数句子落在 22–38 字且标准差偏低）：建议穿插 ≤10 字短句与 40+ 字长句。"
                    : "Uniform medium sentence length detected: mix short (<=10) and long (40+) clauses.")
                + "</div>";
        }
        if (!res.hits.length) {
            html += "<div style=\"color:#15803d\">" + (zh ? "未发现高频 AI 套话或模板句式。" : "No common AI cliché or template patterns detected.") + "</div>";
        } else {
            html += "<ul style=\"margin:4px 0 0 18px;padding:0\">";
            res.hits.forEach(function (h) {
                var escapedSamples = h.samples.map(escHtml).join("、");
                html += "<li><strong>" + escHtml(h.cat) + " (" + h.count + ")</strong>：<code>" + escapedSamples + "</code> — " + escHtml(h.hint) + "</li>";
            });
            html += "</ul>";
        }
        slopPanel.innerHTML = html;
        slopPanel.hidden = false;
    }

    // ---- Sentence-Level Scalpel Mode ----
    var scalpelState = { target: "auto", segments: [] };

    function splitSentencesWithSeps(text) {
        var out = [];
        var re = /[^。！？!?\n]+(?:[。！？!?]+[”"’'\)\]）】]*|\n+|$)/g;
        var m;
        var lastIdx = 0;
        while ((m = re.exec(text)) !== null) {
            if (m[0].length === 0) {
                re.lastIndex++;
                continue;
            }
            if (m.index > lastIdx) {
                out.push({ core: "", tail: text.slice(lastIdx, m.index), editable: false });
            }
            var chunk = m[0];
            var tailMatch = chunk.match(/([ \t\r\n]+)$/);
            var tail = tailMatch ? tailMatch[1] : "";
            var core = tail ? chunk.slice(0, chunk.length - tail.length) : chunk;
            out.push({
                core: core,
                tail: tail,
                origCore: core,
                candidate: null,
                editable: core.trim().length >= 8
            });
            lastIdx = m.index + m[0].length;
        }
        if (lastIdx < text.length) {
            out.push({ core: "", tail: text.slice(lastIdx), editable: false });
        }
        return out;
    }

    async function rewriteSingleSentence(idx) {
        var seg = scalpelState.segments[idx];
        if (!seg || !seg.editable) return;
        var pol = window.ST_COMPUTE ? window.ST_COMPUTE.resolvePolishBackend() : { type: "none" };
        var zh = polishLang() === "zh";
        if (pol.type === "none") {
            showNotice(zh ? "请先点击右上角「切换算力」或「管理 LLM API」配置 Local GPU 或自定义 API。" : "Configure a Local GPU node or LLM API first.");
            return;
        }
        var sent = seg.core;
        var isZh = /[\u4e00-\u9fff]/.test(sent);
        var opts = getPolishOpts();
        var prevSent = "";
        var nextSent = "";
        for (var p = idx - 1; p >= 0; p--) {
            if (scalpelState.segments[p].editable) { prevSent = scalpelState.segments[p].core; break; }
        }
        for (var n = idx + 1; n < scalpelState.segments.length; n++) {
            if (scalpelState.segments[n].editable) { nextSent = scalpelState.segments[n].core; break; }
        }

        if (pol.type === "client") {
            var regHint = resolveRegisterHint(sent, isZh);
            var anchorLine = buildAnchorInstruction(sent, isZh);
            var sysPrompt = isZh
                ? "你是学术论文语言编辑。请只改写【目标句】，消除 AI 套话与对称句式，使表达自然平实。\n规则：\n1. 严格保留目标句中所有数字、年份、百分比、专有名词、文献角标与引号术语；\n2. 语域要求：" + regHint + anchorLine + "\n3. 只输出改写后的单句正文，不要输出上下文、引号或任何解释。"
                : "You are an academic copy editor. Rewrite ONLY the [Target Sentence] to remove AI clichés and symmetric phrasing.\nRules:\n1. Preserve every number, year, percentage, proper noun, and citation marker verbatim.\n2. Register: " + regHint + anchorLine + "\n3. Output ONLY the rewritten target sentence, with no context or explanation.";
            var userMsg = (prevSent ? ((isZh ? "【前句参考（勿输出）】： " : "[Prev context (do not output)]: ") + prevSent + "\n") : "")
                + (isZh ? "【目标句】： " : "[Target Sentence]: ") + sent
                + (nextSent ? ((isZh ? "\n【后句参考（勿输出）】： " : "\n[Next context (do not output)]: ") + nextSent) : "");
            var out = await callClientLlmRaw(pol.api, sysPrompt, userMsg, 0.72, 512, true);
            seg.candidate = String(out || "").replace(/^["“]|["”]$/g, "").trim();
            return;
        }

        // Local GPU backend single-sentence polish
        var resp = await fetch(pol.url + "/api/polish", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                text: sent,
                strength: getStrength(),
                register: opts.register,
                anchors: parseAnchors(),
                runs: 1,
                rounds: 1
            })
        });
        if (!resp.ok) throw new Error("Local GPU HTTP " + resp.status);
        var data = await resp.json();
        seg.candidate = String((data && data.polished_text) || sent).trim();
    }

    function applyScalpelReassembly() {
        var full = scalpelState.segments.map(function (s) { return s.core + s.tail; }).join("");
        outputEl.value = full;
        copyBtn.disabled = !full.trim();
        fullReportBtn.disabled = !full.trim();
        if (slopRecheckBtn) slopRecheckBtn.disabled = !full.trim();
        renderSlopPanel("result");
    }

    function renderScalpelPanel(forceReset) {
        if (!scalpelPanel) return;
        var zh = polishLang() === "zh";
        var dst = (outputEl.value || "").trim();
        var src = (inputEl.value || "").trim();
        if (!dst && !src) {
            scalpelPanel.hidden = true;
            showNotice(zh ? "请先在左侧输入原文，或先生成改写结果。" : "Paste source text or generate a polished result first.");
            return;
        }
        if (forceReset || !scalpelState.segments.length) {
            var activeText = (scalpelState.target === "source" || !dst) ? inputEl.value : outputEl.value;
            scalpelState.segments = splitSentencesWithSeps(activeText);
        }

        scalpelPanel.innerHTML = "";
        var header = document.createElement("div");
        header.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px";

        var titleEl = document.createElement("strong");
        titleEl.textContent = zh ? "逐句手术刀模式（单句精修 · 其余句子零改动）" : "Sentence-Level Scalpel (edit single sentences, leave rest untouched)";
        header.appendChild(titleEl);

        var actions = document.createElement("div");
        actions.style.cssText = "display:flex;gap:6px;align-items:center;flex-wrap:wrap";
        if (dst && src) {
            var toggleBtn = document.createElement("button");
            toggleBtn.type = "button";
            toggleBtn.className = "st-btn st-btn--ghost";
            toggleBtn.style.cssText = "padding:3px 10px;font-size:12px;min-height:auto";
            var usingResult = scalpelState.target !== "source";
            toggleBtn.textContent = usingResult ? (zh ? "当前：改后结果（切到原文）" : "Source: Result (switch to Input)") : (zh ? "当前：原文（切到改后结果）" : "Source: Input (switch to Result)");
            toggleBtn.addEventListener("click", function () {
                scalpelState.target = usingResult ? "source" : "result";
                renderScalpelPanel(true);
            });
            actions.appendChild(toggleBtn);
        }
        var closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "st-btn st-btn--ghost";
        closeBtn.style.cssText = "padding:3px 10px;font-size:12px;min-height:auto";
        closeBtn.textContent = zh ? "收起" : "Close";
        closeBtn.addEventListener("click", function () { scalpelPanel.hidden = true; });
        actions.appendChild(closeBtn);
        header.appendChild(actions);
        scalpelPanel.appendChild(header);

        var list = document.createElement("div");
        list.style.cssText = "display:flex;flex-direction:column;gap:8px";

        scalpelState.segments.forEach(function (seg, idx) {
            if (!seg.editable) return;
            var scan = scanAiFingerprints(seg.core);
            var row = document.createElement("div");
            row.style.cssText = "padding:10px 12px;border:1px solid var(--border-subtle, rgba(0,0,0,0.1));border-radius:8px";

            var top = document.createElement("div");
            top.style.cssText = "display:flex;justify-content:space-between;align-items:flex-start;gap:10px";

            var textWrap = document.createElement("div");
            textWrap.style.cssText = "flex:1";
            var badge = document.createElement("span");
            var hitCount = scan.total;
            badge.style.cssText = "display:inline-block;padding:1px 7px;border-radius:999px;font-size:11.5px;margin-right:6px;background:"
                + (hitCount === 0 ? "rgba(21,128,61,0.12);color:#15803d" : (hitCount === 1 ? "rgba(180,83,9,0.12);color:#b45309" : "rgba(185,28,28,0.12);color:#b91c1c"));
            badge.textContent = hitCount === 0 ? (zh ? "干净" : "Clean") : (zh ? ("AI痕迹 " + hitCount) : ("Hits " + hitCount));
            textWrap.appendChild(badge);
            textWrap.appendChild(document.createTextNode(seg.core));
            top.appendChild(textWrap);

            var rwBtn = document.createElement("button");
            rwBtn.type = "button";
            rwBtn.className = "st-btn st-btn--secondary";
            rwBtn.style.cssText = "padding:3px 10px;font-size:12px;min-height:auto;flex-shrink:0";
            rwBtn.textContent = zh ? "手术刀改写" : "Rewrite";
            rwBtn.addEventListener("click", async function () {
                rwBtn.disabled = true;
                rwBtn.textContent = zh ? "改写中…" : "Rewriting…";
                try {
                    await rewriteSingleSentence(idx);
                    renderScalpelPanel(false);
                } catch (err) {
                    showNotice((err && err.message) || "Sentence rewrite failed.");
                    rwBtn.disabled = false;
                    rwBtn.textContent = zh ? "手术刀改写" : "Rewrite";
                }
            });
            top.appendChild(rwBtn);
            row.appendChild(top);

            if (scan.hits.length) {
                var hintLine = document.createElement("div");
                hintLine.style.cssText = "margin-top:4px;font-size:12px;color:var(--text-muted)";
                hintLine.textContent = scan.hits.map(function (h) { return h.cat + ": " + h.samples.join("、"); }).join(" ｜ ");
                row.appendChild(hintLine);
            }

            if (seg.candidate && seg.candidate !== seg.core) {
                var candBox = document.createElement("div");
                candBox.style.cssText = "margin-top:8px;padding:8px 10px;border-radius:6px;background:rgba(37,99,235,0.06)";
                var candText = document.createElement("div");
                candText.textContent = seg.candidate;
                candBox.appendChild(candText);

                var btnRow = document.createElement("div");
                btnRow.style.cssText = "display:flex;gap:8px;margin-top:6px";
                var applyBtn = document.createElement("button");
                applyBtn.type = "button";
                applyBtn.className = "st-btn st-btn--primary";
                applyBtn.style.cssText = "padding:2px 10px;font-size:12px;min-height:auto";
                applyBtn.textContent = zh ? "采纳替换" : "Apply";
                applyBtn.addEventListener("click", function () {
                    seg.core = seg.candidate;
                    seg.candidate = null;
                    applyScalpelReassembly();
                    renderScalpelPanel(false);
                });
                var discardBtn = document.createElement("button");
                discardBtn.type = "button";
                discardBtn.className = "st-btn st-btn--ghost";
                discardBtn.style.cssText = "padding:2px 10px;font-size:12px;min-height:auto";
                discardBtn.textContent = zh ? "放弃" : "Discard";
                discardBtn.addEventListener("click", function () {
                    seg.candidate = null;
                    renderScalpelPanel(false);
                });
                btnRow.appendChild(applyBtn);
                btnRow.appendChild(discardBtn);
                candBox.appendChild(btnRow);
                row.appendChild(candBox);
            } else if (seg.core !== seg.origCore) {
                var revertRow = document.createElement("div");
                revertRow.style.cssText = "margin-top:6px";
                var revertBtn = document.createElement("button");
                revertBtn.type = "button";
                revertBtn.className = "st-btn st-btn--ghost";
                revertBtn.style.cssText = "padding:2px 8px;font-size:12px;min-height:auto";
                revertBtn.textContent = zh ? "撤销回本句原貌" : "Revert sentence";
                revertBtn.addEventListener("click", function () {
                    seg.core = seg.origCore;
                    applyScalpelReassembly();
                    renderScalpelPanel(false);
                });
                revertRow.appendChild(revertBtn);
                row.appendChild(revertRow);
            }

            list.appendChild(row);
        });

        scalpelPanel.appendChild(list);
        scalpelPanel.hidden = false;
    }

    async function runOneClickScalpelRefine(fromAuto) {
        var zh = polishLang() === "zh";
        var baseText = (outputEl.value || "").trim() ? outputEl.value : inputEl.value;
        if (!baseText || !baseText.trim()) {
            showNotice(zh ? "请先生成改写结果或输入原文。" : "Generate a polished result or paste text first.");
            return;
        }
        var pol = window.ST_COMPUTE ? window.ST_COMPUTE.resolvePolishBackend() : { type: "none" };
        if (pol.type !== "local") {
            if (!fromAuto) {
                showNotice(zh ? "“一键精修”仅在本地 GPU 模式下启用（通用 LLM API 改写单句降分效果不佳，已下线）。" : "One-Click Refine is enabled only in Local GPU mode.");
            }
            return;
        }
        if (scalpelAutoBtn) {
            scalpelAutoBtn.disabled = true;
            scalpelAutoBtn.textContent = zh ? "精修中…" : "Refining…";
        }
        if (!fromAuto) {
            activePolishCancelled = false;
            runBtn.disabled = true;
            if (stopBtn) { stopBtn.disabled = false; stopBtn.textContent = zh ? "停止" : "Stop"; }
        }
        try {
            scalpelState.target = (outputEl.value || "").trim() ? "result" : "source";
            scalpelState.segments = splitSentencesWithSeps(baseText);
            var targetIdxs = [];
            scalpelState.segments.forEach(function (seg, idx) {
                if (!seg.editable) return;
                if (scanAiFingerprints(seg.core).total > 0) targetIdxs.push(idx);
            });
            if (!targetIdxs.length && scanAiFingerprints(baseText).uniformFlag) {
                // Break uniform sentence-length rhythm on up to 4 longest medium sentences
                var rhythmCands = [];
                scalpelState.segments.forEach(function (seg, idx) {
                    if (seg.editable && seg.core.length >= 22) rhythmCands.push({ idx: idx, len: seg.core.length });
                });
                rhythmCands.sort(function (a, b) { return b.len - a.len; });
                targetIdxs = rhythmCands.slice(0, 4).map(function (x) { return x.idx; });
            }
            if (!targetIdxs.length) {
                renderSlopPanel("result");
                if (!fromAuto) {
                    renderScalpelPanel(false);
                    setProgress(100, zh ? "未发现明显 AI 套话句，无需额外精修。" : "No AI cliché sentences detected.");
                }
                return;
            }
            var anchors = parseAnchors();
            var applied = 0;
            for (var k = 0; k < targetIdxs.length; k++) {
                if (activePolishCancelled) break;
                var segIdx = targetIdxs[k];
                var seg = scalpelState.segments[segIdx];
                var pct = 90 + Math.round((8 * (k + 1)) / targetIdxs.length);
                setProgress(pct, (zh ? "正在精修高分句 " : "Refining sentence ") + (k + 1) + "/" + targetIdxs.length + "…");
                try {
                    await rewriteSingleSentence(segIdx);
                    if (seg.candidate && seg.candidate !== seg.core) {
                        var v = validateRewriteCandidate(seg.core, seg.candidate, anchors);
                        if (v.ok) {
                            seg.core = seg.candidate;
                            seg.candidate = null;
                            applied++;
                            applyScalpelReassembly();
                        } else {
                            seg.candidate = null;
                        }
                    }
                } catch (sErr) {
                    seg.candidate = null;
                }
            }
            renderScalpelPanel(false);
            renderSlopPanel("result");
            if (autoRecheckChk && autoRecheckChk.checked && outputEl.value.trim() && !activePolishCancelled) {
                setProgress(98, zh ? "正在复测精修后最终 AI 分数…" : "Re-checking final score after refine…");
                var postRep = await analyzeText(outputEl.value);
                var postSc = postRep.overall_score;
                afterPill.textContent = "After: " + postSc;
                afterPill.hidden = false;
                setProgress(100, (zh ? "一键精修完成：替换 " + applied + "/" + targetIdxs.length + " 句，当前得分 " + postSc : "Refined " + applied + "/" + targetIdxs.length + " sentence(s); score " + postSc));
            } else {
                setProgress(100, zh ? "一键精修完成：已优化 " + applied + "/" + targetIdxs.length + " 句。" : "Refined " + applied + "/" + targetIdxs.length + " sentence(s).");
            }
        } finally {
            if (scalpelAutoBtn) {
                scalpelAutoBtn.disabled = !(outputEl.value || "").trim();
                scalpelAutoBtn.textContent = zh ? "一键精修" : "One-Click Refine";
            }
            if (!fromAuto) {
                runBtn.disabled = false;
                if (stopBtn) { stopBtn.disabled = true; stopBtn.textContent = zh ? "停止" : "Stop"; }
            }
        }
    }

    var afterPill = document.getElementById("polish-after-pill");
    var progWrap = document.getElementById("polish-progress");
    var progBar = document.getElementById("polish-progress-bar");
    var progMsg = document.getElementById("polish-progress-msg");
    var progPct = document.getElementById("polish-progress-pct");
    var progClock = document.getElementById("polish-progress-clock");
    var progSubtask = document.getElementById("polish-progress-subtask");
    var noticeBox = document.getElementById("polish-notice");
    var noticeText = document.getElementById("polish-notice-text");
    var paraList = document.getElementById("polish-para-list");
    var activePolishLive = null;

    function showNotice(msg) {
        if (!msg) { noticeBox.hidden = true; return; }
        noticeText.textContent = msg;
        noticeBox.hidden = false;
    }

    function fmtClock(sec) {
        var s = Math.max(0, Math.floor(sec));
        var m = Math.floor(s / 60);
        var r = s % 60;
        return (m < 10 ? "0" : "") + m + ":" + (r < 10 ? "0" : "") + r;
    }

    function renderProgressSubtasks(chips, dotState) {
        if (!progSubtask) return;
        progSubtask.textContent = "";
        if (!chips || !chips.length) {
            progSubtask.hidden = true;
            return;
        }
        progSubtask.hidden = false;
        chips.forEach(function (text, idx) {
            if (!text) return;
            var chip = document.createElement("span");
            chip.className = "st-prog__chip";
            if (idx === 0 && dotState) {
                var dot = document.createElement("span");
                dot.className = "st-prog__dot" + (dotState === "warn" ? " is-warn" : dotState === "err" ? " is-err" : "");
                chip.appendChild(dot);
            }
            chip.appendChild(document.createTextNode(text));
            progSubtask.appendChild(chip);
        });
    }

    function setProgress(pct, msg, clockText, chips, dotState) {
        progWrap.hidden = false;
        progBar.classList.remove("is-indeterminate");
        var clamped = Math.max(2, Math.min(100, Number(pct) || 2));
        progBar.style.width = clamped + "%";
        progMsg.textContent = msg;
        progPct.textContent = (clamped < 100 && clamped % 1 !== 0 ? clamped.toFixed(1) : Math.round(clamped)) + "%";
        if (progClock) {
            progClock.textContent = clockText || "";
            progClock.hidden = !clockText;
        }
        if (chips !== undefined) {
            renderProgressSubtasks(chips, dotState);
        }
    }

    function hideProgress() {
        progWrap.hidden = true;
        activePolishLive = null;
        if (progClock) progClock.textContent = "";
        if (progSubtask) { progSubtask.textContent = ""; progSubtask.hidden = true; }
    }

    function updateBackendLabels() {
        if (!window.ST_COMPUTE) return;
        var lang = (window.ST_I18N && window.ST_I18N.getLang()) || "en";
        var pol = window.ST_COMPUTE.resolvePolishBackend();
        var det = window.ST_COMPUTE.resolveDetectBackend();

        var polEl = document.getElementById("studio-polish-backend");
        var detEl = document.getElementById("studio-detect-backend");
        if (polEl) {
            if (pol.type === "local") {
                polEl.textContent = (lang === "zh" ? "本机显卡 (" : "Local GPU (") + (pol.model || "Ollama") + ")";
            } else if (pol.type === "llm_api") {
                polEl.textContent = (lang === "zh" ? "浏览器直连 API: " : "Client LLM API: ") + pol.api.name + " (" + pol.api.model_name + ")";
            } else {
                polEl.textContent = lang === "zh" ? "未配置（请登录添加 LLM API 或启动本机显卡）" : "Not configured (add LLM API or start Local GPU)";
            }
        }
        if (detEl) {
            detEl.textContent = det === "local"
                ? (lang === "zh" ? "本机显卡 (27 引擎)" : "Local GPU (27 engines)")
                : (lang === "zh" ? "服务器 CPU (快速核心引擎)" : "Server CPU (Fast active engines)");
        }
        if (crossModelWrap && window.ST_COMPUTE && window.ST_COMPUTE.getAuth) {
            var auth = window.ST_COMPUTE.getAuth();
            var hasMulti = !!(auth && auth.apis && auth.apis.length >= 2);
            crossModelWrap.hidden = !hasMulti;
        }
    }

    function detectApiBase() {
        return (window.ST_COMPUTE && window.ST_COMPUTE.apiBase) ? window.ST_COMPUTE.apiBase() : "";
    }

    function sleep(ms) {
        return new Promise(function (resolve) { setTimeout(resolve, ms); });
    }

    async function fetchJsonWithRetry(url, opts, cfg) {
        var retries = (cfg && cfg.retries) || 3;
        var timeoutMs = (cfg && cfg.timeoutMs) || 360000;
        var label = (cfg && cfg.label) || "request";
        var lastErr = null;

        for (var attempt = 1; attempt <= retries; attempt++) {
            var ctrl = new AbortController();
            var timer = setTimeout(function () { ctrl.abort(); }, timeoutMs);
            try {
                var resp = await fetch(url, Object.assign({}, opts, { signal: ctrl.signal }));
                clearTimeout(timer);
                if (resp.status === 429 || resp.status >= 500) {
                    var errTxt = await resp.text().catch(function () { return ""; });
                    throw new Error("HTTP " + resp.status + (errTxt ? ": " + errTxt.slice(0, 100) : ""));
                }
                var data = await resp.json();
                if (!resp.ok) {
                    var msg = (data && data.error && (data.error.message || data.error)) || ("HTTP " + resp.status);
                    var fatal = new Error(msg);
                    fatal.status = resp.status;
                    fatal.noRetry = resp.status >= 400 && resp.status < 500 && resp.status !== 408 && resp.status !== 429;
                    throw fatal;
                }
                return data;
            } catch (err) {
                clearTimeout(timer);
                lastErr = err;
                if (err && err.noRetry) throw err;
                if (attempt < retries) {
                    var waitMs = 1500 * Math.pow(2, attempt - 1);
                    setProgress(
                        parseFloat(progBar.style.width) || 15,
                        label + " hiccup (" + (err.name === "AbortError" ? "timeout" : err.message) + "), retrying " + (attempt + 1) + "/" + retries + "…"
                    );
                    await sleep(waitMs);
                }
            }
        }
        throw lastErr || new Error(label + " failed after retries");
    }

    var polishScoreUnsupported = {};

    async function analyzeText(text, fastMode) {
        var base = detectApiBase();
        var useFast = fastMode !== false && !polishScoreUnsupported[base || "server"];
        var path = useFast ? "/api/polish-score" : "/api/analyze";
        try {
            return await fetchJsonWithRetry(
                base + path,
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ text: text })
                },
                { retries: 3, timeoutMs: 480000, label: useFast ? "Fast Detection" : "Detection" }
            );
        } catch (err) {
            // If Local GPU node hasn't synced /api/polish-score yet (HTTP 404/405), fall back cleanly to /api/analyze
            if (useFast && err && (err.status === 404 || err.status === 405)) {
                polishScoreUnsupported[base || "server"] = true;
                return await analyzeText(text, false);
            }
            // Auto-fallback from Local GPU to Server CPU if in Auto detect mode
            if (base && window.ST_COMPUTE && window.ST_COMPUTE.getPrefs().detect_backend === "auto") {
                setProgress(parseFloat(progBar.style.width) || 20, "Local GPU unreachable, falling back to Server CPU…");
                return await fetchJsonWithRetry(
                    "/api/polish-score",
                    {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ text: text })
                    },
                    { retries: 2, timeoutMs: 480000, label: "Server CPU Detection" }
                );
            }
            throw err;
        }
    }

    function stripThinkTags(text) {
        return String(text || "")
            .replace(/<think>[\s\S]*?<\/think>/gi, "")
            .replace(/^```[\w-]*\n?|\n?```$/g, "")
            .trim();
    }

    // Assess Local GPU tier before dispatching heavy polish workloads.
    // Reads explicit vram_total_gb / gpu_tier if reported by gpu_launcher.py,
    // or infers tier conservatively from gpu_name.
    function assessLocalGpuTier(st) {
        if (!st) return { tier: "unknown", vramGb: null, mode: "balanced", maxRounds: 2, candidates: 1, useDeconstruct: true, label: "Balanced" };
        var tier = st.gpu_tier;
        var vram = typeof st.vram_total_gb === "number" ? st.vram_total_gb : null;
        var name = String(st.gpu_name || "");
        if (!tier) {
            if (vram != null) {
                tier = vram >= 16 ? "high" : (vram >= 7.5 ? "medium" : "low");
            } else if (/4090|5090|3090|4080|5080|A100|H100|A6000|L40|7900\s*XT|4070\s*Ti\s*Super|5070\s*Ti/i.test(name)) {
                tier = "high";
            } else if (/5070\s*Laptop|5060|4070|5070|4060|3080|3070|3060|6800|7800|7700|A4000|L4|T4/i.test(name)) {
                tier = "medium";
            } else if (/3050|4050|2060|1660|1650|1060|MX|Intel|UHD|Iris|Radeon\s*Graphics/i.test(name)) {
                tier = "low";
            } else {
                tier = "medium";
            }
        }
        if (tier === "high") {
            return { tier: "high", vramGb: vram, mode: "deep", maxRounds: 3, candidates: 2, useDeconstruct: true, label: "High-VRAM Deep (3r × Best-of-2 + Deconstruct)" };
        }
        if (tier === "low") {
            return { tier: "low", vramGb: vram, mode: "lite", maxRounds: 1, candidates: 1, useDeconstruct: false, label: "Low-VRAM Lite (1r lightweight)" };
        }
        return { tier: "medium", vramGb: vram, mode: "balanced", maxRounds: 2, candidates: 1, useDeconstruct: true, label: "Balanced (2r + Deconstruct)" };
    }

    // ---- Adaptive input-length guidance ----
    // Constants are conservative and derived from the laptop node: 12,973 chars
    // took ~1,062 s on an 8 GB RTX 5070 Laptop (27-engine worker + 7B rewriter).
    // They drive a hint only; the user can still paste any length.
    var LENGTH_PLANS = {
        low: { maxChars: 3000, secPerChar: 0.20 },
        medium: { maxChars: 12000, secPerChar: 0.085 },
        high: { maxChars: 16000, secPerChar: 0.05 },
        unknown: { maxChars: 8000, secPerChar: 0.09 }
    };
    var lengthHintEl = document.getElementById("polish-length-hint");
    var lengthCountEl = document.getElementById("polish-length-count");
    var lengthRecoEl = document.getElementById("polish-length-reco");
    var perfStatus = null;
    var perfStatusPending = false;

    function polishLang() {
        var sel = document.getElementById("lang-select");
        if (sel && (sel.value === "zh" || sel.value === "en")) return sel.value;
        return (window.ST_I18N && window.ST_I18N.getLang()) || "en";
    }

    function fmtInt(n) {
        var lang = polishLang();
        try { return Number(n).toLocaleString(lang === "zh" ? "zh-CN" : "en-US"); }
        catch (e) { return String(n); }
    }

    function shortGpuName(name) {
        return String(name || "")
            .replace(/^NVIDIA\s+/i, "")
            .replace(/^GeForce\s+/i, "")
            .replace(/\s*GPU\s*$/i, "")
            .trim();
    }

    function recommendedLengthPlan() {
        var pol = window.ST_COMPUTE ? window.ST_COMPUTE.resolvePolishBackend() : { type: "none" };
        if (pol.type === "local") {
            var tierPlan = assessLocalGpuTier(perfStatus);
            var plan = LENGTH_PLANS[tierPlan.tier] || LENGTH_PLANS.unknown;
            return {
                kind: "local", tier: tierPlan.tier, maxChars: plan.maxChars,
                secPerChar: plan.secPerChar, model: pol.model || "", status: perfStatus
            };
        }
        if (pol.type === "llm_api") {
            return { kind: "api", maxChars: 12000, secPerChar: 0.02, api: pol.api };
        }
        return { kind: "none", maxChars: 6000, secPerChar: 0.09 };
    }

    function renderLengthHint() {
        if (!lengthCountEl || !lengthRecoEl) return;
        var chars = (inputEl.value || "").length;
        var plan = recommendedLengthPlan();
        var zh = polishLang() === "zh";
        var over = chars > plan.maxChars;
        var near = !over && chars > plan.maxChars * 0.85;

        lengthCountEl.textContent = chars ? (zh ? ("当前 " + fmtInt(chars) + " 字") : (fmtInt(chars) + " chars")) : "";
        lengthCountEl.hidden = !chars;

        var parts = [];
        if (plan.kind === "local") {
            var st = plan.status || {};
            var dev = shortGpuName(st.gpu_name) || (zh ? "本机显卡" : "Local GPU");
            var vram = Number(st.vram_total_gb);
            var spec = isFinite(vram) && vram > 0 ? (zh ? " · " + vram.toFixed(0) + " GB 显存" : " · " + vram.toFixed(0) + " GB VRAM") : "";
            var model = plan.model ? " · " + plan.model : "";
            parts.push(dev + spec + model + (zh ? " · 推荐 ≤ " : " · rec. ≤ ") + fmtInt(plan.maxChars) + (zh ? " 字" : " chars"));
            if (chars > 0) {
                var mins = Math.max(1, Math.round(chars * plan.secPerChar / 60));
                parts.push(zh ? "约 " + mins + " 分钟" : "~" + mins + " min");
            }
        } else if (plan.kind === "api") {
            var name = plan.api ? plan.api.model_name : "API";
            parts.push((zh ? "浏览器直连 " : "Browser API ") + name + (zh ? " · 推荐 ≤ " : " · rec. ≤ ") + fmtInt(plan.maxChars) + (zh ? " 字" : " chars"));
            if (chars > 0) parts.push(zh ? "耗时取决于 API" : "speed depends on the API");
        } else {
            parts.push((zh ? "尚未配置改写后端 · 通用建议 ≤ " : "No rewrite backend · guidance ≤ ") + fmtInt(plan.maxChars) + (zh ? " 字" : " chars"));
        }

        var text = parts.join(" · ");
        if (over) {
            text += zh
                ? "；已超出推荐长度，可能触及 20 分钟等待上限，建议分段处理"
                : "; over the recommended length — split the text to stay within the 20-minute browser budget";
        } else if (near) {
            text += zh ? "；已接近推荐上限" : "; close to the recommended limit";
        }
        lengthRecoEl.textContent = text;
        if (lengthHintEl) {
            lengthHintEl.style.color = over ? "#b91c1c" : (near ? "#b45309" : "var(--text-muted, #6b7280)");
        }
        if (runBtn) runBtn.title = text;
        if (stopBtn) stopBtn.textContent = polishLang() === "zh" ? "停止" : "Stop";
    }

    function refreshPerfStatus() {
        renderLengthHint();
        if (!window.ST_COMPUTE || !window.ST_COMPUTE.checkLocalHealth) return;
        var pol = window.ST_COMPUTE.resolvePolishBackend();
        if (pol.type !== "local" || perfStatusPending) return;
        perfStatusPending = true;
        window.ST_COMPUTE.checkLocalHealth(1500).then(function (st) {
            perfStatus = st;
        }).catch(function () {
            perfStatus = null;
        }).then(function () {
            perfStatusPending = false;
            renderLengthHint();
        });
    }

    var resolvedEndpointCache = {};
    var apiCapCache = {}; // key: cleanBase + "|" + model -> { noExtraParams: bool }

    function detectModelFamily(api) {
        var m = String((api && api.model_name) || "").toLowerCase();
        var u = String((api && api.base_url) || "").toLowerCase();
        if (/qwen|qwq/.test(m) || /dashscope/.test(u)) return "qwen";
        if (/glm|chatglm/.test(m) || /bigmodel\.cn/.test(u)) return "glm";
        if (/deepseek/.test(m) || /deepseek\.com/.test(u)) return "deepseek";
        if (/^(o1|o3|o4|gpt-5)/.test(m)) return "openai_reasoning";
        if (/gemini-(2\.5|3)/.test(m)) return "gemini_reasoning";
        return "other";
    }

    function pickSecondaryApi(primaryApi) {
        if (!primaryApi || !window.ST_COMPUTE || !window.ST_COMPUTE.getAuth) return null;
        var auth = window.ST_COMPUTE.getAuth();
        if (!auth || !auth.apis || auth.apis.length < 2) return null;
        var primFamily = detectModelFamily(primaryApi);
        // Prefer a saved API from a DIFFERENT model family to break single-model token fingerprints
        var diffFamily = auth.apis.find(function (a) {
            return Number(a.id) !== Number(primaryApi.id) && detectModelFamily(a) !== primFamily;
        });
        if (diffFamily) return diffFamily;
        return auth.apis.find(function (a) { return Number(a.id) !== Number(primaryApi.id); }) || null;
    }

    function candidateChatEndpoints(baseUrl) {
        var cleanBase = (baseUrl || "").trim().replace(/\/+$/, "");
        if (!cleanBase) return [];
        if (resolvedEndpointCache[cleanBase]) return [resolvedEndpointCache[cleanBase]];
        if (/\/chat\/completions$/i.test(cleanBase)) return [cleanBase];
        if (/\/v\d+$/i.test(cleanBase)) return [cleanBase + "/chat/completions"];
        // Bare host URLs (e.g. https://api.deepseek.com or https://hpc-api.westlake.edu.cn):
        // try /v1/chat/completions first, then fall back to /chat/completions on 404/405.
        return [cleanBase + "/v1/chat/completions", cleanBase + "/chat/completions"];
    }

    function applyNoThinkParams(payload, family, noExtraParams) {
        if (noExtraParams) return;
        if (family === "qwen") {
            payload.enable_thinking = false;
            payload.chat_template_kwargs = { enable_thinking: false };
        } else if (family === "glm") {
            payload.thinking = { type: "disabled" };
        } else if (family === "deepseek") {
            payload.thinking = { type: "disabled" };
            payload.enable_thinking = false;
        } else if (family === "openai_reasoning" || family === "gemini_reasoning") {
            payload.reasoning_effort = "low";
        }
    }

    async function callClientLlmRaw(api, sysPrompt, userContent, temperature, maxTokens, useSampling) {
        var headers = { "Content-Type": "application/json" };
        if (api.api_key) headers["Authorization"] = "Bearer " + api.api_key;
        var cleanBase = (api.base_url || "").trim().replace(/\/+$/, "");
        var endpoints = candidateChatEndpoints(cleanBase);
        var family = detectModelFamily(api);
        var opts = getPolishOpts();
        var capKey = cleanBase + "|" + (api.model_name || "");
        var caps = apiCapCache[capKey] || { noExtraParams: false };

        // For Qwen3-family models, also append soft /no_think directive when Disable Thinking is enabled
        // so thinking stays suppressed even when an upstream proxy strips extra JSON keys.
        var finalSys = (opts.noThink && family === "qwen" && sysPrompt.indexOf("/no_think") === -1)
            ? (sysPrompt + "\n/no_think")
            : sysPrompt;

        function buildPayload(includeExtras, overrideMaxTokens) {
            var p = {
                model: api.model_name,
                messages: [
                    { role: "system", content: finalSys },
                    { role: "user", content: userContent }
                ],
                temperature: Math.min(0.88, Math.max(0.1, temperature))
            };
            if (overrideMaxTokens) p.max_tokens = overrideMaxTokens;
            if (useSampling) {
                // Avoid high frequency_penalty (>0.2) + high temperature (>0.95): on DeepSeek/Qwen/GLM
                // they suppress Chinese punctuation and trigger cross-script / word-salad collapse.
                p.top_p = 0.90;
            }
            if (includeExtras && opts.noThink) {
                applyNoThinkParams(p, family, false);
            }
            return p;
        }

        async function postWithCompat(overrideMaxTokens) {
            var payload = buildPayload(!caps.noExtraParams, overrideMaxTokens);
            var data = null;
            var lastErr = null;
            for (var eIdx = 0; eIdx < endpoints.length; eIdx++) {
                var endpoint = endpoints[eIdx];
                try {
                    data = await fetchJsonWithRetry(
                        endpoint,
                        { method: "POST", headers: headers, body: JSON.stringify(payload) },
                        { retries: 2, timeoutMs: 300000, label: "LLM API (" + api.name + ")" }
                    );
                    resolvedEndpointCache[cleanBase] = endpoint;
                    return data;
                } catch (err) {
                    lastErr = err;
                    var isNetworkOrCorsMask = !err || !err.status;
                    var is4xxBodyReject = err && err.noRetry && err.status !== 401 && err.status !== 403 && err.status !== 404;

                    // If gateway rejected extra fields (either explicit 400/422 OR CORS-masked 400/502 "Failed to fetch"),
                    // disable extra no-think fields and retry with standard OpenAI payload.
                    if ((!caps.noExtraParams && (is4xxBodyReject || isNetworkOrCorsMask)) || is4xxBodyReject) {
                        caps.noExtraParams = true;
                        apiCapCache[capKey] = caps;
                        try {
                            var stdPayload = buildPayload(false, overrideMaxTokens);
                            data = await fetchJsonWithRetry(
                                endpoint,
                                { method: "POST", headers: headers, body: JSON.stringify(stdPayload) },
                                { retries: 1, timeoutMs: 300000, label: "LLM API compat (" + api.name + ")" }
                            );
                            resolvedEndpointCache[cleanBase] = endpoint;
                            return data;
                        } catch (compatErr) {
                            lastErr = compatErr;
                            if (compatErr && compatErr.noRetry && compatErr.status !== 401 && compatErr.status !== 403 && compatErr.status !== 404) {
                                try {
                                    data = await fetchJsonWithRetry(
                                        endpoint,
                                        {
                                            method: "POST",
                                            headers: headers,
                                            body: JSON.stringify({
                                                model: api.model_name,
                                                messages: [
                                                    { role: "system", content: finalSys },
                                                    { role: "user", content: userContent }
                                                ],
                                                temperature: Math.min(0.85, temperature)
                                            })
                                        },
                                        { retries: 1, timeoutMs: 300000, label: "LLM API minimal (" + api.name + ")" }
                                    );
                                    resolvedEndpointCache[cleanBase] = endpoint;
                                    return data;
                                } catch (minErr) {
                                    lastErr = minErr;
                                }
                            }
                        }
                    }

                    // Try next candidate endpoint (/v1/chat/completions -> /chat/completions) on 404/405 or CORS-masked fetch error
                    if (eIdx + 1 < endpoints.length && ((err && (err.status === 404 || err.status === 405)) || isNetworkOrCorsMask)) {
                        continue;
                    }
                    if (eIdx + 1 >= endpoints.length) {
                        if (isNetworkOrCorsMask) {
                            throw new Error("Failed to fetch (" + api.base_url + " 浏览器直连被拦截、需校园网/VPN、不支持 CORS 跨域或触发并发限流；请在「管理 LLM API」点击测试确认)");
                        }
                        throw lastErr || err;
                    }
                }
            }
            throw lastErr || new Error("LLM API request failed");
        }

        var data = await postWithCompat(maxTokens);
        var choice = data && data.choices && data.choices[0];
        var msg = choice && choice.message;
        var out = msg && msg.content;
        var cleaned = stripThinkTags(out);

        // Reasoning-token starvation guard: if a reasoning model ignored disable-thinking and
        // burned all max_tokens inside reasoning_content / <think>, retry once without max_tokens.
        if (!cleaned && maxTokens && (msg && msg.reasoning_content || (choice && choice.finish_reason === "length"))) {
            data = await postWithCompat(null);
            choice = data && data.choices && data.choices[0];
            out = choice && choice.message && choice.message.content;
            cleaned = stripThinkTags(out);
        }

        if (!cleaned) throw new Error("Empty response from LLM API");
        return cleaned;
    }

    // Deterministic integrity & semantic-fidelity validator:
    // blocks cross-script token collapse, unpunctuated word-salad, length bloat/truncation,
    // lost citations/numbers, and hallucinated meta-disclaimers BEFORE they can overwrite text.
    function validateRewriteCandidate(orig, cand, anchors) {
        var o = String(orig || "").trim();
        var c = String(cand || "").trim();
        if (!c || c === o) return { ok: false, reason: "empty or unchanged" };
        if (o.length >= 50 && c.length < 40) return { ok: false, reason: "too short (<40 chars)" };
        if (anchors && anchors.length) {
            for (var ai = 0; ai < anchors.length; ai++) {
                var term = anchors[ai];
                if (o.indexOf(term) !== -1 && c.indexOf(term) === -1) {
                    return { ok: false, reason: "dropped anchor term: " + term };
                }
            }
        }

        // 1. Foreign script / Unicode corruption guard (reject scripts absent in original)
        if (/[\uFFFD\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(c)) {
            return { ok: false, reason: "corrupted control characters" };
        }
        var scriptGuards = [
            { name: "Cyrillic", re: /[\u0400-\u04FF]/ },
            { name: "Arabic", re: /[\u0600-\u06FF]/ },
            { name: "Hangul", re: /[\uAC00-\uD7AF\u1100-\u11FF]/ },
            { name: "Japanese Kana", re: /[\u3040-\u30FF]/ },
            { name: "Devanagari", re: /[\u0900-\u097F]/ },
            { name: "Thai", re: /[\u0E00-\u0E7F]/ },
            { name: "Hebrew", re: /[\u0590-\u05FF]/ }
        ];
        for (var sg = 0; sg < scriptGuards.length; sg++) {
            if (scriptGuards[sg].re.test(c) && !scriptGuards[sg].re.test(o)) {
                return { ok: false, reason: "injected " + scriptGuards[sg].name + " tokens" };
            }
        }

        var isZh = /[\u4e00-\u9fff]/.test(o);
        if (isZh) {
            var caps = c.match(/[A-Z]{5,}/g) || [];
            for (var ci = 0; ci < caps.length; ci++) {
                if (o.indexOf(caps[ci]) === -1) {
                    return { ok: false, reason: "injected gibberish ASCII (" + caps[ci] + ")" };
                }
            }
        } else if (/[\u4e00-\u9fff]/.test(c)) {
            return { ok: false, reason: "injected CJK characters" };
        }

        // 2. Length ratio & single-paragraph structure guard
        if (isZh) {
            var ratio = c.length / Math.max(1, o.length);
            if (o.length >= 50 && (ratio < 0.65 || ratio > 1.45)) {
                return { ok: false, reason: "length drift (" + Math.round(ratio * 100) + "% of orig)" };
            }
        } else {
            var oWords = (o.match(/\S+/g) || []).length;
            var cWords = (c.match(/\S+/g) || []).length;
            var wRatio = cWords / Math.max(1, oWords);
            if (oWords >= 12 && (wRatio < 0.65 || wRatio > 1.45)) {
                return { ok: false, reason: "word-count drift (" + Math.round(wRatio * 100) + "% of orig)" };
            }
        }
        if (o.indexOf("\n") === -1 && /\n\s*\n/.test(c)) {
            return { ok: false, reason: "split single paragraph into multiple blocks" };
        }

        // 3. Punctuation sanity & unpunctuated word-salad guard
        var puncts = c.match(/[，。！？；：、,.!?;:]/g) || [];
        if (isZh && c.length >= 80) {
            var minPuncts = Math.max(2, Math.floor(c.length / 85));
            if (puncts.length < minPuncts) {
                return { ok: false, reason: "missing punctuation (" + puncts.length + " < " + minPuncts + ")" };
            }
            var chunks = c.split(/[，。！？；：、,.!?;:\n\s]+/);
            for (var chIdx = 0; chIdx < chunks.length; chIdx++) {
                var hanRun = (chunks[chIdx].match(/[\u4e00-\u9fff]/g) || []).length;
                if (hanRun > 80) {
                    return { ok: false, reason: "unpunctuated run-on block (" + hanRun + " Han chars)" };
                }
            }
        }

        // 4. LLM meta-chatter / refusal / legal-disclaimer hallucination guard
        var metaRe = /以下是改写|改写如下|改写后的|润色后的|作为一个人工智能|作为AI|大(?:规模)?语言模型|不构成.*建议|仅供参考|免责声明|学术诚信|备用素材|口述历史|未经允许.*转载|商业化使用|如有(?:错漏|遗漏|差错).*官方|抱歉，?我无法|无法为您提供/;
        if (metaRe.test(c) && !metaRe.test(o)) {
            return { ok: false, reason: "hallucinated meta-text or disclaimer" };
        }

        // 4b. Colloquial / vulgar register guard (applies to API + local candidates)
        var slangRe = /(牛逼|卧槽|他妈|老子|小编|干货|说白了|搞钱|坑爹|绝绝子|yyds|家人们|兄弟们|是个好|挺好|挺不错|很不错)/;
        if (slangRe.test(c) && !slangRe.test(o)) {
            return { ok: false, reason: "colloquial register" };
        }
        var cSubClean = c.replace(/[\s，。！？；：、,.!?;:]/g, "");
        if (isZh && cSubClean.length >= 80) {
            var subCounts = {};
            for (var si = 0; si <= cSubClean.length - 8; si += 2) {
                var sub = cSubClean.slice(si, si + 8);
                subCounts[sub] = (subCounts[sub] || 0) + 1;
                if (subCounts[sub] >= 4 && (o.split(sub).length - 1) < 3) {
                    return { ok: false, reason: "repetitive looping text" };
                }
            }
        }

        // 5. Factual citation & multi-digit/decimal number preservation
        var cites = o.match(/\[\d+(?:[-–—,]\d+)*\]/g) || [];
        for (var k = 0; k < cites.length; k++) {
            if (c.indexOf(cites[k]) === -1) {
                return { ok: false, reason: "dropped citation " + cites[k] };
            }
        }
        var rawNums = o.match(/\d{2,}(?:\.\d+)?%?|\d+\.\d+%?/g) || [];
        var uniqNums = rawNums.filter(function (v, idx, a) { return a.indexOf(v) === idx; });
        if (uniqNums.length > 0) {
            var keptNums = uniqNums.filter(function (num) { return c.indexOf(num) !== -1; }).length;
            var reqNums = uniqNums.length <= 3 ? uniqNums.length : Math.ceil(uniqNums.length * 0.85);
            if (keptNums < reqNums) {
                return { ok: false, reason: "dropped numeric facts (" + keptNums + "/" + uniqNums.length + ")" };
            }
        }

        // 6. Lexical / semantic overlap guard (catches off-topic hallucinations & word salad)
        if (isZh) {
            var oChars = o.match(/[\u4e00-\u9fff0-9]/g) || [];
            var cChars = c.match(/[\u4e00-\u9fff0-9]/g) || [];
            if (oChars.length >= 30 && cChars.length >= 25) {
                var o1 = {}, c1 = {}, o2 = {};
                oChars.forEach(function (ch) { o1[ch] = 1; });
                cChars.forEach(function (ch) { c1[ch] = 1; });
                var uInter = 0;
                Object.keys(o1).forEach(function (ch) { if (c1[ch]) uInter++; });
                var oneRec = uInter / Math.max(1, Object.keys(o1).length);
                var onePre = uInter / Math.max(1, Object.keys(c1).length);

                for (var bi = 0; bi < oChars.length - 1; bi++) o2[oChars[bi] + oChars[bi + 1]] = 1;
                var bInter = 0, seenB = {};
                for (var bj = 0; bj < cChars.length - 1; bj++) {
                    var bg = cChars[bj] + cChars[bj + 1];
                    if (o2[bg] && !seenB[bg]) { seenB[bg] = 1; bInter++; }
                }
                var twoRec = bInter / Math.max(1, Object.keys(o2).length);
                if (oneRec < 0.35 || onePre < 0.35 || twoRec < 0.14) {
                    return {
                        ok: false,
                        reason: "semantic drift / word salad (1gR=" + oneRec.toFixed(2) + ", 1gP=" + onePre.toFixed(2) + ", 2gR=" + twoRec.toFixed(2) + ")"
                    };
                }
            }
        } else {
            var oTokens = (o.toLowerCase().match(/[a-z0-9]{4,}/g) || []);
            var cTokens = (c.toLowerCase().match(/[a-z0-9]{4,}/g) || []);
            if (oTokens.length >= 8 && cTokens.length >= 8) {
                var oSet = {}, cSet = {}, wInter = 0;
                oTokens.forEach(function (w) { oSet[w] = 1; });
                cTokens.forEach(function (w) { cSet[w] = 1; });
                Object.keys(oSet).forEach(function (w) { if (cSet[w]) wInter++; });
                var wRec = wInter / Math.max(1, Object.keys(oSet).length);
                var wPre = wInter / Math.max(1, Object.keys(cSet).length);
                if (wRec < 0.25 || wPre < 0.25) {
                    return { ok: false, reason: "semantic drift (wR=" + wRec.toFixed(2) + ", wP=" + wPre.toFixed(2) + ")" };
                }
            }
        }
        return { ok: true, reason: "" };
    }

    // Stage 1 (optional round 2 fallback): extract complete factual + logical outline without dropping details.
    async function extractFactOutline(api, paragraph) {
        var isZh = /[\u4e00-\u9fff]/.test(paragraph);
        var maxTok = Math.min(1800, Math.max(256, Math.ceil(paragraph.length * 1.6)));
        var sys = isZh
            ? "请逐句提炼用户段落中的全部核心论点、因果逻辑与事实要点（用“- ”分行列出）。必须完整保留所有论据细节、数字、年份、百分比、人名地名、专有名词、直接引语和文献角标（如[1]、[6-7]），不得遗漏主要信息，仅剥离套话与AI过渡词。仅输出要点清单。"
            : "Extract a complete sentence-by-sentence factual and logical outline ('- ' bullets) preserving every argument, number, date, name, quote, term, and citation marker while stripping stock phrasing. Output ONLY the bullets.";
        return await callClientLlmRaw(api, sys, paragraph, 0.2, maxTok, false);
    }

    // Reassemble coherent prose strictly within length & register bounds (never inventing persona or disclaimers).
    async function redraftFromFacts(api, factOutline, isZh, styleAnchors, targetLen, topHints, round) {
        var anchorBlock = "";
        if (styleAnchors && styleAnchors.length) {
            anchorBlock = isZh
                ? "\n\n【同文真实人工低分参考句式（仅参考叙述节奏，切勿照抄内容）】：\n" + styleAnchors.slice(0, 2).join("\n---\n").slice(0, 360)
                : "\n\n[Low-AI style reference from same document — match its rhythm, do not copy facts]:\n" + styleAnchors.slice(0, 2).join("\n---\n").slice(0, 500);
        }
        var hintLine = topHints ? ("\n需重点规避的高分检测器：" + topHints) : "";
        var maxTok = Math.min(2000, Math.max(200, Math.ceil(targetLen * (isZh ? 1.45 : 2.2))));
        var minLen = Math.round(targetLen * 0.82);
        var maxLen = Math.round(targetLen * 1.18);
        var sys = isZh
            ? "请将下方全部事实要点准确整合重写为一段连贯、平实、语义完全忠实于要点的中文正文（总字数严格控制在 " + minLen + "–" + maxLen + " 字之间）。\n硬性要求：\n1. 覆盖要点中的全部论点、因果关系、数字、年份、专有名词、直接引语和角标（如[1]、[6-7]），禁止篡改、删减核心内容或凭空编造；\n2. 保持原人称视角与文体语域（学术论著保持严谨书面语，勿改为口语闲聊或第一人称“我是……/备用素材/免责声明”）；\n3. 用平实自然的短句与中长句交替陈述，正常使用中文标点，禁用“此外/不仅……而且……/综上所述/值得注意的是/赋能/深刻重塑”等套话及文学比喻；\n4. 仅输出单段正文，不要标题、项目符号、引号或任何额外说明。" + hintLine + anchorBlock
            : "Synthesize all bullets below into one coherent, faithful paragraph (" + minLen + "–" + maxLen + " words).\nStrict rules:\n1. Cover every claim, causal link, number, date, term, quote, and citation accurately without inventing info or meta-commentary.\n2. Keep the original register and point of view; vary sentence lengths naturally and use standard punctuation.\n3. Avoid stock AI clichés ('moreover', 'notably', 'in conclusion', 'delve', 'fosters').\n4. Output ONLY the rewritten single paragraph." + hintLine + anchorBlock;
        return await callClientLlmRaw(api, sys, factOutline, round >= 3 ? 0.85 : 0.78, maxTok, true);
    }

    function resolveRegisterHint(paragraph, isZh) {
        var reg = getPolishOpts().register || "auto";
        if (reg === "auto") {
            var isAcademic = /摘要|本文|研究|实证|分析|规划|机制|结论|\[\d+/.test(paragraph);
            reg = isAcademic ? "academic" : "plain";
        }
        if (reg === "academic_ideology") {
            return isZh
                ? "保持中共党史与马克思主义理论期刊编辑的严谨分析语态：所有固定政治提法、会议届次、文件名称及历史因果顺序一字不改；把“具有重大意义/举世瞩目/我们必须深刻认识到”等宣传腔全部转为客观分析腔（如“从这段历史看/其意义主要在于……”），避免绝对化断语。"
                : "Maintain a scholarly historical-analysis register: keep all official terms and causal timelines intact, and convert rhetorical praise into analytical statements.";
        }
        if (reg === "academic_military") {
            return isZh
                ? "保持军事学与国防教育期刊的严谨学术判断语态：官方国防白皮书/条令固定表述一字不改；将“必将/势不可挡/坚不可摧”等宣传判断转为“从……趋势看/体系对抗更多取决于……”等学术判断；严禁编造具体部队番号、装备参数或部署细节。"
                : "Maintain a defense-studies academic register: preserve official doctrine terms, replace absolute slogans with analytical assessments, and never invent unit or equipment specs.";
        }
        if (reg === "academic") {
            return isZh
                ? "保持中文期刊资深编辑的学术书面语态：句长必须有明显落差（40字以上长句与10字以内短句交替，严禁通篇25–35字均值句长）；避免“一句话就句号”的碎句堆叠或“三逗号加分号”，从句式层面做同义重构，保留全部学科术语（不加解释性括号）。"
                : "Maintain a concise academic register with sharp sentence-length contrast (mix 6-10 word sentences with 25+ word complex clauses) while cutting stock AI transitions.";
        }
        return isZh
            ? "采用自然、朴素、直白的日常陈述语态，多用短主句和具体动词，制造明显长短句反差，避免文艺腔和华丽比喻。"
            : "Use plain, direct, unadorned everyday prose with varied short and medium sentences.";
    }

    function buildAnchorInstruction(paragraph, isZh) {
        var anchors = parseAnchors().filter(function (a) { return paragraph.indexOf(a) !== -1; });
        if (!anchors.length) return "";
        return isZh
            ? "\n【关键词锚点（原文中出现的以下术语必须一字不改原样保留）】： " + anchors.join(" / ")
            : "\n[Keyword Anchors — preserve verbatim]: " + anchors.join(" / ");
    }

    // Cross-lingual pivot back-translation (ZH -> EN -> ZH or EN -> ZH -> EN):
    // disrupts source-language n-gram/syntax fingerprints while preserving exact facts & register.
    async function backTranslatePivot(api, paragraph, isZh, styleAnchors, targetLen) {
        var maxTokPivot = Math.min(2000, Math.max(240, Math.ceil(targetLen * (isZh ? 1.8 : 1.8))));
        var maxTokBack = Math.min(2000, Math.max(200, Math.ceil(targetLen * (isZh ? 1.45 : 2.2))));
        var minLen = Math.round(targetLen * 0.82);
        var maxLen = Math.round(targetLen * 1.18);
        var regHint = resolveRegisterHint(paragraph, isZh);

        var sysToPivot = isZh
            ? "Translate the Chinese paragraph accurately into clear, concise English. Preserve every number, date, percentage, proper noun, quoted term, and citation marker (e.g. [1], [3-4]). Output ONLY the English translation."
            : "将下方英文段落准确译为简洁平实的中文，完整保留所有数字、年份、专有名词、引语和文献角标（如[1]）。仅输出中文译文。";
        var pivotText = await callClientLlmRaw(api, sysToPivot, paragraph, 0.25, maxTokPivot, false);

        var anchorBlock = (styleAnchors && styleAnchors.length)
            ? (isZh ? "\n参考同文低分断句节奏（勿抄内容）：" + styleAnchors[0].slice(0, 200) : "\nMatch rhythm of: " + styleAnchors[0].slice(0, 200))
            : "";
        var sysBack = isZh
            ? "请将下方英文内容用自然地道、符合中国作者写作习惯的中文重新转述为一段正文（严禁生硬翻译腔，字数控制在 " + minLen + "–" + maxLen + " 字）。\n规则：\n1. 完整保留全部事实、逻辑、数字、年份、专有名词、引号内术语及 [1]/[3-4] 角标；\n2. " + regHint + "\n3. 仅输出单段中文正文，不要解释或标题。" + anchorBlock
            : "Freely re-express the Chinese text below into natural, idiomatic English prose (" + minLen + "–" + maxLen + " words, avoid literal translationese).\nRules:\n1. Keep every fact, number, name, and citation intact.\n2. " + regHint + "\n3. Output ONLY the single paragraph." + anchorBlock;
        return await callClientLlmRaw(api, sysBack, pivotText, 0.78, maxTokBack, true);
    }

    function prewashAiSlop(text) {
        var s = String(text || "").trim();
        var washed = s.replace(/^(?:综上所述|值得注意的是|不仅如此|与此同时|由此可见|毋庸置疑|显而易见|总的来说)[，,]\s*/, "");
        if (washed && washed.length >= 30 && washed !== s) return washed;
        return s;
    }

    async function rewriteWithClientLlm(api, paragraph, score, round, topHints, styleAnchors, variant) {
        paragraph = prewashAiSlop(paragraph);
        var isZh = /[\u4e00-\u9fff]/.test(paragraph);
        var targetLen = isZh ? paragraph.length : paragraph.split(/\s+/).length;
        var minLen = Math.round(targetLen * 0.82);
        var maxLen = Math.round(targetLen * 1.18);
        var maxTok = Math.min(2000, Math.max(200, Math.ceil(targetLen * (isZh ? 1.45 : 2.2))));
        var hintLine = topHints ? ("\n当前触发最高的检测器：" + topHints) : "";
        var regHint = "\n语域要求：" + resolveRegisterHint(paragraph, isZh);
        var anchorBlock = "";
        if (styleAnchors && styleAnchors.length) {
            anchorBlock = isZh
                ? "\n\n【同文低分参考节奏（仅参考断句方式，勿抄内容）】：\n" + styleAnchors[0].slice(0, 240)
                : "\n\n[Low-AI style reference from same text]:\n" + styleAnchors[0].slice(0, 240);
        }
        var roundNote;
        if (variant === "pragmatic") {
            roundNote = isZh
                ? "\n策略（去精修直述）：拆散一切“不仅…而且…”“一方面…另一方面…”和四字修饰语，将修饰性长句改为直截了当的因果/事实陈述，刻意制造长短句反差。"
                : "\nStrategy (pragmatic directness): Strip decorative modifiers and paired conjunctions; convert complex clauses into crisp fact-first statements with strong sentence-length contrast.";
        } else if (round >= 3) {
            roundNote = isZh
                ? "\n本轮重构要求：调整分句顺序并彻底更换开头句式，将工整排比拆成参差不齐的自然短句，但确保原意与全部学术/事实信息毫无走样。"
                : "\nRound 3 restructuring: Reorder sub-clauses and vary openings while keeping exact meaning and all factual details intact.";
        } else {
            roundNote = isZh
                ? "\n改写重点：删去“极大地/深刻地/显著地/全面地/有效地/不可忽视/毋庸置疑/众所周知/不仅/此外/由此可见/值得注意的是/赋能/抓手/闭环/底层逻辑/深度融合/范式/生态/维度”等套话及四字格三连排比，拆散“不仅…而且…”“一方面…另一方面…”，刻意穿插 ≤12 字短句与 35+ 字长复句。"
                : "\nRewrite focus: Cut stock AI transitions and symmetrical phrasing, split long sentences unevenly (mix <=10-word and 30+-word clauses), and preserve original register and full meaning.";
        }

        var strength = getStrength();
        var strengthNote;
        if (strength <= 0.35) {
            strengthNote = isZh
                ? "\n改写强度（轻度）：句子数量和先后顺序基本不变，只删 AI 模板套话、替换高频词并微调句长。"
                : "\nStrength (light): keep sentence count and order mostly intact; wash AI clichés and adjust sentence lengths.";
        } else if (strength >= 0.70) {
            strengthNote = isZh
                ? "\n改写强度（重度）：允许重排句子先后顺序、拆并长短句以彻底打破 AI 腔调，但论点、论据、数字与角标不得改变。"
                : "\nStrength (heavy): reorder sentences and restructure clauses boldly to break AI fingerprints, keeping all claims, numbers, and citations intact.";
        } else {
            strengthNote = isZh
                ? "\n改写强度（中度）：允许合并或拆分句子、调整句内语序或将两句并成因果复合句，段落字数控制在原文 ±20% 内。"
                : "\nStrength (medium): allow merging/splitting sentences and adjusting clause order within ±20% length.";
        }
        var restructureNote = (getPolishOpts().restructure && isZh)
            ? "\n段落重组要求：打破“总—分—总”结构，可从具体现象或数据切入把总起句后置，段内允许出现一次自然的限定/回扣（如“这一点在……范围内成立”），禁止“第一/第二/第三”机械分点。"
            : (getPolishOpts().restructure ? "\nStructure break: avoid rigid intro-body-conclusion framing; open with a concrete observation or data point and allow one natural qualification callback." : "");
        var kwAnchorNote = buildAnchorInstruction(paragraph, isZh);

        var sysPrompt = isZh
            ? "请对下面这段中文进行“降 AI 痕迹但严格忠于原意”的改写（当前检测分：" + score + "/100，目标字数 " + minLen + "–" + maxLen + " 字）。\n必须遵守：\n1. 仅当原文包含数字、年份、专有名词、引语及 [1]/[3-4] 角标时原样保留，原文没有时严禁凭空添加；严禁缩写成一句话，严禁扩写偏题或生成免责声明；\n2. 保持规范中文标点，通过拆散长句、穿插短句和替换 AI 套话来降低检测分；\n3. 仅输出改写后的单段正文，不要输出解释、引号或 Markdown 标记。" + regHint + hintLine + roundNote + kwAnchorNote + anchorBlock + strengthNote + restructureNote
            : "Rewrite the paragraph to reduce AI-detection patterns while staying 100% faithful to the original meaning, register, and length (" + minLen + "–" + maxLen + " words, current AI score: " + score + "/100).\nRules:\n1. Preserve all arguments, numbers, dates, names, and citations; do NOT summarize away content or invent meta-text.\n2. Output ONLY the rewritten single paragraph." + regHint + hintLine + roundNote + kwAnchorNote + anchorBlock + strengthNote + restructureNote;

        var temp = variant === "pragmatic" ? 0.80 : (round === 1 ? 0.72 : (round >= 3 ? 0.85 : 0.78));
        temp = Math.max(0.55, Math.min(0.92, temp + (strength - 0.55) * 0.12));
        return await callClientLlmRaw(api, sysPrompt, paragraph, temp, maxTok, true);
    }

    function topCulpritsText(report) {
        if (!report || !report.engine_results) return "";
        return report.engine_results
            .filter(function (e) { return e.score >= 0.55; })
            .sort(function (a, b) { return b.score - a.score; })
            .slice(0, 4)
            .map(function (e) { return e.engine_name + "(" + Math.round(e.score * 100) + "%)"; })
            .join(", ");
    }

    // Fine-grained tie-breaker when overall_score saturates at 100.0
    function rawEngineAvg(report) {
        if (!report || !report.engine_results || !report.engine_results.length) return 1.0;
        var zhKeys = ["Xiaoyu", "Chinese AI BERT", "MPU", "PaperPass"];
        var zhScores = report.engine_results
            .filter(function (e) {
                return zhKeys.some(function (k) { return (e.engine_name || "").indexOf(k) !== -1; });
            })
            .map(function (e) { return Number(e.score) || 0; });
        var arr = zhScores.length ? zhScores : report.engine_results.map(function (e) { return Number(e.score) || 0; });
        return arr.reduce(function (a, b) { return a + b; }, 0) / arr.length;
    }

    async function polishSegmentBestOf(api, text, initialScore, initialReport, threshold, progressPrefix, pctStart, pctSpan, styleAnchors) {
        var isZh = /[\u4e00-\u9fff]/.test(text);
        var targetLen = isZh ? text.length : text.split(/\s+/).length;
        var opts = getPolishOpts();
        var secondaryApi = opts.crossModel ? pickSecondaryApi(api) : null;
        var bestText = text;
        var bestScore = initialScore;
        var bestRawAvg = rawEngineAvg(initialReport);
        var bestHints = topCulpritsText(initialReport);
        var bestRewrittenText = null;
        var bestRewrittenScore = Infinity;
        var bestRewrittenRawAvg = Infinity;
        var rejectedReasons = [];

        async function evaluateCandidates(rawCandidates, roundTag) {
            var validCands = [];
            rawCandidates.forEach(function (item) {
                if (item.error) {
                    rejectedReasons.push(roundTag + "-" + item.tag + ": " + item.error);
                    return;
                }
                var v = validateRewriteCandidate(text, item.text, parseAnchors());
                if (!v.ok) {
                    rejectedReasons.push(roundTag + "-" + item.tag + ": " + v.reason);
                    return;
                }
                validCands.push(item);
            });
            if (!validCands.length) return;

            var scored = await Promise.all(validCands.map(function (item) {
                return analyzeText(item.text, true).then(function (rep) {
                    return { item: item, rep: rep };
                });
            }));

            scored.forEach(function (entry) {
                var candScore = entry.rep.overall_score;
                var candRawAvg = rawEngineAvg(entry.rep);
                if (candScore < bestRewrittenScore || (candScore === bestRewrittenScore && candRawAvg < bestRewrittenRawAvg)) {
                    bestRewrittenText = entry.item.text;
                    bestRewrittenScore = candScore;
                    bestRewrittenRawAvg = candRawAvg;
                }
                if (candScore < bestScore || (candScore === bestScore && candRawAvg < bestRawAvg - 0.005)) {
                    bestText = entry.item.text;
                    bestScore = candScore;
                    bestRawAvg = candRawAvg;
                    bestHints = topCulpritsText(entry.rep);
                }
            });
        }

        function settleAll(tasks) {
            return Promise.all(tasks.map(function (t) {
                return t.fn().then(
                    function (txt) { return { tag: t.tag, text: txt, error: null }; },
                    function (err) { return { tag: t.tag, text: null, error: (err && err.message) || "LLM error" }; }
                );
            }));
        }

        if (opts.parallel) {
            // Round 1: Parallel Best-of-2 distinct faithful strategies
            setProgress(pctStart, progressPrefix + " (R1/2 parallel Best-of-2, best " + bestScore + ")…");
            var r1Tasks = [
                { tag: "direct", fn: function () { return rewriteWithClientLlm(api, text, initialScore, 1, bestHints, styleAnchors, "direct"); } },
                { tag: "pragmatic", fn: function () { return rewriteWithClientLlm(api, text, initialScore, 1, bestHints, styleAnchors, "pragmatic"); } }
            ];
            var r1Res = await settleAll(r1Tasks);
            // If ALL parallel tasks failed (e.g. strict single-concurrency rate limit on gateway), retry 1 sequential call
            if (r1Res.every(function (x) { return !!x.error; })) {
                await sleep(600);
                var seqFallback = await rewriteWithClientLlm(api, text, initialScore, 1, bestHints, styleAnchors, "direct");
                r1Res = [{ tag: "direct", text: seqFallback, error: null }];
            }
            await evaluateCandidates(r1Res, "R1");

            // Round 2 (only if still >= threshold and Round 1 didn't already achieve a massive >=25 pt drop near threshold):
            var r1Drop = initialScore - bestScore;
            if (bestScore >= threshold && !(r1Drop >= 25 && bestScore < threshold + 5)) {
                var r2Api = secondaryApi || api;
                var r2Label = secondaryApi ? ("cross-model " + r2Api.name) : (opts.pivot ? "R2/2 pivot + contrast" : "R2/2 parallel");
                setProgress(pctStart + pctSpan * 0.5, progressPrefix + " (" + r2Label + ", best " + bestScore + ")…");
                var r2Tasks = [
                    opts.pivot
                        ? {
                            tag: "pivot",
                            fn: function () { return backTranslatePivot(r2Api, text, isZh, styleAnchors, targetLen); }
                        }
                        : {
                            tag: "outline",
                            fn: async function () {
                                var outline = await extractFactOutline(r2Api, text);
                                return await redraftFromFacts(r2Api, outline, isZh, styleAnchors, targetLen, bestHints, 2);
                            }
                        },
                    {
                        tag: "contrast",
                        fn: function () { return rewriteWithClientLlm(r2Api, bestText, bestScore, 3, bestHints, styleAnchors, "direct"); }
                    }
                ];
                var r2Res = await settleAll(r2Tasks);
                await evaluateCandidates(r2Res, "R2");
            }
        } else {
            // Sequential 3-round fallback when Parallel Best-of-2 is turned off
            var factOutline = null;
            for (var r = 1; r <= 3; r++) {
                var rApi = (r >= 2 && secondaryApi) ? secondaryApi : api;
                var candidate;
                if (r === 1) {
                    setProgress(pctStart, progressPrefix + " (round 1/3: faithful rewrite, best " + bestScore + ")…");
                    candidate = await rewriteWithClientLlm(rApi, text, initialScore, 1, bestHints, styleAnchors, "direct");
                } else if (r === 2) {
                    setProgress(pctStart + pctSpan / 3, progressPrefix + " (round 2/3: outline redraft, best " + bestScore + ")…");
                    factOutline = await extractFactOutline(rApi, text);
                    candidate = await redraftFromFacts(rApi, factOutline, isZh, styleAnchors, targetLen, bestHints, 2);
                } else {
                    setProgress(pctStart + (pctSpan * 2) / 3, progressPrefix + " (round 3/3: contrastive rewrite, best " + bestScore + ")…");
                    candidate = await rewriteWithClientLlm(rApi, bestText, bestScore, 3, bestHints, styleAnchors, "pragmatic");
                }
                await evaluateCandidates([{ tag: "seq", text: candidate, error: null }], "R" + r);
                if (bestScore < threshold) break;
            }
        }

        return {
            text: bestText,
            score: bestScore,
            improved: bestText !== text && (bestScore < initialScore || (bestScore === initialScore && bestRawAvg < rawEngineAvg(initialReport) - 0.005)),
            keptOriginal: bestText === text,
            bestRewrittenScore: bestRewrittenText ? bestRewrittenScore : null,
            bestRewrittenText: bestRewrittenText,
            rejectedReasons: rejectedReasons
        };
    }

    var queueBar = document.getElementById("polish-queue-bar");
    var queueSummaryEl = document.getElementById("polish-queue-summary");
    var queueListEl = document.getElementById("polish-queue-list");
    var queueClearBtn = document.getElementById("polish-queue-clear-btn");
    var polishQueue = [];
    var activePolishJob = null;
    var queueSeq = 0;
    var avgMsPerChar = { local: 24, llm_api: 15 };
    var queueTicker = null;

    function estimateJobSeconds(charLen, polType) {
        var rate = avgMsPerChar[polType === "local" ? "local" : "llm_api"] || 20;
        return Math.max(8, Math.round((Math.max(50, charLen) * rate) / 1000));
    }

    function formatEta(sec, zh) {
        var s = Math.max(1, Math.round(sec));
        if (s < 60) return zh ? ("约 " + s + " 秒") : ("~" + s + "s");
        var m = Math.floor(s / 60);
        var r = s % 60;
        return zh ? ("约 " + m + " 分 " + (r ? r + " 秒" : "")) : ("~" + m + "m " + (r ? r + "s" : ""));
    }

    function renderQueueBar() {
        var zh = polishLang() === "zh";
        if (runBtn) {
            runBtn.disabled = false;
            runBtn.textContent = activePolishJob
                ? (zh ? "加入队列" : "Add to Queue")
                : (zh ? "开始降 AI" : "Start Polish");
        }
        if (!queueBar || !queueSummaryEl || !queueListEl) return;
        if (!activePolishJob && !polishQueue.length) {
            queueBar.hidden = true;
            if (queueTicker) { clearInterval(queueTicker); queueTicker = null; }
            return;
        }
        queueBar.hidden = false;
        if (!queueTicker && activePolishJob) {
            queueTicker = setInterval(renderQueueBar, 1000);
        }
        var activeRem = null;
        if (activePolishJob) {
            if (activePolishLive && activePolishLive.etaSec != null && isFinite(activePolishLive.etaSec)) {
                var sinceLive = Math.max(0, (Date.now() - activePolishLive.updatedAt) / 1000);
                activeRem = Math.max(5, Math.round(activePolishLive.etaSec - sinceLive));
            } else {
                var elapsedSec = (Date.now() - activePolishJob.startedAt) / 1000;
                var rawRem = activePolishJob.estSec - elapsedSec;
                activeRem = rawRem > 5 ? Math.round(rawRem) : null;
            }
        }
        var queuedSec = polishQueue.reduce(function (acc, j) { return acc + j.estSec; }, 0);
        var etaLabel = activeRem != null
            ? formatEta(activeRem, zh)
            : (zh ? "正在根据实测速度估算…" : "Estimating from live pace…");
        var totalEta = (activeRem != null ? activeRem : 0) + queuedSec;
        if (polishQueue.length > 0) {
            queueSummaryEl.textContent = zh
                ? ("正在处理任务 #" + activePolishJob.id + "（" + (activeRem != null ? "预计剩余 " + etaLabel : etaLabel) + "）· 队列中还有 " + polishQueue.length + " 个任务 · 队列预计 " + formatEta(totalEta, true))
                : ("Running #" + activePolishJob.id + " (" + (activeRem != null ? etaLabel + " left" : etaLabel) + ") · " + polishQueue.length + " queued · Queue ETA " + formatEta(totalEta, false));
        } else if (activePolishJob) {
            var pctTag = (activePolishLive && activePolishLive.pct != null) ? (" · " + Math.round(activePolishLive.pct) + "%") : "";
            queueSummaryEl.textContent = zh
                ? ("正在处理任务 #" + activePolishJob.id + "（" + activePolishJob.text.length + " 字" + pctTag + "）· " + (activeRem != null ? "预计剩余 " + etaLabel : etaLabel))
                : ("Running #" + activePolishJob.id + " (" + activePolishJob.text.length + " chars" + pctTag + ") · " + (activeRem != null ? "ETA " + etaLabel : etaLabel));
        }
        if (queueClearBtn) queueClearBtn.hidden = !polishQueue.length;
        queueListEl.textContent = "";
        var cumSec = activeRem;
        polishQueue.forEach(function (item, idx) {
            cumSec += item.estSec;
            var row = document.createElement("div");
            row.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:8px;padding:4px 8px;border-radius:6px;background:rgba(128,128,128,0.08)";
            var left = document.createElement("span");
            var preview = item.text.replace(/\s+/g, " ").slice(0, 28);
            left.textContent = (zh ? "排队第 " + (idx + 1) + " 位" : "Queue #" + (idx + 1))
                + " · #" + item.id + " (" + item.text.length + (zh ? " 字" : " chars") + ") · "
                + (zh ? "预计等待 " : "ETA ") + formatEta(cumSec, zh) + " · " + preview + (item.text.length > 28 ? "…" : "");
            var rmBtn = document.createElement("button");
            rmBtn.type = "button";
            rmBtn.className = "st-btn st-btn--ghost";
            rmBtn.style.cssText = "padding:1px 7px;font-size:12px;min-height:auto";
            rmBtn.textContent = zh ? "移除" : "Remove";
            rmBtn.addEventListener("click", function () {
                polishQueue = polishQueue.filter(function (q) { return q.id !== item.id; });
                renderQueueBar();
            });
            row.appendChild(left);
            row.appendChild(rmBtn);
            queueListEl.appendChild(row);
        });
    }

    if (queueClearBtn) {
        queueClearBtn.addEventListener("click", function () {
            polishQueue = [];
            renderQueueBar();
        });
    }

    async function runPolish() {
        var raw = inputEl.value.trim();
        var zh = polishLang() === "zh";
        if (raw.length < 50) {
            showNotice(zh ? "请输入至少 50 个字符。" : "Please enter at least 50 characters.");
            return;
        }
        var pol = window.ST_COMPUTE ? window.ST_COMPUTE.resolvePolishBackend() : { type: "none" };
        if (pol.type === "none") {
            showNotice(zh ? "未配置改写算力，请启动本机 GPU 节点或登录后配置自定义 LLM API。" : "No Polish backend configured. Sign in to add your own client-routed LLM API, or start your Local GPU node.");
            if (window.ST_COMPUTE) window.ST_COMPUTE.openAccountDialog();
            return;
        }
        var job = {
            id: ++queueSeq,
            text: raw,
            threshold: Number(thresholdSel.value || 40),
            autoRecheck: !!autoRecheckChk.checked,
            polType: pol.type,
            estSec: estimateJobSeconds(raw.length, pol.type),
            startedAt: 0
        };
        polishQueue.push(job);
        if (activePolishJob) {
            var pos = polishQueue.length;
            var waitSec = Math.max(3, Math.round(activePolishJob.estSec - (Date.now() - activePolishJob.startedAt) / 1000))
                + polishQueue.reduce(function (a, b) { return a + b.estSec; }, 0);
            showNotice(zh
                ? ("已加入队列 #" + job.id + "（当前排第 " + pos + " 位，预计 " + formatEta(waitSec, true) + " 完成），可继续修改左侧文本提交下一条。")
                : ("Queued #" + job.id + " (position #" + pos + ", ETA " + formatEta(waitSec, false) + ")."));
            renderQueueBar();
            return;
        }
        await drainPolishQueue();
    }

    async function drainPolishQueue() {
        while (polishQueue.length > 0) {
            var job = polishQueue.shift();
            job.startedAt = Date.now();
            activePolishJob = job;
            if (inputEl.value.trim() !== job.text) {
                inputEl.value = job.text;
            }
            renderQueueBar();
            try {
                await executePolishJob(job);
            } finally {
                var elapsedMs = Date.now() - job.startedAt;
                if (!activePolishCancelled && elapsedMs > 1500 && job.text.length >= 50) {
                    var key = job.polType === "local" ? "local" : "llm_api";
                    var sampleRate = elapsedMs / job.text.length;
                    avgMsPerChar[key] = Math.round(avgMsPerChar[key] * 0.6 + sampleRate * 0.4);
                }
                activePolishJob = null;
                renderQueueBar();
            }
        }
    }

    async function executePolishJob(job) {
        showNotice("");
        var raw = job ? job.text : inputEl.value.trim();
        if (raw.length < 50) {
            showNotice("Please enter at least 50 characters.");
            return;
        }
        var pol = window.ST_COMPUTE ? window.ST_COMPUTE.resolvePolishBackend() : { type: "none" };
        if (pol.type === "none") {
            showNotice("No Polish backend configured. Sign in to add your own client-routed LLM API, or start your Local GPU node.");
            if (window.ST_COMPUTE) window.ST_COMPUTE.openAccountDialog();
            return;
        }

        if (stopBtn) { stopBtn.disabled = false; stopBtn.textContent = polishLang() === "zh" ? "停止" : "Stop"; }
        activePolishCancelled = false;
        activePolishAbort = typeof AbortController !== "undefined" ? new AbortController() : null;
        copyBtn.disabled = true;
        fullReportBtn.disabled = true;
        paraList.hidden = true;
        paraList.textContent = "";
        afterPill.hidden = true;

        var threshold = job ? job.threshold : Number(thresholdSel.value || 40);
        var autoRecheck = job ? job.autoRecheck : !!autoRecheckChk.checked;
        var historyId = "polish-" + Date.now() + "-" + (job ? job.id : "run");
        var lastHistSaveAt = 0;
        function savePolishHistory(patch, force) {
            if (!window.ST_HISTORY || !window.ST_HISTORY.isEnabled()) return;
            var now = Date.now();
            if (!force && (now - lastHistSaveAt) < 10000) return;
            lastHistSaveAt = now;
            window.ST_HISTORY.save(Object.assign({
                id: historyId,
                type: "polish",
                url: "/polish",
                inputText: raw,
                meta: { backend: pol.type, model: pol.model || (pol.api && pol.api.model_name) || "" }
            }, patch));
        }
        savePolishHistory({ status: "in_progress", pct: 2 }, true);

        try {
            if (pol.type === "local") {
                setProgress(8, "Evaluating Local GPU capability before dispatching…");
                var gpuSt = (window.ST_COMPUTE && window.ST_COMPUTE.checkLocalHealth)
                    ? await window.ST_COMPUTE.checkLocalHealth(2000).catch(function () { return null; })
                    : null;
                var gpuPlan = assessLocalGpuTier(gpuSt);
                var prefs = (window.ST_COMPUTE && window.ST_COMPUTE.getPrefs) ? window.ST_COMPUTE.getPrefs() : {};
                var fallbackApi = (window.ST_COMPUTE && window.ST_COMPUTE.getSelectedLlmApi) ? window.ST_COMPUTE.getSelectedLlmApi() : null;

                // If Local GPU is low-VRAM (<8 GB) and user is in Auto polish mode with a Client LLM API configured,
                // route heavy rewriting to Client LLM API while keeping Local GPU for fast 27-engine detection.
                if (gpuPlan.tier === "low" && prefs.polish_backend === "auto" && fallbackApi) {
                    showNotice("Detected low-VRAM GPU (" + ((gpuSt && gpuSt.gpu_name) || "Low tier") + "). Automatically routing rewrite to Client LLM API (" + fallbackApi.name + ") while using Local GPU for detection.");
                    pol = { type: "llm_api", api: fallbackApi };
                } else {
                    var gpuName = (gpuSt && gpuSt.gpu_name) || "Local GPU";
                    var vramTag = gpuPlan.vramGb != null ? (" · " + gpuPlan.vramGb + "GB VRAM") : "";
                    setProgress(18, "GPU assessed: " + gpuName + vramTag + " → " + gpuPlan.label + " (" + (pol.model || "Ollama") + ")…");
                    var localStarted = Date.now();
                    var lastPolishProgress = null;
                    var pollingProgress = false;
                    var smoothedEtaSec = null;
                    function renderLocalProgressUI() {
                        var zh = polishLang() === "zh";
                        var seconds = Math.floor((Date.now() - localStarted) / 1000);
                        var progress = lastPolishProgress;
                        if (!progress || !progress.active) {
                            progWrap.hidden = false;
                            progBar.classList.add("is-indeterminate");
                            progMsg.textContent = zh ? "等待本机 GPU 后端启动…" : "Waiting for Local GPU backend…";
                            progPct.textContent = "…";
                            if (progClock) {
                                progClock.textContent = (zh ? "已用 " : "Elapsed ") + fmtClock(seconds);
                                progClock.hidden = false;
                            }
                            renderProgressSubtasks([zh ? "正在加载模型与检测进程" : "Loading model & detector worker"], "ok");
                            return;
                        }
                        var pct = Math.max(2, Math.min(99.5, Number(progress.percent) || 2));
                        var phases = {
                            "Queued": zh ? "正在排队" : "Queued",
                            "Starting detector": zh ? "正在启动检测引擎" : "Starting detector",
                            "Analyzing original text": zh ? "正在检测原文基准分" : "Analyzing original text",
                            "Scanning paragraphs": zh ? "正在逐段扫描" : "Scanning paragraphs",
                            "Rewriting paragraphs": zh ? "正在逐段改写与复测" : "Rewriting paragraphs",
                            "Checking final result": zh ? "正在复测全文" : "Checking final result"
                        };
                        var phase = phases[progress.phase] || progress.phase || (zh ? "正在处理" : "Processing");
                        var count = progress.total ? " (" + progress.completed + "/" + progress.total + ")" : "";
                        if (pct >= 8 && seconds >= 10) {
                            var rawEta = seconds * (100 - pct) / pct;
                            smoothedEtaSec = smoothedEtaSec == null ? rawEta : (smoothedEtaSec * 0.65 + rawEta * 0.35);
                        }
                        activePolishLive = { pct: pct, etaSec: smoothedEtaSec, updatedAt: Date.now() };
                        var etaStr = smoothedEtaSec != null
                            ? (zh ? (" · 预计剩余 " + formatEta(smoothedEtaSec, true)) : (" · ETA " + formatEta(smoothedEtaSec, false)))
                            : (zh ? " · 正在估算剩余时间" : " · Estimating ETA");
                        var clockText = (zh ? "已用 " : "Elapsed ") + fmtClock(seconds) + etaStr;

                        var det = progress.detail || {};
                        var stale = progress.updated_at ? Math.max(0, Date.now() / 1000 - Number(progress.updated_at)) : 0;
                        var dotState = stale > 600 ? "err" : stale > 180 ? "warn" : "ok";
                        var stepMap = {
                            before_score: zh ? "正在计算原文 27 引擎基准分" : "Scoring original baseline (27 engines)",
                            scanning: zh ? "正在逐段扫描高 AI 风险段落" : "Scanning paragraphs for AI risk",
                            rewriting: zh
                                ? ("正在改写候选 " + (det.attempt || 1) + "/" + (det.attempts || 1) + (det.model ? " · " + det.model : ""))
                                : ("Rewriting cand " + (det.attempt || 1) + "/" + (det.attempts || 1) + (det.model ? " · " + det.model : "")),
                            semantic_check: zh ? "正在校验语义保真与关键信息" : "Checking semantic & fact fidelity",
                            scoring: zh
                                ? ("正在复测候选分数（" + (det.scorer === "server" ? "服务器 CPU" : "27 引擎") + "）")
                                : ("Scoring candidate (" + (det.scorer === "server" ? "Server CPU" : "27 engines") + ")"),
                            final: zh ? "正在汇总最终全文检测分" : "Running final full-text check"
                        };
                        var chips = [];
                        var subLabel = stepMap[det.step] || (stale > 600
                            ? (zh ? "可能停滞，请检查本机状态" : "May be stalled; check local status")
                            : stale > 180
                                ? (zh ? "当前步骤耗时较长，仍在计算" : "Step taking longer; still computing")
                                : (zh ? "本机 GPU 实时运行中" : "Local GPU running"));
                        if (progress.updated_at) {
                            subLabel += zh ? (" · " + Math.round(stale) + "s 前更新") : (" · " + Math.round(stale) + "s ago");
                        }
                        chips.push(subLabel);
                        var posParts = [];
                        if (det.para_total) posParts.push((zh ? "第 " : "Para ") + (det.para_idx || progress.completed || 1) + "/" + det.para_total + (zh ? " 段" : ""));
                        if (det.run) posParts.push((zh ? "第 " : "Run ") + det.run + "/" + (det.runs || 1) + (zh ? " 批" : ""));
                        if (det.round) posParts.push((zh ? "第 " : "Round ") + det.round + "/" + (det.max_rounds || 1) + (zh ? " 轮" : ""));
                        if (det.chunk) posParts.push((zh ? "块 " : "Chunk ") + det.chunk + "/" + (det.chunks || 1));
                        if (posParts.length) chips.push(posParts.join(" · "));
                        if (det.before_score != null && det.current_score != null) {
                            chips.push(zh
                                ? ("全文 AI 分：" + det.before_score + " → " + det.current_score + (det.rewritten_paragraphs != null ? " · 已优化 " + det.rewritten_paragraphs + " 段" : ""))
                                : ("Doc AI: " + det.before_score + " → " + det.current_score + (det.rewritten_paragraphs != null ? " · Improved " + det.rewritten_paragraphs : "")));
                        }
                        setProgress(pct, phase + count, clockText, chips, dotState);
                        savePolishHistory({
                            status: "in_progress",
                            pct: pct,
                            scoreBefore: det.before_score,
                            scoreAfter: det.current_score
                        }, false);
                    }
                    window.__sloptotalRefreshProgressUI = renderLocalProgressUI;
                    async function refreshLocalProgress() {
                        if (pollingProgress) return;
                        pollingProgress = true;
                        try {
                            var statusResp = await fetch(pol.url + "/launcher/polish-status", { cache: "no-store" });
                            if (statusResp.ok) lastPolishProgress = await statusResp.json();
                        } catch (e) {
                            // A missed poll does not interrupt the polish request.
                        } finally {
                            pollingProgress = false;
                        }
                        renderLocalProgressUI();
                    }
                    var localTimer = setInterval(refreshLocalProgress, 1500);
                    var localTicker = setInterval(renderLocalProgressUI, 1000);
                    refreshLocalProgress();
                    var resp;
                    var polishAbort = activePolishAbort || new AbortController();
                    var polishTimeout = setTimeout(function () { polishAbort.abort(); }, 5400000);
                    try {
                        window.__sloptotalCancelUrl = pol.url + "/launcher/polish/cancel";
                        resp = await fetch(pol.url + "/api/polish", {
                        method: "POST",
                        signal: polishAbort.signal,
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                            text: raw,
                            threshold: threshold,
                            mode: gpuPlan.mode,
                            gpu_tier: gpuPlan.tier,
                            max_rounds: gpuPlan.maxRounds,
                            candidates_per_round: gpuPlan.candidates,
                            use_deconstruct: gpuPlan.useDeconstruct,
                            strength: getStrength(),
                            anchors: parseAnchors(),
                            runs: getRuns(),
                            rounds: getRounds(),
                            sentence_level: window.__sloptotalGetSentenceLevel ? window.__sloptotalGetSentenceLevel() : false,
                            style_surgery: window.__sloptotalGetStyleSurgery ? window.__sloptotalGetStyleSurgery() : false,
                            auto_two_stage: twoStageChk ? !!twoStageChk.checked : true,
                            avoid_snippets: (plagAvoidChk && plagAvoidChk.checked) ? pendingAvoidSnippets : [],
                            locked_indices: (window.ST_POLISH_DIFF && window.ST_POLISH_DIFF.getLockedIndices) ? window.ST_POLISH_DIFF.getLockedIndices() : [],
                            filename: (window.ST_POLISH_DOCX && window.ST_POLISH_DOCX.getFilename) ? window.ST_POLISH_DOCX.getFilename() : "",
                            // "server" = Server CPU Only: the launcher scores via the cloud
                            // /api/polish-score and keeps only the rewrite model in VRAM.
                            // "auto" lets the local launcher offload scoring to the server on <=10 GB GPUs.
                            detect_backend: (window.ST_COMPUTE && window.ST_COMPUTE.getPrefs) ? (window.ST_COMPUTE.getPrefs().detect_backend || "auto") : "auto"
                        })
                    });
                    } catch (err) {
                        if (activePolishCancelled) {
                            hideProgress();
                            savePolishHistory({ status: "stopped" }, true);
                            showNotice(polishLang() === "zh" ? "已停止当前改写任务。" : "Polish task stopped.");
                            return;
                        }
                        if (err && err.name === "AbortError") {
                            throw new Error(polishLang() === "zh"
                                ? "本机仍可能在后台计算。此次网页等待已达 90 分钟上限，请查看本机算力状态后再重试。"
                                : "Local request reached its 90-minute timeout (local backend may still be running). Check Local GPU status before retrying.");
                        }
                        throw err;
                    } finally {
                        clearTimeout(polishTimeout);
                        clearInterval(localTimer);
                        clearInterval(localTicker);
                        window.__sloptotalRefreshProgressUI = null;
                        progBar.classList.remove("is-indeterminate");
                    }
                    var data = await resp.json();
                    if (!resp.ok || !data.polished_text) throw new Error(data.error || "Local GPU polish failed");
                    var localValid = data.polished_text.trim() === raw.trim()
                        ? { ok: true }
                        : validateRewriteCandidate(raw, data.polished_text, parseAnchors());
                    if (!localValid.ok) {
                        outputEl.value = raw;
                        setProgress(100, polishLang() === "zh"
                            ? ("已拦截本地 GPU 异常输出（" + localValid.reason + "），已安全保留原文。")
                            : ("Local GPU candidate blocked (" + localValid.reason + "); kept original text safely."));
                        showNotice(polishLang() === "zh"
                            ? ("已拦截本地 GPU 返回的异常/偏离原意内容（" + localValid.reason + "），安全保留原文。请更新本地节点或在算力配置中改用自定义 LLM API。")
                            : ("Blocked an abnormal/off-topic rewrite from Local GPU (" + localValid.reason + ") and kept your original text safely."));
                    } else {
                        setProgress(100, polishLang() === "zh"
                            ? ("已完成（" + gpuName + " · " + gpuPlan.mode + " 模式）")
                            : ("Completed on " + gpuName + " (" + gpuPlan.mode + " mode)."), "", [], "ok");
                        outputEl.value = data.polished_text;
                        if (data.polished_text.trim() === raw.trim()) {
                            showNotice(polishLang() === "zh"
                                ? ("本地 GPU 返回了未修改文本（所有段落均低于阈值 " + threshold + "，或改写未进一步压低得分）。可尝试降低阈值。")
                                : ("Local GPU returned unchanged text (all paragraphs were below threshold " + threshold + ", or rewrites did not beat the original score). Try lowering the threshold."));
                        }
                    }
                    if (data.before_score != null) {
                        beforePill.textContent = "Before: " + data.before_score;
                        beforePill.hidden = false;
                    }
                    if (data.after_score != null && localValid.ok) {
                        afterPill.textContent = "After: " + data.after_score;
                        afterPill.hidden = false;
                    }
                    copyBtn.disabled = false;
                    fullReportBtn.disabled = false;
                    if (slopRecheckBtn) slopRecheckBtn.disabled = false;
                    renderSlopPanel("result");
                    if (localValid.ok && Array.isArray(data.paragraphs_detail) && window.ST_POLISH_DIFF) {
                        window.ST_POLISH_DIFF.render(data.paragraphs_detail, {
                            localBase: pol.url,
                            strength: getStrength(),
                            anchors: parseAnchors(),
                            autoTwoStage: twoStageChk ? !!twoStageChk.checked : true,
                            avoidSnippets: (plagAvoidChk && plagAvoidChk.checked) ? pendingAvoidSnippets : [],
                            onUpdateText: function (mergedText) {
                                outputEl.value = mergedText;
                            }
                        });
                    }
                    savePolishHistory({
                        status: "completed",
                        pct: 100,
                        outputText: outputEl.value,
                        scoreBefore: data.before_score,
                        scoreAfter: localValid.ok ? data.after_score : data.before_score,
                        meta: { paragraphs_detail: data.paragraphs_detail || [] }
                    }, true);
                    if (localValid.ok && !activePolishCancelled) {
                        await runOneClickScalpelRefine(true);
                    }
                    return;
                }
            }

            // Client-Direct LLM API flow (with in-article low-AI style anchors + two-stage deconstruct→redraft)
            var lines = raw.split(/\n+/);
            setProgress(8, "Step 1/3: Measuring baseline AI score…");
            var baseReport = await analyzeText(raw);
            var beforeScore = baseReport.overall_score;
            beforePill.textContent = "Before: " + beforeScore;
            beforePill.hidden = false;

            var rewritten = [];
            var summaryRows = [];
            var eligibleIdx = [];
            lines.forEach(function (line, idx) {
                if (line.trim().length >= 50) eligibleIdx.push(idx);
            });

            if (eligibleIdx.length <= 1) {
                var singleRes = await polishSegmentBestOf(
                    pol.api, raw, beforeScore, baseReport, threshold,
                    "Step 2/3: Deconstruct & rewrite via " + pol.api.name, 18, 66, []
                );
                rewritten = [singleRes.text];
                if (singleRes.keptOriginal) {
                    if (singleRes.bestRewrittenScore == null && singleRes.rejectedReasons && singleRes.rejectedReasons.length) {
                        showNotice(
                            "已安全保留原文（" + beforeScore + "）：" + pol.api.name + " 生成的候选均未通过语义/完整性校验（" +
                            singleRes.rejectedReasons.join("；") + "），已拦截以防破坏原意。建议更换模型（如 deepseek-chat / Qwen2.5）。"
                        );
                    } else {
                        showNotice(
                            "已保留原文（" + beforeScore + "）：" + pol.api.name + " 生成的合格改写得分均高于原文" +
                            (singleRes.bestRewrittenScore != null ? ("（最低合格候选分 " + singleRes.bestRewrittenScore + "）") : "") +
                            "。建议切换模型或使用云端 DPO 专精模型。"
                        );
                    }
                }
            } else {
                // Pre-scan paragraphs (3-way batched) so we can extract low-AI human-like paragraphs from the same
                // document as Few-Shot style anchors before rewriting high-AI hotspots.
                var paraReports = {};
                var anchorCandidates = [];
                var scanConcurrency = 3;
                for (var s = 0; s < eligibleIdx.length; s += scanConcurrency) {
                    if (activePolishCancelled) {
                        hideProgress();
                        showNotice(polishLang() === "zh" ? "已停止当前改写任务。" : "Polish task stopped.");
                        return;
                    }
                    var batch = eligibleIdx.slice(s, s + scanConcurrency);
                    setProgress(10 + (18 * s) / eligibleIdx.length, "Step 1/3: Scanning paragraphs " + (s + 1) + "–" + Math.min(s + batch.length, eligibleIdx.length) + "/" + eligibleIdx.length + "…");
                    var batchReports = await Promise.all(batch.map(function (bIdx) {
                        return analyzeText(lines[bIdx].trim()).then(function (rep) { return { idx: bIdx, rep: rep }; });
                    }));
                    batchReports.forEach(function (entry) {
                        paraReports[entry.idx] = entry.rep;
                        if (entry.rep.overall_score < 25) {
                            anchorCandidates.push({ score: entry.rep.overall_score, text: lines[entry.idx].trim() });
                        }
                    });
                }
                anchorCandidates.sort(function (a, b) { return a.score - b.score; });
                var styleAnchors = anchorCandidates.slice(0, 2).map(function (a) { return a.text; });

                var highCount = eligibleIdx.filter(function (idx) { return paraReports[idx].overall_score >= threshold; }).length;
                var rewrittenDone = 0;

                for (var i = 0; i < lines.length; i++) {
                    if (activePolishCancelled) {
                        hideProgress();
                        showNotice(polishLang() === "zh" ? "已停止当前改写任务。" : "Polish task stopped.");
                        return;
                    }
                    var p = lines[i].trim();
                    if (p.length < 50) {
                        rewritten.push(lines[i]);
                        continue;
                    }
                    var stepIdx = eligibleIdx.indexOf(i) + 1;
                    var pRep = paraReports[i];
                    var pScore = pRep.overall_score;
                    if (pScore >= threshold) {
                        var pctBase = 28 + (56 * rewrittenDone) / Math.max(1, highCount);
                        var pctSpan = 56 / Math.max(1, highCount);
                        rewrittenDone++;
                        try {
                            var pRes = await polishSegmentBestOf(
                                pol.api, p, pScore, pRep, threshold,
                                "Step 2/3: Rewriting P" + stepIdx + "/" + eligibleIdx.length + " via " + pol.api.name,
                                pctBase, pctSpan, styleAnchors
                            );
                            rewritten.push(pRes.text);
                            var allRejected = pRes.keptOriginal && pRes.bestRewrittenScore == null && pRes.rejectedReasons && pRes.rejectedReasons.length;
                            summaryRows.push({
                                idx: stepIdx,
                                status: allRejected ? "rejected_kept" : (pRes.keptOriginal ? "kept_original" : (pRes.improved ? "rewritten" : "rewritten_flat")),
                                score: allRejected
                                    ? (pScore + " (blocked: " + pRes.rejectedReasons[0] + ")")
                                    : (pRes.keptOriginal
                                        ? (pScore + " (kept orig" + (pRes.bestRewrittenScore != null ? (", min valid " + pRes.bestRewrittenScore) : "") + ")")
                                        : (pScore + " → " + pRes.score)),
                                preview: p.slice(0, 48) + "…"
                            });
                        } catch (pErr) {
                            rewritten.push(p);
                            summaryRows.push({
                                idx: stepIdx,
                                status: "failed",
                                score: pScore + " (error)",
                                error: (pErr && pErr.message) || "LLM request failed",
                                preview: p.slice(0, 48) + "…"
                            });
                        }
                    } else {
                        rewritten.push(p);
                        summaryRows.push({ idx: stepIdx, status: "kept", score: pScore, preview: p.slice(0, 48) + "…" });
                    }
                    outputEl.value = rewritten.concat(lines.slice(i + 1)).join("\n");
                    copyBtn.disabled = false;
                }
            }

            var finalText = rewritten.join("\n");
            outputEl.value = finalText;
            copyBtn.disabled = false;
            fullReportBtn.disabled = false;
            if (slopRecheckBtn) slopRecheckBtn.disabled = false;
            if (scalpelAutoBtn) scalpelAutoBtn.disabled = false;

            if (summaryRows.length) {
                var failedRows = summaryRows.filter(function (r) { return r.status === "failed"; });
                var rejectedRows = summaryRows.filter(function (r) { return r.status === "rejected_kept"; });
                var keptOrigRows = summaryRows.filter(function (r) { return r.status === "kept_original"; });
                if (failedRows.length) {
                    showNotice(failedRows.length + " paragraph(s) failed to call LLM API (" + pol.api.name + "): " + (failedRows[0].error || "LLM API error"));
                } else if (rejectedRows.length || keptOrigRows.length) {
                    var parts = [];
                    if (rejectedRows.length) parts.push(rejectedRows.length + " 个段落拦截了偏离原意/乱码候选并保留原文");
                    if (keptOrigRows.length) parts.push(keptOrigRows.length + " 个段落合格改写得分高于原文并保留原文");
                    showNotice(parts.join("；") + "（模型：" + pol.api.name + "，详见下方各段校验详情；如频繁出现建议更换更稳定的模型或使用 DPO 专精模型）。");
                }
                summaryRows.forEach(function (row) {
                    var div = document.createElement("div");
                    div.className = "polish-para-item";
                    var left = document.createElement("span");
                    left.textContent = "P" + row.idx + " (" + row.score + "): " + row.preview;
                    var right = document.createElement("strong");
                    if (row.status === "rewritten") right.textContent = "Rewritten ✓";
                    else if (row.status === "rejected_kept") right.textContent = "Blocked invalid & kept orig";
                    else if (row.status === "kept_original") right.textContent = "Kept original (valid rewrites scored higher)";
                    else if (row.status === "rewritten_flat") right.textContent = "Rewritten (score flat)";
                    else if (row.status === "failed") right.textContent = "API Error: " + (row.error || "failed").slice(0, 48);
                    else right.textContent = "Kept (< " + threshold + ")";
                    div.appendChild(left);
                    div.appendChild(right);
                    paraList.appendChild(div);
                });
                paraList.hidden = false;
            }

            if (autoRecheck) {
                setProgress(88, "Step 3/3: Auto re-checking polished text…");
                var afterReport = await analyzeText(finalText);
                var afterScore = afterReport.overall_score;
                var delta = (afterScore - beforeScore).toFixed(1);
                afterPill.textContent = "After: " + afterScore + " (" + (afterScore <= beforeScore ? "" : "+") + delta + ")";
                afterPill.hidden = false;
                setProgress(100, "Done! Score changed from " + beforeScore + " → " + afterScore + ".");
                savePolishHistory({ status: "completed", pct: 100, outputText: finalText, scoreBefore: beforeScore, scoreAfter: afterScore }, true);
            } else {
                setProgress(100, "Polish completed.");
                savePolishHistory({ status: "completed", pct: 100, outputText: finalText, scoreBefore: beforeScore }, true);
            }
            renderSlopPanel("result");
        } catch (err) {
            hideProgress();
            if (activePolishCancelled) {
                savePolishHistory({ status: "stopped" }, true);
                showNotice(polishLang() === "zh" ? "已停止当前改写任务。" : "Polish task stopped.");
            } else {
                savePolishHistory({ status: "failed" }, true);
                showNotice((err && err.message) || "Polish failed.");
            }
        } finally {
            activePolishAbort = null;
            window.__sloptotalCancelUrl = null;
            if (stopBtn) { stopBtn.disabled = true; stopBtn.textContent = polishLang() === "zh" ? "停止" : "Stop"; }
        }
    }

    // Load draft passed from Report page
    var pendingAutorun = false;
    try {
        var qsAutorun = new URLSearchParams(window.location.search).get("autorun") === "1";
        var draftRaw = sessionStorage.getItem("sloptotal:polish_draft");
        if (draftRaw) {
            var draft = JSON.parse(draftRaw);
            if (draft && draft.text) {
                inputEl.value = draft.text;
                if (draft.score != null) {
                    beforePill.textContent = "Before: " + draft.score;
                    beforePill.hidden = false;
                }
                if (draft.autorun || qsAutorun) {
                    pendingAutorun = true;
                }
            }
            sessionStorage.removeItem("sloptotal:polish_draft");
        }
        var handoffRaw = sessionStorage.getItem("sloptotal:polish_handoff");
        if (handoffRaw) {
            var handoff = JSON.parse(handoffRaw);
            if (handoff && handoff.text) {
                inputEl.value = handoff.text;
                if (Array.isArray(handoff.avoid_snippets)) {
                    pendingAvoidSnippets = handoff.avoid_snippets;
                }
                if (plagAvoidChk) plagAvoidChk.checked = true;
                showNotice(polishLang() === "zh"
                    ? ("已从查重报告导入正文及 " + pendingAvoidSnippets.length + " 处相似片段，已自动开启「查重联合避让」与「两阶段深改」。")
                    : ("Imported text and " + pendingAvoidSnippets.length + " matched snippet(s) from Plagiarism Report with Plagiarism Avoidance enabled."));
            }
            sessionStorage.removeItem("sloptotal:polish_handoff");
        }
        var restoreRaw = sessionStorage.getItem("sloptotal:polish_restore");
        if (restoreRaw) {
            var rest = JSON.parse(restoreRaw);
            if (rest) {
                if (rest.inputText) inputEl.value = rest.inputText;
                if (rest.outputText) {
                    outputEl.value = rest.outputText;
                    copyBtn.disabled = false;
                    fullReportBtn.disabled = false;
                    if (slopRecheckBtn) slopRecheckBtn.disabled = false;
                }
                if (rest.scoreBefore != null) {
                    beforePill.textContent = "Before: " + rest.scoreBefore;
                    beforePill.hidden = false;
                }
                if (rest.scoreAfter != null) {
                    afterPill.textContent = "After: " + rest.scoreAfter;
                    afterPill.hidden = false;
                }
            }
            sessionStorage.removeItem("sloptotal:polish_restore");
        }
    } catch (e) {}

    function tryAutorunPolish() {
        if (!pendingAutorun) return;
        var pol = window.ST_COMPUTE ? window.ST_COMPUTE.resolvePolishBackend() : { type: "none" };
        if (pol.type !== "none") {
            pendingAutorun = false;
            runPolish();
        }
    }

    if (pendingAutorun) {
        window.addEventListener("st:computechange", tryAutorunPolish);
        setTimeout(function () {
            if (!pendingAutorun) return;
            tryAutorunPolish();
            if (pendingAutorun) {
                pendingAutorun = false;
                showNotice("Draft loaded from your report. Configure a Local GPU node or custom LLM API, then click Start De-AI Polish.");
            }
        }, 2200);
    }

    // Wire DOCX single-file pipeline, Batch Queue + SSE, and Local Jobs strip
    function getLocalPolishBase() {
        var pol = (window.ST_COMPUTE && window.ST_COMPUTE.resolvePolishBackend) ? window.ST_COMPUTE.resolvePolishBackend() : null;
        if (pol && pol.type === "local" && pol.url) return pol.url;
        var prefs = (window.ST_COMPUTE && window.ST_COMPUTE.getPrefs) ? window.ST_COMPUTE.getPrefs() : null;
        return (prefs && prefs.local_gpu_url) ? prefs.local_gpu_url : "http://127.0.0.1:8090";
    }

    var docxInput = document.getElementById("polish-docx-input");
    if (docxInput && window.ST_POLISH_DOCX) {
        docxInput.addEventListener("change", function () {
            var file = docxInput.files && docxInput.files[0];
            if (!file) return;
            showNotice("");
            window.ST_POLISH_DOCX.extractDocxFile(file, getLocalPolishBase(), function (bodyText) {
                inputEl.value = bodyText;
                if (typeof updateLengthHint === "function") updateLengthHint();
            }, function (errMsg) {
                showNotice(errMsg);
            });
            docxInput.value = "";
        });
    }

    var cleanDocxBtn = document.getElementById("polish-export-clean-docx");
    if (cleanDocxBtn && window.ST_POLISH_DOCX) {
        cleanDocxBtn.addEventListener("click", function () {
            window.ST_POLISH_DOCX.exportDocx("clean", outputEl.value, getLocalPolishBase(), showNotice);
        });
    }
    var diffDocxBtn = document.getElementById("polish-export-diff-docx");
    if (diffDocxBtn && window.ST_POLISH_DOCX) {
        diffDocxBtn.addEventListener("click", function () {
            window.ST_POLISH_DOCX.exportDocx("diff", outputEl.value, getLocalPolishBase(), showNotice);
        });
    }

    var batchInput = document.getElementById("polish-batch-input");
    if (batchInput && window.ST_POLISH_DOCX) {
        batchInput.addEventListener("change", function () {
            var files = Array.prototype.slice.call(batchInput.files || []);
            if (!files.length) return;
            var base = getLocalPolishBase();
            var zh = polishLang() === "zh";
            Promise.all(files.map(function (f) {
                if (/\.docx$/i.test(f.name)) {
                    return new Promise(function (resolve) {
                        window.ST_POLISH_DOCX.extractDocxFile(f, base, function (txt) {
                            resolve({ filename: f.name, text: txt, strength: getStrength(), auto_two_stage: twoStageChk ? !!twoStageChk.checked : true });
                        }, function () { resolve(null); });
                    });
                }
                return f.text().then(function (txt) {
                    return { filename: f.name, text: txt, strength: getStrength(), auto_two_stage: twoStageChk ? !!twoStageChk.checked : true };
                });
            })).then(function (items) {
                var valid = items.filter(function (x) { return x && x.text && x.text.trim().length >= 50; });
                if (!valid.length) return;
                return fetch(base + "/launcher/jobs/batch", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ items: valid })
                }).then(function (r) { return r.json(); }).then(function (d) {
                    var ids = (d && d.job_ids) || [];
                    showNotice(zh ? ("已加入本机后台队列 " + ids.length + " 篇任务（支持 SSE 断点续传与刷新恢复）。") : ("Queued " + ids.length + " background job(s) on Local GPU."));
                    ids.forEach(function (jid) {
                        window.ST_POLISH_DOCX.watchJobSSE(base, jid, function () {
                            window.ST_POLISH_DOCX.refreshLocalJobs(base, restoreJobFromLocal);
                        });
                    });
                    window.ST_POLISH_DOCX.refreshLocalJobs(base, restoreJobFromLocal);
                });
            }).catch(function (err) {
                showNotice((zh ? "批量排队失败：" : "Batch queue failed: ") + (err.message || err));
            }).finally(function () {
                batchInput.value = "";
            });
        });
    }

    function restoreJobFromLocal(job) {
        if (!job) return;
        if (job.input_text) inputEl.value = job.input_text;
        if (job.output_text) {
            outputEl.value = job.output_text;
            copyBtn.disabled = false;
            fullReportBtn.disabled = false;
        }
        if (job.meta && job.meta.before_score != null) {
            beforePill.textContent = "Before: " + job.meta.before_score;
            beforePill.hidden = false;
        }
        if (job.meta && job.meta.after_score != null) {
            afterPill.textContent = "After: " + job.meta.after_score;
            afterPill.hidden = false;
        }
        if (Array.isArray(job.paragraphs) && job.paragraphs.length && window.ST_POLISH_DIFF) {
            window.ST_POLISH_DIFF.render(job.paragraphs, {
                localBase: getLocalPolishBase(),
                strength: getStrength(),
                anchors: parseAnchors(),
                autoTwoStage: twoStageChk ? !!twoStageChk.checked : true,
                onUpdateText: function (mergedText) { outputEl.value = mergedText; }
            });
        }
    }

    if (window.ST_POLISH_DOCX) {
        window.ST_POLISH_DOCX.refreshLocalJobs(getLocalPolishBase(), restoreJobFromLocal);
    }

    if (stopBtn) stopBtn.addEventListener("click", function () {
        var url = window.__sloptotalCancelUrl;
        activePolishCancelled = true;
        stopBtn.disabled = true;
        stopBtn.textContent = polishLang() === "zh" ? "正在停止…" : "Stopping…";
        if (url) {
            fetch(url, { method: "POST", keepalive: true }).catch(function () {});
        }
        if (activePolishAbort) {
            try { activePolishAbort.abort(); } catch (e) {}
        }
    });
    runBtn.addEventListener("click", runPolish);

    copyBtn.addEventListener("click", function () {
        if (!outputEl.value) return;
        navigator.clipboard.writeText(outputEl.value).then(function () {
            var old = copyBtn.textContent;
            copyBtn.textContent = "Copied ✓";
            setTimeout(function () { copyBtn.textContent = old; }, 1800);
        });
    });

    fullReportBtn.addEventListener("click", function () {
        var txt = outputEl.value.trim();
        if (!txt) return;
        fullReportBtn.disabled = true;
        var base = detectApiBase();
        var isLocal = window.ST_COMPUTE && window.ST_COMPUTE.resolveDetectBackend() === "local";
        fetch(base + "/api/web/analyze", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: txt })
        })
            .then(function (r) { return r.json(); })
            .then(function (d) {
                if (d && d.report_id) {
                    if (isLocal) {
                        try { sessionStorage.setItem("sloptotal:fulltext:" + d.report_id, txt); } catch (e) {}
                        window.location.href = "/report/local?id=" + encodeURIComponent(d.report_id);
                    } else {
                        window.location.href = "/report/" + d.report_id;
                    }
                }
            })
            .catch(function (e) { showNotice(e.message); fullReportBtn.disabled = false; });
    });

    document.getElementById("studio-config-compute").addEventListener("click", function () {
        if (window.ST_COMPUTE) window.ST_COMPUTE.openComputeDialog();
    });
    document.getElementById("studio-manage-apis").addEventListener("click", function () {
        if (window.ST_COMPUTE) window.ST_COMPUTE.openAccountDialog();
    });

    window.addEventListener("st:computechange", updateBackendLabels);
    window.addEventListener("st:langchange", updateBackendLabels);
    updateBackendLabels();

    inputEl.addEventListener("input", renderLengthHint);
    window.addEventListener("st:computechange", refreshPerfStatus);
    window.addEventListener("st:langchange", refreshPerfStatus);
    window.addEventListener("st:langchange", function () { applyStrength(getStrength(), false); });
    var RUNS_KEY = "sloptotal:polish_runs";
    var ROUNDS_KEY = "sloptotal:polish_rounds";
    function clampCount(v, dflt) {
        var n = parseInt(v, 10);
        if (!isFinite(n)) return dflt;
        return Math.max(1, Math.min(3, n));
    }
    function getRuns() {
        return 2;
    }
    function getRounds() {
        return 2;
    }
    window.__sloptotalGetSentenceLevel = function () { return false; };
    window.__sloptotalGetStyleSurgery = function () { return false; };
    if (slopScanBtn) slopScanBtn.addEventListener("click", function () { renderSlopPanel("source"); });
    if (slopRecheckBtn) slopRecheckBtn.addEventListener("click", function () { renderSlopPanel("result"); });
    if (anchorsExtractBtn) {
        anchorsExtractBtn.addEventListener("click", function () {
            var terms = autoExtractAnchors(inputEl.value);
            if (anchorsInput) anchorsInput.value = terms.join("、");
        });
    }
    if (anchorsClearBtn) {
        anchorsClearBtn.addEventListener("click", function () {
            if (anchorsInput) anchorsInput.value = "";
        });
    }
    initStrength();
    refreshPerfStatus();
    setTimeout(refreshPerfStatus, 1600);
    document.addEventListener("DOMContentLoaded", function () {
        applyStrength(currentStrength, false);
    });
    window.addEventListener("st:langchange", function () {
        applyStrength(currentStrength, false);
        updateBackendLabels();
        renderQueueBar();
        if (window.__sloptotalRefreshProgressUI) window.__sloptotalRefreshProgressUI();
    });
    tryAutorunPolish();
})();
