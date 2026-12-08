/**
 * 「随机常用字半透明临摹」——完全复用原版已有的字帖（copybook）通道。
 *
 * 原版 DeskScreen 自带 Copybook：底图在墨下面、有 opacity、可拖动缩放，
 * 导出/隐藏/放置全都由原版负责。外挂只做两件事：
 *   - paper.setCopybook(...)      设一份临摹用的配置（不写进 artwork，不污染存档）
 *   - paper.setCopybookImage(...) 把画好的字传进去
 * 所以原版的字帖面板、导出、撤销、作品保存一个都不用改。
 *
 * 性能（iPad5 / A9）：旧版每次 applyAll 都新建 1024×1350 画布、重画 N 个字、
 * 再 deleteTexture + texImage2D + generateMipmap 上传一整张 5MB 纹理。
 * 而 applyAll 由浮层每一个滑杆 input 触发 —— 拖一下墨量就重传一张大纹理，
 * 这是「切换毛笔 / 换字卡卡的」另一半原因。
 * 现在：512 长边（面积 1/4）、按「字+排布+尺寸」缓存画布、纹理仍在就绝不重传，
 * 只有字或排布真的变了才重建；浓度变化只改配置，不碰纹理。
 */
import { glyphCanvas } from './glyph-canvas';
import { state } from './state';

const REV = '__hanmoAddonCopybookRev';
const COPY_KEY = '__hanmoAddonCopyKey';
const COPY_OPACITY = '__hanmoAddonCopyOpacity';

type Desk = any;

/** 最近画过的字帖画布，换字来回切换时直接复用，不重画、不重传。 */
const cache = new Map<string, HTMLCanvasElement>();
const CACHE_MAX = 8;

function cachedGlyph(key: string, char: string, w: number, h: number, density: number): HTMLCanvasElement {
  const hit = cache.get(key);
  if (hit) return hit;
  const canvas = glyphCanvas(char, w, h, density);
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value as string | undefined;
    if (oldest) cache.delete(oldest);
  }
  cache.set(key, canvas);
  return canvas;
}

export function applyGlyphCopybook(desk: Desk) {
  const paper = desk?.paper;
  const art = desk?.artwork;
  if (!paper || !art) return;

  // 图片做成和纸一样的长宽比，铺满整张纸；字由 glyphCanvas 居中画。
  const aspect = Math.max(0.25, Math.min(4, (art.heightCM ?? 1) / Math.max(1e-3, art.widthCM ?? 1)));
  const w = 512; // 原为 1024：面积降到 1/4，A9 上生成 mipmap 快得多
  const h = Math.round(w * aspect);
  const char = state.char || '永';
  const key = `${char}|${state.density}|${w}|${h}`;

  const renderer = paper.renderer as any;
  const texAlive = !!renderer && !!renderer.copyTex;
  const sameTex = desk[COPY_KEY] === key && texAlive;

  if (!sameTex) {
    paper.setCopybookImage(cachedGlyph(key, char, w, h, state.density));
    desk[COPY_KEY] = key;
  }

  // 配置只在「纹理换了」或「浓度变了」时才更新。
  // rev 不再用 Math.random()，否则每次 applyAll 都算「配置变了」白白重绘一帧。
  const opacity = state.opacity;
  if (!sameTex || desk[COPY_OPACITY] !== opacity) {
    const rev = `${key}@${opacity.toFixed(2)}`;
    paper.setCopybook({
      cx: 0.5, cy: 0.5,
      width: 0.94,
      aspect: h / w,
      rotation: 0,
      opacity,
      rev,
    });
    desk[COPY_OPACITY] = opacity;
    desk[REV] = rev;
  }
}

/** 只撤掉外挂自己那一份，不动用户后来放进来的字帖。 */
export function removeGlyphCopybook(desk: Desk) {
  const paper = desk?.paper;
  if (!paper) return;
  const mine = desk[REV];
  const current = paper.copybook;
  if (mine && current && current.rev === mine) {
    paper.setCopybook(null);
    // 不删纹理：原版 shader 在 copybook 为 null 时本来就不画它，
    // 用户的字帖图片也能原样留着。
  }
  desk[REV] = null;
  desk[COPY_KEY] = null;      // 下次打开字帖时重新走一遍配置
  desk[COPY_OPACITY] = null;
}
