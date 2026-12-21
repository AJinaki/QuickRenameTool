import React from "react";
import ReactDOM from "react-dom/client";
import App, { WINDOW_LABEL } from "./App";

// metal-fx 在 StrictMode 的开发态双挂载下会卡住共享 WebGL 渲染器（见其文档），
// 所以重命名窗口不套 StrictMode；其他窗口保持原样，生产构建不受影响。
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  WINDOW_LABEL === "rename" ? (
    <App />
  ) : (
    <React.StrictMode>
      <App />
    </React.StrictMode>
  ),
);
