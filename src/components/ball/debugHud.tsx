/**
 * 悬浮球的两个调试面板（?debug=1 才渲染）。
 *
 * 这个 NOACTIVATE 窗口里 DevTools 不好开，所以把诊断信息直接画在屏幕上：
 * - DropDebug：拖放事件流（通道 A/B/C 的 onEvent 都汇到这里，见 FloatingBall）
 * - DebugHud：FPS + 关键状态快照
 */

import { useEffect, useMemo, useState } from "react";

import { debugParam } from "../../lib/debugFlags";

export function DropDebug({
  events,
  phase,
}: {
  events: { type: string; detail: string }[];
  phase: string;
}) {
  const enabled = useMemo(() => debugParam("debug") === "1", []);
  if (!enabled) return null;
  return (
    <div className="drop-debug">
      <div className="drop-debug-head">phase: {phase}</div>
      {events.length === 0 && <div className="drop-debug-row">（还没有拖放事件）</div>}
      {events.map((e, i) => (
        <div key={i} className={`drop-debug-row is-${e.type}`}>
          <b>{e.type}</b> {e.detail}
        </div>
      ))}
    </div>
  );
}

export function DebugHud({ state }: { state: Record<string, unknown> }) {
  const enabled = useMemo(() => debugParam("debug") === "1", []);
  const [fps, setFps] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let frames = 0;
    let last = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      frames++;
      if (now - last >= 500) {
        setFps(Math.round((frames * 1000) / (now - last)));
        frames = 0;
        last = now;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [enabled]);

  if (!enabled) return null;
  return (
    <div className="debug-hud">
      {fps} fps · dpr {window.devicePixelRatio}
      <br />
      {JSON.stringify(state)}
    </div>
  );
}
