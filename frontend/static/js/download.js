// Download page: render the volatile downloads manifest.
// The manifest lives on the server (/static/downloads/manifest.json) and is NOT in git,
// so share links, volumes and checksums can change without touching the repository.
(function () {
    function lang() {
        return (window.ST_I18N && window.ST_I18N.getLang()) || "en";
    }

    function fmtSize(bytes) {
        if (!bytes) return "";
        return (bytes / 1073741824).toFixed(2) + " GB";
    }

    function el(tag, cls, text) {
        var e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text != null) e.textContent = text;
        return e;
    }

    // Section 6: the same volumes served from our own server (manifest.direct).
    function renderDirect(m, zh) {
        // Volumes hosted in our Cloudreve (nas.mon1tr.com); links are Cloudreve share pages.
        var host = document.getElementById("direct-package-body");
        if (!host) return;
        host.textContent = "";
        var d = (m && m.direct) || {};
        // direct.files (optional) overrides the Baidu volume list, e.g. one merged archive on Cloudreve.
        var volumes = (d.files && d.files.length) ? d.files : ((m && m.volumes) || []);
        var single = volumes.length === 1;
        if (!m) {
            host.appendChild(el("p", "docs-note", zh ? "下载信息暂不可用。" : "Download info unavailable."));
            return;
        }
        var links = d.links || {};
        if (d.enabled === false || !d.share_url || !volumes.length) {
            host.appendChild(el("p", "docs-note", zh ? (d.pending_zh || "文件正在上传到本站网盘，稍后开放。")
                                                   : (d.pending_en || "Files are being uploaded to our cloud drive — available soon.")));
            return;
        }
        function ext(a, url) { a.href = url; a.target = "_blank"; a.rel = "noopener"; return a; }

        var note = zh ? (d.note_zh || "") : (d.note_en || "");
        if (note) host.appendChild(el("p", null, note));

        var highlight = el("div", "download-highlight");
        highlight.style.cssText =
            "display:flex;flex-wrap:wrap;align-items:center;gap:12px;" +
            "padding:14px 16px;border:1px solid var(--brand);" +
            "border-radius:var(--radius-lg);background:var(--brand-soft);" +
            "box-shadow:0 0 0 4px var(--brand-soft);" +
            "margin:12px 0";
        highlight.appendChild(ext(el("a", "st-btn st-btn--primary",
            single ? (zh ? "打开网盘分享" : "Open shared folder") : (zh ? "打开网盘分享（全部分卷）" : "Open shared folder (all volumes)")), d.share_url));
        if (d.checksums_url) {
            highlight.appendChild(ext(el("a", "st-btn st-btn--secondary", zh ? "SHA256 校验文件" : "SHA256 checksums"), d.checksums_url));
        }
        var route = el("span", "docs-note", zh ? (d.label_zh || "") : (d.label_en || ""));
        route.style.margin = "0";
        if (route.textContent) highlight.appendChild(route);
        host.appendChild(highlight);

        var table = el("table", "docs-table");
        var thead = el("thead");
        var hr = el("tr");
        [single ? (zh ? "文件" : "File") : (zh ? "分卷" : "Volume"), zh ? "大小" : "Size", "SHA256", ""].forEach(function (t) { hr.appendChild(el("th", null, t)); });
        thead.appendChild(hr);
        table.appendChild(thead);
        var tbody = el("tbody");
        volumes.forEach(function (v) {
            var tr = el("tr");
            var c1 = el("td"); c1.appendChild(el("code", null, v.name)); tr.appendChild(c1);
            tr.appendChild(el("td", null, fmtSize(v.size)));
            var c3 = el("td"); var code = el("code", null, String(v.sha256 || "").slice(0, 16) + "…");
            code.title = v.sha256 || ""; c3.appendChild(code); tr.appendChild(c3);
            var c4 = el("td");
            var url = links[v.name] || d.share_url;
            c4.appendChild(ext(el("a", "st-btn st-btn--secondary st-btn--sm", zh ? "下载" : "Download"), url));
            tr.appendChild(c4);
            tbody.appendChild(tr);
        });
        table.appendChild(tbody);
        var scroll = el("div");
        scroll.style.cssText = "overflow-x:auto;max-width:100%";
        scroll.appendChild(table);
        host.appendChild(scroll);
    }

    function render() {
        var section = document.getElementById("baidu-package");
        var host = document.getElementById("baidu-package-body");
        if (!section || !host) return;
        var zh = lang() === "zh";
        var url = section.getAttribute("data-manifest");

        fetch(url, { cache: "no-store" })
            .then(function (r) {
                if (!r.ok) throw new Error(String(r.status));
                return r.json();
            })
            .then(function (m) {
                renderDirect(m, zh);
                host.textContent = "";
                var b = m.baidu || {};

                var note = document.createElement("p");
                note.textContent = zh ? (b.note_zh || "") : (b.note_en || "");
                if (note.textContent) host.appendChild(note);

                if (b.url) {
                    var highlight = document.createElement("div");
                    highlight.className = "download-highlight";
                    highlight.style.cssText =
                        "display:flex;flex-wrap:wrap;align-items:center;gap:12px;" +
                        "padding:14px 16px;border:1px solid var(--brand);" +
                        "border-radius:var(--radius-lg);background:var(--brand-soft);" +
                        "box-shadow:0 0 0 4px var(--brand-soft);" +
                        "margin:12px 0";

                    var a = document.createElement("a");
                    a.className = "st-btn st-btn--secondary";
                    a.href = b.url;
                    a.target = "_blank";
                    a.rel = "noopener";
                    a.textContent = (zh ? (b.label_zh || "百度网盘") : (b.label_en || "Baidu Netdisk"));
                    highlight.appendChild(a);

                    if (b.code) {
                        var codeEl = document.createElement("span");
                        codeEl.className = "docs-note";
                        codeEl.style.margin = "0";
                        codeEl.textContent = (zh ? "提取码 " : "Code ") + b.code;
                        highlight.appendChild(codeEl);
                    }
                    host.appendChild(highlight);
                } else {
                    var pending = document.createElement("p");
                    pending.className = "docs-note";
                    pending.textContent = zh ? "分享链接待补充。" : "Share link coming soon.";
                    host.appendChild(pending);
                }

                var volumes = m.volumes || [];
                if (volumes.length) {
                    var table = document.createElement("table");
                    table.className = "docs-table";
                    var thead = document.createElement("thead");
                    thead.innerHTML = "<tr><th>" + (zh ? "分卷" : "Volume") + "</th><th>" +
                        (zh ? "大小" : "Size") + "</th><th>SHA256</th></tr>";
                    table.appendChild(thead);
                    var tbody = document.createElement("tbody");
                    volumes.forEach(function (v) {
                        var tr = document.createElement("tr");
                        tr.innerHTML = "<td><code>" + v.name + "</code></td><td>" +
                            fmtSize(v.size) + "</td><td><code title=\"" + v.sha256 +
                            "\">" + String(v.sha256 || "").slice(0, 16) + "…</code></td>";
                        tbody.appendChild(tr);
                    });
                    table.appendChild(tbody);
                    var scrollB = document.createElement("div");
                    scrollB.style.cssText = "overflow-x:auto;max-width:100%";
                    scrollB.appendChild(table);
                    host.appendChild(scrollB);
                }

                if (m.checksums) {
                    var checks = document.createElement("p");
                    checks.className = "docs-note";
                    checks.innerHTML = (zh ? "完整校验文件：" : "Checksums file: ") +
                        "<a href='" + m.checksums + "'>" + m.checksums.split("/").pop() + "</a>";
                    host.appendChild(checks);
                }
                if (m.updated) {
                    var upd = document.createElement("p");
                    upd.className = "docs-note";
                    upd.textContent = (zh ? "更新于 " : "Updated ") + m.updated;
                    host.appendChild(upd);
                }
            })
            .catch(function () {
                renderDirect(null, zh);
                host.textContent = "";
                var fail = document.createElement("p");
                fail.className = "docs-note";
                fail.textContent = zh ? "下载信息暂不可用。" : "Download info unavailable.";
                host.appendChild(fail);
            });
    }

    document.addEventListener("DOMContentLoaded", render);
    window.addEventListener("st:langchange", render);
})();
