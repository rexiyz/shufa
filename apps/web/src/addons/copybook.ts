/**
 * 「随机常用字半透明临摹」——完全复用原版已有的字帖（copybook）通道。
 *
 * 原版 DeskScreen 自带 Copybook：底图在墨下面、有 opacity、可拖动缩放，
 * 导出/隐藏/放置全都由原版负责。外挂只做两件事：
 *   - paper.setCopybook(...)      设一份临摹用的配置（不写进 artwork，不污染存档）
 *   - paper.setCopybookImage(...) 把画好的字传进去
 * 所以原版的字帖面板、导出、撤销、作品保存一个都不用改。
 */
import { glyphCanvas } from './glyph-canvas';
import { state } from './state';

const REV = '__hanmoAddonCopybookRev';

type Desk = any;

export function applyGlyphCopybook(desk: Desk) {
  const paper = desk?.paper;
  const art = desk?.artwork;
  if (!paper || !art) return;

  // 图片做成和纸一样的长宽比，铺满整张纸；字由 glyphCanvas 居中画。
  const aspect = Math.max(0.25, Math.min(4, (art.heightCM ?? 1) / Math.max(1e-3, art.widthCM ?? 1)));
  const w = 1024;
  const h = Math.round(w * aspect);
  const canvas = glyphCanvas(state.char || '永', w, h, state.density);

  const rev = Math.random().toString(36).slice(2);
  paper.setCopybook({
    cx: 0.5, cy: 0.5,
    width: 0.94,
    aspect: h / w,
    rotation: 0,
    opacity: state.opacity,
    rev,
  });
  paper.setCopybookImage(canvas);
  (desk as any)[REV] = rev;
}

/** 只撤掉外挂自己那一份，不动用户后来放进来的字帖。 */
export function removeGlyphCopybook(desk: Desk) {
  const paper = desk?.paper;
  if (!paper) return;
  const mine = (desk as any)[REV];
  const current = paper.copybook;
  if (mine && current && current.rev === mine) {
    paper.setCopybook(null);
    // 不删纹理：原版 shader 在 copybook 为 null 时本来就不画它，
    // 用户的字帖图片也能原样留着。
  }
  (desk as any)[REV] = null;
}
