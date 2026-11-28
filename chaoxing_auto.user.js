// ==UserScript==
// @name         学习通章节测验 · 批量随机作答（油猴版）
// @namespace    chaoxing-auto-kit
// @version      1.0.0
// @description  在学习通课程页批量进入「章节测验」、随机作答并提交。带开关面板、预演模式与首次运行注意事项。只随机蒙，不追分数。
// @author       chaoxing-auto-kit
// @match        *://*.chaoxing.com/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// ==/UserScript==

/*
 * 与 Node/CDP 版的区别
 * ---------------------
 * CDP 版从浏览器外部用 Page.createIsolatedWorld 伸进任意 iframe 执行 DOM 脚本；
 * 油猴版跑在页面里，跨域 iframe 拿不到 contentDocument，所以改成：
 *   1. 脚本在所有 frame 里都运行一份（@match 通配 + 不加 @noframes）；
 *   2. 顶层框架把命令 postMessage 下发，子框架继续向自己的子框架转发（自动穿透多层 iframe）；
 *   3. 需要回话的命令带上 target=某帧的实例 id，只有那一帧动手，避免旧 iframe 里残留的题目被二次作答/二次提交。
 * 好处：不需要 --remote-debugging-port，不需要另起浏览器，不会碰你的 cookie 库，也不读密码。
 */

(function () {
  'use strict';

  const VERSION = '1.0.0';
  const IS_TOP = (() => { try { return window.top === window.self; } catch (e) { return false; } })();
  const MYID = 'cx' + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
  const MIRROR = (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ==================== 存储：油猴 API 优先，直接注入时退化到 localStorage ==================== */
  const store = {
    get(k, d) {
      try { if (typeof GM_getValue === 'function') { const v = GM_getValue(k); if (v !== undefined && v !== null) return v; } } catch (e) {}
      try { const v = localStorage.getItem('cxauto_' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; }
    },
    set(k, v) {
      try { if (typeof GM_setValue === 'function') { GM_setValue(k, v); return; } } catch (e) {}
      try { localStorage.setItem('cxauto_' + k, JSON.stringify(v)); } catch (e) {}
    }
  };

  /* ==================== 页面内小工具 ==================== */
  const vis = (e) => {
    if (!e) return false;
    const r = e.getBoundingClientRect();
    const s = getComputedStyle(e);
    // 注意：#workpop 是 position:fixed，offsetParent 恒为 null，只能用 rect + computedStyle 判断
    return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
  };

  /* ==================== 帧内处理器（每个 frame 各注册一份） ==================== */
  const H = {
    // 这一帧现在是不是测验页
    state() {
      const qs = [...document.querySelectorAll('div.singleQuesId,div.TiMu')];
      const body = document.body ? document.body.innerText : '';
      const hasSubmit = [...document.querySelectorAll('a,div,span,button')].some((e) => vis(e) && e.textContent.trim() === '提交');
      const done = /已完成/.test(body);
      const scoreM = body.match(/本次成绩\s*([0-9.]+)\s*分/);
      const hasOpts = qs.some((q) => q.querySelector('.num_option, .num_option_dx, textarea, input[type=text]'));
      return {
        hasQuiz: qs.length > 0 && (hasOpts || hasSubmit),
        qCount: qs.length,
        hasSubmit,
        done,
        score: scoreM ? scoreM[1] : '',
        url: location.href.slice(0, 90)
      };
    },

    // 随机作答：兼容单选 .num_option / 多选 .num_option_dx / 判断 data=true|false / 文本框
    fill() {
      const qs = [...document.querySelectorAll('div.singleQuesId')]; // 只查 singleQuesId，混查 .TiMu 会重复作答
      const out = { total: qs.length, answered: 0, ans: [], miss: [] };
      qs.forEach((q) => {
        const qid = (q.id || '').replace('question', '');
        const tyInp = q.querySelector('input[name="answertype' + qid + '"]');
        const qtype = tyInp ? tyInp.value : '';
        const spans = [...q.querySelectorAll('.num_option, .num_option_dx')];
        const inp = q.querySelector('input[name="answer' + qid + '"]');
        const multi = !!q.querySelector('.num_option_dx') || !!q.querySelector('li[role="checkbox"]') || qtype === '1';
        if (!spans.length) {
          const tas = [...q.querySelectorAll('textarea,input[type=text]')];
          tas.forEach((e) => {
            if (e.value) return;
            e.focus(); e.value = '略';
            e.dispatchEvent(new Event('input', { bubbles: true }));
            e.dispatchEvent(new Event('change', { bubbles: true }));
            e.blur();
          });
          if (tas.length) out.answered++; else out.miss.push(qid + ':无选项无输入框');
          out.ans.push(qid + (tas.length ? ':填空x' + tas.length : ':?' + qtype));
          return;
        }
        const n = spans.length;
        const pick = multi
          ? [...Array(n).keys()].sort(() => Math.random() - 0.5)
              .slice(0, Math.min(n, Math.max(2, 1 + Math.floor(Math.random() * n))))
              .map((i) => spans[i])
          : [spans[Math.floor(Math.random() * n)]];
        pick.forEach((s) => { const li = s.closest('li') || s; li.click(); });
        // 校验隐藏域，没写进去就再点
        for (let round = 0; round < 2; round++) {
          const val = inp ? inp.value : '';
          const bad = pick.filter((s) => {
            const ch = s.getAttribute('data');
            const marked = /check_answer/.test(s.className);
            return inp ? (ch && !val.includes(ch)) : !marked;
          });
          if (!bad.length) break;
          bad.forEach((s) => { const li = s.closest('li') || s; li.click(); });
        }
        const okAll = inp ? !!inp.value : pick.every((s) => /check_answer/.test(s.className));
        if (okAll) out.answered++; else out.miss.push(qid + ':写入失败' + qtype);
        out.ans.push(qid + ':' + ((inp && inp.value) || pick.map((s) => s.getAttribute('data')).join('') || '?') + (multi ? '(多)' : ''));
      });
      return out;
    },

    submit() {
      const c = [...document.querySelectorAll('a,div,span,button,input[type=button]')]
        .filter((e) => vis(e) && e.textContent.trim() === '提交');
      if (!c.length) return 'nosubmit';
      const el = c[c.length - 1];
      el.click();
      if (el.parentElement) el.parentElement.click();
      return 'ok';
    },

    confirm() {
      let pop = document.querySelector('#workpop');
      if (!pop) {
        const masks = [...document.querySelectorAll('.maskDiv,.layui-layer,.popDiv')]
          .filter((e) => vis(e) && /确认提交|还有未做完|确定提交/.test(e.textContent || ''));
        pop = masks[masks.length - 1] || null;
      }
      if (!pop || !vis(pop)) return 'nodialog';
      const btns = [...pop.querySelectorAll('a,span,div,button')]
        .filter((e) => vis(e) && /^(提交|确定|是)$/.test(e.textContent.trim()));
      if (!btns.length) return 'nobtn';
      const b = btns[btns.length - 1];
      b.click();
      if (b.parentElement) b.parentElement.click();
      return 'ok';
    },

    clickText(payload) {
      const t = String((payload && payload.text) || '');
      if (!t) return 'notfound';
      const all = [...document.querySelectorAll('a,div,span,li,p,button')].filter((e) => vis(e) && e.children.length === 0);
      let c = all.filter((e) => e.textContent.trim() === t);
      if (!c.length) c = all.filter((e) => e.textContent.trim().startsWith(t));
      if (!c.length) return 'notfound';
      const el = c[c.length - 1];
      el.click();
      if (el.parentElement) el.parentElement.click();
      return 'ok';
    }
  };

  /* ==================== 帧间通信 ==================== */
  const handled = new Set();

  function postDown(msg) {
    const kids = [];
    try { for (let i = 0; i < window.frames.length; i++) kids.push(window.frames[i]); } catch (e) {}
    for (const w of kids) { try { w.postMessage(msg, '*'); } catch (e) {} }
  }

  function exec(action, payload) {
    const fn = H[action];
    if (!fn) return null;
    try { return fn(payload || {}); }
    catch (e) { return { error: String((e && e.message) || e) }; }
  }

  window.addEventListener('message', (ev) => {
    const m = ev.data;
    if (!m || typeof m !== 'object' || m.__cx !== 'cx-cmd') return;
    const key = m.rid + '|' + MYID;
    if (handled.has(key)) return;
    handled.add(key);
    if (ev.source === window) return;      // 自己发的广播回环，忽略
    postDown(m);                           // 先向自己的子框架转发，穿透多层 iframe
    if (m.target && m.target !== MYID) return;
    const data = exec(m.action, m.payload);
    if (data === null) return;
    try { (IS_TOP ? window : window.top).postMessage({ __cx: 'cx-res', rid: m.rid, from: MYID, url: location.href, data }, '*'); } catch (e) {}
  });

  const pending = new Map();
  let ridSeq = 0;

  if (typeof MIRROR.addEventListener === 'function') {
    MIRROR.addEventListener('message', (ev) => {
      const m = ev.data;
      if (!m || typeof m !== 'object' || m.__cx !== 'cx-res') return;
      const rec = pending.get(m.rid);
      if (rec) rec.push(m);
    });
  }

  /**
   * 下发一条命令。
   * @param action 处理器名
   * @param payload 参数
   * @param opts { target: 指定帧实例id | null(广播), waitMs: 收集时长 }
   * @returns Promise<Array<{from,url,data}>>
   */
  function call(action, payload = {}, opts = {}) {
    const target = opts.target || null;
    const waitMs = opts.waitMs || 1200;
    const rid = MYID + '-' + (++ridSeq);
    const bucket = [];
    pending.set(rid, bucket);
    const msg = { __cx: 'cx-cmd', rid, action, payload, target };
    postDown(msg);
    if (!target || target === MYID) {
      const data = exec(action, payload);           // 顶层自己也参与
      if (data !== null) bucket.push({ from: MYID, url: location.href, data });
    }
    return new Promise((resolve) => setTimeout(() => { pending.delete(rid); resolve(bucket.slice()); }, waitMs));
  }

  /* ==================== 目录读写（只在顶层框架用） ==================== */
  // 注意：学习通页面带 CSP，不能 eval，这里必须用真实函数而不是字符串表达式
  function readCatalogRaw() {
    try {
      return [...document.querySelectorAll('.posCatalog_select')].map((e) => {
        const t = (e.textContent || '').replace(/\s+/g, ' ').trim();
        const m = t.match(/(\d+)\s*个待完成任务点/);
        return { t: t, id: (e.id || '').replace(/^cur/, ''), pending: m ? parseInt(m[1], 10) : 0 };
      });
    } catch (e) { return []; }
  }

  function normalizeCatalog(raw) {
    const seen = new Set();
    return raw.map((x) => {
      const t = String(x.t || '')
        .replace(/\s*\d+\s*个待完成任务点.*$/, '')
        .replace(/\s*已完成\s*$/, '')
        .replace(/\s+\d+$/, '')
        .trim();
      return { title: t, id: x.id, pending: x.pending || 0 };
    }).filter((x) => {
      // 层级不固定：1.1 / 8.1.1 三层都要；章标题「8 第七章…」要排除
      if (!/^\d+(\.\d+){1,}\s+\S/.test(x.title)) return false;
      if (seen.has(x.title)) return false;
      seen.add(x.title);
      return true;
    });
  }

  function clickCatalog(ch) {
    const norm = (e) => e.textContent.replace(/\s+/g, ' ').trim();
    const els = [...document.querySelectorAll('.posCatalog_select')];
    let el = null;
    if (ch.id) el = els.find((e) => (e.id || '') === 'cur' + ch.id) || null;
    if (!el) el = els.find((e) => norm(e).startsWith(ch.title)) || els.find((e) => norm(e).includes(ch.title)) || null;
    if (!el) return { status: 'notfound' };
    const cid = (el.id || '').replace(/^cur/, '');
    const target = el.querySelector('.posCatalog_name') || el.querySelector('.posCatalog_level') || el;
    target.click();
    return { status: 'ok', chapterId: cid };
  }

  /* ==================== 引擎（只在顶层框架） ==================== */
  const state = { running: false, stop: false, enabled: false };

  async function waitUntil(pred, tries, ms) {
    for (let i = 0; i < tries; i++) {
      if (pred()) return true;
      await sleep(ms);
    }
    return pred();
  }

  async function pickQuizFrame(totalMs) {
    const t0 = Date.now();
    while (Date.now() - t0 < totalMs) {
      const res = await call('state', {}, { waitMs: 900 });
      const hit = res.find((r) => r.data && r.data.hasQuiz);
      if (hit) return hit;
      if (state.stop) return null;
      await sleep(500);
    }
    return null;
  }

  async function doChapter(ch, log) {
    log('→ ' + ch.title);
    const r1 = clickCatalog(ch);
    if (r1.status !== 'ok') return '未找到';
    const navOk = await waitUntil(() => String(location.href).includes('chapterId=' + r1.chapterId), 12, 800);
    await sleep(1500);
    if (!navOk) log('  导航未确认，继续尝试');

    // 顶部「章节测验」标签：先本帧找，再向所有子框架广播
    let tab = 'notfound';
    for (const name of ['章节测验', '测验', '作业']) {
      if (H.clickText({ text: name }) === 'ok') { tab = name; break; }
      const res = await call('clickText', { text: name }, { waitMs: 800 });
      if (res.some((r) => r.data === 'ok')) { tab = name; break; }
    }
    await sleep(4500);

    let qf = await pickQuizFrame(12000);
    if (!qf) return '无测验(tab=' + tab + ')';

    // 作答：只让选中的那一帧动手（避免旧 iframe 残留题目被重复作答）
    let fill = null;
    for (let attempt = 0; attempt < 3 && !fill; attempt++) {
      const res = await call('fill', {}, { target: qf.from, waitMs: 1400 });
      fill = (res.find((r) => r.data && typeof r.data.total === 'number') || {}).data || null;
      if (!fill) { qf = await pickQuizFrame(6000); if (!qf) break; }
    }
    if (!fill) return '作答失败';

    // 提交（同样只打目标帧；找不到就重新扫，不做广播提交）
    let sb = null;
    for (let attempt = 0; attempt < 3 && sb !== 'ok'; attempt++) {
      const res = await call('submit', {}, { target: qf.from, waitMs: 1400 });
      const hit = res.find((r) => r.data === 'ok' || r.data === 'nosubmit');
      sb = hit ? hit.data : null;
      if (sb !== 'ok') { await sleep(800); qf = await pickQuizFrame(6000); if (!qf) break; }
    }
    await sleep(1000);

    // 二次确认弹窗（#workpop 是 fixed，必须用 rect 判断可见）
    let ok = 'nodialog';
    for (let i = 0; i < 6 && ok !== 'ok'; i++) {
      const res = await call('confirm', {}, { waitMs: 900 });
      if (res.some((r) => r.data === 'ok')) ok = 'ok';
      else await sleep(700);
    }
    await sleep(2600);

    // 读分：提交后测验 iframe 会跳批阅页，帧实例已换，所以这里用广播
    let score = '', done = false;
    for (let i = 0; i < 8 && !score && !done; i++) {
      const res = await call('state', {}, { waitMs: 900 });
      for (const r of res) {
        if (r.data && r.data.score) { score = r.data.score; done = true; break; }
        if (r.data && r.data.done) done = true;
      }
      if (!score && !done) await sleep(1200);
    }

    log('  作答 ' + JSON.stringify(fill) + ' 提交 ' + sb + ' 确认 ' + ok + ' ' + (score ? '得分 ' + score : (done ? '已完成' : '未确认')));
    return score || (done ? '已完成' : '异常');
  }

  async function runBatch(opts, log, onFinish) {
    // 注意：running 只在这里置位。调用方（面板的 start）不能再先置 true，否则会被这里挡住，表现为「点了没反应」。
    if (state.running) return;
    if (!state.enabled) { log('开关是关的，先打开开关'); return; }
    state.running = true;
    state.stop = false;
    state.running = true; state.stop = false;
    try {
      const raw = await (async () => {
        for (let i = 0; i < 10; i++) {
          const r = readCatalogRaw();
          if (r.length) return r;
          await sleep(2000);
        }
        return [];
      })();
      const catalog = normalizeCatalog(raw);
      if (!catalog.length) { log('目录 0 项：页面没就绪或不是课程章节页'); return; }

      const withPending = catalog.filter((x) => x.pending > 0);
      log('目录 ' + catalog.length + ' 项；待完成 ' + withPending.length + ' 项');

      let plan = (opts.all || !withPending.length) ? catalog : withPending;
      if (!opts.all && withPending.length) log('模式：仅做待完成章节');
      else log('模式：全部章节（含已完成）');

      if (opts.from) {
        const si = plan.findIndex((x) => x.title.startsWith(opts.from));
        if (si > 0) plan = plan.slice(si);
        else if (si < 0) log('未找到起始章节 ' + opts.from + '，从第一个开始');
      }
      if (opts.limit) plan = plan.slice(0, opts.limit);

      log('计划 ' + plan.length + ' 章');
      plan.slice(0, 120).forEach((x, i) => log('  ' + (i + 1) + '. ' + x.title + ' 待完成=' + x.pending));

      if (opts.dry) { log('--- 预演结束，未作答 ---'); return; }
      if (!plan.length) return;

      log('==== 开始随机作答（仅限账号本人）====');
      log('动作：逐章随机点选项 → 提交 → 读分；不换课程、不并发、不上传数据');
      log('后果：分数随机(通常 25-40)、会有 0 分，提交记录真实写入本账号');

      const results = [];
      for (const ch of plan) {
        if (state.stop) { log('--- 已停止 ---'); break; }
        const tag = ch.title.slice(0, 22);
        try {
          const r = await doChapter(ch, log);
          results.push([ch.title, r]);
        } catch (e) {
          log('  异常 ' + String((e && e.message) || e).slice(0, 120));
          results.push([ch.title, '异常']);
        }
        await sleep(600);
      }

      log('===== 汇总 =====');
      results.forEach(([t, s]) => log(t + ' => ' + s));
      const scored = results.filter((r) => /^[0-9.]+$/.test(r[1])).map((r) => parseFloat(r[1]));
      if (scored.length) log('有分章节 ' + scored.length + ' 平均 ' + (scored.reduce((a, b) => a + b, 0) / scored.length).toFixed(1));
    } finally {
      state.running = false;
      if (typeof onFinish === 'function') onFinish();
    }
  }

  /* ==================== 调试接口（便于控制台自查，不影响正常使用） ==================== */
  try {
    MIRROR.__cxAutoKit = {
      version: VERSION,
      id: MYID,
      isTop: IS_TOP,
      call,
      exec,
      state: () => H.state(),
      readCatalog: () => normalizeCatalog(readCatalogRaw()),
      scan: () => call('state', {}, { waitMs: 1500 }),
      runBatch,
      flags: state
    };
  } catch (e) { try { console.warn('[学习通批量作答] 调试接口未挂载:', e); } catch (e2) {} }

  /* ==================== UI（只在顶层框架，且只在课程章节课页） ==================== */
  const IS_COURSE_PAGE = /\/mycourse\/studentstudy/.test(location.href);
  if (!IS_TOP || !IS_COURSE_PAGE) return;

  const NOTES = [
    ['适用范围', '学习通网页版课程章节页的「章节测验」。只操作你自己已登录的账号；不要用在别人账号上。'],
    ['分数不可控', '选项是随机点的，均分大约 25–40，必然会出现 0 分。脚本不抓正确答案、不刷高分，也没法做到。'],
    ['记录是真的', '提交会真实写入你的学习记录，通常不可撤销。跑之前请自己确认老师是否允许多次提交/是否允许自动化。'],
    ['课程要求', '如果这门课要求独立完成，请勿使用本工具——是否使用由你自己判断。'],
    ['它做什么', '只在你点「开始」后才动作：点目录 → 点「章节测验」→ 随机填 → 点「提交」→ 点确认 → 读分。不换课程、不并发、不读密码、不上传任何数据。'],
    ['先预演', '第一次建议先点「预演」，看清章数再决定要不要「开始」。']
  ];

  function buildPanel() {
    const css = `
      .cx-panel{position:fixed;right:18px;bottom:18px;width:318px;z-index:2147483000;
        font:12px/1.55 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;color:#e8eaed;
        background:#1f2430;border:1px solid #333b4a;border-radius:10px;
        box-shadow:0 8px 28px rgba(0,0,0,.45);overflow:hidden;user-select:none}
      .cx-panel.cx-min{width:auto}
      .cx-panel.cx-min .cx-body{display:none}
      .cx-head{display:flex;align-items:center;gap:8px;padding:8px 10px;background:#262d3b;cursor:move}
      .cx-title{font-weight:600;font-size:12.5px;flex:1;white-space:nowrap}
      .cx-badge{font-size:10px;color:#8ab4f8;border:1px solid #3a4a63;border-radius:4px;padding:0 4px}
      .cx-x{background:none;border:0;color:#9aa4b2;font-size:14px;cursor:pointer;padding:0 2px;line-height:1}
      .cx-body{padding:10px}
      .cx-row{display:flex;align-items:center;gap:8px;margin-bottom:8px}
      .cx-switch{position:relative;display:inline-block;width:38px;height:20px;flex:none}
      .cx-switch input{opacity:0;width:0;height:0}
      .cx-slider{position:absolute;inset:0;background:#3d4658;border-radius:20px;transition:.18s}
      .cx-slider:before{content:"";position:absolute;width:16px;height:16px;left:2px;top:2px;background:#fff;border-radius:50%;transition:.18s}
      .cx-switch input:checked+.cx-slider{background:#2e7d32}
      .cx-switch input:checked+.cx-slider:before{transform:translateX(18px)}
      .cx-lbl{font-size:11.5px;color:#b6bdc9}
      .cx-stat{margin-left:auto;font-size:11px;color:#8ab4f8;max-width:130px;text-align:right;
        overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      button.cx-btn{border:1px solid #3a4a63;background:#2b3444;color:#dfe4ec;border-radius:6px;
        padding:5px 10px;font-size:11.5px;cursor:pointer}
      button.cx-btn:hover:not(:disabled){background:#354052}
      button.cx-btn:disabled{opacity:.4;cursor:not-allowed}
      button.cx-primary{background:#1a73e8;border-color:#1a73e8;color:#fff}
      button.cx-primary:hover:not(:disabled){background:#2b7fef}
      .cx-opts{flex-wrap:wrap;gap:6px 10px;font-size:11px;color:#b6bdc9}
      .cx-opts label{display:flex;align-items:center;gap:3px;white-space:nowrap}
      .cx-opts input[type=text]{width:52px;background:#171c26;border:1px solid #3a4a63;color:#dfe4ec;
        border-radius:4px;padding:2px 4px;font-size:11px}
      .cx-log{height:132px;overflow:auto;background:#151a23;border:1px solid #2c3444;border-radius:6px;
        padding:6px;font:11px/1.5 Consolas,Menlo,monospace;color:#b9c3d1;white-space:pre-wrap;
        word-break:break-all;user-select:text}
      .cx-foot{justify-content:space-between;margin:6px 0 0;font-size:11px}
      .cx-foot a{color:#8ab4f8;text-decoration:none;cursor:pointer}
      .cx-mask{position:fixed;inset:0;background:rgba(8,10,14,.72);z-index:2147483001;display:flex;
        align-items:center;justify-content:center}
      .cx-modal{width:520px;max-width:92vw;max-height:84vh;overflow:auto;background:#1f2430;color:#e8eaed;
        border:1px solid #333b4a;border-radius:12px;box-shadow:0 12px 40px rgba(0,0,0,.55);
        font:13px/1.7 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif}
      .cx-modal h3{margin:0;padding:14px 18px;font-size:14px;border-bottom:1px solid #2c3444;background:#262d3b;
        border-radius:12px 12px 0 0}
      .cx-modal .cx-notes{padding:14px 18px}
      .cx-notes dl{margin:0}
      .cx-notes dt{font-weight:600;color:#ffd479;margin-top:10px;font-size:12.5px}
      .cx-notes dt:first-child{margin-top:0}
      .cx-notes dd{margin:2px 0 0;color:#c3cad6;font-size:12.5px}
      .cx-modal .cx-actions{display:flex;gap:10px;justify-content:flex-end;padding:12px 18px;
        border-top:1px solid #2c3444;background:#1b212c;border-radius:0 0 12px 12px}
      .cx-modal .cx-actions button{padding:7px 16px;font-size:12.5px}
    `;
    const style = document.createElement('style');
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);

    const panel = document.createElement('div');
    panel.className = 'cx-panel';
    panel.innerHTML = `
      <div class="cx-head">
        <span class="cx-title">学习通批量作答</span>
        <span class="cx-badge">v${VERSION}</span>
        <button class="cx-x" data-act="min" title="收起/展开">—</button>
      </div>
      <div class="cx-body">
        <div class="cx-row">
          <label class="cx-switch"><input type="checkbox" data-act="enable"><span class="cx-slider"></span></label>
          <span class="cx-lbl" data-act="enableLbl">已停用</span>
          <span class="cx-stat" data-act="stat">就绪</span>
        </div>
        <div class="cx-row">
          <button class="cx-btn" data-act="dry">预演</button>
          <button class="cx-btn cx-primary" data-act="start">开始</button>
          <button class="cx-btn" data-act="stop">停止</button>
        </div>
        <div class="cx-row cx-opts">
          <label><input type="checkbox" data-act="all">含已完成章节</label>
          <label>起始 <input type="text" data-act="from" placeholder="如 4.1"></label>
          <label>最多 <input type="text" data-act="limit" placeholder="不限"></label>
        </div>
        <div class="cx-log" data-act="log"></div>
        <div class="cx-row cx-foot">
          <a data-act="notes">注意事项</a>
          <a data-act="clear">清空日志</a>
        </div>
      </div>`;
    document.body.appendChild(panel);

    const $ = (sel) => panel.querySelector('[data-act="' + sel + '"]');
    const logEl = $('log');
    const statEl = $('stat');
    const en = $('enable');
    const enLbl = $('enableLbl');
    const btnDry = $('dry');
    const btnStart = $('start');
    const btnStop = $('stop');

    function log(line) {
      const t = new Date().toLocaleTimeString('zh-CN', { hour12: false });
      logEl.textContent += '[' + t + '] ' + line + '\n';
      logEl.scrollTop = logEl.scrollHeight;
      try { console.log('[油猴]', line); } catch (e) {}
    }
    const setStat = (s) => { statEl.textContent = s; };

    function syncEnabled() {
      en.checked = state.enabled;
      enLbl.textContent = state.enabled ? '已启用' : '已停用';
      const busy = state.running;
      btnDry.disabled = !state.enabled || busy;
      btnStart.disabled = !state.enabled || busy;
      btnStop.disabled = !busy;
    }

    /* ---- 首次运行注意事项 ---- */
    function showNotes(firstRun) {
      const mask = document.createElement('div');
      mask.className = 'cx-mask';
      const items = NOTES.map(([k, v]) => '<dt>' + k + '</dt><dd>' + v + '</dd>').join('');
      mask.innerHTML = `
        <div class="cx-modal">
          <h3>${firstRun ? '首次使用前请先看这几条' : '注意事项'}</h3>
          <div class="cx-notes"><dl>${items}</dl></div>
          <div class="cx-actions">
            <button class="cx-btn" data-ack="no">暂不使用</button>
            <button class="cx-btn cx-primary" data-ack="yes">我已了解，启用</button>
          </div>
        </div>`;
      document.body.appendChild(mask);
      mask.addEventListener('click', (e) => {
        const t = e.target.closest('[data-ack]');
        if (!t) return;
        const yes = t.getAttribute('data-ack') === 'yes';
        store.set('noticeAck', true);
        if (yes) { state.enabled = true; store.set('enabled', true); }
        syncEnabled();
        mask.remove();
        log(yes ? '已阅读注意事项，工具已启用' : '已关闭提示（工具保持停用）');
      });
    }

    function opts() {
      const n = (v) => { const x = parseInt(v, 10); return isFinite(x) && x > 0 ? x : 0; };
      return {
        all: !!$('all').checked,
        from: String($('from').value || '').trim(),
        limit: n($('limit').value)
      };
    }

    function start(dry) {
      if (!state.enabled) { log('先打开开关'); return; }
      if (state.running) { log('正在运行'); return; }
      logEl.textContent = '';
      // running 由 runBatch 自己置位（这里置会被 runBatch 的重入保护挡掉）
      setStat(dry ? '预演中…' : '运行中…');
      Promise.resolve()
        .then(() => runBatch(Object.assign({ dry }, opts()), log, () => {
          syncEnabled();
          setStat('就绪');
        }))
        .then(() => syncEnabled())
        .catch((e) => {
          log('FATAL ' + String((e && e.message) || e));
          state.running = false; syncEnabled(); setStat('出错');
        });
    }

    panel.addEventListener('click', (e) => {
      const t = e.target.closest('[data-act]');
      if (!t) return;
      const act = t.getAttribute('data-act');
      if (act === 'enable') { /* 由 change 处理 */ }
      else if (act === 'min') { panel.classList.toggle('cx-min'); }
      else if (act === 'dry') start(true);
      else if (act === 'start') start(false);
      else if (act === 'stop') { state.stop = true; setStat('正在停止…'); log('已请求停止'); }
      else if (act === 'notes') showNotes(false);
      else if (act === 'clear') { logEl.textContent = ''; }
    });

    en.addEventListener('change', () => {
      state.enabled = en.checked;
      store.set('enabled', state.enabled);
      if (!state.enabled && state.running) { state.stop = true; log('开关关闭，正在停止'); }
      syncEnabled();
      log(state.enabled ? '工具已启用' : '工具已停用');
    });

    /* ---- 拖动 ---- */
    (function drag() {
      const head = panel.querySelector('.cx-head');
      let sx = 0, sy = 0, ox = 0, oy = 0, on = false;
      head.addEventListener('mousedown', (e) => {
        if (e.target.closest('button')) return;
        on = true;
        const r = panel.getBoundingClientRect();
        sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
        panel.style.right = 'auto'; panel.style.bottom = 'auto';
        panel.style.left = r.left + 'px'; panel.style.top = r.top + 'px';
        e.preventDefault();
      });
      document.addEventListener('mousemove', (e) => {
        if (!on) return;
        panel.style.left = Math.max(0, Math.min(innerWidth - 60, ox + e.clientX - sx)) + 'px';
        panel.style.top = Math.max(0, Math.min(innerHeight - 30, oy + e.clientY - sy)) + 'px';
      });
      document.addEventListener('mouseup', () => { on = false; });
    })();

    /* ---- 恢复状态 ---- */
    state.enabled = !!store.get('enabled', false);
    syncEnabled();
    log('已加载 v' + VERSION + '（' + MYID + '）');
    setStat(state.enabled ? '就绪' : '已停用');

    if (!store.get('noticeAck', false)) showNotes(true);
    else if (!state.enabled) log('开关是关的，需要时手动打开');

    if (typeof GM_registerMenuCommand === 'function') {
      try {
        GM_registerMenuCommand('显示/收起面板', () => panel.classList.toggle('cx-min'));
        GM_registerMenuCommand('查看注意事项', () => showNotes(false));
        GM_registerMenuCommand('重置首次提示', () => { store.set('noticeAck', false); log('已重置，下次进页会再提示'); });
      } catch (e) {}
    }
  }

  function boot() {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', buildPanel, { once: true });
    else buildPanel();
  }
  boot();
})();
