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
                    host.appendChild(table);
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
