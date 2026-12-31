// Modular per-paragraph Diff, Regenerate, Revert, and Lock manager for Polish Studio.
(function () {
    var state = {
        items: [], // [{index, original, rewritten, score_before, score_after, changed, locked, two_stage}]
        diffMode: "inline", // inline | side
        ctx: {} // { localBase, strength, anchors, autoTwoStage, avoidSnippets, onUpdateText }
    };

    function isZh() {
        return ((window.ST_I18N && window.ST_I18N.getLang()) || "en") === "zh";
    }

    function tokenize(s) {
        if (!s) return [];
        // Split into CJK chars, Latin words, whitespace, or punctuation
        return String(s).match(/[\u4e00-\u9fff]|[A-Za-z0-9_'-]+|\s+|[^\s\w\u4e00-\u9fff]/g) || [];
    }

    function lcsDiff(oldStr, newStr) {
        var a = tokenize(oldStr);
        var b = tokenize(newStr);
        if (a.length * b.length > 90000) {
            return [{ type: "del", text: oldStr }, { type: "ins", text: newStr }];
        }
        var m = a.length, n = b.length;
        var dp = new Array(m + 1);
        for (var i = 0; i <= m; i++) dp[i] = new Int32Array(n + 1);
        for (var i = m - 1; i >= 0; i--) {
            for (var j = n - 1; j >= 0; j--) {
                if (a[i] === b[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
                else dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
            }
        }
        var ops = [];
        var i = 0, j = 0;
        while (i < m && j < n) {
            if (a[i] === b[j]) {
                ops.push({ type: "eq", text: a[i] });
                i++; j++;
            } else if (dp[i + 1][j] >= dp[i][j + 1]) {
                ops.push({ type: "del", text: a[i] });
                i++;
            } else {
                ops.push({ type: "ins", text: b[j] });
                j++;
            }
        }
        while (i < m) ops.push({ type: "del", text: a[i++] });
        while (j < n) ops.push({ type: "ins", text: b[j++] });

        var merged = [];
        ops.forEach(function (op) {
            if (merged.length && merged[merged.length - 1].type === op.type) {
                merged[merged.length - 1].text += op.text;
            } else {
                merged.push(op);
            }
        });
        return merged;
    }

    function appendDiffSpans(container, ops, mode) {
        ops.forEach(function (op) {
            if (op.type === "eq") {
                container.appendChild(document.createTextNode(op.text));
            } else if (op.type === "del" && mode !== "new_only") {
                var del = document.createElement("del");
                del.style.cssText = "background:rgba(220,38,38,0.18);color:inherit;text-decoration:line-through;border-radius:2px;padding:0 2px";
                del.textContent = op.text;
                container.appendChild(del);
            } else if (op.type === "ins" && mode !== "old_only") {
                var ins = document.createElement("ins");
                ins.style.cssText = "background:rgba(22,163,74,0.20);color:inherit;text-decoration:none;border-radius:2px;padding:0 2px";
                ins.textContent = op.text;
                container.appendChild(ins);
            }
        });
    }

    function getMergedText() {
        return state.items.map(function (it) {
            return it.reverted ? it.original : it.rewritten;
        }).join("\n\n");
    }

    function getLockedIndices() {
        var out = [];
        state.items.forEach(function (it) {
            if (it.locked) out.push(it.index);
        });
        return out;
    }

    function notifyMerged() {
        if (typeof state.ctx.onUpdateText === "function") {
            state.ctx.onUpdateText(getMergedText(), state.items);
        }
    }

    function renderPanel() {
        var root = document.getElementById("polish-diff-root");
        if (!root) return;
        root.textContent = "";
        if (!state.items.length) {
            root.hidden = true;
            return;
        }
        root.hidden = false;
        var zh = isZh();

        var bar = document.createElement("div");
        bar.className = "polish-studio__bar";
        bar.style.cssText = "margin-top:16px;margin-bottom:10px";
        var title = document.createElement("strong");
        title.textContent = (zh ? "逐段对比与精修 (" : "Paragraph Diff & Studio (") + state.items.length + (zh ? " 段)" : ")");
        bar.appendChild(title);

        var modeWrap = document.createElement("div");
        modeWrap.className = "st-inline-row";
        modeWrap.style.gap = "8px";
        [["inline", zh ? "行内对比" : "Inline Diff"], ["side", zh ? "左右对比" : "Side-by-Side"]].forEach(function (pair) {
            var b = document.createElement("button");
            b.type = "button";
            b.className = "st-btn st-btn--sm " + (state.diffMode === pair[0] ? "st-btn--primary" : "st-btn--secondary");
            b.textContent = pair[1];
            b.addEventListener("click", function () {
                state.diffMode = pair[0];
                renderPanel();
            });
            modeWrap.appendChild(b);
        });
        bar.appendChild(modeWrap);
        root.appendChild(bar);

        var stack = document.createElement("div");
        stack.className = "st-stack";
        stack.style.gap = "12px";

        state.items.forEach(function (it, pos) {
            var card = document.createElement("article");
            card.className = "st-panel";
            card.style.cssText = "padding:14px 16px;border-radius:var(--radius-lg);display:grid;gap:10px";

            var head = document.createElement("div");
            head.style.cssText = "display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px";

            var left = document.createElement("div");
            left.className = "st-inline-row";
            left.style.cssText = "gap:8px;flex-wrap:wrap;align-items:center";
            var idxBadge = document.createElement("span");
            idxBadge.className = "polish-card__badge";
            idxBadge.textContent = "#" + (pos + 1);
            left.appendChild(idxBadge);

            var scBadge = document.createElement("span");
            scBadge.className = "st-prog__chip";
            var curSc = it.reverted ? it.score_before : it.score_after;
            scBadge.textContent = (zh ? "AI 分: " : "AI: ") + (it.score_before != null ? it.score_before : "—") + " → " + (curSc != null ? curSc : "—");
            left.appendChild(scBadge);

            if (it.two_stage) {
                var tsBadge = document.createElement("span");
                tsBadge.className = "st-prog__chip";
                tsBadge.textContent = zh ? "两阶段深改" : "Two-Stage";
                left.appendChild(tsBadge);
            }
            if (it.locked) {
                var lkBadge = document.createElement("span");
                lkBadge.className = "st-prog__chip";
                lkBadge.textContent = zh ? "已锁定" : "Locked";
                left.appendChild(lkBadge);
            }
            head.appendChild(left);

            var btns = document.createElement("div");
            btns.className = "st-inline-row";
            btns.style.cssText = "gap:6px;flex-wrap:wrap";

            if (state.ctx.localBase) {
                var regenBtn = document.createElement("button");
                regenBtn.type = "button";
                regenBtn.className = "st-btn st-btn--secondary st-btn--sm";
                regenBtn.textContent = zh ? "换一版" : "Regenerate";
                regenBtn.disabled = !!it.locked || !!it._busy;
                regenBtn.addEventListener("click", function () {
                    it._busy = true;
                    renderPanel();
                    fetch(state.ctx.localBase + "/api/polish/paragraph", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                            paragraph: it.original,
                            strength: state.ctx.strength,
                            anchors: state.ctx.anchors || [],
                            auto_two_stage: !!state.ctx.autoTwoStage,
                            avoid_snippets: state.ctx.avoidSnippets || [],
                            previous_candidate: it.rewritten
                        })
                    })
                        .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || r.status); return d; }); })
                        .then(function (d) {
                            if (d && d.rewritten) {
                                it.rewritten = d.rewritten;
                                it.score_after = d.score_after;
                                it.two_stage = !!d.two_stage_used;
                                it.reverted = false;
                                it.changed = it.rewritten !== it.original;
                                notifyMerged();
                            }
                        })
                        .catch(function () {})
                        .finally(function () {
                            it._busy = false;
                            renderPanel();
                        });
                });
                btns.appendChild(regenBtn);
            }

            var revBtn = document.createElement("button");
            revBtn.type = "button";
            revBtn.className = "st-btn st-btn--secondary st-btn--sm";
            revBtn.textContent = it.reverted ? (zh ? "恢复改写" : "Use Rewritten") : (zh ? "恢复原段" : "Revert");
            revBtn.addEventListener("click", function () {
                it.reverted = !it.reverted;
                notifyMerged();
                renderPanel();
            });
            btns.appendChild(revBtn);

            var lockBtn = document.createElement("button");
            lockBtn.type = "button";
            lockBtn.className = "st-btn st-btn--sm " + (it.locked ? "st-btn--primary" : "st-btn--ghost");
            lockBtn.textContent = it.locked ? (zh ? "解锁" : "Unlock") : (zh ? "锁定不改" : "Lock");
            lockBtn.addEventListener("click", function () {
                it.locked = !it.locked;
                renderPanel();
            });
            btns.appendChild(lockBtn);

            head.appendChild(btns);
            card.appendChild(head);

            var activeText = it.reverted ? it.original : it.rewritten;
            var ops = lcsDiff(it.original, activeText);
            if (state.diffMode === "side") {
                var grid = document.createElement("div");
                grid.style.cssText = "display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px;font-size:13.5px;line-height:1.65";
                var leftBox = document.createElement("div");
                leftBox.style.cssText = "padding:10px;border-radius:8px;border:1px solid var(--border-subtle,rgba(128,128,128,0.2));white-space:pre-wrap";
                appendDiffSpans(leftBox, ops, "old_only");
                var rightBox = document.createElement("div");
                rightBox.style.cssText = "padding:10px;border-radius:8px;border:1px solid var(--border-subtle,rgba(128,128,128,0.2));white-space:pre-wrap";
                appendDiffSpans(rightBox, ops, "new_only");
                grid.appendChild(leftBox);
                grid.appendChild(rightBox);
                card.appendChild(grid);
            } else {
                var inlineBox = document.createElement("div");
                inlineBox.style.cssText = "font-size:13.5px;line-height:1.7;white-space:pre-wrap";
                appendDiffSpans(inlineBox, ops, "inline");
                card.appendChild(inlineBox);
            }

            stack.appendChild(card);
        });
        root.appendChild(stack);
    }

    window.ST_POLISH_DIFF = {
        render: function (items, ctx) {
            state.items = Array.isArray(items) ? items.map(function (x) { return Object.assign({}, x); }) : [];
            state.ctx = ctx || {};
            renderPanel();
        },
        clear: function () {
            state.items = [];
            renderPanel();
        },
        getLockedIndices: getLockedIndices,
        getMergedText: getMergedText,
        rerender: renderPanel
    };

    window.addEventListener("st:langchange", renderPanel);
})();
