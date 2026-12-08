/**
 * 外挂自己的浮层 UI。原版整个界面画在一个 canvas 里，这里用一层 DOM，
 * 不碰 canvas、不碰原版任何面板/布局代码，升级时不会冲突。
 *
 * 默认展开，横向两列，停靠在「顶部工具栏之下、纸张之上」的空白带；
 * 拖标题栏可挪到任意位置（收起成小胶囊后也能拖），位置会记住。
 */
import { state, saveState, DEFAULT_TOP } from './state';

const CSS = `
#hanmo-addons{position:fixed;left:12px;top:76px;z-index:40;width:min(420px,92vw);
  font:12px/1.5 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif;color:#ece7dc;
  /* 半透明：默认展开时纸上的临摹字仍能透出来，不再「挡住原版设计」 */
  background:rgba(24,22,19,.58);border:1px solid #4a4338;border-radius:12px;
  box-shadow:0 6px 24px rgba(0,0,0,.38);backdrop-filter:blur(12px);overflow:hidden;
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
`;

export interface Overlay {
  refresh(): void;
}

export function mountOverlay(onChange: () => void, onNext?: () => void): Overlay {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);

  const box = document.createElement('div');
  box.id = 'hanmo-addons';
  box.innerHTML = `
    <div class="ha-head" title="拖标题栏可挪到任意空白处（收起后也能拖），位置会记住；点「换」＝换字 + 铺一张干净新纸">
      <b>练字外挂</b>
      <button class="ha-icon" id="ha-reset" title="放回默认空白位置">↺ 归位</button>
      <button class="ha-icon" id="ha-reload" title="画布全黑时点这里重新加载">⟳ 重载</button>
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
      </div>
      <div class="ha-status" id="ha-status"></div>
    </div>`;
  document.body.appendChild(box);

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
    box.classList.toggle('ha-closed', !state.open);
    toggle.textContent = state.open ? '收起 ▾' : '展开 ▴';
    place();
  };

  const changed = () => { saveState(); refresh(); onChange(); };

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
  $<HTMLInputElement>('ha-ink').addEventListener('input', e => { state.inkLevel = +(e.target as HTMLInputElement).value; changed(); });
  $<HTMLInputElement>('ha-cb').addEventListener('change', e => { state.copybook = (e.target as HTMLInputElement).checked; changed(); });
  $<HTMLInputElement>('ha-op').addEventListener('input', e => { state.opacity = +(e.target as HTMLInputElement).value; changed(); });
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

  // 启动诊断：原版画布没起来时，浮层自己把原因说出来，不再「只见外挂」。
  const statusEl = $<HTMLElement>('ha-status');
  const started = performance.now();
  const updateStatus = () => {
    const b = (window as any).__hanmoBoot as
      | { phase: string; error: string; storage: string; webgl2: boolean | null;
          frames: number; buffer: string; contextLost: boolean; embedded: boolean;
          mirror: string; snapshots: number; pixels: string;
          reloads: number; firstShotMs: number }
      | undefined;
    if (!b) return;
    const store = b.storage === 'memory' ? '内存存储' : b.storage === 'native' ? '原生存储' : '存储初始化中';
    const detail = `帧${b.frames} · ${b.buffer}${b.webgl2 === false ? ' · 无WebGL2' : ''}`;
    const secs = ((performance.now() - started) / 1000).toFixed(1);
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
    } else if (b.embedded && b.mirror === 'empty') {
      text = `此预览不输出 WebGL 像素（抽样${b.pixels}）· 请用 Safari 打开 · ${secs}s`;
      bad = true;
    } else if (b.embedded && b.mirror === 'ok' && b.snapshots > 0) {
      // 帧数停在个位数是原版按需渲染的正常行为，不是卡住。
      text = `镜像出图 ✓ · ${store} · ${detail} · 像素${b.pixels} · 快照${b.snapshots} · 首图${b.firstShotMs}ms`;
    } else if (b.embedded && b.mirror === 'pending') {
      // 不再只写「镜像启动中」：把抽样结果和已等待时间说出来，一眼能分辨卡在哪。
      text = `镜像等待首帧… · ${store} · ${detail} · 抽样${b.pixels} · ${secs}s`;
      if (performance.now() - started > 4000) bad = true;
    } else if (b.phase === 'ok' && b.frames < 3) {
      text = `已启动但主循环没跑（帧${b.frames}）· ${detail}`;
      bad = true;
    } else if (b.phase === 'ok' && b.buffer === '0×0') {
      text = `画布尺寸 0×0 · ${store} · 请用 Safari 打开`;
      bad = true;
    } else if (b.phase === 'ok') {
      text = `原版已启动 · ${store} · ${detail}${b.embedded ? ' · 镜像启动中' : ''}`;
    } else if (performance.now() - started > 6000) {
      text = `原版仍在加载… · ${store} · ${detail} · ${secs}s`;
      bad = true;
    } else {
      text = `原版启动中 · ${store} · ${detail}`;
    }
    if (statusEl.textContent !== text) {
      statusEl.textContent = text;
      statusEl.classList.toggle('ha-bad', bad);
      place();
    }
  };
  updateStatus();
  window.setInterval(updateStatus, 1000);

  $<HTMLButtonElement>('ha-reload').addEventListener('click', (e) => {
    e.stopPropagation();
    location.reload();
  });

  refresh();
  return { refresh };
}
