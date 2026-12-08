import { bootFailed, reportCanvas } from './addons/boot'; // 启动兜底：IndexedDB / 老 Safari，必须最先求值
import './compat'; // iPad 第五代 / iPadOS 16 Safari 兼容层（独立目录，升级友好）
import { App } from './app';
import { setupEmbed } from './embed';
import './styles.css';
import './addons/install'; // 练字外挂：满墨 + 随机常用字临摹（独立目录，升级原库时保留即可）

const canvas = document.createElement('canvas');
canvas.className = 'stage';
document.body.appendChild(canvas);
setupEmbed(canvas);
try {
  new App(canvas);
  // 只读诊断：不新建 context，不调用 loseContext。
  // 尽早注册镜像（60ms），别等 1.2s —— 原版按需渲染，注册太晚会错过所有帧。
  window.setTimeout(() => reportCanvas(canvas), 60);
} catch (e) {
  bootFailed(e);
  canvas.remove();
  const box = document.createElement('div');
  box.className = 'fatal';
  box.innerHTML = '<h1>这个浏览器无法运行翰墨</h1><p></p>';
  box.querySelector('p')!.textContent = `需要 WebGL2。${e instanceof Error ? e.message : String(e)}`;
  document.body.appendChild(box);
}
