/**
 * 悬浮球几何 —— 纯函数，不依赖 DOM / Tauri，方便单测与复用。
 *
 * 全部单位是 CSS 逻辑像素（DIP）。窗口固定 288×288，永不改尺寸：
 * 收起时只有 56px 球参与命中，其余区域靠 Win32 层穿透。
 */

export const WINDOW_SIZE = 288;
export const BALL_SIZE = 56;
export const BALL_RADIUS = BALL_SIZE / 2;
export const NODE_SIZE = 48;
export const NODE_RADIUS = NODE_SIZE / 2;
/**
 * 环半径 80（球心到节点中心的距离）：相邻节点间隙 = 80 - 48 = 32px，
 * 球与节点间隙 = 80 - 28 - 24 = 28px。槽位固定 6 格后相邻两格的中心距恒等于
 * 环半径（正六边形的边），所以这两个间隙不随预设数量变化。
 * 两者都大于 goo 的桥接距离（blur=10 约 15~20px），所以展开后的静止态不黏连；
 * 而展开/收起途中节点都从球心出发穿过彼此，天然形成液桥与拉伸。
 *
 * 可调范围约 72~120：超过 120（窗口半宽 144 - 节点半径 24）节点会被窗口边裁掉，
 * 低于 72 则静止态开始黏连。这个范围内 Rust 侧不用改（展开态区域就是整个窗口）。
 */
const RING_RADIUS = 80;
export const MAX_NODES = 6;
/**
 * 第 0 格的方向（单位：度，顺时针为正）。屏幕 y 轴向下，所以
 * 3 点 = 0°、6 点 = 90°、9 点 = 180°、12 点 = 270°（即 -90°）。
 * 现在从 9 点方向起顺时针排：9 → 11 → 1 → 3 → 5 → 7 点。
 */
const START_ANGLE = 180;

/** 组中心（也是球心）在窗口内的坐标 */
const CENTER = WINDOW_SIZE / 2;

/** 节点 / 球的基准定位点：让元素中心落在组中心 */
export const NODE_BASE = (WINDOW_SIZE - NODE_SIZE) / 2; // 120
export const BALL_BASE = (WINDOW_SIZE - BALL_SIZE) / 2; // 116

/** 命中容差：节点半径 + 12px */
const HIT_RADIUS = NODE_RADIUS + 12;

/**
 * 展开时相邻两个节点的出发时间差：第 i 个比第 i-1 个晚这么久出发，
 * 即从起始格起顺时针逐个弹出（收起不错峰，见 GooeyPresetMenu）。
 * 展开 bouncy 曲线起步很快，100ms 时前一个节点已走出约 65%，能读出先后；
 * 6 个节点时最后一个 500ms 出发。调大更明显，调小更含蓄。
 */
export const STAGGER_MS = 100;
/**
 * 加载态小机器人的尺寸（CSS px）。
 * 比球径 56 略小 —— BotAvatar 的 canvas 会画得比盒子大一圈再负边距拉回，
 * 铺满球面反而会顶到边缘。
 */
export const BOT_SIZE = 40;
/** 新实现的展开/收起时长 */
export const OPEN_MS = 550;
export const CLOSE_MS = 250;
/**
 * 收起时的整层下沉动画时长（官方 Anticipation on close）。
 * 与 `GooeyPresetMenu` 的 ANTICIPATE_MS 必须一致 —— CSS 读的就是它。
 */
export const ANTICIPATE_MS = 700;
/**
 * 收起动画全部落定后再把命中区缩回球，否则动画还没停，
 * 尾部点击/移动会穿透到桌面。
 */
export const COLLAPSE_ANIM_MS = Math.max(CLOSE_MS, ANTICIPATE_MS) + 60;
export const IDLE_MS = 8000;
export const LEAVE_COLLAPSE_MS = 150;

export const OVERFLOW_ID = "__overflow";

export type PresetLike = { id: string; name: string };

export type PresetNode = {
  /** 预设 id，或溢出占位 __overflow */
  id: string;
  /** 球面上显示的文字（前 2 字，溢出为 ⋯） */
  shortName: string;
  /** 完整名称，用于 tooltip / aria-label */
  fullName: string;
  /** 相对基准点的偏移 */
  x: number;
  y: number;
  /** 组中心坐标系下的绝对坐标 */
  cx: number;
  cy: number;
  overflow: boolean;
  /** 是不是默认预设（拖入文件落空白处用的那个），节点右上角画星标 */
  isDefault: boolean;
};

/**
 * 固定槽位的环形布局：一圈固定 `max` 格（从 `START_ANGLE` 方向起、顺时针，每格 360/max 度），
 * 第 i 个预设落在第 i 格。角度格按槽位数均分而不是按实际节点数 ——
 * 预设不足时剩下的格子空着不画，这样同一个预设总在同一个位置。
 * 超过 6 个预设时，末位变成「⋯」溢出节点。
 * `defaultName` 用来标出默认预设（星标），不传则没有节点带星。
 */
export function buildNodes(
  presets: PresetLike[],
  max = MAX_NODES,
  defaultName?: string,
): PresetNode[] {
  const total = presets.length;
  if (total === 0) return [];
  const count = Math.min(total, max);
  const overflow = total > max;
  // 角度格按槽位数 `max` 均分，而不是按实际节点数 —— 节点少的格子留空
  const step = 360 / max;

  return Array.from({ length: count }, (_, i) => {
    const isOverflow = overflow && i === count - 1;
    const preset = presets[i];
    const angle = ((START_ANGLE + step * i) * Math.PI) / 180;
    const x = Math.cos(angle) * RING_RADIUS;
    const y = Math.sin(angle) * RING_RADIUS;
    return {
      id: isOverflow ? OVERFLOW_ID : preset.id,
      shortName: isOverflow ? "⋯" : preset.name.slice(0, 2),
      fullName: isOverflow ? "更多预设" : preset.name,
      x,
      y,
      cx: CENTER + x,
      cy: CENTER + y,
      overflow: isOverflow,
      isDefault: !isOverflow && preset.name === defaultName,
    };
  });
}

/**
 * 物理像素坐标 → CSS 坐标。
 * Tauri 的 DragDropEvent.position 是相对 webview 左上角的 PhysicalPosition。
 */
export function toCssPoint(
  physical: { x: number; y: number },
  scaleFactor: number,
): { x: number; y: number } {
  const s = scaleFactor > 0 ? scaleFactor : 1;
  return { x: physical.x / s, y: physical.y / s };
}

/** 最近节点命中：返回索引，未命中返回 -1 */
export function hitTestNodes(
  nodes: PresetNode[],
  x: number,
  y: number,
  tolerance = HIT_RADIUS,
): number {
  let best = -1;
  let bestDist = Infinity;
  for (let i = 0; i < nodes.length; i++) {
    const d = Math.hypot(x - nodes[i].cx, y - nodes[i].cy);
    if (d <= tolerance && d < bestDist) {
      best = i;
      bestDist = d;
    }
  }
  return best;
}

const ACCEPTED = new Set([".pdf", ".png", ".jpg", ".jpeg"]);

export function isAcceptedPath(path: string): boolean {
  const dot = path.lastIndexOf(".");
  if (dot < 0) return false;
  return ACCEPTED.has(path.slice(dot).toLowerCase());
}

export function filterAccepted(paths: string[]): string[] {
  return paths.filter(isAcceptedPath);
}

/** 文件基名，用于展示 */
export function baseName(path: string): string {
  const i = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return i >= 0 ? path.slice(i + 1) : path;
}
