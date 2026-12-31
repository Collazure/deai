// Modular DOCX extract/export & persistent Batch Queue + SSE watcher for Polish Studio.
(function () {
    var docxState = {
        filename: "",
        docxB64: "",
        paragraphs: [],
        editableIndices: [],
        localBase: ""
    };
    var activeStreams = {}; // job_id -> EventSource

    function isZh() {
        return ((window.ST_I18N && window.ST_I18N.getLang()) || "en") === "zh";
    }

    function readBase64(file) {
        return new Promise(function (resolve, reject) {
            var r = new FileReader();
            r.onload = function () {
                var s = String(r.result || "");
                var i = s.indexOf(",");
                resolve(i >= 0 ? s.slice(i + 1) : s);
            };
            r.onerror = function () { reject(new Error("File read failed")); };
            r.readAsDataURL(file);
        });
    }

    function updateDocxUI() {
        var zh = isZh();
        var badge = document.getElementById("polish-docx-badge");
        var cleanBtn = document.getElementById("polish-export-clean-docx");
        var diffBtn = document.getElementById("polish-export-diff-docx");
        var hasDocx = !!docxState.docxB64;
        if (badge) {
            if (!hasDocx) {
                badge.hidden = true;
                badge.textContent = "";
            } else {
                var skipped = docxState.paragraphs.length - docxState.editableIndices.length;
                badge.hidden = false;
                badge.textContent = zh
                    ? ("已载入 DOCX：" + docxState.filename + "（正文 " + docxState.editableIndices.length + " 段，已跳过标题/表格/公式/参考文献 " + skipped + " 段）")
                    : ("Loaded DOCX: " + docxState.filename + " (" + docxState.editableIndices.length + " body paras, skipped " + skipped + " non-body)");
            }
        }
        if (cleanBtn) cleanBtn.hidden = !hasDocx;
        if (diffBtn) diffBtn.hidden = !hasDocx;
    }

    function extractDocxFile(file, localBase, onLoaded, onError) {
        docxState.localBase = localBase || docxState.localBase;
        var zh = isZh();
        if (!docxState.localBase) {
            if (onError) onError(zh ? "解析/导出原格式 DOCX 需要连接本地 GPU 后端。" : "DOCX format-preserving pipeline requires Local GPU backend.");
            return;
        }
        readBase64(file).then(function (b64) {
            return fetch(docxState.localBase + "/api/polish/docx/extract", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ docx_b64: b64 })
            }).then(function (r) {
                return r.json().then(function (d) {
                    if (!r.ok) throw new Error((d && d.error) || ("HTTP " + r.status));
                    return { b64: b64, data: d };
                });
            });
        }).then(function (res) {
            var paras = res.data.paragraphs || [];
            var editable = paras.filter(function (x) { return !x.skip; });
            docxState.filename = file.name || "document.docx";
            docxState.docxB64 = res.b64;
            docxState.paragraphs = paras;
            docxState.editableIndices = editable.map(function (x) { return x.index; });
            updateDocxUI();
            if (onLoaded) onLoaded(res.data.body_text || "", docxState);
        }).catch(function (err) {
            if (onError) onError(err.message || String(err));
        });
    }

    function exportDocx(mode, outputText, localBase, onError) {
        var base = localBase || docxState.localBase;
        var zh = isZh();
        if (!base || !docxState.docxB64) {
            if (onError) onError(zh ? "请先上传 DOCX 并连接本地后端。" : "Upload a DOCX and connect Local GPU first.");
            return;
        }
        var outParas = String(outputText || "").split(/\n\s*\n/).filter(function (s) { return s.trim(); });
        var replacements = {};
        docxState.editableIndices.forEach(function (docIdx, i) {
            if (i < outParas.length) {
                replacements[String(docIdx)] = outParas[i].trim();
            }
        });
        fetch(base + "/api/polish/docx/export", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                docx_b64: docxState.docxB64,
                replacements: replacements,
                mode: mode === "diff" ? "diff" : "clean"
            })
        }).then(function (r) {
            if (!r.ok) throw new Error("HTTP " + r.status);
            return r.blob();
        }).then(function (blob) {
            var stem = docxState.filename.replace(/\.docx$/i, "") || "document";
            var suffix = mode === "diff" ? "_diff.docx" : "_polished.docx";
            var a = document.createElement("a");
            a.href = URL.createObjectURL(blob);
            a.download = stem + suffix;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
        }).catch(function (err) {
            if (onError) onError((zh ? "导出 DOCX 失败：" : "DOCX export failed: ") + (err.message || err));
        });
    }

    function watchJobSSE(localBase, jobId, onEvent) {
        if (!localBase || !jobId || typeof EventSource === "undefined") return;
        if (activeStreams[jobId]) {
            try { activeStreams[jobId].close(); } catch (e) {}
        }
        var es = new EventSource(localBase + "/launcher/jobs/" + encodeURIComponent(jobId) + "/events");
        activeStreams[jobId] = es;
        es.onmessage = function (ev) {
            try {
                var data = JSON.parse(ev.data || "{}");
                if (onEvent) onEvent(data);
                if (data.event === "done" || data.event === "error") {
                    es.close();
                    delete activeStreams[jobId];
                }
            } catch (e) {}
        };
        es.onerror = function () {
            es.close();
            delete activeStreams[jobId];
        };
    }

    function refreshLocalJobs(localBase, onRestoreJob) {
        var strip = document.getElementById("polish-local-jobs");
        if (!strip || !localBase) return;
        fetch(localBase + "/launcher/jobs?limit=8", { cache: "no-store" })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (d) {
                var jobs = (d && d.jobs) || [];
                strip.textContent = "";
                if (!jobs.length) {
                    strip.hidden = true;
                    return;
                }
                var zh = isZh();
                strip.hidden = false;
                var label = document.createElement("span");
                label.style.cssText = "font-size:12px;color:var(--text-muted);margin-right:6px";
                label.textContent = zh ? "本机后台任务：" : "Local Jobs:";
                strip.appendChild(label);
                jobs.slice(0, 5).forEach(function (j) {
                    var pct = Math.round(Number((j.progress && j.progress.percent) || 0));
                    var btn = document.createElement("button");
                    btn.type = "button";
                    btn.className = "st-btn st-btn--secondary st-btn--sm";
                    btn.textContent = (j.filename || j.job_id.slice(0, 12)) + " · " + j.status + (j.status === "running" ? (" " + pct + "%") : "");
                    btn.addEventListener("click", function () {
                        fetch(localBase + "/launcher/jobs/" + encodeURIComponent(j.job_id), { cache: "no-store" })
                            .then(function (r) { return r.json(); })
                            .then(function (full) {
                                if (full && full.job && onRestoreJob) onRestoreJob(full.job);
                            });
                    });
                    strip.appendChild(btn);
                });
            })
            .catch(function () {});
    }

    window.ST_POLISH_DOCX = {
        extractDocxFile: extractDocxFile,
        exportDocx: exportDocx,
        watchJobSSE: watchJobSSE,
        refreshLocalJobs: refreshLocalJobs,
        hasDocx: function () { return !!docxState.docxB64; },
        getFilename: function () { return docxState.filename; },
        clearDocx: function () {
            docxState.filename = "";
            docxState.docxB64 = "";
            docxState.paragraphs = [];
            docxState.editableIndices = [];
            updateDocxUI();
        }
    };

    window.addEventListener("st:langchange", updateDocxUI);
})();
