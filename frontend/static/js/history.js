// Local per-account History page (/history).
(function () {
    var filter = "all";
    var query = "";

    function lang() {
        var sel = document.getElementById("lang-select");
        if (sel && (sel.value === "zh" || sel.value === "en")) return sel.value;
        return (window.ST_I18N && window.ST_I18N.getLang()) || "en";
    }

    function el(tag, cls, text) {
        var e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text != null) e.textContent = text;
        return e;
    }

    function fmtTime(ts, zh) {
        try {
            return new Date(ts).toLocaleString(zh ? "zh-CN" : "en-US", {
                month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"
            });
        } catch (e) {
            return String(ts || "");
        }
    }

    function typeLabel(type, zh) {
        if (type === "detect") return zh ? "AI 检测" : "Detect";
        if (type === "polish") return zh ? "降 AI 改写" : "Polish";
        if (type === "plagiarism") return zh ? "学术查重" : "Plagiarism";
        return type;
    }

    function statusLabel(status, zh) {
        if (status === "in_progress") return zh ? "进行中" : "In Progress";
        if (status === "stopped") return zh ? "已停止" : "Stopped";
        if (status === "failed") return zh ? "失败" : "Failed";
        return zh ? "已完成" : "Completed";
    }

    function copyText(text, btn, zh) {
        var orig = btn.textContent;
        function done() {
            btn.textContent = zh ? "已复制 ✓" : "Copied ✓";
            setTimeout(function () { btn.textContent = orig; }, 1600);
        }
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(done, fallback);
        } else {
            fallback();
        }
        function fallback() {
            var ta = document.createElement("textarea");
            ta.value = text;
            ta.style.cssText = "position:fixed;left:-9999px;top:0";
            document.body.appendChild(ta);
            ta.select();
            try { document.execCommand("copy"); } catch (e) {}
            document.body.removeChild(ta);
            done();
        }
    }

    function render() {
        var guest = document.getElementById("history-guest");
        var authed = document.getElementById("history-authed");
        var empty = document.getElementById("history-empty");
        var listEl = document.getElementById("history-list");
        if (!guest || !authed || !listEl) return;

        var enabled = window.ST_HISTORY && window.ST_HISTORY.isEnabled();
        guest.hidden = enabled;
        authed.hidden = !enabled;
        if (!enabled) return;

        var zh = lang() === "zh";
        var syncBadge = document.getElementById("history-sync-badge");
        if (syncBadge && window.ST_HISTORY && window.ST_HISTORY.getSyncState) {
            var st = window.ST_HISTORY.getSyncState();
            if (st.state === "syncing") {
                syncBadge.textContent = zh ? "双端同步中…" : "Syncing…";
            } else if (st.state === "synced") {
                syncBadge.textContent = zh ? "已双端全量同步 ✓" : "Cloud + Local Synced ✓";
            } else if (st.state === "error") {
                syncBadge.textContent = zh ? "同步待重试（本机已保存）" : "Sync Pending (Saved Locally)";
            } else {
                syncBadge.textContent = zh ? "本机存储" : "Local";
            }
        }
        document.querySelectorAll("#history-filters [data-filter]").forEach(function (b) {
            var active = b.getAttribute("data-filter") === filter;
            b.className = "st-btn st-btn--sm " + (active ? "st-btn--primary" : "st-btn--secondary");
        });

        var items = window.ST_HISTORY.list(filter);
        var q = query.trim().toLowerCase();
        if (q) {
            items = items.filter(function (it) {
                var hay = [it.title, it.excerpt, it.inputText, it.outputText].join(" ").toLowerCase();
                return hay.indexOf(q) >= 0;
            });
        }

        listEl.textContent = "";
        empty.hidden = items.length > 0;
        if (!items.length) return;

        items.forEach(function (it) {
            var card = el("article", "st-panel");
            card.style.cssText = "padding:16px 18px;border-radius:var(--radius-lg);display:grid;gap:10px";

            var head = el("div", "st-inline-row");
            head.style.cssText = "justify-content:space-between;flex-wrap:wrap;gap:8px;align-items:center";

            var left = el("div", "st-inline-row");
            left.style.cssText = "flex-wrap:wrap;gap:8px;align-items:center";
            left.appendChild(el("span", "polish-card__badge", typeLabel(it.type, zh)));
            var stBadge = el("span", "polish-card__badge", statusLabel(it.status, zh) + (it.status === "in_progress" && it.pct != null ? " · " + Math.round(it.pct) + "%" : ""));
            left.appendChild(stBadge);
            if (it.type === "polish" && (it.scoreBefore != null || it.scoreAfter != null)) {
                var sc = (it.scoreBefore != null ? it.scoreBefore : "—") + " → " + (it.scoreAfter != null ? it.scoreAfter : "—");
                left.appendChild(el("span", "st-prog__chip", (zh ? "AI 分：" : "AI Score: ") + sc));
            } else if (it.type === "detect" && it.scoreAfter != null) {
                left.appendChild(el("span", "st-prog__chip", (zh ? "AI 分：" : "AI Score: ") + it.scoreAfter + (it.meta && it.meta.verdict ? " · " + it.meta.verdict : "")));
            } else if (it.type === "plagiarism" && it.similarity != null) {
                left.appendChild(el("span", "st-prog__chip", (zh ? "相似度：" : "Similarity: ") + it.similarity + "%"));
            }
            head.appendChild(left);
            head.appendChild(el("span", "st-prog__clock", fmtTime(it.updatedAt || it.createdAt, zh)));
            card.appendChild(head);

            var excerpt = el("p", null, it.excerpt || (zh ? "（无文本摘要）" : "(No excerpt)"));
            excerpt.style.cssText = "margin:0;font-size:13.5px;line-height:1.55;color:var(--text-muted)";
            card.appendChild(excerpt);

            var details = document.createElement("details");
            var sum = el("summary", null, zh ? "展开完整文本与结果" : "View full text & result");
            sum.style.cssText = "cursor:pointer;font-size:12.5px;color:var(--text-muted)";
            details.appendChild(sum);
            if (it.inputText) {
                var preIn = el("pre", "docs-code");
                preIn.style.cssText = "white-space:pre-wrap;word-break:break-word;max-height:220px;overflow:auto;margin:8px 0 0";
                preIn.textContent = it.inputText;
                details.appendChild(preIn);
            }
            if (it.outputText) {
                var preOut = el("pre", "docs-code");
                preOut.style.cssText = "white-space:pre-wrap;word-break:break-word;max-height:220px;overflow:auto;margin:8px 0 0;border-color:var(--brand)";
                preOut.textContent = it.outputText;
                details.appendChild(preOut);
            }
            card.appendChild(details);

            var actions = el("div", "st-inline-row");
            actions.style.cssText = "flex-wrap:wrap;gap:8px;justify-content:flex-end";
            if (it.outputText || it.inputText) {
                var cpBtn = el("button", "st-btn st-btn--secondary st-btn--sm", it.outputText ? (zh ? "复制结果" : "Copy Result") : (zh ? "复制原文" : "Copy Text"));
                cpBtn.type = "button";
                cpBtn.addEventListener("click", function () { copyText(it.outputText || it.inputText, cpBtn, zh); });
                actions.appendChild(cpBtn);
            }
            if (it.inputText || it.outputText) {
                var polBtn = el("button", "st-btn st-btn--primary st-btn--sm", zh ? "恢复到润色工作台 →" : "Restore to Polish →");
                polBtn.type = "button";
                polBtn.addEventListener("click", function () {
                    try {
                        sessionStorage.setItem("sloptotal:polish_restore", JSON.stringify({
                            inputText: it.inputText || "",
                            outputText: it.outputText || "",
                            scoreBefore: it.scoreBefore,
                            scoreAfter: it.scoreAfter
                        }));
                    } catch (e) {}
                    location.href = "/polish";
                });
                actions.appendChild(polBtn);
            }
            if (it.url && it.type !== "polish") {
                var openA = el("a", "st-btn st-btn--secondary st-btn--sm", zh ? "打开报告" : "Open Report");
                openA.href = it.url;
                actions.appendChild(openA);
            }
            var delBtn = el("button", "st-btn st-btn--ghost st-btn--sm", zh ? "删除" : "Delete");
            delBtn.type = "button";
            delBtn.addEventListener("click", function () {
                window.ST_HISTORY.remove(it.id);
                render();
            });
            actions.appendChild(delBtn);
            card.appendChild(actions);

            listEl.appendChild(card);
        });
    }

    document.addEventListener("DOMContentLoaded", function () {
        var signinBtn = document.getElementById("history-signin-btn");
        if (signinBtn) {
            signinBtn.addEventListener("click", function () {
                if (window.ST_COMPUTE && window.ST_COMPUTE.openAccountDialog) window.ST_COMPUTE.openAccountDialog();
            });
        }
        var filters = document.getElementById("history-filters");
        if (filters) {
            filters.addEventListener("click", function (e) {
                var btn = e.target && e.target.closest ? e.target.closest("[data-filter]") : null;
                if (!btn) return;
                filter = btn.getAttribute("data-filter") || "all";
                render();
            });
        }
        var search = document.getElementById("history-search");
        if (search) {
            search.addEventListener("input", function () {
                query = search.value || "";
                render();
            });
        }
        var expBtn = document.getElementById("history-export-btn");
        if (expBtn) {
            expBtn.addEventListener("click", function () {
                if (!window.ST_HISTORY) return;
                var blob = new Blob([window.ST_HISTORY.exportJson()], { type: "application/json;charset=utf-8" });
                var a = document.createElement("a");
                a.href = URL.createObjectURL(blob);
                a.download = "sloptotal-history-" + (window.ST_HISTORY.username() || "user") + ".json";
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
            });
        }
        var clrBtn = document.getElementById("history-clear-btn");
        if (clrBtn) {
            clrBtn.addEventListener("click", function () {
                var zh = lang() === "zh";
                if (confirm(zh ? "确定清空当前账号在云端与本机的全部历史记录吗？" : "Clear all cloud and local history for this account?")) {
                    window.ST_HISTORY.clear();
                    render();
                }
            });
        }
        var syncBtn = document.getElementById("history-sync-btn");
        if (syncBtn) {
            syncBtn.addEventListener("click", function () {
                if (window.ST_HISTORY && window.ST_HISTORY.sync) {
                    window.ST_HISTORY.sync().then(render);
                }
            });
        }
        if (window.ST_HISTORY && window.ST_HISTORY.isEnabled && window.ST_HISTORY.isEnabled() && window.ST_HISTORY.sync) {
            window.ST_HISTORY.sync().then(render);
        }
        render();
    });

    window.addEventListener("st:computechange", render);
    window.addEventListener("st:authchange", render);
    window.addEventListener("st:historychange", render);
    window.addEventListener("st:langchange", render);
})();
