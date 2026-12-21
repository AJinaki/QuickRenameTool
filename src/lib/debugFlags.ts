/**
 * 调试 / 预览参数的统一解析入口（只读 window.location.search）。
 *
 * 全部参数一览（改这里之前先同步对应功能点的注释）：
 * - ?preview=rename|settings     用示例数据填充页面，不调用任何 Tauri 命令（纯浏览器可开）
 * - ?phase=loading               悬浮球直接进加载态，便于单独检查 BotAvatar 外观
 * - ?debug=1                     悬浮球的拖放诊断事件流 + FPS HUD（NOACTIVATE 窗口里 DevTools 不好开）
 * - ?probe=gooey                 渲染 gooey 探针页（App.tsx 的窗口路由分支）
 * - ?theme=light|dark            写死主题，配置和预览事件都不再改动它（lib/theme.ts）
 * - ?blur=…                      gooey 菜单的模糊试验位（GooeyPresetMenu）
 * - ?passthrough=region|hittest  切换穿透实现，L3 对比用（commands/window.rs）
 */

/** 读单个 URL 参数。参数在页面生命周期内不变，调用点自行决定要不要 useMemo。 */
export function debugParam(name: string): string | null {
  return new URLSearchParams(window.location.search).get(name);
}
