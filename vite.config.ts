import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
// @ts-expect-error type error without @types/node package
import process from "node:process";
// 应用版本号只认 tauri.conf.json —— 它才是安装包 / exe 的版本（package.json 与
// Cargo.toml 里的版本靠手动同步）。设置页的「关于」区通过 __APP_VERSION__ 读取，
// 类型声明在 src/vite-env.d.ts。
import tauriConf from "./src-tauri/tauri.conf.json" with { type: "json" };
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react()],

  define: {
    __APP_VERSION__: JSON.stringify(tauriConf.version),
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    // 15320 instead of Tauri's default 1420: on this machine Windows (Hyper-V/WSL)
    // reserves random blocks in the dynamic port range → `listen EACCES`
    // （14320 曾经可用，重启后保留区挪动又被划进去）。固定用 15000 以上、
    // 避开当前保留区的端口；重启后若再遇 EACCES 用
    // `netsh interface ipv4 show excludedportrange protocol=tcp` 重新挑。
    // Keep in sync with `build.devUrl` in src-tauri/tauri.conf.json.
    port: 15320,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 15321,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
