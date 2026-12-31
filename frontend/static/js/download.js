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
    var promptOs = "auto";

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
            var skillCmd = isWin
                ? "PowerShell：New-Item -ItemType Directory -Force \"$env:USERPROFILE\\.agents\\skills\" | Out-Null; curl.exe -fL https://sloptotal.m3m3.net/static/skills/sloptotal-backend-skill.zip -o \"$env:TEMP\\sloptotal-skill.zip\"; Expand-Archive -Path \"$env:TEMP\\sloptotal-skill.zip\" -DestinationPath \"$env:USERPROFILE\\.agents\\skills\" -Force"
                : isLinux
                    ? "Bash：mkdir -p ~/.agents/skills && curl -fL https://sloptotal.m3m3.net/static/skills/sloptotal-backend-skill.zip -o /tmp/sloptotal-skill.zip && unzip -o /tmp/sloptotal-skill.zip -d ~/.agents/skills/"
                    : "自动识别系统并安装 Skill：Windows 用 PowerShell（curl.exe + Expand-Archive 解压到 %USERPROFILE%\\.agents\\skills\\）；Linux 用 curl + unzip 解压到 ~/.agents/skills/，包地址：https://sloptotal.m3m3.net/static/skills/sloptotal-backend-skill.zip";
            var deployLine = isWin
                ? "按 Windows 流程下载 https://sloptotal.m3m3.net/static/backend-archives/20261230/SlopTotal-Backend-Windows-20261230.zip，解压并展平目录后执行 powershell -ExecutionPolicy Bypass -File .\\install.ps1 -DownloadModel（自动断点续传下载 5.4 GB 的 sloptotal-deai-v8_1-gemma2-9b-q4_k_m.gguf 并导入 Ollama 为 sloptotal-deai-v8），写入用户环境变量 SLOPTOTAL_HOME / SLOPTOTAL_LOCAL_URL / PATH 并启动 127.0.0.1:8090。"
                : isLinux
                    ? "按 Ubuntu/Linux 流程下载 https://sloptotal.m3m3.net/static/backend-archives/20261230/SlopTotal-Backend-Ubuntu-20261230.tar.gz，解压后运行 bash install.sh --download-model --engine-models --service（无需 sudo，自动下载 5.4 GB 的 v8_1 GGUF 并导入 Ollama 为 sloptotal-deai-v8），写入 SLOPTOTAL_HOME / PATH 并启动 127.0.0.1:8090。"
                    : "根据操作系统与 NVIDIA 显存，按 references/DEPLOY.md 自动下载对应 20261230 后端包与 5.4 GB 的 sloptotal-deai-v8_1-gemma2-9b-q4_k_m.gguf，导入 Ollama 为 sloptotal-deai-v8，配置 SLOPTOTAL_HOME / PATH 并启动 127.0.0.1:8090。";
            return [
                "请帮我全自动完成 SlopTotal Skill 安装、本地 GPU 后端部署，并接管后续所有后端操作（全程无需打开浏览器）：",
                "【第 1 步：下载并安装官方 Skill】",
                skillCmd,
                "【第 2 步：阅读 Skill 并自动部署后端】",
                "先阅读刚安装的 sloptotal-backend/SKILL.md 与 sloptotal-backend/references/DEPLOY.md；" + deployLine,
                "【第 3 步：自检确认就绪】",
                "运行 python st_cli.py status（Linux 用 python3），确认 launcher=online、polish_model=sloptotal-deai-v8、version >= 2026.12.31.1。",
                "【第 4 步：接管日常后端操作（含 DOCX 与 MCP）】",
                "部署完成后向我汇报安装目录、显卡识别档位与服务状态。之后只要我发给你论文（含 .docx 原格式排版）/文本或指令（如「检测 AI 分」「降 AI 改写」「查重」「更新后端」「释放显存」），请你直接按 SKILL.md 调用 st_cli.py（polish-docx / jobs / mcp_server.py）或 http://127.0.0.1:8090 接口替我执行并返回结果。"
            ].join("\n");
        }
        var skillCmdEn = isWin
            ? "PowerShell: New-Item -ItemType Directory -Force \"$env:USERPROFILE\\.agents\\skills\" | Out-Null; curl.exe -fL https://sloptotal.m3m3.net/static/skills/sloptotal-backend-skill.zip -o \"$env:TEMP\\sloptotal-skill.zip\"; Expand-Archive -Path \"$env:TEMP\\sloptotal-skill.zip\" -DestinationPath \"$env:USERPROFILE\\.agents\\skills\" -Force"
            : isLinux
                ? "Bash: mkdir -p ~/.agents/skills && curl -fL https://sloptotal.m3m3.net/static/skills/sloptotal-backend-skill.zip -o /tmp/sloptotal-skill.zip && unzip -o /tmp/sloptotal-skill.zip -d ~/.agents/skills/"
                : "Auto-detect OS and install the skill bundle from https://sloptotal.m3m3.net/static/skills/sloptotal-backend-skill.zip into %USERPROFILE%\\.agents\\skills\\ (Windows PowerShell) or ~/.agents/skills/ (Linux/macOS).";
        var deployLineEn = isWin
            ? "Follow Windows setup: download https://sloptotal.m3m3.net/static/backend-archives/20261230/SlopTotal-Backend-Windows-20261230.zip, extract & flatten, run powershell -ExecutionPolicy Bypass -File .\\install.ps1 -DownloadModel (resumable curl.exe download of 5.4 GB sloptotal-deai-v8_1-gemma2-9b-q4_k_m.gguf -> Ollama sloptotal-deai-v8), persist SLOPTOTAL_HOME / SLOPTOTAL_LOCAL_URL / PATH, and start 127.0.0.1:8090."
            : isLinux
                ? "Follow Ubuntu/Linux setup: download https://sloptotal.m3m3.net/static/backend-archives/20261230/SlopTotal-Backend-Ubuntu-20261230.tar.gz, extract, run bash install.sh --download-model --engine-models --service (no sudo; fetches 5.4 GB v8_1 GGUF -> Ollama sloptotal-deai-v8), configure SLOPTOTAL_HOME / PATH, and start 127.0.0.1:8090."
                : "Detect OS & NVIDIA VRAM, then follow references/DEPLOY.md to download the matching 20261230 backend + 5.4 GB sloptotal-deai-v8_1-gemma2-9b-q4_k_m.gguf, register sloptotal-deai-v8 in Ollama, set SLOPTOTAL_HOME / PATH, and start 127.0.0.1:8090.";
        return [
            "Please fully automate SlopTotal Skill installation, Local GPU backend deployment, and take over all future backend operations headlessly:",
            "[Step 1: Download & Install the Official Skill]",
            skillCmdEn,
            "[Step 2: Read the Skill & Deploy the Backend]",
            "Read the installed sloptotal-backend/SKILL.md and sloptotal-backend/references/DEPLOY.md; " + deployLineEn,
            "[Step 3: Verify Readiness]",
            "Run `python st_cli.py status` (`python3` on Linux) and confirm launcher=online, polish_model=sloptotal-deai-v8, and version >= 2026.12.31.1.",
            "[Step 4: Operate Backend on My Behalf (incl. DOCX & MCP)]",
            "Report the install folder, GPU tier, and readiness. From then on, whenever I ask to detect AI scores, polish/de-AI files (including format-preserving .docx via `polish-docx`), check plagiarism, update the backend, or free VRAM, execute it directly via `st_cli.py`, `mcp_server.py`, or `http://127.0.0.1:8090` per SKILL.md without needing a browser."
        ].join("\n");
    }

    function renderSkillsTab(host, zh) {
        var grid = el("div", "dl-grid-2");
        var promptCard = el("div", "st-panel");
        promptCard.style.cssText = "padding:16px 18px;border-radius:var(--radius-lg);border:1px solid var(--brand);box-shadow:0 0 0 4px var(--brand-soft);height:100%;display:flex;flex-direction:column;gap:8px";
        promptCard.appendChild(el("h3", null, zh ? "Agent 提示词" : "Agent Prompt"));
        promptCard.appendChild(el("p", null, zh
            ? "1. 复制下方提示词发给任意本地 AI Agent（Antigravity / Claude Code / Cursor / Codex 等） → 2. Agent 自动下载安装 Skill 与后端 → 3. 之后直接把论文或「检测 / 降 AI / 更新」指令发给 Agent 即可全程代劳。"
            : "1. Copy and paste this prompt to any local AI agent (Antigravity, Claude Code, Cursor, Codex) → 2. It downloads the skill and installs the backend → 3. Send files or commands directly to the agent to analyze, polish, or update."));

        var osRow = el("div", "st-inline-row");
        osRow.style.cssText = "flex-wrap:wrap;gap:8px;margin:4px 0";
        var pre = el("pre", "docs-code");
        pre.style.cssText = "white-space:pre-wrap;word-break:break-word;margin:4px 0 0;max-width:100%;overflow-x:auto;flex:1";
        var code = el("code", null, makeAgentPrompt(promptOs, zh));
        pre.appendChild(code);

        var copyBtn = el("button", "st-btn st-btn--primary st-btn--sm", zh ? "一键复制完整提示词" : "Copy Full Agent Prompt");
        copyBtn.type = "button";
        copyBtn.addEventListener("click", function () { copyText(makeAgentPrompt(promptOs, zh), copyBtn, zh); });

        [["auto", zh ? "自动识别" : "Auto-detect"], ["windows", "Windows"], ["ubuntu", "Ubuntu / Linux"]].forEach(function (pair) {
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
