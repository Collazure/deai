(function () {
    var PREFS_KEY = "sloptotal:prefs_v2";
    var DEFAULT_PREFS = {
        detect_backend: "auto",     // auto (local GPU if online -> server CPU) | local | server
        polish_backend: "auto",     // auto (local GPU -> selected/default client LLM API) | local | llm_api
        polish_api_id: null,
        local_gpu_url: "http://127.0.0.1:8090"
    };

    var authState = { authenticated: false, user: null, apis: [] };
    var prefs = loadLocalPrefs();
    var localLauncherState = null;

    function loadLocalPrefs() {
        try {
            var raw = localStorage.getItem(PREFS_KEY);
            if (raw) return Object.assign({}, DEFAULT_PREFS, JSON.parse(raw));
        } catch (e) {}
        return Object.assign({}, DEFAULT_PREFS);
    }

    function saveLocalPrefs() {
        try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (e) {}
        // Sync st_compute cookie for zero-wake homepage shell when user explicitly picks Local GPU
        var cookieMode = prefs.detect_backend === "local" ? "local" : "server";
        document.cookie = "st_compute=" + cookieMode + "; path=/; max-age=31536000";
    }

    function getLocalUrl() {
        return (prefs.local_gpu_url || DEFAULT_PREFS.local_gpu_url).replace(/\/+$/, "");
    }

    function isLocalOnline() {
        return !!(localLauncherState && (localLauncherState.launcher === "online" || localLauncherState.launcher === "direct"));
    }

    function resolveDetectBackend() {
        if (prefs.detect_backend === "local") return "local";
        if (prefs.detect_backend === "server") return "server";
        return isLocalOnline() ? "local" : "server";
    }

    function getSelectedLlmApi() {
        if (!authState.apis || !authState.apis.length) return null;
        if (prefs.polish_api_id != null) {
            var found = authState.apis.find(function (a) { return Number(a.id) === Number(prefs.polish_api_id); });
            if (found) return found;
        }
        return authState.apis.find(function (a) { return a.is_default; }) || authState.apis[0];
    }

    function resolvePolishBackend() {
        var hasLocalPolish = !!(localLauncherState && localLauncherState.polish_available);
        var api = getSelectedLlmApi();
        if (prefs.polish_backend === "local") return hasLocalPolish ? { type: "local", url: getLocalUrl(), model: localLauncherState.polish_model } : { type: "none", reason: "local_unavailable" };
        if (prefs.polish_backend === "llm_api") return api ? { type: "llm_api", api: api } : { type: "none", reason: "no_api" };
        // Auto: prefer Local GPU Ollama if online, otherwise Client LLM API
        if (hasLocalPolish) return { type: "local", url: getLocalUrl(), model: localLauncherState.polish_model };
        if (api) return { type: "llm_api", api: api };
        return { type: "none", reason: "unconfigured" };
    }

    function fetchJsonTimeout(url, opts, timeoutMs) {
        var ctrl = new AbortController();
        var timer = setTimeout(function () { ctrl.abort(); }, timeoutMs || 2200);
        var merged = Object.assign({ signal: ctrl.signal, cache: "no-store" }, opts || {});
        return fetch(url, merged)
            .then(function (r) { clearTimeout(timer); return r.ok ? r.json() : null; })
            .catch(function () { clearTimeout(timer); return null; });
    }

    function checkLocalStatus(timeoutMs) {
        var base = getLocalUrl();
        return fetchJsonTimeout(base + "/launcher/status", null, timeoutMs || 1800).then(function (st) {
            if (st && st.launcher) return st;
            return fetchJsonTimeout(base + "/health", null, timeoutMs || 1800).then(function (h) {
                if (!h) return null;
                return { launcher: "direct", worker_state: "ready", gpu_name: h.gpu_name || h.device || "GPU", polish_available: false };
            });
        });
    }

    function buildChatEndpoints(baseUrl) {
        var cleanBase = (baseUrl || "").trim().replace(/\/+$/, "");
        if (!cleanBase) return [];
        if (/\/chat\/completions$/i.test(cleanBase)) return [cleanBase];
        if (/\/v\d+$/i.test(cleanBase)) return [cleanBase + "/chat/completions"];
        return [cleanBase + "/v1/chat/completions", cleanBase + "/chat/completions"];
    }

    // ---- Client-side direct LLM API reachability test (never routed via server!) ----
    function testLlmApiDirect(baseUrl, apiKey, modelName) {
        var endpoints = buildChatEndpoints(baseUrl);
        if (!endpoints.length) {
            return Promise.resolve({ ok: false, status: 0, latency_ms: 0, message: "Invalid Base URL" });
        }
        var t0 = performance.now();
        var headers = { "Content-Type": "application/json" };
        if (apiKey) headers["Authorization"] = "Bearer " + apiKey;
        var bodyStr = JSON.stringify({
            model: modelName,
            messages: [{ role: "user", content: "Reply with OK" }],
            max_tokens: 5,
            temperature: 0
        });

        function tryAt(idx) {
            var ep = endpoints[idx];
            var ctrl = new AbortController();
            var timer = setTimeout(function () { ctrl.abort(); }, 15000);
            return fetch(ep, {
                method: "POST",
                headers: headers,
                signal: ctrl.signal,
                body: bodyStr
            })
                .then(function (resp) {
                    clearTimeout(timer);
                    var ms = Math.round(performance.now() - t0);
                    return resp.text().then(function (txt) {
                        if (resp.ok) {
                            return { ok: true, status: resp.status, latency_ms: ms, message: "Reachable (" + ms + " ms) · " + ep };
                        }
                        if ((resp.status === 404 || resp.status === 405) && idx + 1 < endpoints.length) {
                            return tryAt(idx + 1);
                        }
                        var snippet = txt.slice(0, 140);
                        return { ok: false, status: resp.status, latency_ms: ms, message: "HTTP " + resp.status + " (" + ep + "): " + snippet };
                    });
                })
                .catch(function (err) {
                    clearTimeout(timer);
                    if (idx + 1 < endpoints.length) {
                        return tryAt(idx + 1);
                    }
                    var ms = Math.round(performance.now() - t0);
                    var hint = err.name === "AbortError"
                        ? "Timed out after 15s (" + ep + ")."
                        : "Network/CORS blocked in browser (" + err.message + ") at " + ep + ". Verify URL & provider CORS support.";
                    return { ok: false, status: 0, latency_ms: ms, message: hint };
                });
        }
        return tryAt(0);
    }

    // ---- UI Rendering ----
    function updateHeaderIndicators() {
        var dot = document.getElementById("compute-dot");
        var lbl = document.getElementById("compute-btn-label");
        var accLbl = document.getElementById("account-btn-label");
        var lang = (window.ST_I18N && window.ST_I18N.getLang()) || "en";

        if (dot) {
            if (isLocalOnline()) {
                dot.dataset.state = "online";
            } else if (prefs.detect_backend === "local" || prefs.polish_backend === "local") {
                dot.dataset.state = "offline";
            } else {
                dot.dataset.state = "server";
            }
        }
        if (lbl) {
            var activeDet = resolveDetectBackend();
            if (lang === "zh") {
                lbl.textContent = activeDet === "local" ? "算力 · 本机显卡" : "算力 · 自动/服务端";
            } else {
                lbl.textContent = activeDet === "local" ? "Compute · Local GPU" : "Compute · Server";
            }
        }
        if (accLbl) {
            if (authState.authenticated && authState.user) {
                accLbl.textContent = "@" + authState.user.username + " (" + authState.apis.length + ")";
            } else {
                accLbl.textContent = lang === "zh" ? "账户" : "Account";
            }
        }
    }

    function renderComputeDialog() {
        var detSel = document.getElementById("pref-detect-backend");
        var polSel = document.getElementById("pref-polish-backend");
        var apiSel = document.getElementById("pref-polish-api-select");
        var urlInp = document.getElementById("pref-local-url");
        var stEl = document.getElementById("compute-live-status");
        var pwrBtn = document.getElementById("gpu-power-btn");
        var lang = (window.ST_I18N && window.ST_I18N.getLang()) || "en";

        if (detSel) detSel.value = prefs.detect_backend;
        if (polSel) polSel.value = prefs.polish_backend;
        if (urlInp) urlInp.value = getLocalUrl();

        if (apiSel) {
            apiSel.textContent = "";
            if (!authState.apis.length) {
                var emptyOpt = document.createElement("option");
                emptyOpt.value = "";
                emptyOpt.textContent = lang === "zh" ? "（请先登录并添加自定义 LLM API）" : "(Sign in & add a custom LLM API first)";
                apiSel.appendChild(emptyOpt);
            } else {
                authState.apis.forEach(function (a) {
                    var opt = document.createElement("option");
                    opt.value = String(a.id);
                    opt.textContent = a.name + " (" + a.model_name + ")" + (a.is_default ? " ★" : "");
                    apiSel.appendChild(opt);
                });
                var chosen = getSelectedLlmApi();
                if (chosen) apiSel.value = String(chosen.id);
            }
        }

        if (stEl) {
            if (!localLauncherState) {
                stEl.textContent = lang === "zh"
                    ? "本机显卡守护端未连接（将自动使用服务器 CPU / 客户端 LLM API）"
                    : "Local GPU launcher offline (will use Server CPU / Client LLM API).";
            } else if (localLauncherState.worker_state === "ready") {
                stEl.textContent = (lang === "zh" ? "本机显卡在线就绪：" : "Local GPU active: ") + (localLauncherState.gpu_name || "CUDA");
            } else if (localLauncherState.worker_state === "starting") {
                stEl.textContent = lang === "zh" ? "本机显卡正在唤醒加载模型…" : "Local GPU waking up…";
            } else {
                stEl.textContent = lang === "zh"
                    ? "本机显卡守护端待机中（0 MB 显存占用，使用时自动唤醒）"
                    : "Local GPU launcher standby (0 MB VRAM — auto-wakes on demand).";
            }
        }

        if (stEl && localLauncherState && localLauncherState.polish_model) {
            var vram = Number(localLauncherState.vram_total_gb);
            var spec = Number.isFinite(vram) && vram > 0 ? " · " + vram.toFixed(1) + " GB" : "";
            stEl.textContent += (lang === "zh" ? " · 自动选用：" : " · Auto model: ")
                + localLauncherState.polish_model + spec;
        }

        var verEl = document.getElementById("compute-backend-ver");
        var chkUpdBtn = document.getElementById("compute-check-update-btn");
        var appUpdBtn = document.getElementById("compute-apply-update-btn");
        if (verEl) {
            verEl.textContent = (localLauncherState && localLauncherState.version)
                ? localLauncherState.version
                : (lang === "zh" ? "未连接" : "Offline");
        }
        if (chkUpdBtn) {
            chkUpdBtn.disabled = !isLocalOnline();
        }
        if (appUpdBtn && !isLocalOnline()) {
            appUpdBtn.hidden = true;
        }

        // Backend folder: auto-detected by the launcher (/launcher/status.work_dir).
        // The browser cannot choose a filesystem path; change it with SLOPTOTAL_HOME.
        var wdEl = document.getElementById("local-work-dir");
        if (!wdEl) {
            var gpuSec = document.getElementById("local-gpu-section");
            if (gpuSec) {
                wdEl = document.createElement("p");
                wdEl.className = "docs-note";
                wdEl.id = "local-work-dir";
                wdEl.style.margin = "6px 0 0";
                gpuSec.appendChild(wdEl);
            }
        }
        if (wdEl) {
            if (localLauncherState && localLauncherState.work_dir) {
                wdEl.textContent = (lang === "zh" ? "后端目录（自动探测）：" : "Backend folder (auto-detected): ")
                    + localLauncherState.work_dir;
                var hint = document.createElement("span");
                hint.className = "docs-note";
                hint.style.display = "block";
                hint.style.marginTop = "2px";
                hint.textContent = lang === "zh"
                    ? "修改目录：设置环境变量 SLOPTOTAL_HOME 后重启守护端。"
                    : "To change it, set the SLOPTOTAL_HOME environment variable and restart the launcher.";
                wdEl.appendChild(hint);
            } else {
                wdEl.textContent = lang === "zh"
                    ? "后端目录：未连接守护端（启动 gpu_launcher.py 后自动识别）"
                    : "Backend folder: launcher offline (auto-detected once gpu_launcher.py runs)";
            }
        }

        if (pwrBtn) {
            if (localLauncherState && localLauncherState.launcher === "online") {
                pwrBtn.hidden = false;
                if (localLauncherState.worker_state === "ready") {
                    pwrBtn.textContent = lang === "zh" ? "释放显存" : "Sleep GPU";
                    pwrBtn.dataset.action = "stop";
                    pwrBtn.disabled = false;
                } else if (localLauncherState.worker_state === "starting") {
                    pwrBtn.textContent = lang === "zh" ? "唤醒中…" : "Waking…";
                    pwrBtn.dataset.action = "none";
                    pwrBtn.disabled = true;
                } else {
                    pwrBtn.textContent = lang === "zh" ? "唤醒显卡" : "Wake GPU";
                    pwrBtn.dataset.action = "start";
                    pwrBtn.disabled = false;
                }
            } else {
                pwrBtn.hidden = true;
            }
        }
    }

    function renderAccountDialog() {
        var authView = document.getElementById("auth-view");
        var userView = document.getElementById("user-api-view");
        var nameEl = document.getElementById("user-display-name");
        var listEl = document.getElementById("user-api-list");
        var lang = (window.ST_I18N && window.ST_I18N.getLang()) || "en";
        if (!authView || !userView) return;

        authView.hidden = authState.authenticated;
        userView.hidden = !authState.authenticated;

        if (!authState.authenticated) return;
        if (nameEl && authState.user) nameEl.textContent = "@" + authState.user.username;

        if (listEl) {
            listEl.textContent = "";
            if (!authState.apis.length) {
                var p = document.createElement("p");
                p.className = "st-dialog__hint";
                p.textContent = lang === "zh"
                    ? "尚未保存任何 LLM API，可在下方添加（如 DeepSeek、通义千问、硅基流动或任意 OpenAI 兼容接口）。"
                    : "No saved LLM APIs yet. Add one below (DeepSeek, OpenAI, SiliconFlow, or any OpenAI-compatible endpoint).";
                listEl.appendChild(p);
                return;
            }
            authState.apis.forEach(function (api) {
                var row = document.createElement("div");
                row.className = "st-api-item";

                var meta = document.createElement("div");
                meta.className = "st-api-item__meta";
                var title = document.createElement("div");
                title.className = "st-api-item__title";
                title.textContent = api.name;
                if (api.is_default) {
                    var tag = document.createElement("span");
                    tag.className = "st-api-tag";
                    tag.textContent = lang === "zh" ? "默认" : "Default";
                    title.appendChild(tag);
                }
                var sub = document.createElement("div");
                sub.className = "st-api-item__sub";
                sub.textContent = api.model_name + " · " + api.base_url;
                meta.appendChild(title);
                meta.appendChild(sub);

                var actions = document.createElement("div");
                actions.className = "st-inline-row";

                var testBtn = document.createElement("button");
                testBtn.type = "button";
                testBtn.className = "st-btn st-btn--secondary";
                testBtn.style.cssText = "padding:4px 10px;font-size:12px;min-height:auto";
                testBtn.textContent = lang === "zh" ? "测试" : "Test";
                testBtn.onclick = function () {
                    testBtn.disabled = true;
                    testBtn.textContent = lang === "zh" ? "测试中…" : "Testing…";
                    testLlmApiDirect(api.base_url, api.api_key, api.model_name).then(function (r) {
                        var st = document.getElementById("llm-form-status");
                        if (st) st.textContent = "[" + api.name + "] " + r.message;
                        testBtn.disabled = false;
                        testBtn.textContent = r.ok ? (r.latency_ms + "ms ✓") : (lang === "zh" ? "失败 ✕" : "Failed ✕");
                    });
                };

                var editBtn = document.createElement("button");
                editBtn.type = "button";
                editBtn.className = "st-btn st-btn--ghost";
                editBtn.style.cssText = "padding:4px 10px;font-size:12px;min-height:auto";
                editBtn.textContent = lang === "zh" ? "编辑" : "Edit";
                editBtn.onclick = function () {
                    document.getElementById("llm-api-id").value = String(api.id);
                    document.getElementById("llm-api-name").value = api.name;
                    document.getElementById("llm-api-url").value = api.base_url;
                    document.getElementById("llm-api-key").value = api.api_key || "";
                    document.getElementById("llm-api-model").value = api.model_name;
                    document.getElementById("llm-api-default").checked = !!api.is_default;
                    document.getElementById("llm-cancel-edit-btn").hidden = false;
                };

                var delBtn = document.createElement("button");
                delBtn.type = "button";
                delBtn.className = "st-btn st-btn--ghost";
                delBtn.style.cssText = "padding:4px 10px;font-size:12px;min-height:auto;color:#d9383a";
                delBtn.textContent = lang === "zh" ? "删除" : "Delete";
                delBtn.onclick = function () {
                    fetch("/api/user/llm-apis/" + api.id, { method: "DELETE" })
                        .then(function (r) { return r.json(); })
                        .then(function (d) {
                            if (d.apis) authState.apis = d.apis;
                            renderAccountDialog();
                            renderComputeDialog();
                            updateHeaderIndicators();
                            window.dispatchEvent(new CustomEvent("st:computechange"));
                        });
                };

                actions.appendChild(testBtn);
                actions.appendChild(editBtn);
                actions.appendChild(delBtn);
                row.appendChild(meta);
                row.appendChild(actions);
                listEl.appendChild(row);
            });
        }
    }

    function refreshAuth() {
        return fetch("/api/auth/me", { cache: "no-store" })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (d) {
                if (!d) return;
                authState = { authenticated: !!d.authenticated, user: d.user || null, apis: d.apis || [] };
                if (d.prefs) {
                    prefs = Object.assign({}, prefs, d.prefs);
                    saveLocalPrefs();
                }
                updateHeaderIndicators();
                renderAccountDialog();
                renderComputeDialog();
                window.dispatchEvent(new CustomEvent("st:computechange"));
            })
            .catch(function () {});
    }

    function probeStatus() {
        return checkLocalStatus(1800).then(function (st) {
            localLauncherState = st;
            updateHeaderIndicators();
            renderComputeDialog();
            window.dispatchEvent(new CustomEvent("st:computechange"));
            return st;
        });
    }

    // ---- Public API ----
    window.ST_COMPUTE = {
        getMode: function () { return resolveDetectBackend(); },
        getPrefs: function () { return Object.assign({}, prefs); },
        getAuth: function () { return authState; },
        getLocalUrl: getLocalUrl,
        apiBase: function () { return resolveDetectBackend() === "local" ? getLocalUrl() : ""; },
        resolveDetectBackend: resolveDetectBackend,
        resolvePolishBackend: resolvePolishBackend,
        getSelectedLlmApi: getSelectedLlmApi,
        checkLocalHealth: checkLocalStatus,
        testLlmApiDirect: testLlmApiDirect,
        probeStatus: probeStatus,
        openComputeDialog: function () {
            var dlg = document.getElementById("compute-dialog");
            if (dlg && dlg.showModal) { renderComputeDialog(); dlg.showModal(); }
        },
        openAccountDialog: function () {
            var dlg = document.getElementById("account-dialog");
            if (dlg && dlg.showModal) { renderComputeDialog(); renderAccountDialog(); dlg.showModal(); }
        }
    };

    // ---- DOM Wiring ----
    // Fallback: if a cached page still has the old Account dialog markup without the
    // Local GPU section, inject it so the setting is always reachable.
    function ensureLocalGpuSection() {
        var dlg = document.getElementById("account-dialog");
        if (!dlg || document.getElementById("local-gpu-section")) return;
        var body = dlg.querySelector(".st-dialog__body");
        if (!body) return;
        var zh = (window.ST_I18N && window.ST_I18N.getLang() === "zh");
        var sec = document.createElement("section");
        sec.className = "st-form-group";
        sec.id = "local-gpu-section";
        sec.innerHTML =
            '<h2 class="st-subhead" id="local-gpu-heading">' + (zh ? "本地 GPU 后端" : "Local GPU backend") + "</h2>" +
            '<label for="pref-local-url">' + (zh ? "本机显卡守护端地址" : "Local GPU Launcher Address") + "</label>" +
            '<div class="st-inline-row">' +
            '<input id="pref-local-url" type="url" class="st-input" placeholder="http://127.0.0.1:8090" value="http://127.0.0.1:8090">' +
            '<button type="button" id="gpu-power-btn" class="st-btn st-btn--secondary" hidden>' + (zh ? "唤醒显卡" : "Wake GPU") + "</button>" +
            '<button type="button" id="local-url-save-btn" class="st-btn st-btn--secondary">' + (zh ? "保存地址" : "Save address") + "</button>" +
            "</div>" +
            '<p class="st-dialog__status" id="compute-live-status"></p>';
        body.insertBefore(sec, body.firstChild);
    }

    document.addEventListener("DOMContentLoaded", function () {
        ensureLocalGpuSection();
        saveLocalPrefs();
        updateHeaderIndicators();
        refreshAuth();
        probeStatus();

        // Fallback light-dismiss for Safari (Modern Web Guidance dialog fallback)
        if (!("closedBy" in HTMLDialogElement.prototype)) {
            document.querySelectorAll('dialog[closedby="any"]').forEach(function (dialog) {
                var downOut = false;
                function isOut(e) {
                    var r = dialog.getBoundingClientRect();
                    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
                }
                dialog.addEventListener("pointerdown", function (e) { downOut = isOut(e); });
                dialog.addEventListener("pointerup", function (e) { if (downOut && isOut(e)) dialog.close(); });
            });
        }

        document.querySelectorAll("[data-close-dialog]").forEach(function (btn) {
            btn.addEventListener("click", function () {
                var dlg = btn.closest("dialog");
                if (dlg) dlg.close();
            });
        });

        var compBtn = document.getElementById("compute-modal-btn");
        if (compBtn) compBtn.addEventListener("click", function () { window.ST_COMPUTE.openComputeDialog(); });

        var accBtn = document.getElementById("account-modal-btn");
        if (accBtn) accBtn.addEventListener("click", function () { window.ST_COMPUTE.openAccountDialog(); });

        // Compute Save
        var saveCompBtn = document.getElementById("compute-save-btn");
        if (saveCompBtn) {
            saveCompBtn.addEventListener("click", function () {
                var url = (document.getElementById("pref-local-url").value || "").trim().replace(/\/+$/, "");
                if (url && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(url)) {
                    alert("Local GPU address must start with http://127.0.0.1 or http://localhost");
                    return;
                }
                prefs.detect_backend = document.getElementById("pref-detect-backend").value;
                prefs.polish_backend = document.getElementById("pref-polish-backend").value;
                var pidVal = document.getElementById("pref-polish-api-select").value;
                prefs.polish_api_id = pidVal ? Number(pidVal) : null;
                prefs.local_gpu_url = url || DEFAULT_PREFS.local_gpu_url;
                saveLocalPrefs();

                if (authState.authenticated) {
                    fetch("/api/user/compute-prefs", {
                        method: "PUT",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify(prefs)
                    }).catch(function () {});
                }
                probeStatus();
                var dlg = document.getElementById("compute-dialog");
                if (dlg) dlg.close();
            });
        }

        var chkUpdBtn = document.getElementById("compute-check-update-btn");
        var appUpdBtn = document.getElementById("compute-apply-update-btn");
        var agUpdBtn = document.getElementById("compute-agent-update-btn");
        var updSt = document.getElementById("compute-update-status");

        function makeAgentUpdatePrompt(lang) {
            if (lang === "zh") {
                return [
                    "请帮我把本机的 SlopTotal 后端与改写模型一键更新到最新版（Windows / Linux 通用）：",
                    "1. 先定位本机后端目录（环境变量 SLOPTOTAL_HOME，或查找 gpu_launcher.py / update.py 所在目录）。",
                    "2. 拉取最新增量更新（强制指向新域名）：",
                    "   - Linux: SLOPTOTAL_UPDATE_URL=https://sloptotal.m3m3.net/static/backend-update/manifest.json python3 update.py --yes",
                    "   - Windows (PowerShell): $env:SLOPTOTAL_UPDATE_URL=\"https://sloptotal.m3m3.net/static/backend-update/manifest.json\"; python update.py --yes",
                    "3. 检查 ollama list 是否已有 sloptotal-deai-v8；若没有，则下载新版 Gemma-2-9B 模型（5.4 GB，支持断点续传）到 models_gguf/：",
                    "   https://sloptotal.m3m3.net/static/downloads/sloptotal-deai-v8_1-gemma2-9b-q4_k_m.gguf （SHA256: eded4c3294a6c0cd341bb1caa10b76f6a9f6e8c7550e129d2d11555ad9886a7d）",
                    "   然后把根目录最新 Modelfile 复制到 models_gguf/，执行 ollama create sloptotal-deai-v8 -f Modelfile，并在 launcher.env / 用户环境变量中设置 POLISH_MODEL=sloptotal-deai-v8。",
                    "4. 重启本地守护端（127.0.0.1:8090），运行 python st_cli.py status 确认 launcher=online 且 polish_model=sloptotal-deai-v8。"
                ].join("\n");
            }
            return [
                "Please update my local SlopTotal GPU backend and rewrite model to the latest release (Windows / Linux):",
                "1. Locate my backend directory (SLOPTOTAL_HOME or the folder containing gpu_launcher.py / update.py).",
                "2. Pull the latest incremental update from the new domain:",
                "   - Linux: SLOPTOTAL_UPDATE_URL=https://sloptotal.m3m3.net/static/backend-update/manifest.json python3 update.py --yes",
                "   - Windows (PowerShell): $env:SLOPTOTAL_UPDATE_URL=\"https://sloptotal.m3m3.net/static/backend-update/manifest.json\"; python update.py --yes",
                "3. Check `ollama list` for `sloptotal-deai-v8`; if missing, download the 5.4 GB Gemma-2-9B GGUF (resumable curl/curl.exe) into `models_gguf/`:",
                "   https://sloptotal.m3m3.net/static/downloads/sloptotal-deai-v8_1-gemma2-9b-q4_k_m.gguf (SHA256: eded4c3294a6c0cd341bb1caa10b76f6a9f6e8c7550e129d2d11555ad9886a7d)",
                "   Copy the updated `Modelfile` into `models_gguf/`, run `ollama create sloptotal-deai-v8 -f Modelfile`, and set `POLISH_MODEL=sloptotal-deai-v8`.",
                "4. Restart the launcher (127.0.0.1:8090) and verify via `python st_cli.py status` that launcher=online and polish_model=sloptotal-deai-v8."
            ].join("\n");
        }

        if (agUpdBtn) {
            agUpdBtn.addEventListener("click", function () {
                var lang = (window.ST_I18N && window.ST_I18N.getLang()) || "en";
                var text = makeAgentUpdatePrompt(lang);
                var orig = agUpdBtn.textContent;
                function done() {
                    agUpdBtn.textContent = lang === "zh" ? "已复制 ✓" : "Copied ✓";
                    if (updSt) {
                        updSt.textContent = lang === "zh"
                            ? "已复制 Agent 更新指令！直接粘贴给你的 AI Agent（支持升级代码 + 下载 v8 模型）。"
                            : "Copied Agent update prompt! Paste it into your AI Agent (upgrades code + v8 model).";
                    }
                    setTimeout(function () {
                        var curLang = (window.ST_I18N && window.ST_I18N.getLang()) || "en";
                        agUpdBtn.textContent = (window.ST_I18N && window.ST_I18N.t("compute.agent_update")) || (curLang === "zh" ? "复制 Agent 一键更新指令" : "Copy Agent Update Prompt");
                    }, 2000);
                }
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(text).then(done, fallbackCopy);
                } else {
                    fallbackCopy();
                }
                function fallbackCopy() {
                    var ta = document.createElement("textarea");
                    ta.value = text;
                    ta.style.cssText = "position:fixed;left:-9999px;top:0";
                    document.body.appendChild(ta);
                    ta.select();
                    try { document.execCommand("copy"); } catch (e) {}
                    document.body.removeChild(ta);
                    done();
                }
            });
        }

        function v8Hint(lang) {
            if (localLauncherState && localLauncherState.polish_model && localLauncherState.polish_model.indexOf("v8") === -1) {
                return lang === "zh"
                    ? " · 提示：新版 v8 模型已发布，可点击「复制 Agent 一键更新指令」自动升级模型"
                    : " · Tip: new v8 model available via Copy Agent Update Prompt";
            }
            return "";
        }

        if (chkUpdBtn) {
            chkUpdBtn.addEventListener("click", function () {
                var lang = (window.ST_I18N && window.ST_I18N.getLang()) || "en";
                if (!isLocalOnline()) {
                    if (updSt) updSt.textContent = lang === "zh" ? "本机后端未连接（可直接点右侧复制 Agent 更新指令）。" : "Local backend is offline (you can still copy the Agent Update Prompt).";
                    return;
                }
                chkUpdBtn.disabled = true;
                if (appUpdBtn) appUpdBtn.hidden = true;
                if (updSt) updSt.textContent = lang === "zh" ? "正在检查更新…" : "Checking for updates…";
                fetch(getLocalUrl() + "/launcher/update/check", { cache: "no-store" })
                    .then(function (r) { return r.json(); })
                    .then(function (d) {
                        if (!d || !d.ok) throw new Error((d && d.error) || "Check failed");
                        if (d.up_to_date) {
                            if (updSt) updSt.textContent = (lang === "zh" ? "已是最新版本：" : "Already up to date: ") + d.remote_version + v8Hint(lang);
                        } else {
                            var summary = "+" + d.add_count + " / ~" + d.update_count + " / -" + d.delete_count;
                            if (updSt) {
                                updSt.textContent = (lang === "zh" ? "发现新版本 " : "Update available: ")
                                    + d.current_version + " → " + d.remote_version + " (" + summary + ")"
                                    + (d.notes ? " · " + d.notes : "")
                                    + v8Hint(lang);
                            }
                            if (appUpdBtn) appUpdBtn.hidden = false;
                        }
                    })
                    .catch(function (e) {
                        if (updSt) updSt.textContent = (lang === "zh" ? "检查失败：" : "Check failed: ") + (e.message || e);
                    })
                    .finally(function () {
                        chkUpdBtn.disabled = !isLocalOnline();
                    });
            });
        }
        if (appUpdBtn) {
            appUpdBtn.addEventListener("click", function () {
                var lang = (window.ST_I18N && window.ST_I18N.getLang()) || "en";
                appUpdBtn.disabled = true;
                if (chkUpdBtn) chkUpdBtn.disabled = true;
                if (updSt) updSt.textContent = lang === "zh" ? "正在增量更新本地后端…" : "Applying incremental update…";
                fetch(getLocalUrl() + "/launcher/update/apply", { method: "POST" })
                    .then(function (r) { return r.json(); })
                    .then(function (d) {
                        if (!d || !d.ok) throw new Error((d && d.error) || "Update failed");
                        if (updSt) {
                            updSt.textContent = (lang === "zh" ? "已更新至 " : "Updated to ")
                                + d.remote_version
                                + (d.restart_required
                                    ? (lang === "zh" ? "（守护端正在自动重启…）" : " (launcher restarting…)")
                                    : "")
                                + v8Hint(lang);
                        }
                        appUpdBtn.hidden = true;
                        setTimeout(function () { probeStatus(); }, d.restart_required ? 1800 : 400);
                    })
                    .catch(function (e) {
                        if (updSt) updSt.textContent = (lang === "zh" ? "更新失败：" : "Update failed: ") + (e.message || e);
                    })
                    .finally(function () {
                        appUpdBtn.disabled = false;
                        if (chkUpdBtn) chkUpdBtn.disabled = false;
                    });
            });
        }

        // Save local GPU address from the Account dialog
        var saveUrlBtn = document.getElementById("local-url-save-btn");
        if (saveUrlBtn) {
            saveUrlBtn.addEventListener("click", function () {
                var url = (document.getElementById("pref-local-url").value || "").trim().replace(/\/+$/, "");
                if (url && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(url)) {
                    alert("Local GPU address must start with http://127.0.0.1 or http://localhost");
                    return;
                }
                prefs.local_gpu_url = url || DEFAULT_PREFS.local_gpu_url;
                saveLocalPrefs();
                if (authState.authenticated) {
                    fetch("/api/user/compute-prefs", {
                        method: "PUT",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify(prefs)
                    }).catch(function () {});
                }
                probeStatus();
                saveUrlBtn.textContent = ((window.ST_I18N && window.ST_I18N.getLang() === "zh") ? "已保存" : "Saved");
                setTimeout(function () {
                    saveUrlBtn.textContent = ((window.ST_I18N && window.ST_I18N.getLang() === "zh") ? "保存地址" : "Save address");
                }, 1500);
            });
        }

        // GPU Power Button inside Compute Dialog
        var pwrBtn = document.getElementById("gpu-power-btn");
        if (pwrBtn) {
            pwrBtn.addEventListener("click", function () {
                var act = pwrBtn.dataset.action;
                if (act !== "start" && act !== "stop") return;
                pwrBtn.disabled = true;
                fetchJsonTimeout(
                    getLocalUrl() + "/launcher/" + act,
                    { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
                    15000
                ).then(function () { probeStatus(); });
            });
        }

        // Auth Tabs & Form
        var authMode = "login";
        var tabLogin = document.getElementById("auth-tab-login");
        var tabReg = document.getElementById("auth-tab-register");
        var authSubmit = document.getElementById("auth-submit-btn");
        function setAuthMode(m) {
            authMode = m;
            if (tabLogin) tabLogin.classList.toggle("is-active", m === "login");
            if (tabReg) tabReg.classList.toggle("is-active", m === "register");
            if (authSubmit) {
                var lang = (window.ST_I18N && window.ST_I18N.getLang()) || "en";
                authSubmit.textContent = m === "login" ? (lang === "zh" ? "登录" : "Sign In") : (lang === "zh" ? "注册并登录" : "Create Account");
            }
        }
        if (tabLogin) tabLogin.addEventListener("click", function () { setAuthMode("login"); });
        if (tabReg) tabReg.addEventListener("click", function () { setAuthMode("register"); });

        var authForm = document.getElementById("auth-form");
        if (authForm) {
            authForm.addEventListener("submit", function (e) {
                e.preventDefault();
                var errEl = document.getElementById("auth-error");
                if (errEl) errEl.hidden = true;
                var username = document.getElementById("auth-username").value.trim();
                var password = document.getElementById("auth-password").value;
                fetch("/api/auth/" + authMode, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ username: username, password: password })
                })
                    .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
                    .then(function (res) {
                        if (!res.ok) {
                            if (errEl) { errEl.textContent = res.d.error || "Auth failed"; errEl.hidden = false; }
                            return;
                        }
                        authState = { authenticated: true, user: res.d.user, apis: res.d.apis || [] };
                        if (res.d.prefs) { prefs = Object.assign({}, prefs, res.d.prefs); saveLocalPrefs(); }
                        updateHeaderIndicators();
                        renderAccountDialog();
                        renderComputeDialog();
                        window.dispatchEvent(new CustomEvent("st:computechange"));
                    });
            });
        }

        var logoutBtn = document.getElementById("auth-logout-btn");
        if (logoutBtn) {
            logoutBtn.addEventListener("click", function () {
                fetch("/api/auth/logout", { method: "POST" }).then(function () {
                    authState = { authenticated: false, user: null, apis: [] };
                    updateHeaderIndicators();
                    renderAccountDialog();
                    renderComputeDialog();
                    window.dispatchEvent(new CustomEvent("st:computechange"));
                });
            });
        }

        // LLM API Add / Edit / Client-Direct Test
        var llmTestBtn = document.getElementById("llm-test-btn");
        if (llmTestBtn) {
            llmTestBtn.addEventListener("click", function () {
                var url = document.getElementById("llm-api-url").value.trim();
                var key = document.getElementById("llm-api-key").value.trim();
                var model = document.getElementById("llm-api-model").value.trim();
                var prog = document.getElementById("api-test-progress");
                var progText = document.getElementById("api-test-status");
                var status = document.getElementById("llm-form-status");
                if (!url || !model) {
                    if (status) status.textContent = "Please enter Base URL and Model Name first.";
                    return;
                }
                if (prog) prog.hidden = false;
                if (progText) progText.textContent = "Testing directly from your browser…";
                llmTestBtn.disabled = true;
                testLlmApiDirect(url, key, model).then(function (res) {
                    if (prog) prog.hidden = true;
                    llmTestBtn.disabled = false;
                    if (status) status.textContent = (res.ok ? "✓ " : "✕ ") + res.message;
                });
            });
        }

        var cancelEditBtn = document.getElementById("llm-cancel-edit-btn");
        function resetLlmForm() {
            document.getElementById("llm-api-id").value = "";
            document.getElementById("llm-api-name").value = "";
            document.getElementById("llm-api-url").value = "";
            document.getElementById("llm-api-key").value = "";
            document.getElementById("llm-api-model").value = "";
            document.getElementById("llm-api-default").checked = false;
            if (cancelEditBtn) cancelEditBtn.hidden = true;
        }
        if (cancelEditBtn) cancelEditBtn.addEventListener("click", resetLlmForm);

        var llmForm = document.getElementById("llm-api-form");
        if (llmForm) {
            llmForm.addEventListener("submit", function (e) {
                e.preventDefault();
                var id = document.getElementById("llm-api-id").value;
                var payload = {
                    name: document.getElementById("llm-api-name").value.trim(),
                    base_url: document.getElementById("llm-api-url").value.trim(),
                    api_key: document.getElementById("llm-api-key").value.trim(),
                    model_name: document.getElementById("llm-api-model").value.trim(),
                    is_default: document.getElementById("llm-api-default").checked
                };
                var endpoint = id ? "/api/user/llm-apis/" + id : "/api/user/llm-apis";
                var method = id ? "PUT" : "POST";
                var st = document.getElementById("llm-form-status");
                fetch(endpoint, {
                    method: method,
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(payload)
                })
                    .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
                    .then(function (res) {
                        if (!res.ok) {
                            if (st) st.textContent = res.d.error || "Save failed";
                            return;
                        }
                        if (res.d.apis) authState.apis = res.d.apis;
                        resetLlmForm();
                        if (st) st.textContent = "Saved to MySQL.";
                        renderAccountDialog();
                        renderComputeDialog();
                        updateHeaderIndicators();
                        window.dispatchEvent(new CustomEvent("st:computechange"));
                    });
            });
        }

        window.addEventListener("st:langchange", function () {
            updateHeaderIndicators();
            renderComputeDialog();
            renderAccountDialog();
        });
    });
})();

// Local compute backend download entry (published package).
(function () {
    var ZIP_URL = "/static/downloads/SlopTotal-Local-GPU-Backend.zip";
    function initBackendEntry() {
        var body = document.querySelector("#compute-dialog .st-dialog__body");
        if (body && !document.getElementById("backend-release-entry")) {
            var entry = document.createElement("div");
            entry.id = "backend-release-entry";
            entry.className = "st-form-group";
            entry.innerHTML = '<label data-release="title"></label><p class="st-dialog__hint" data-release="description"></p><div class="st-inline-row"><a class="st-btn st-btn--primary" href="/download" data-release="download"></a><a class="st-btn st-btn--ghost" href="/guide#local-gpu" data-release="guide"></a></div>';
            body.appendChild(entry);
        }
        var docs = document.querySelectorAll("[data-doc-lang] #local-gpu, [data-doc-lang] #local-gpu-zh");
        docs.forEach(function (article) {
            if (article.querySelector(".backend-release-notice")) return;
            var zh = article.id === "local-gpu-zh";
            var notice = document.createElement("div");
            notice.className = "docs-note backend-release-notice";
            notice.innerHTML = zh
                ? '<strong>本地算力后端启动包已发布。</strong> 可直接下载守护端压缩包（含双语安装说明），量化模型与模型缓存放在 Drive 目录。 <a href="/download">前往下载页面 →</a>'
                : '<strong>The Local GPU backend is available.</strong> Download the daemon bundle (bilingual install docs included); quantised models and caches are in the Drive folder. <a href="/download">Go to the download page →</a>';
            article.insertBefore(notice, article.firstChild);
        });
        function translateEntry() {
            var entry = document.getElementById("backend-release-entry");
            if (!entry) return;
            var zh = window.ST_I18N && window.ST_I18N.getLang() === "zh";
            var labels = zh ? {
                title: "本地算力后端", description: "零显存待机守护端 + 27 引擎 worker + 本地 Ollama 改写，浏览器直连本机。", download: "下载后端", guide: "查看部署指引 →"
            } : {
                title: "Local compute backend", description: "Zero-VRAM daemon + 27-engine worker + local Ollama rewriter, called directly from your browser.", download: "Download backend", guide: "View setup guide →"
            };
            Object.keys(labels).forEach(function (key) { entry.querySelector('[data-release="' + key + '"]').textContent = labels[key]; });
            entry.querySelector('[data-release="guide"]').href = "/guide#local-gpu" + (zh ? "-zh" : "");
            entry.querySelector('[data-release="download"]').href = "/download";
        }
        translateEntry();
        window.addEventListener("st:langchange", translateEntry);
    }
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initBackendEntry);
    else initBackendEntry();
})();
