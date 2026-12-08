// 地址参数：官网 iframe 嵌入用。只作用于当次打开，不写入用户保存的设置。
//   ?embed=1            嵌入模式：首屏缩放到整张图并居中；始终用桌面布局（小尺寸 iframe 也不切到窄屏上下箭头/底部卡片）。
//                       普通滚轮/触控板滚动交还宿主页面；Ctrl/⌘+滚轮（触控板捏合）缩放画布。
//                       iframe 改尺寸时：用户还没缩放、平移或换过步，就按新尺寸重新取景；已经操作过则保持当前视角。
//   ?theme=light|dark   指定主题；不带或取值不认识时按原逻辑（已保存设置 → 系统主题）
//   ?lang=zh|en         指定界面语言；不带或取值不认识时按原逻辑（已保存设置 → 浏览器语言）
//   ?step=N&point=M     打开时直接点开第 N 步的第 M 个子点（都从 1 算，point 缺省 1），和读者点目录一样。
//                       嵌入模式不带 step 时等同 step=1&point=1；step=0 保持整图总览，不把当前位置落到第 1 步，也不弹出讲解卡；普通模式不带 step 行为不变。
//                       越界或非法值夹到有效范围：step 非数字按 1、负数按 0、超出按最后一步；point 非数字或 <1 按 1、超出按最后一个。
//   ?chrome=0           仅嵌入模式生效：隐藏右上角目录/Contents、设置、连接状态圆点和缩放等浮动控件。不带或取值不是 0/false/no/off 时控件照常显示。
//                       嵌入总览（embed=1&step=0）另会收紧取景边距：不给隐藏的 84px 顶栏留位置，允许缩放到 1.0，左右和上下只留约 12px，让整图贴边铺满 iframe。非嵌入和 step>0 的边距不变。
import { isOverviewPoint } from './lesson.mjs';
const EMBED_ON = new Set(['1', 'true', 'yes', 'on']);
const CHROME_OFF = new Set(['0', 'false', 'no', 'off']);
const THEMES = new Set(['light', 'dark']);
const LANGS = new Set(['zh', 'en']);

/** @param {string | URLSearchParams | null | undefined} search */
export function parseViewParams(search) {
  const params = search instanceof URLSearchParams ? search : new URLSearchParams(String(search ?? ''));
  const pick = (name, allowed) => {
    const value = params.get(name)?.trim().toLowerCase();
    return value && allowed.has(value) ? value : null;
  };
  const embedRaw = params.get('embed');
  const embed = embedRaw !== null && EMBED_ON.has(embedRaw.trim().toLowerCase());
  const chromeRaw = params.get('chrome');
  const chrome = !(embed && chromeRaw !== null && CHROME_OFF.has(chromeRaw.trim().toLowerCase()));
  return { embed, chrome, theme: pick('theme', THEMES), lang: pick('lang', LANGS), start: parseStart(params, embed) };
}

const int = raw => {
  const text = String(raw ?? '').trim();
  return /^[+-]?\d+$/.test(text) ? Number.parseInt(text, 10) : NaN;
};

/** 打开时要点开的位置：null 表示不动（普通模式默认）；step 为 0 表示整图总览；独立页 point 为 0 表示整步概览。 */
function parseStart(params, embed) {
  const stepRaw = params.get('step');
  if (stepRaw === null) return embed ? { step: 1, point: 1 } : null;
  const step = int(stepRaw), point = int(params.get('point'));
  return {
    step: Number.isNaN(step) ? 1 : Math.max(0, step),
    point: !embed && point === 0 ? 0 : (Number.isNaN(point) || point < 1 ? 1 : point),
  };
}

/**
 * 把 1 起算的步/子点序号落到课程里实际的 id；越界夹到最后一个。整图总览（step 0）或没有步骤时返回 null。
 * 子点序号只数正文子点（「模块图位置」这类 overview 子点不算，与目录、步骤条一致）；point 为 0 或该步没有子点时整步打开。
 */
export function resolveStart(steps, start) {
  if (!start || start.step < 1 || !steps?.length) return null;
  const target = steps[Math.min(start.step, steps.length) - 1];
  if (start.point === 0) return { stepId: target.id, pointId: null };
  const points = (target.points ?? []).filter(point => !isOverviewPoint(point));
  return { stepId: target.id, pointId: points.length ? points[Math.min(start.point, points.length) - 1].id : null };
}

export const viewParams = parseViewParams(typeof window === 'undefined' ? '' : window.location?.search);
