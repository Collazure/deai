// Download page: OS tabs + per-version packages, rendered from the volatile manifest.
// The manifest lives on the server (/static/downloads/manifest.json) and is NOT in git,
// so share links, files and checksums can change without touching the repository.
//
// manifest.editions = { "<os>": { label_en, label_zh, packages: [ {
//     id, title_en, title_zh, desc_en, desc_zh, recommended, badge_en, badge_zh,
//     sources: [ { type: direct|cloudreve|gdrive|baidu|github, url, code?, path?, note_en?, note_zh? } ],
//     files:   [ { name, size, sha256 } ] } ] } }
(function () {
    var OS_KEY = "sloptotal:download_os";
    var manifest = null;
    var current = null;

    var ROUTES = {
        direct:    { en: "Direct link", zh: "本站直链", cls: "st-btn--primary" },
        cloudreve: { en: "Our cloud drive (Cloudreve)", zh: "本站网盘（Cloudreve）", cls: "st-btn--primary" },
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

    function packageCard(pkg, zh) {
        var card = el("div", "st-panel");
        card.style.cssText = "padding:16px 18px;border-radius:var(--radius-lg);" +
            (pkg.recommended ? "border:1px solid var(--brand);box-shadow:0 0 0 4px var(--brand-soft);" : "");

        var head = el("div");
        head.style.cssText = "display:flex;flex-wrap:wrap;align-items:baseline;gap:10px";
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

    function render() {
        var host = document.getElementById("edition-body");
        if (!host) return;
        var zh = lang() === "zh";
        host.textContent = "";
        var editions = manifest && manifest.editions;
        if (!editions || !Object.keys(editions).length) {
            host.appendChild(el("p", "docs-note", zh ? "下载信息暂不可用。" : "Download info unavailable."));
            return;
        }
        if (!current || !editions[current]) current = detectOs(editions);
        renderTabs(editions, zh);
        showOsArticles(current);

        var ed = editions[current];
        var lead = pick(ed, "lead", zh);
        if (lead) host.appendChild(el("p", null, lead));
        (ed.packages || []).forEach(function (p) { host.appendChild(packageCard(p, zh)); });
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
