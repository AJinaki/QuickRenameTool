use std::path::PathBuf;

fn main() {
    // 图标是构建脚本编进 exe 的：Windows 上 exe 的文件图标和运行时的窗口 / 任务栏图标
    // 都来自 icons/icon.ico 编出的资源；其它平台的窗口图标在编译期读配置里的第一个 .png
    // （icons/32x32.png）。tauri_build 只把 tauri.conf.json 和前端产物登记为重建条件，
    // 不含图标文件 —— 不补这两行，只换图标时构建脚本不会重跑，exe 里链接的还是旧图标。
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=icons/32x32.png");

    tauri_build::build();

    // 把 pdfium.dll 复制到 target 输出目录（exe 旁边），保证 `cargo run` /
    // `tauri dev` 直接可用 —— llm.rs 运行时按「exe 同目录 → 资源目录 → 系统」找它。
    // 正式安装包由 tauri.conf.json 的 bundle.resources 负责（见 conf 里 resources）。
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let dll = manifest.join("pdfium.dll");
    if !dll.exists() {
        // 缺失不算构建错误：运行时会降级为直发 PDF 原始数据（见 llm.rs），并给出提示
        println!("cargo:warning=src-tauri/pdfium.dll 不存在，PDF 转图片回退不可用（获取方式见 docs/打包手册-可运行Exe.md）");
        return;
    }

    // OUT_DIR = target/<profile>/build/<pkg>-<hash>/out，向上三级到 <profile> 目录
    let out_dir = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    let profile_dir = out_dir
        .parent()
        .and_then(|p| p.parent())
        .and_then(|p| p.parent());
    if let Some(dest) = profile_dir.map(|p| p.join("pdfium.dll")) {
        // 内容没变就不重写，避免每次构建都动文件时间
        let changed = match std::fs::read(&dest) {
            Ok(old) => old != std::fs::read(&dll).unwrap_or_default(),
            Err(_) => true,
        };
        if changed {
            let _ = std::fs::copy(&dll, &dest);
        }
        println!("cargo:rerun-if-changed=pdfium.dll");
    }
}
