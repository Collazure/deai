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
    var promptOs = "windows";

    var ROUTES = {
        direct:    { en: "Direct link", zh: "本站直链", cls: "st-btn--primary" },
        cloudreve: { en: "Cloud Drive", zh: "Cloud Drive", cls: "st-btn--primary" },
        gdrive:    { en: "Google Drive", zh: "Google Drive（需境外网络）", cls: "st-btn--secondary" },
        github:    { en: "GitHub", zh: "GitHub", cls: "st-btn--secondary" }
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
        var wrap = el("span", "dl-route-item");
        wrap.appendChild(a);
        var hint = [];
        if (src.code) hint.push((zh ? "提取码 " : "Code ") + src.code);
        if (src.path) hint.push((zh ? "进入 " : "open ") + src.path);
        var n = pick(src, "note", zh);
        if (n) hint.push(n);
        if (hint.length) wrap.appendChild(el("span", "dl-route-hint", hint.join(" · ")));
        return wrap;
    }

    function packageCard(pkg, zh, step) {
        var card = el("div", "st-panel");
        card.style.cssText = "padding:16px 18px;border-radius:var(--radius-lg);height:100%;display:flex;flex-direction:column;gap:8px;" +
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

        var row = el("div", "dl-routes-row");
        (pkg.sources || []).forEach(function (s) {
            if (s && s.url && s.type !== "baidu") row.appendChild(sourceButton(s, zh));
        });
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

    function copyText(text, btn, zh) {
        var orig = btn.textContent;
        function done() {
            btn.textContent = zh ? "已复制 ✓" : "Copied ✓";
            setTimeout(function () { btn.textContent = orig; }, 2000);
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

    function makeAgentPrompt(os, zh) {
        var isWin = os === "windows";
        var isLinux = os === "ubuntu";
        if (zh) {
            var osLine = isWin
                ? "当前系统：Windows 10/11（PowerShell）。下载 https://sloptotal.m3m3.net/static/backend-archives/20261230/SlopTotal-Backend-Windows-20261230.zip 解压并展平目录后运行 powershell -ExecutionPolicy Bypass -File .\\install.ps1 -DownloadModel（会自动用 curl.exe 断点续传下载 5.4 GB 的 sloptotal-deai-v8_1-gemma2-9b-q4_k_m.gguf 并导入 Ollama 为 sloptotal-deai-v8），同时写入用户环境变量 SLOPTOTAL_HOME / SLOPTOTAL_LOCAL_URL / PATH。"
                : isLinux
                    ? "当前系统：Ubuntu / Linux。下载 https://sloptotal.m3m3.net/static/backend-archives/20261230/SlopTotal-Backend-Ubuntu-20261230.tar.gz 解压后运行 bash install.sh --download-model --engine-models --service（无需 sudo，自动下载 5.4 GB 的 v8_1 GGUF 并导入 Ollama 为 sloptotal-deai-v8），并写入 SLOPTOTAL_HOME / PATH。"
                    : "请先自动检测当前操作系统（Windows / Linux）与 NVIDIA 显存，再按对应平台下载安装最新 20261230 后端与 5.4 GB 的 sloptotal-deai-v8_1-gemma2-9b-q4_k_m.gguf，配置 SLOPTOTAL_HOME / PATH。";
            return [
                "请帮我一键部署并连接 SlopTotal 本地 GPU 后端（无浏览器命令行模式）：",
                "1. 先拉取并阅读官方 Agent Skill：https://sloptotal.m3m3.net/static/skills/SKILL.md（完整包：https://sloptotal.m3m3.net/static/skills/sloptotal-backend-skill.zip ，首次部署请按需阅读包内 references/DEPLOY.md）。",
                "2. " + osLine,
                "3. 启动本地守护端（127.0.0.1:8090），运行 python st_cli.py status 确认 launcher=online、polish_model=sloptotal-deai-v8、version=2026.12.30.4。",
                "4. 完成后告诉我部署目录与可用状态，随时等待我发文件进行检测（analyze）或降 AI 改写（polish）。"
            ].join("\n");
        }
        var osLineEn = isWin
            ? "OS: Windows 10/11 (PowerShell). Download https://sloptotal.m3m3.net/static/backend-archives/20261230/SlopTotal-Backend-Windows-20261230.zip, extract and flatten the folder, run powershell -ExecutionPolicy Bypass -File .\\install.ps1 -DownloadModel (uses curl.exe resumable download for the 5.4 GB sloptotal-deai-v8_1-gemma2-9b-q4_k_m.gguf and registers sloptotal-deai-v8 in Ollama), and persist SLOPTOTAL_HOME / SLOPTOTAL_LOCAL_URL / PATH."
            : isLinux
                ? "OS: Ubuntu / Linux. Download https://sloptotal.m3m3.net/static/backend-archives/20261230/SlopTotal-Backend-Ubuntu-20261230.tar.gz, extract it, run bash install.sh --download-model --engine-models --service (no sudo; fetches the 5.4 GB v8_1 GGUF and creates sloptotal-deai-v8 in Ollama), and add SLOPTOTAL_HOME / PATH."
                : "Auto-detect my OS (Windows / Linux) and NVIDIA VRAM, then install the matching 20261230 backend package + 5.4 GB sloptotal-deai-v8_1-gemma2-9b-q4_k_m.gguf and configure SLOPTOTAL_HOME / PATH.";
        return [
            "Please set up and connect the SlopTotal Local GPU backend headlessly on my machine:",
            "1. Fetch and read the official Agent Skill: https://sloptotal.m3m3.net/static/skills/SKILL.md (bundle: https://sloptotal.m3m3.net/static/skills/sloptotal-backend-skill.zip; read references/DEPLOY.md on demand for first-time setup).",
            "2. " + osLineEn,
            "3. Start the launcher (127.0.0.1:8090) and verify via `python st_cli.py status` that launcher=online, polish_model=sloptotal-deai-v8, version=2026.12.30.4.",
            "4. Report the install folder and readiness so I can send files for `analyze` or `polish` right away."
        ].join("\n");
    }

    function renderSkillsTab(host, zh) {
        var grid = el("div", "dl-grid-2");
        var promptCard = el("div", "st-panel");
        promptCard.style.cssText = "padding:16px 18px;border-radius:var(--radius-lg);border:1px solid var(--brand);box-shadow:0 0 0 4px var(--brand-soft);height:100%;display:flex;flex-direction:column;gap:8px";
        promptCard.appendChild(el("h3", null, zh ? "一键甩给 AI Agent（复制 Prompt 自动安装与运行）" : "1-Click Agent Prompt (Copy & Paste to Auto-Install & Run)"));
        promptCard.appendChild(el("p", null, zh
            ? "把下方指令直接粘贴给任意本地 AI Agent（Antigravity / Claude Code / Cursor / Codex 等），Agent 会自动拉取 Skill、安装 20261230 后端与 5.4 GB v8_1 改写模型、写好环境变量并启动服务。"
            : "Paste the prompt below into any local AI agent (Antigravity, Claude Code, Cursor, Codex, etc.). It will fetch the skill, install the 20261230 backend + 5.4 GB v8_1 model, configure PATH/env vars, and start the launcher."));

        var osRow = el("div", "st-inline-row");
        osRow.style.cssText = "flex-wrap:wrap;gap:8px;margin:4px 0";
        var pre = el("pre", "docs-code");
        pre.style.cssText = "white-space:pre-wrap;word-break:break-word;margin:4px 0 0;max-width:100%;overflow-x:auto;flex:1";
        var code = el("code", null, makeAgentPrompt(promptOs, zh));
        pre.appendChild(code);

        var copyBtn = el("button", "st-btn st-btn--primary st-btn--sm", zh ? "一键复制 Agent 指令" : "Copy Agent Prompt");
        copyBtn.type = "button";
        copyBtn.addEventListener("click", function () { copyText(makeAgentPrompt(promptOs, zh), copyBtn, zh); });

        [["windows", "Windows"], ["ubuntu", "Ubuntu / Linux"], ["auto", zh ? "自动识别" : "Auto-detect"]].forEach(function (pair) {
            var b = el("button", "st-btn st-btn--sm " + (promptOs === pair[0] ? "st-btn--primary" : "st-btn--secondary"), pair[1]);
            b.type = "button";
            b.addEventListener("click", function () {
                promptOs = pair[0];
                render();
            });
            osRow.appendChild(b);
        });
        osRow.appendChild(copyBtn);
        promptCard.appendChild(osRow);
        promptCard.appendChild(pre);
        grid.appendChild(promptCard);

        var box = el("div", "st-panel");
        box.style.cssText = "padding:16px 18px;border-radius:var(--radius-lg);height:100%;display:flex;flex-direction:column;gap:8px";
        box.appendChild(el("h3", null, zh ? "SlopTotal Agent Skill（命令行 / 无浏览器自动调用）" : "SlopTotal Agent Skill (CLI / Headless Control)"));
        box.appendChild(el("p", null, zh
            ? "让 AI Agent 直接在终端通过 st_cli.py / HTTP API 完成状态检查、增量更新、文本检测与论文降 AI 改写；内含按需调用的 references/DEPLOY.md 部署子指引（常规运行不读取），支持 Windows PowerShell 与 Linux。"
            : "Let AI agents run status, incremental updates, detection, and de-AI polishing via st_cli.py / HTTP API without a browser. Includes an on-demand references/DEPLOY.md sub-guide (skipped during routine runs) for both Windows PowerShell and Linux."));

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
            zh ? "references/DEPLOY.md — 按需部署子指引（Windows PowerShell 自动展平 + curl.exe 续传 / Linux 免 sudo）" : "references/DEPLOY.md — On-demand auto-deployment (Windows PowerShell auto-flatten + curl.exe / Linux no-sudo)",
            zh ? "st_cli.py — 零依赖 Python CLI，可直接命令行或被 Agent 调用" : "st_cli.py — Zero-dependency Python CLI for terminal & agent automation",
            zh ? "AGENTS.md — 后端目录 Agent 入口说明" : "AGENTS.md — Backend folder agent entry guide"
        ].forEach(function (t) { ul.appendChild(el("li", null, t)); });
        box.appendChild(ul);
        grid.appendChild(box);
        host.appendChild(grid);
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
        var pkgs = (ed.packages || []).filter(function (p) { return p && p.id !== "win-portable" && p.id !== "ubuntu-portable"; });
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
            ? "首选本站直链或 Cloud Drive：国内直连、无需登录。下载完成后按下方第 3 步安装。"
            : "Direct link or Cloud Drive are the fastest routes with no sign-in. Then follow step 3 below."));
        var aiRow = el("div", "st-inline-row");
        aiRow.style.cssText = "flex-wrap:wrap;gap:10px;margin-top:10px;align-items:center";
        var aiBtn = el("button", "st-btn st-btn--secondary", zh ? "一键复制 Agent 部署指令（自动完成安装）" : "Copy 1-Click Agent Prompt (Auto-Install)");
        aiBtn.type = "button";
        aiBtn.addEventListener("click", function () { copyText(makeAgentPrompt(current, zh), aiBtn, zh); });
        aiRow.appendChild(aiBtn);
        aiRow.appendChild(muted(zh ? "粘贴给 Antigravity / Claude Code / Cursor 即可全自动完成" : "Paste into Antigravity / Claude Code / Cursor to automate everything"));
        box.appendChild(aiRow);
        host.appendChild(box);

        var reqGrid = el("div", "dl-grid-2");
        required.forEach(function (p, i) { reqGrid.appendChild(packageCard(p, zh, i + 1)); });
        host.appendChild(reqGrid);

        if (alts.length) {
            var altHead = el("h3", null, zh ? "其他选择（可选）" : "Alternatives (optional)");
            altHead.style.marginTop = "8px";
            host.appendChild(altHead);
            alts.forEach(function (p) { host.appendChild(packageCard(p, zh)); });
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
