(function () {
    var STORAGE_KEY = "sloptotal:lang";
    var DICT = {
        en: {
            "nav.detector": "Detect",
            "nav.polish": "Polish",
            "nav.docs": "Docs",
            "nav.download": "Download",
            "download_page.title": "Download the Local GPU Backend",
            "download_page.lead": "Windows / Linux · NVIDIA ≥ 8 GB VRAM · Python 3.12 · Ollama",
            "nav.compute": "Compute",
            "docs_page.title": "Documentation",
            "docs_page.lead": "User guide, Local GPU backend deployment walkthrough, and API usage instructions.",
            "docs_page.nav_start": "1. User Guide",
            "docs_page.nav_gpu": "2. Local GPU Setup ★",
            "docs_page.nav_llm": "3. Custom LLM APIs",
            "docs_page.nav_dev": "4. Developer REST API",
            "docs_page.nav_dpo": "5. Cloud DPO Training",
            "nav.account": "Account",
            "nav.api": "API",
            "footer.note": "Self-hosted SlopTotal (based on <a href=\"https://github.com/pablocaeg/sloptotal\" target=\"_blank\" rel=\"noopener\">pablocaeg/sloptotal</a> by <a href=\"https://github.com/pablocaeg\" target=\"_blank\" rel=\"noopener\">@pablocaeg</a>).",
            "footer.dev_api": "Dev API Docs",
            "footer.repo": "GitHub Repo",
            "footer.license": "MIT licence",
            "common.close": "Close",
            "common.save": "Save",
            "common.cancel": "Cancel",
            "compute.title": "Compute Allocation",
            "compute.desc": "Assign compute backends independently for detection and polishing. Default Auto mode prefers your Local GPU when online.",
            "compute.detect_label": "Text Detection Backend",
            "compute.detect_auto": "Auto (Local GPU → Server CPU)",
            "compute.local_gpu": "Local GPU Only",
            "compute.server_cpu": "Server CPU Only",
            "compute.polish_label": "Text Polish / Rewrite Backend",
            "compute.polish_auto": "Auto (Local GPU → Client LLM API)",
            "compute.polish_local": "Local GPU (Ollama)",
            "compute.polish_api": "Client-Direct LLM API",
            "compute.polish_api_pick": "Selected LLM API for Polish (routed directly from browser)",
            "compute.local_url_label": "Local GPU Launcher Address",
            "account.title": "Account",
            "account.local_gpu_title": "Local GPU backend",
            "account.save_url": "Save address",
            "account.auth_hint": "Sign in to store your custom OpenAI-compatible LLM APIs in MySQL. API calls are always routed directly from your browser, never through the server.",
            "account.login": "Sign In",
            "account.register": "Register",
            "account.username": "Username",
            "account.password": "Password",
            "account.logout": "Sign Out",
            "account.client_routed_badge": "Browser-direct routing",
            "account.add_api": "Add Custom LLM API",
            "account.api_name": "Label",
            "account.api_model": "Model Name",
            "account.api_url": "OpenAI-Compatible Base URL",
            "account.api_key": "API Key",
            "account.set_default": "Set as default LLM API",
            "account.test_api": "Test Reachability (Client)",
            "account.save_api": "Save API",
            "report.send_polish": "Polish / De-AI →",
            "polish_page.title": "Polish & De-AI Studio",
            "polish_page.lead": "Rewrite high-AI paragraphs via your Local GPU or browser-routed custom LLM API, then automatically re-verify the score.",
            "polish_page.rewrite_via": "Rewrite via:",
            "polish_page.recheck_via": "Re-check via:",
            "polish_page.change_compute": "Change Compute",
            "polish_page.manage_apis": "Manage LLM APIs",
            "polish_page.source_head": "Original Text",
            "polish_page.result_head": "Polished Result",
            "polish_page.placeholder": "Paste text to polish, or jump here from a detection report…",
            "polish_page.out_placeholder": "Polished text will appear here…",
            "polish_page.threshold": "Flag threshold:",
            "polish_page.strength": "Constraint strength:",
            "polish_page.strength_safe": "Safe",
            "polish_page.strength_balanced": "Balanced",
            "polish_page.strength_strong": "Strong",
            "polish_page.register": "Style:",
            "polish_page.reg_auto": "Auto",
            "polish_page.reg_academic": "Academic",
            "polish_page.reg_plain": "Plain Natural",
            "polish_page.no_think": "Disable Thinking (Qwen/GLM/DeepSeek)",
            "polish_page.parallel": "Parallel Best-of-2",
            "polish_page.pivot": "Pivot Back-Translation (R2)",
            "polish_page.cross_model": "Cross-Model Assist (R2)",
            "polish_page.auto_recheck": "Auto re-check score",
            "polish_page.start": "Start Polish",
            "polish_page.open_full_report": "Open full 27-engine report →",
            "home.title": "Is this text generated by AI?",
            "home.lead": "{n} open AI detectors read your text. You get one calibrated score and every engine's vote.",
            "tab.text": "Text",
            "tab.document": "Document",
            "tab.url": "Web page",
            "tab.site": "Website builder",
            "home.placeholder": "Paste the text you want to check",
            "home.drop": "Drop a file here, or <span class=\"tool-drop__choose\">choose a file</span>",
            "home.filetypes": ".pdf, .docx, .txt or .md, up to 10 MB",
            "home.url_label": "Address of the page to analyse",
            "home.url_hint": "SlopTotal fetches the page, keeps the main text and scores it.",
            "home.site_label": "Website to check",
            "home.site_hint": "Was it built with Lovable, v0, Bolt, Base44 or Replit? SlopTotal looks for the markers those builders leave in the sites they deploy.",
            "home.sample": "Try a sample",
            "home.submit": "Analyse text",
            "home.privacy": "Every engine runs on this server. Your text is not sent to OpenAI or any other API.",
            "queue.title": "In the queue",
            "queue.desc": "All engines are busy. Your report opens as soon as it is your turn.",
            "queue.cancel": "Cancel",
            "report.title": "Report",
            "report.scanning": "Scanning…",
            "report.complete": "Complete",
            "report.copy": "Copy link",
            "report.copied": "Copied",
            "report.download": "Download JSON",
            "report.new": "New scan",
            "report.pasted": "Pasted text",
            "report.lang_label": "Language:",
            "report.feedback_badge": "Self-Learning Calibration",
            "report.feedback_title": "Who actually wrote this text?",
            "report.feedback_body": "Your feedback and text are saved locally under <code>feedback/</code> and automatically re-optimize the ensemble weights on this server.",
            "report.fb_human": "A person",
            "report.fb_ai": "AI",
            "report.fb_mixed": "AI, edited by a person",
            "report.fb_unsure": "Not sure",
            "report.breakdown": "Every engine's score",
            "report.col_engine": "Engine",
            "report.col_method": "Method",
            "report.col_likelihood": "AI likelihood",
            "report.col_score": "Score",
            "report.waiting": "Waiting",
            "report.running": "Running",
            "report.analysed_text": "The analysed text",
            "report.summary_progress": "{done} of {total} engines finished.",
            "report.summary_range": "{done} of {total} engines finished (range {lo}–{hi}).",
            "report.summary_done": "{flagged} of {total} engines flag this text on their own. The score weighs each engine by how accurate it measured.",
            "verdict.0": "Clean — likely human-written",
            "verdict.1": "Low risk",
            "verdict.2": "Suspicious",
            "verdict.3": "Likely AI-generated",
            "verdict.4": "Slop detected",
            "polish.badge": "De-AI Polish Studio",
            "polish.title": "Polish high-AI paragraphs in Polish Studio",
            "polish.desc": "Open this text in Polish Studio to iteratively rewrite flagged paragraphs with your Local GPU node (Ollama) or custom LLM API while preserving citations, numbers, and core meaning.",
            "polish.run": "Open Polish Studio & Run →",
            "polish.running": "Polishing…",
            "polish.copy": "Copy polished text",
            "lang.switch": "中文"
        },
        zh: {
            "nav.detector": "检测文本",
            "nav.polish": "改写降AI",
            "nav.docs": "使用文档",
            "nav.download": "下载后端",
            "download_page.title": "下载本地 GPU 后端",
            "download_page.lead": "Windows / Linux · NVIDIA 显卡 ≥ 8 GB 显存 · Python 3.12 · Ollama",
            "nav.compute": "算力配置",
            "docs_page.title": "使用文档与部署指引",
            "docs_page.lead": "功能使用说明、本地显卡后端部署教程（重点）与自定义 API / 开发者接口指南。",
            "docs_page.nav_start": "1. 使用说明",
            "docs_page.nav_gpu": "2. 本地显卡部署 ★",
            "docs_page.nav_llm": "3. 自定义 LLM API",
            "docs_page.nav_dev": "4. 开发者接口",
            "docs_page.nav_dpo": "5. 云端 DPO 模型训练",
            "nav.account": "账户",
            "nav.api": "API",
            "footer.note": "自托管 SlopTotal（基于 <a href=\"https://github.com/pablocaeg\" target=\"_blank\" rel=\"noopener\">@pablocaeg</a> 的开源项目 <a href=\"https://github.com/pablocaeg/sloptotal\" target=\"_blank\" rel=\"noopener\">pablocaeg/sloptotal</a>）。",
            "footer.dev_api": "开发者接口文档",
            "footer.repo": "GitHub 仓库",
            "footer.license": "MIT 许可证",
            "common.close": "关闭",
            "common.save": "保存配置",
            "common.cancel": "取消",
            "compute.title": "按任务算力分配",
            "compute.desc": "可为「检测」与「改写」分别指定后端。默认自动模式下，本机显卡在线时优先调用显卡，离线时平滑回退。",
            "compute.detect_label": "文本检测算力",
            "compute.detect_auto": "自动（本机显卡 → 服务器 CPU）",
            "compute.local_gpu": "仅使用本机显卡",
            "compute.server_cpu": "仅使用服务器 CPU",
            "compute.polish_label": "文本改写 / 降 AI 算力",
            "compute.polish_auto": "自动（本机显卡 → 客户端 LLM API）",
            "compute.polish_local": "仅使用本机显卡 (Ollama)",
            "compute.polish_api": "仅使用浏览器直连 LLM API",
            "compute.polish_api_pick": "用于改写的自定义 LLM API（经客户端浏览器直连，不走服务端）",
            "compute.local_url_label": "本机显卡守护端地址",
            "account.title": "账户",
            "account.local_gpu_title": "本地 GPU 后端",
            "account.save_url": "保存地址",
            "account.auth_hint": "登录后可将你的 OpenAI 兼容大模型 API 保存至 MySQL 数据库；所有 LLM 请求均由你的浏览器直接发出，绝不经过服务端中转。",
            "account.login": "登录",
            "account.register": "注册账号",
            "account.username": "用户名",
            "account.password": "密码",
            "account.logout": "退出登录",
            "account.client_routed_badge": "客户端直连路由",
            "account.add_api": "添加自定义 LLM API",
            "account.api_name": "名称备注",
            "account.api_model": "模型名称",
            "account.api_url": "OpenAI 兼容接口地址 (Base URL)",
            "account.api_key": "API Key",
            "account.set_default": "设为默认 LLM API",
            "account.test_api": "客户端直连测试",
            "account.save_api": "保存到 MySQL",
            "report.send_polish": "前往改写降AI →",
            "polish_page.title": "文本润色与降 AI 工作台",
            "polish_page.lead": "通过本机显卡或浏览器直连的自定义 LLM API 靶向改写高 AI 段落，改写完成后自动复测分数。",
            "polish_page.rewrite_via": "当前改写算力：",
            "polish_page.recheck_via": "当前复测算力：",
            "polish_page.change_compute": "切换算力分配",
            "polish_page.manage_apis": "管理 LLM API",
            "polish_page.source_head": "待改写原文",
            "polish_page.result_head": "改写润色结果",
            "polish_page.placeholder": "在此粘贴需要改写的文本，或从检测报告页一键带文跳转至此…",
            "polish_page.out_placeholder": "改写后的正文将显示在这里…",
            "polish_page.threshold": "改写触发阈值：",
            "polish_page.strength": "约束强度：",
            "polish_page.strength_safe": "安全",
            "polish_page.strength_balanced": "平衡",
            "polish_page.strength_strong": "强力",
            "polish_page.register": "文风语域：",
            "polish_page.reg_auto": "自动识别",
            "polish_page.reg_academic": "学术论文",
            "polish_page.reg_plain": "平实自然",
            "polish_page.no_think": "关闭思考模式（Qwen/GLM/DeepSeek）",
            "polish_page.parallel": "并发双路择优",
            "polish_page.pivot": "跨语回译扰动（第2轮）",
            "polish_page.cross_model": "跨模型协同（第2轮切备用模型）",
            "polish_page.auto_recheck": "改写后自动复测分数",
            "polish_page.start": "开始改写降 AI",
            "polish_page.open_full_report": "打开完整 27 引擎报告 →",
            "home.title": "这段文本是AI生成的吗？",
            "home.lead": "{n} 个开源 AI 检测引擎同时分析你的文本，给出校准后的综合评分与每个引擎的独立投票。",
            "tab.text": "文本",
            "tab.document": "文档",
            "tab.url": "网页",
            "tab.site": "AI 建站识别",
            "home.placeholder": "在此粘贴需要检测的文本",
            "home.drop": "拖拽文件到此处，或<span class=\"tool-drop__choose\">选择文件</span>",
            "home.filetypes": "支持 .pdf、.docx、.txt、.md，最大 10 MB",
            "home.url_label": "要分析的网页地址",
            "home.url_hint": "SlopTotal 会抓取网页正文并进行 AI 文本检测。",
            "home.site_label": "要检查的网站域名",
            "home.site_hint": "检查该网站是否由 Lovable、v0、Bolt、Base44 或 Replit 等 AI 建站工具生成。",
            "home.sample": "填入示例",
            "home.submit": "开始检测",
            "home.privacy": "所有引擎均运行在本机服务器上，文本不会发送给 OpenAI 或其他第三方 API。",
            "queue.title": "排队中",
            "queue.desc": "当前引擎正忙，轮到你时会自动打开报告。",
            "queue.cancel": "取消",
            "report.title": "检测报告",
            "report.scanning": "正在检测…",
            "report.complete": "检测完成",
            "report.copy": "复制链接",
            "report.copied": "已复制",
            "report.download": "下载 JSON",
            "report.new": "新建检测",
            "report.pasted": "粘贴文本",
            "report.lang_label": "语言：",
            "report.feedback_badge": "反馈调权 · 越用越准",
            "report.feedback_title": "这段文本实际是谁写的？",
            "report.feedback_body": "你的反馈与文本将保存在本机 <code>feedback/</code> 目录，并自动重新优化集成权重。",
            "report.fb_human": "人类撰写",
            "report.fb_ai": "AI 生成",
            "report.fb_mixed": "AI 生成并经人工修改",
            "report.fb_unsure": "不确定",
            "report.breakdown": "各引擎详细评分",
            "report.col_engine": "引擎",
            "report.col_method": "方法",
            "report.col_likelihood": "AI 概率",
            "report.col_score": "得分",
            "report.waiting": "等待中",
            "report.running": "运行中",
            "report.analysed_text": "已分析的文本",
            "report.summary_progress": "已完成 {done} / {total} 个引擎。",
            "report.summary_range": "已完成 {done} / {total} 个引擎（当前收敛区间 {lo}–{hi}）。",
            "report.summary_done": "{flagged} / {total} 个引擎单独判定疑似 AI。综合得分按各引擎实测准确率加权校准。",
            "verdict.0": "安全 — 很可能是人类撰写",
            "verdict.1": "低风险",
            "verdict.2": "疑似 AI",
            "verdict.3": "很可能是 AI 生成",
            "verdict.4": "高度疑似 AI 生成",
            "polish.badge": "靶向降 AI 润色工作台",
            "polish.title": "前往润色工作台优化高 AI 段落",
            "polish.desc": "跳转到改写工作台，调用本地 GPU 节点（Ollama）或自定义大模型 API，结合 27 引擎检测迭代优化高分段落，严格保留原文数据、专有名词与文献角标。",
            "polish.run": "前往润色工作台执行 →",
            "polish.running": "正在改写并复测…",
            "polish.copy": "复制改写后全文",
            "lang.switch": "EN"
        }
    };

    function getLang() {
        try {
            var saved = localStorage.getItem(STORAGE_KEY);
            if (saved === "zh" || saved === "en") return saved;
        } catch (e) {}
        return "en";
    }

    function setLang(lang) {
        if (lang !== "zh" && lang !== "en") lang = "en";
        try { localStorage.setItem(STORAGE_KEY, lang); } catch (e) {}
        document.cookie = "st_lang=" + lang + "; path=/; max-age=31536000";
        document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
        apply();
        window.dispatchEvent(new CustomEvent("st:langchange", { detail: { lang: lang } }));
    }

    function t(key, vars) {
        var lang = getLang();
        var str = (DICT[lang] && DICT[lang][key]) || (DICT.en && DICT.en[key]) || key;
        if (vars) {
            Object.keys(vars).forEach(function (k) {
                str = str.replace("{" + k + "}", vars[k]);
            });
        }
        return str;
    }

    function apply() {
        var lang = getLang();
        document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
        document.querySelectorAll("[data-i18n]").forEach(function (el) {
            var key = el.getAttribute("data-i18n");
            var vars = null;
            if (el.dataset.i18nN) vars = { n: el.dataset.i18nN };
            el.textContent = t(key, vars);
        });
        document.querySelectorAll("[data-i18n-html]").forEach(function (el) {
            el.innerHTML = t(el.getAttribute("data-i18n-html"));
        });
        document.querySelectorAll("[data-i18n-placeholder]").forEach(function (el) {
            el.setAttribute("placeholder", t(el.getAttribute("data-i18n-placeholder")));
        });
        var sel = document.getElementById("lang-select");
        if (sel) sel.value = lang;
    }

    window.ST_I18N = { getLang: getLang, setLang: setLang, t: t, apply: apply };

    document.addEventListener("DOMContentLoaded", function () {
        apply();
        var sel = document.getElementById("lang-select");
        if (sel) {
            sel.addEventListener("change", function () {
                setLang(sel.value);
            });
        }
    });
})();
