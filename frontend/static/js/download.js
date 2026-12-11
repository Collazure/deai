// Download page: OS tabs + per-version packages, rendered from the volatile manifest.
// The manifest lives on the server (/static/downloads/manifest.json) and is NOT in git,
// so share links, files and checksums can change without touching the repository.
//
// manifest.editions = { "<os>": { label_en, label_zh, packages: [ {
//     id, title_en, title_zh, desc_en, desc_zh, recommended, badge_en, badge_zh,
//     role: "required" (part of the download checklist, shown in order) | "alternative",
//     sources: [ { type: direct|cloudreve|gdrive|baidu|github, url, code?, path?, note_en?, note_zh? } ],
//     files:   [ { name, size, sha256 } ] } ], alt_none_en?, alt_none_zh? } }
// Every OS tab renders the same layout: checklist -> required cards (step 1, 2, ...) -> alternatives.
(function () {
    var OS_KEY = "sloptotal:download_os";
    var manifest = null;
    var current = null;

    var ROUTES = {
        direct:    { en: "Direct link", zh: "本站直链", cls: "st-btn--primary" },
        cloudreve: { en: "Cloud Drive", zh: "Cloud Drive", cls: "st-btn--primary" },
        gdrive:    { en: "Google Drive", zh: "Google Drive（需境外网络）", cls: "st-btn--secondary" },
        baidu:     { en: "Baidu Netdisk", zh: "百度网盘", cls: "st-btn--secondary" },
        github:    { en: "GitHub", zh: "GitHub", cls: "st-btn--ghost" }
    };

    function lang() {
        return (window.ST_I18N && window.ST_I18N.getLang()) || "en";
    }

    function pick(obj, key, zh) {
        if (!obj) return "";
        return (zh ? obj[key + "_zh"] : obj[key + "_en"]) || obj[key + "_en"] || obj[key + "_zh"] || "";
    }

    function fmtSize(bytes) {
        if (!bytes) return "";
        if (bytes < 1048576) return Math.max(1, Math.round(bytes / 1024)) + " KB";
        if (bytes < 1073741824) return (bytes / 1048576).toFixed(1) + " MB";
        return (bytes / 1073741824).toFixed(2) + " GB";
    }

    function el(tag, cls, text) {
        var e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text != null) e.textContent = text;
        return e;
    }

    function muted(text) {
        var s = el("span", null, text);
        s.style.cssText = "font-size:12px;opacity:.7;line-height:1.4";
        return s;
    }

    function detectOs(editions) {
        // ?os=windows|ubuntu wins (shareable links), then the saved choice, then the UA.
        try {
            var q = new URLSearchParams(location.search).get("os");
            if (q && editions[q]) return q;
        } catch (e) {}
        try {
            var saved = localStorage.getItem(OS_KEY);
            if (saved && editions[saved]) return saved;
        } catch (e) {}
        var ua = (navigator.userAgent || "") + " " + (navigator.platform || "");
        var guess = /Linux|X11/i.test(ua) && !/Android/i.test(ua) ? "ubuntu" : "windows";
        return editions[guess] ? guess : Object.keys(editions)[0];
    }

    function showOsArticles(os) {
        document.querySelectorAll("[data-os]").forEach(function (a) {
            a.hidden = a.getAttribute("data-os") !== os;
        });
    }

    function renderTabs(editions, zh) {
        var tabs = document.getElementById("os-tabs");
        if (!tabs) return;
        tabs.textContent = "";
        Object.keys(editions).forEach(function (os) {
            var b = el("button", "st-btn " + (os === current ? "st-btn--primary" : "st-btn--ghost"), pick(editions[os], "label", zh) || os);
            b.type = "button";
            b.setAttribute("role", "tab");
            b.setAttribute("aria-selected", os === current ? "true" : "false");
            b.addEventListener("click", function () {
                current = os;
                try { localStorage.setItem(OS_KEY, os); } catch (e) {}
                render();
            });
            tabs.appendChild(b);
        });
    }

    function sourceButton(src, zh) {
        var meta = ROUTES[src.type] || { en: src.type, zh: src.type, cls: "st-btn--secondary" };
        var a = el("a", "st-btn " + meta.cls, (zh ? meta.zh : meta.en) + (src.type === "direct" ? " ↓" : " →"));
        a.href = src.url;
        if (src.type === "direct") {
            a.setAttribute("download", "");
        } else {
            a.target = "_blank";
            a.rel = "noopener";
        }
        var wrap = el("span", null);
        wrap.style.cssText = "display:inline-flex;flex-direction:column;gap:2px";
        wrap.appendChild(a);
        var hint = [];
        if (src.code) hint.push((zh ? "提取码 " : "Code ") + src.code);
        if (src.path) hint.push((zh ? "进入 " : "open ") + src.path);
        var n = pick(src, "note", zh);
        if (n) hint.push(n);
        if (hint.length) wrap.appendChild(muted(hint.join(" · ")));
        return wrap;
    }

    function packageCard(pkg, zh, step) {
        var card = el("div", "st-panel");
        card.style.cssText = "padding:16px 18px;border-radius:var(--radius-lg);" +
            (pkg.recommended ? "border:1px solid var(--brand);box-shadow:0 0 0 4px var(--brand-soft);" : "");

        var head = el("div");
        head.style.cssText = "display:flex;flex-wrap:wrap;align-items:baseline;gap:10px";
        if (step) head.appendChild(el("span", "polish-card__badge", zh ? "第 " + step + " 步 · 必需" : "Step " + step + " · required"));
        head.appendChild(el("h3", null, pick(pkg, "title", zh)));
        var total = (pkg.files || []).reduce(function (s, f) { return s + (f.size || 0); }, 0);
        if (total) head.appendChild(muted(fmtSize(total)));
        var badge = pick(pkg, "badge", zh);
        if (badge) head.appendChild(el("span", "polish-card__badge", badge));
        card.appendChild(head);

        var desc = pick(pkg, "desc", zh);
        if (desc) card.appendChild(el("p", null, desc));

        var row = el("div", "st-inline-row");
        row.style.cssText = "flex-wrap:wrap;gap:12px;align-items:flex-start;margin:10px 0";
        (pkg.sources || []).forEach(function (s) { if (s && s.url) row.appendChild(sourceButton(s, zh)); });
        card.appendChild(row);

        var files = pkg.files || [];
        if (files.length) {
            var table = el("table", "docs-table");
            var hr = el("tr");
            [zh ? "文件" : "File", zh ? "大小" : "Size", "SHA256"].forEach(function (t) { hr.appendChild(el("th", null, t)); });
            var thead = el("thead"); thead.appendChild(hr); table.appendChild(thead);
            var tbody = el("tbody");
            files.forEach(function (f) {
                var tr = el("tr");
                var c1 = el("td"); c1.appendChild(el("code", null, f.name)); tr.appendChild(c1);
                tr.appendChild(el("td", null, fmtSize(f.size)));
                var c3 = el("td"); var code = el("code", null, String(f.sha256 || "").slice(0, 16) + (f.sha256 ? "…" : ""));
                code.title = f.sha256 || ""; c3.appendChild(code); tr.appendChild(c3);
                tbody.appendChild(tr);
            });
            table.appendChild(tbody);
            var scroll = el("div");
            scroll.style.cssText = "overflow-x:auto;max-width:100%";
            scroll.appendChild(table);
            card.appendChild(scroll);
        }
        return card;
    }

    function renderSkillsTab(host, zh) {
        var box = el("div", "st-panel");
        box.style.cssText = "padding:16px 18px;border-radius:var(--radius-lg);border:1px solid var(--brand);box-shadow:0 0 0 4px var(--brand-soft)";
        box.appendChild(el("h3", null, zh ? "SlopTotal Agent Skill（命令行 / 无浏览器自动调用）" : "SlopTotal Agent Skill (CLI / Headless Control)"));
        box.appendChild(el("p", null, zh
            ? "让 AI Agent 直接在终端通过 st_cli.py / HTTP API 完成状态检查、增量更新、文本检测与论文降 AI 改写；内含按需调用的 references/DEPLOY.md 部署子指引（常规运行不读取），未安装后端时可自动识别系统、拉取安装并写入环境变量。"
            : "Let AI agents run status, incremental updates, detection, and de-AI polishing via st_cli.py / HTTP API without a browser. Includes an on-demand references/DEPLOY.md sub-guide (skipped during routine runs) to auto-detect OS, install the backend, and configure environment variables."));

        var row = el("div", "st-inline-row");
        row.style.cssText = "flex-wrap:wrap;gap:12px;margin:12px 0 6px";
        var zipBtn = el("a", "st-btn st-btn--primary", zh ? "下载 Skill 完整包 (.zip) ↓" : "Download Skill Bundle (.zip) ↓");
        zipBtn.href = "/static/skills/sloptotal-backend-skill.zip";
        zipBtn.setAttribute("download", "sloptotal-backend-skill.zip");
        var mdBtn = el("a", "st-btn st-btn--secondary", zh ? "单独下载 SKILL.md ↓" : "Download SKILL.md ↓");
        mdBtn.href = "/static/skills/SKILL.md";
        mdBtn.setAttribute("download", "SKILL.md");
        row.appendChild(zipBtn);
        row.appendChild(mdBtn);
        box.appendChild(row);

        var ul = el("ul");
        ul.style.cssText = "margin:8px 0 0 1.2em;font-size:13px";
        [
            zh ? "SKILL.md — 常规运行指令（status / update / analyze / polish）" : "SKILL.md — Routine operations (status / update / analyze / polish)",
            zh ? "references/DEPLOY.md — 按需部署子指引（自动识别系统、拉包安装、写入 PATH）" : "references/DEPLOY.md — On-demand auto-deployment & env setup sub-guide",
            zh ? "st_cli.py — 零依赖 Python CLI，可直接命令行或被 Agent 调用" : "st_cli.py — Zero-dependency Python CLI for terminal & agent automation",
            zh ? "AGENTS.md — 后端目录 Agent 入口说明" : "AGENTS.md — Backend folder agent entry guide"
        ].forEach(function (t) { ul.appendChild(el("li", null, t)); });
        box.appendChild(ul);
        host.appendChild(box);
    }

    function render() {
        var host = document.getElementById("edition-body");
        if (!host) return;
        var zh = lang() === "zh";
        host.textContent = "";
        var editions = manifest && manifest.editions ? Object.assign({}, manifest.editions) : {};
        editions.skills = editions.skills || {
            label_en: "Skills (Agent)",
            label_zh: "Skills（Agent）",
            is_skill_tab: true
        };
        if (!Object.keys(editions).length) {
            host.appendChild(el("p", "docs-note", zh ? "下载信息暂不可用。" : "Download info unavailable."));
            return;
        }
        if (!current || !editions[current]) current = detectOs(editions);
        renderTabs(editions, zh);
        showOsArticles(current);

        var ed = editions[current];
        if (ed && ed.is_skill_tab) {
            renderSkillsTab(host, zh);
            return;
        }
        var lead = pick(ed, "lead", zh);
        if (lead) host.appendChild(el("p", null, lead));
        var pkgs = ed.packages || [];
        var required = pkgs.filter(function (p) { return p.role === "required"; });
        var alts = pkgs.filter(function (p) { return p.role !== "required"; });

        // Checklist: exactly what to download for this OS.
        var box = el("div", "st-panel");
        box.style.cssText = "padding:14px 18px;border-radius:var(--radius-lg);border:1px solid var(--brand);box-shadow:0 0 0 4px var(--brand-soft)";
        box.appendChild(el("strong", null, zh
            ? "你只需要下载这 " + required.length + " 个文件："
            : "You only need these " + required.length + " files:"));
        var ol = el("ol");
        ol.style.cssText = "margin:8px 0 6px 1.2em";
        required.forEach(function (p) {
            var total = (p.files || []).reduce(function (t, f) { return t + (f.size || 0); }, 0);
            var li = el("li", null, pick(p, "title", zh) + (total ? " · " + fmtSize(total) : ""));
            ol.appendChild(li);
        });
        box.appendChild(ol);
        box.appendChild(muted(zh
            ? "首选 Cloud Drive：国内直连最快、无需登录。下载完成后按下方第 3 步安装。"
            : "Cloud Drive is the primary route: fastest from mainland China, no sign-in. Then follow step 3 below."));
        host.appendChild(box);

        required.forEach(function (p, i) { host.appendChild(packageCard(p, zh, i + 1)); });

        var altHead = el("h3", null, zh ? "其他选择（可选）" : "Alternatives (optional)");
        altHead.style.marginTop = "8px";
        host.appendChild(altHead);
        if (alts.length) {
            alts.forEach(function (p) { host.appendChild(packageCard(p, zh)); });
        } else {
            host.appendChild(el("p", "docs-note", pick(ed, "alt_none", zh) || (zh ? "暂无。" : "None.")));
        }
        if (manifest.updated) host.appendChild(el("p", "docs-note", (zh ? "更新于 " : "Updated ") + manifest.updated));
    }

    function load() {
        var section = document.getElementById("editions");
        if (!section) return;
        fetch(section.getAttribute("data-manifest"), { cache: "no-store" })
            .then(function (r) {
                if (!r.ok) throw new Error(String(r.status));
                return r.json();
            })
            .then(function (m) { manifest = m; render(); })
            .catch(function () { manifest = null; render(); });
    }

    document.addEventListener("DOMContentLoaded", load);
    window.addEventListener("st:langchange", render);
})();
