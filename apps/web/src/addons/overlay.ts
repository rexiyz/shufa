/**
 * 外挂自己的浮层 UI。原版整个界面画在一个 canvas 里，这里用一层 DOM，
 * 不碰 canvas、不碰原版任何面板/布局代码，升级时不会冲突。
 *
 * 默认展开，横向两列，停靠在「顶部工具栏之下、纸张之上」的空白带；
 * 拖标题栏可挪到任意位置（收起成小胶囊后也能拖），位置会记住。
 */
import { state, saveState, DEFAULT_TOP } from './state';
import { formatText, formatJSON, dlog, runGLProbe } from './diagnostics';
import { setMirror } from './boot';
import { steadyState } from './defaults';

const CSS = `
#hanmo-addons{position:fixed;left:12px;top:76px;z-index:40;width:min(420px,92vw);
  font:12px/1.5 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif;color:#ece7dc;
  /* 不用 backdrop-filter：A9 / WebKit16 上这块毛玻璃盖在实时 WebGL 画布上，
     画布每变一帧都要重算整块模糊，是老 iPad 最典型的掉帧来源。
     改成不透明纯色，视觉几乎一样，合成开销归零。 */
  background:#181613;border:1px solid #4a4338;border-radius:12px;
  box-shadow:0 6px 24px rgba(0,0,0,.38);overflow:hidden;
  touch-action:none;user-select:none;-webkit-user-select:none}
#hanmo-addons *{box-sizing:border-box}
#hanmo-addons.ha-dragging{background:rgba(24,22,19,.7);box-shadow:0 10px 34px rgba(0,0,0,.55)}
#hanmo-addons .ha-head{display:flex;align-items:center;gap:8px;
  padding:5px 10px;cursor:grab;user-select:none;border-bottom:1px solid #3a352c}
#hanmo-addons.ha-dragging .ha-head{cursor:grabbing}
#hanmo-addons.ha-closed .ha-head{border-bottom:0;padding:6px 9px}
#hanmo-addons .ha-head b{flex:1;font-size:12px;font-weight:600;letter-spacing:.02em;white-space:nowrap}
#hanmo-addons .ha-head span{font-size:10.5px;color:#c8a86a;white-space:nowrap}
#hanmo-addons .ha-icon{font:inherit;font-size:11px;color:#c8a86a;background:transparent;
  border:1px solid #5a5142;border-radius:6px;padding:1px 6px;cursor:pointer;flex:none}
#hanmo-addons.ha-closed .ha-icon{display:none}
/* 收起时仍留「诊断」，黑屏时随时能展开查环境 */
#hanmo-addons.ha-closed #ha-diag{display:inline-block}
#hanmo-addons .ha-body{padding:8px 10px 9px}
#hanmo-addons.ha-closed{width:auto;min-width:0}
#hanmo-addons.ha-closed .ha-body{display:none}
#hanmo-addons .ha-grid{display:grid;grid-template-columns:1fr 1fr;gap:5px 12px}
#hanmo-addons .ha-item{display:flex;align-items:center;gap:6px;min-width:0}
#hanmo-addons label{font-size:11px;color:#cfc7b8;flex:none;white-space:nowrap}
#hanmo-addons input[type=range]{flex:1;min-width:40px;accent-color:#d8b878}
#hanmo-addons input[type=checkbox]{accent-color:#d8b878;width:13px;height:13px;flex:none}
#hanmo-addons .ha-val{font-size:10px;color:#d8b878;width:28px;text-align:right;flex:none}
#hanmo-addons button{font:inherit;font-size:11px;color:#e4dccb;background:#38332b;
  border:1px solid #5a5142;border-radius:7px;padding:3px 6px;cursor:pointer;white-space:nowrap;flex:none}
#hanmo-addons button:active{background:#4a4336}
#hanmo-addons input[type=text],#hanmo-addons select{font:inherit;font-size:11px;color:#e4dccb;
  background:#2b2822;border:1px solid #5a5142;border-radius:7px;padding:3px 5px;min-width:0;flex:none}
#hanmo-addons input[type=text]{width:32px;text-align:center;font-size:14px}
#hanmo-addons select{width:80px}
#hanmo-addons .ha-char{font:600 18px/1 "KaiTi","STKaiti","Songti SC",serif;color:#e6cf9a;
  min-width:24px;text-align:center;flex:none}
/* 诊断面板：全屏、可滚动、可截图；只在点「诊断」时出现 */
#ha-diag-panel{position:fixed;inset:0;z-index:60;display:none;flex-direction:column;
  background:rgba(12,12,13,.96);color:#e8e2d4;
  font:11px/1.45 -apple-system,"PingFang SC",monospace;
  -webkit-user-select:text;user-select:text;touch-action:auto}
#ha-diag-panel.ha-show{display:flex}
#ha-diag-panel .ha-dh{display:flex;align-items:center;gap:8px;padding:10px 12px;
  border-bottom:1px solid #4a4338;flex:none;background:#1b1a17}
#ha-diag-panel .ha-dh b{flex:1;font-size:13px}
#ha-diag-panel .ha-dh button{font:12px/1.4 -apple-system,sans-serif;color:#e4dccb;
  background:#38332b;border:1px solid #5a5142;border-radius:7px;padding:5px 10px}
#ha-diag-panel pre{flex:1;overflow:auto;margin:0;padding:12px;white-space:pre-wrap;
  word-break:break-all;font:10.5px/1.5 "SFMono-Regular",Menlo,Consolas,monospace;color:#dcd3be}
#ha-diag-panel .ha-df{padding:8px 12px;border-top:1px solid #4a4338;color:#a89c86;
  font-size:10px;flex:none}
`;

export interface Overlay {
  refresh(): void;
}

export function mountOverlay(
  onChange: () => void,
  onNext?: () => void,
  onStabilizer?: (v: number) => void,
): Overlay {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);

  const box = document.createElement('div');
  box.id = 'hanmo-addons';
  box.innerHTML = `
    <div class="ha-head" title="拖标题栏可挪到任意空白处（收起后也能拖），位置会记住；点「换」＝换字 + 铺一张干净新纸">
      <b>练字外挂</b>
      <button class="ha-icon" id="ha-reset" title="放回默认空白位置">↺ 归位</button>
      <button class="ha-icon" id="ha-reload" title="重新加载页面">⟳ 重载</button>
      <button class="ha-icon" id="ha-mirror" title="自动＝轻量高频镜像；关＝WebGL 直出（零延迟，若不黑屏就用它）；开＝持续镜像">镜像·自动</button>
      <button class="ha-icon" id="ha-diag" title="展开设备诊断，可截图 / 复制给我">⚙ 诊断</button>
      <span id="ha-toggle">收起 ▾</span>
    </div>
    <div class="ha-body">
      <div class="ha-grid">
        <div class="ha-item">
          <label><input type="checkbox" id="ha-fullink"> 满墨</label>
          <input type="range" id="ha-ink" min="0.4" max="1" step="0.01">
          <span class="ha-val" id="ha-ink-v"></span>
        </div>
        <div class="ha-item">
          <label><input type="checkbox" id="ha-cb"> 字帖</label>
          <span class="ha-char" id="ha-char"></span>
          <input type="text" id="ha-input" maxlength="1" placeholder="字">
          <button id="ha-next" title="换一个常用字，并铺一张干净的新纸">换</button>
        </div>
        <div class="ha-item">
          <label>浓度</label><input type="range" id="ha-op" min="0.06" max="0.7" step="0.01">
          <span class="ha-val" id="ha-op-v"></span>
        </div>
        <div class="ha-item">
          <label>排布</label>
          <select id="ha-density">
            <option value="1">单字</option><option value="2">四字</option><option value="3">九字</option>
          </select>
          <label><input type="checkbox" id="ha-auto"> 换纸换字</label>
        </div>
        <div class="ha-item">
          <label title="原版笔迹低通：1=最防抖（约 0.11s 跟随，笔会略慢），0=完全跟手">跟手</label>
          <input type="range" id="ha-stab" min="0" max="1" step="0.05">
          <span class="ha-val" id="ha-stab-v"></span>
        </div>
      </div>
      <div class="ha-status" id="ha-kernel"></div>
      <div class="ha-status" id="ha-status"></div>
    </div>`;
  document.body.appendChild(box);

  // 诊断面板：独立于浮层，展开时占满屏、文字可选可复制，方便直接截图给我。
  const diag = document.createElement('div');
  diag.id = 'ha-diag-panel';
  diag.innerHTML = `
    <div class="ha-dh">
      <b>设备诊断 · shufa</b>
      <button id="ha-d-copy">复制全文</button>
      <button id="ha-d-json">导出JSON</button>
      <button id="ha-d-close">关闭</button>
    </div>
    <pre id="ha-d-text"></pre>
    <div class="ha-df">截图或点「复制全文」粘贴给我即可；控制台也可用 shufaDebug() / shufaDebugText()</div>`;
  document.body.appendChild(diag);
  const dText = diag.querySelector<HTMLElement>('#ha-d-text')!;
  const dShow = () => {
    diag.classList.add('ha-show');
    runGLProbe(); // 一次性，区分「宿主 GPU 不干活」与「原版渲染失败」
    dText.textContent = formatText();
    dlog('诊断面板展开');
  };
  const dHide = () => diag.classList.remove('ha-show');

  const copyText = (s: string) => {
    const fallback = () => {
      const ta = document.createElement('textarea');
      ta.value = s;
      ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px';
      document.body.appendChild(ta);
      ta.focus(); ta.select(); ta.setSelectionRange(0, s.length);
      let ok = false;
      try { ok = document.execCommand('copy'); } catch { /* ignore */ }
      ta.remove();
      return ok;
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(s).then(
        () => { dText.textContent = '✓ 已复制，粘贴给我即可\n\n' + s; },
        () => { dText.textContent = fallback() ? '✓ 已复制，粘贴给我即可\n\n' + s : '复制失败，请长按下方文字选择拷贝\n\n' + s; },
      );
    } else {
      dText.textContent = fallback() ? '✓ 已复制，粘贴给我即可\n\n' + s : '复制失败，请长按下方文字选择拷贝\n\n' + s;
    }
  };

  diag.querySelector<HTMLButtonElement>('#ha-d-copy')!.addEventListener('click', () => copyText(formatText()));
  diag.querySelector<HTMLButtonElement>('#ha-d-json')!.addEventListener('click', () => {
    const s = formatJSON();
    try {
      const url = URL.createObjectURL(new Blob([s], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url; a.download = 'shufa-debug.json';
      document.body.appendChild(a); a.click(); a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 3000);
      dText.textContent = '已尝试下载 shufa-debug.json（iOS 可能改为打开新页）\n\n' + formatText();
    } catch { copyText(s); }
  });
  diag.querySelector<HTMLButtonElement>('#ha-d-close')!.addEventListener('click', dHide);
  for (const t of ['pointerdown', 'pointermove', 'pointerup', 'wheel', 'click']) {
    diag.addEventListener(t, (e) => e.stopPropagation());
  }
  // 展开时每 2 秒刷新一次（诊断本身只读；不展开就完全不跑）
  window.setInterval(() => { if (diag.classList.contains('ha-show')) dText.textContent = formatText(); }, 2000);
  if (new URLSearchParams(location.search).has('debug') || new URLSearchParams(location.search).has('diag')) dShow();

  const $ = <T extends HTMLElement = HTMLElement>(id: string) => box.querySelector<T>('#' + id)!;
  const head = box.querySelector<HTMLElement>('.ha-head')!;
  const toggle = $<HTMLElement>('ha-toggle');

  /** 默认位置：水平居中、贴在工具栏与纸之间的空白带；之后夹在视窗内。 */
  const place = () => {
    const w = box.offsetWidth, h = box.offsetHeight;
    // 居中按设计宽度算，不依赖首帧是否已应用 CSS（样式未重排时 offsetWidth 会偏小）。
    const designW = Math.min(420, innerWidth * 0.92);
    // 靠左停靠：临摹字在纸中央，浮层只压左上角一小块米字格。
    // 居中会把大字整块盖住（真机 768×948 截图里就是这样）。
    const want = state.pos ?? { x: Math.max(4, Math.min(12, innerWidth - designW)), y: DEFAULT_TOP };
    const maxX = Math.max(4, innerWidth - w - 4);
    const maxY = Math.max(4, innerHeight - h - 4);
    const x = Math.min(maxX, Math.max(4, want.x));
    const y = Math.min(maxY, Math.max(4, want.y));
    box.style.left = `${x}px`;
    box.style.top = `${y}px`;
    state.pos = { x, y };
  };

  const refresh = () => {
    $<HTMLInputElement>('ha-fullink').checked = state.fullInk;
    $<HTMLInputElement>('ha-ink').value = String(state.inkLevel);
    $<HTMLElement>('ha-ink-v').textContent = Math.round(state.inkLevel * 100) + '%';
    $<HTMLInputElement>('ha-cb').checked = state.copybook;
    $<HTMLElement>('ha-char').textContent = state.char;
    $<HTMLInputElement>('ha-input').value = state.char;
    $<HTMLInputElement>('ha-op').value = String(state.opacity);
    $<HTMLElement>('ha-op-v').textContent = Math.round(state.opacity * 100) + '%';
    $<HTMLSelectElement>('ha-density').value = String(state.density);
    $<HTMLInputElement>('ha-auto').checked = state.autoNew;
    $<HTMLButtonElement>('ha-mirror').textContent =
      state.mirror === 'auto' ? '镜像·自动' : state.mirror === 'on' ? '镜像·开' : '镜像·关';
    const st = steadyState().stabilizer;
    $<HTMLInputElement>('ha-stab').value = String(st);
    $<HTMLElement>('ha-stab-v').textContent = st >= 0.95 ? '防抖'
      : st <= 0.05 ? '跟手' : Math.round((1 - st) * 100) + '%';
    box.classList.toggle('ha-closed', !state.open);
    toggle.textContent = state.open ? '收起 ▾' : '展开 ▴';
    place();
  };

  const changed = () => { saveState(); refresh(); onChange(); };
  /**
   * 滑杆 input 每帧都来一次。旧版走 changed() → refresh() → place()，
   * place() 读 offsetWidth/offsetHeight 会强制同步布局，A9 上拖一下就掉帧。
   * 这里只改对应数值文本 + 应用外挂，不做全量重排。
   */
  const lightChanged = (paint: () => void) => { paint(); saveState(); onChange(); };

  // 标题栏：轻点 = 展开/收起，拖动 = 挪位置（收起状态同样可拖）。
  let drag: { id: number; sx: number; sy: number; ox: number; oy: number; moved: boolean } | null = null;
  head.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button')) return; // 「归位」是按钮，不启动拖动
    drag = {
      id: e.pointerId,
      sx: e.clientX, sy: e.clientY,
      ox: parseFloat(box.style.left) || 0,
      oy: parseFloat(box.style.top) || DEFAULT_TOP,
      moved: false,
    };
    try { head.setPointerCapture(e.pointerId); } catch { /* 某些环境不支持捕获，拖动依然可用 */ }
  });
  head.addEventListener('pointermove', (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    if (!drag.moved) { drag.moved = true; box.classList.add('ha-dragging'); }
    const w = box.offsetWidth, h = box.offsetHeight;
    const x = Math.min(Math.max(4, drag.ox + dx), Math.max(4, innerWidth - w - 4));
    const y = Math.min(Math.max(4, drag.oy + dy), Math.max(4, innerHeight - h - 4));
    box.style.left = `${x}px`;
    box.style.top = `${y}px`;
    state.pos = { x, y };
  });
  const endDrag = (toggleIfClick: boolean) => (e: PointerEvent) => {
    if (!drag || drag.id !== e.pointerId) return;
    const moved = drag.moved;
    drag = null;
    box.classList.remove('ha-dragging');
    if (moved) saveState();
    else if (toggleIfClick) { state.open = !state.open; changed(); }
  };
  head.addEventListener('pointerup', endDrag(true));
  head.addEventListener('pointercancel', endDrag(false));
  head.addEventListener('click', e => e.stopPropagation());

  $<HTMLInputElement>('ha-fullink').addEventListener('change', e => { state.fullInk = (e.target as HTMLInputElement).checked; changed(); });
  $<HTMLInputElement>('ha-ink').addEventListener('input', e => {
    state.inkLevel = +(e.target as HTMLInputElement).value;
    lightChanged(() => { $<HTMLElement>('ha-ink-v').textContent = Math.round(state.inkLevel * 100) + '%'; });
  });
  $<HTMLInputElement>('ha-cb').addEventListener('change', e => { state.copybook = (e.target as HTMLInputElement).checked; changed(); });
  $<HTMLInputElement>('ha-op').addEventListener('input', e => {
    state.opacity = +(e.target as HTMLInputElement).value;
    lightChanged(() => { $<HTMLElement>('ha-op-v').textContent = Math.round(state.opacity * 100) + '%'; });
  });
  $<HTMLSelectElement>('ha-density').addEventListener('change', e => { state.density = +(e.target as HTMLSelectElement).value; changed(); });
  $<HTMLInputElement>('ha-auto').addEventListener('change', e => { state.autoNew = (e.target as HTMLInputElement).checked; changed(); });
  $<HTMLButtonElement>('ha-next').addEventListener('click', () => {
    // 换字 + 换一张干净的新纸（清掉上一张的字迹），由 install.ts 统一处理。
    if (onNext) onNext();
    else changed();
  });
  $<HTMLInputElement>('ha-input').addEventListener('change', e => {
    const v = (e.target as HTMLInputElement).value.trim().slice(0, 1);
    if (v) { state.char = v; changed(); }
  });
  $<HTMLButtonElement>('ha-reset').addEventListener('click', (e) => {
    e.stopPropagation();
    state.pos = null;
    place();
    saveState();
  });

  // 别让浮层上的手势传到 canvas 上变成笔画 / 触发原版的全局指针跟踪
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
    box.addEventListener(type, e => e.stopPropagation());
  }
  box.addEventListener('wheel', e => e.stopPropagation(), { passive: true });
  window.addEventListener('resize', () => place());

  // 内核标识默认可见（纯字符串，零开销）：不点「⚙ 诊断」也能截图给我看是什么环境。
  const ua = navigator.userAgent;
  const g = (re: RegExp) => { const m = ua.match(re); return m ? m[1] : null; };
  const os = g(/(?:CPU OS|iPhone OS|Android) ([\d_.]+)/), wk = g(/AppleWebKit\/([\d.]+)/);
  const saf = g(/Version\/([\d.]+)/), chr = g(/(?:Chrome|CriOS)\/([\d.]+)/);
  const dev = /iPad/.test(ua) ? 'iPad' : /iPhone|iPod/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Macintosh/.test(ua) ? 'Mac' : '桌面';
  const host = /Safari/.test(ua) && !/(?:CriOS|FxiOS|EdgiOS|QQBrowser|MicroMessenger)/.test(ua) ? 'Safari' : /AppleWebKit/.test(ua) ? '内嵌WebView' : '其他内核';
  const sys = os ? (dev === 'Android' ? ' ' : ' iOS ') + os.replace(/_/g, '.') : '';
  $<HTMLElement>('ha-kernel').textContent =
    `${dev}${sys} · WebKit ${wk || '—'} · ${chr ? 'Chrome ' + chr : saf ? 'Safari ' + saf : '无Version'} · ${host}`;

  // 启动诊断：原版画布没起来时，浮层自己把原因说出来，不再「只见外挂」。
  const statusEl = $<HTMLElement>('ha-status');
  const started = performance.now();
  const updateStatus = () => {
    const b = (window as any).__hanmoBoot as
      | { phase: string; error: string; storage: string; webgl2: boolean | null;
          frames: number; buffer: string; contextLost: boolean; embedded: boolean;
          mirror: string; mirrorMode: string; snapshots: number; pixels: string;
          lit2d: string; litGPU: string; reloads: number; firstShotMs: number;
          jsError: string; jsWhere: string; mirrorError: string;
          loadFailed: string; loadRecovered: boolean; mirrorChoice: string }
      | undefined;
    if (!b) return;
    const store = b.storage === 'memory' ? '内存存储' : b.storage === 'native' ? '原生存储' : '存储初始化中';
    const detail = `帧${b.frames} · ${b.buffer}${b.webgl2 === false ? ' · 无WebGL2' : ''}`;
    const samp = `2D${b.lit2d}/GPU${b.litGPU}`;
    const secs = ((performance.now() - started) / 1000).toFixed(1);
    // 老 iOS Safari 与内嵌 webview 都开镜像，不能再只看 embedded。
    const mirroring = b.mirror !== 'off';
    let text: string;
    let bad = false;
    if (b.contextLost && b.reloads >= 1) {
      text = `已停止自动重载（防反复刷新）· ${b.error} · ${detail}`;
      bad = true;
    } else if (b.contextLost) {
      text = `画布已黑：WebGL 上下文丢失，重载一次… · ${detail}`;
      bad = true;
    } else if (b.phase === 'failed') {
      text = `原版未启动：${b.error || '未知错误'} · ${detail}`;
      bad = true;
    } else if (b.jsError) {
      // 不依赖镜像状态：Mac 真 Safari 是 mirror=off、帧4，旧版在这里只写
      // 「原版已启动」，把 TypeError 藏得干干净净。现在一律写明来源 + 指向堆栈。
      const tail = (b as any).loadRecovered ? '已降级铺纸' : '已重启渲染';
      text = `JS异常 ${b.jsWhere} · ${b.error || 'Type error'} · ${tail} · 点⚙诊断看堆栈 · ${detail}`;
      bad = !(b as any).loadRecovered;
    } else if ((b as any).loadFailed && !(b as any).loadRecovered) {
      // 三份诊断一致：`TypeError: Type error` 打断 desk.load()。
      // 别再用「画布无像素」把真凶盖掉，直接写出来。
      text = `load 失败 · ${(b as any).loadFailed} · 点⚙诊断看堆栈 · ${detail}`;
      bad = true;
    } else if ((b as any).loadRecovered && mirroring && b.mirror === 'empty') {
      text = `存档已跳过 · 空纸已铺出 · ${detail} · 点⚙诊断`;
      bad = false;
    } else if (b.mirror === 'live') {
      text = `书写中 · 轻量镜像 ~80ms · 点「镜像·关」可零延迟直出 · ${detail}`;
      bad = false;
    } else if (b.mirrorChoice === 'off') {
      text = `WebGL 直出 ✓ 零截图（最跟手）· ${store} · ${detail}`;
      bad = false;
    } else if (mirroring && b.mirror === 'empty') {
      text = `画布无像素 · ${samp} · ${b.mirrorMode} · 点⚙诊断截图给我 · ${secs}s`;
      bad = true;
    } else if (mirroring && (b.mirror === 'ok' || b.mirror === 'software') && b.snapshots > 0) {
      // 帧数停在个位数是原版按需渲染的正常行为，不是卡住。
      const how = b.mirror === 'software' ? '软件截图' : 'DOM镜像';
      text = `${how}出图 ✓ · ${store} · ${detail} · ${samp} · 快照${b.snapshots} · 首图${b.firstShotMs}ms`;
    } else if (mirroring && b.mirror === 'pending') {
      text = `镜像等待首帧… · ${store} · ${detail} · ${samp} · ${b.mirrorMode} · ${secs}s`;
      if (performance.now() - started > 4000) bad = true;
    } else if (b.phase === 'ok' && b.frames < 3) {
      text = `已启动但主循环没跑（帧${b.frames}）· ${detail}`;
      bad = true;
    } else if (b.phase === 'ok' && b.buffer === '0×0') {
      text = `画布尺寸 0×0 · ${store} · 点⚙诊断`;
      bad = true;
    } else if (b.phase === 'ok') {
      text = `原版已启动 · ${store} · ${detail}${mirroring ? ' · 镜像启动中' : ''}`;
    } else if (performance.now() - started > 6000) {
      text = `原版仍在加载… · ${store} · ${detail} · ${secs}s`;
      bad = true;
    } else {
      text = `原版启动中 · ${store} · ${detail}`;
    }
    if (statusEl.textContent !== text) {
      statusEl.textContent = text;
      statusEl.classList.toggle('ha-bad', bad);
      // 不要 place()：状态行含帧数、每秒都在变，place() 读 offsetWidth/
      // offsetHeight 会强制同步布局。位置只在拖动/展开/resize 时重算。
    }
  };
  // 恢复上次的镜像策略（默认「关」＝ WebGL 直出，最跟手）。
  setMirror(state.mirror);
  $<HTMLButtonElement>('ha-mirror').addEventListener('click', (e) => {
    e.stopPropagation();
    const order: ('auto' | 'on' | 'off')[] = ['off', 'auto', 'on'];
    state.mirror = order[(order.indexOf(state.mirror) + 1) % order.length];
    saveState();
    refresh();
    setMirror(state.mirror);
    updateStatus();
  });
  $<HTMLInputElement>('ha-stab').addEventListener('input', (e) => {
    const v = +(e.target as HTMLInputElement).value;
    if (onStabilizer) onStabilizer(v);
    $<HTMLElement>('ha-stab-v').textContent = v >= 0.95 ? '防抖'
      : v <= 0.05 ? '跟手' : Math.round((1 - v) * 100) + '%';
  });

  updateStatus();
  window.setInterval(updateStatus, 1500);

  $<HTMLButtonElement>('ha-reload').addEventListener('click', (e) => {
    e.stopPropagation();
    location.reload();
  });
  $<HTMLButtonElement>('ha-diag').addEventListener('click', (e) => {
    e.stopPropagation();
    dShow();
  });

  refresh();
  return { refresh };
}
