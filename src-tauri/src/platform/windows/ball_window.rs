//! 悬浮球窗口的 Win32 平台层。
//!
//! 只做四件事，全部与业务无关：
//! 1. 加 `WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW`（不进任务栏 / Alt+Tab，点击不抢焦点）。
//! 2. 无激活显示（`ShowWindow(SW_SHOWNOACTIVATE)`），避免冷启动抢焦点。
//! 3. 穿透：收起时球外的点击要落到桌面。
//!    - 默认 `hittest`：子类化 `WM_NCHITTEST`，球外返回 `HTTRANSPARENT`。
//!      区域全程不变，拖放期间不触发任何窗口几何变更 —— 这是不丢 drop 的关键。
//!    - 备选 `region`：`SetWindowRgn` 硬裁剪，供 L3 对比。
//! 4. 展开态标记，供命中测试使用。

use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU32, Ordering};

use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    CreateRoundRectRgn, DeleteObject, SetWindowRgn, HGDIOBJ,
};
use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowLongW, GetWindowRect, IsWindowVisible, SetWindowLongW, SetWindowPos, ShowWindow,
    GWL_EXSTYLE, HTCLIENT, HTTRANSPARENT, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE,
    SWP_NOSIZE, SWP_NOZORDER, SW_HIDE, SW_SHOWNOACTIVATE, WM_NCHITTEST, WS_EX_APPWINDOW,
    WS_EX_TOOLWINDOW,
};
#[cfg(not(debug_assertions))]
use windows::Win32::UI::WindowsAndMessaging::WS_EX_NOACTIVATE;

use super::hwnd;

/// 窗口固定逻辑尺寸，与前端 `WINDOW_SIZE` 必须一致
pub const WINDOW_LOGICAL: f64 = 288.0;
/// 球半径逻辑值
pub const BALL_RADIUS_LOGICAL: f64 = 28.0;
/**
 * 收起态的命中半径 = 球半径 28 + 4 的容差（见 `HIT_SLOP_PX`）。
 *
 * 曾经为了拖放临时扩到 48：那时走 Tauri 的 OLE 拖放，而 `HTTRANSPARENT`
 * 会让系统跳过整个窗口，球外收不到 `DragEnter`。现在改用 HTML5 拖放
 * （`dragDropEnabled: false`，见 `useFileDrop.ts`），拖放不再依赖命中区，
 * 于是缩回球本身的尺寸，让球周围恢复「点击穿透到桌面」。
 *
 * 注意 `HIT_SLOP_PX` 是物理像素、不随 DPI 缩放，所以这里给 0，
 * 实际半径由 `HIT_RADIUS_LOGICAL * scale + HIT_SLOP_PX` 得出。
 */
pub const HIT_RADIUS_LOGICAL: f64 = BALL_RADIUS_LOGICAL;
/**
 * 收起态的区域直径（逻辑 px）。
 *
 * 为什么不用贴着球（56）：region 是二值裁剪，超出球的部分会变成一圈「透明但不可穿透」
 * 的环形。之前取 76（给阴影留位）就正好是用户看到的那圈多余拦截。
 * 阴影本来就会被 region 切掉，所以这里优先保证「点得穿」。
 *
 * 注意：现值 116 = 56 + 60，比球径 56 大出一整圈 —— 与早期注释写的「留 4 余量」
 * 对不上，疑似调试期手调的结果。改这个值会改变收起态的点击穿透范围，
 * 这里按现状原样保留，待确认 60 的余量是否有意为之。
 */
const COLLAPSED_REGION_LOGICAL: f64 = 56.0 + 60.0; // = 116，见上：疑似手调值，待确认
/// 展开态圆角矩形半径
const EXPANDED_REGION_RADIUS_LOGICAL: f64 = 16.0;
/// 命中容差（物理像素，不随 DPI 缩放）
const HIT_SLOP_PX: f64 = 4.0;

const SUBCLASS_ID: usize = 0x5152_5442; // "QRTB"

static HWND_RAW: AtomicIsize = AtomicIsize::new(0);
static OPEN: AtomicBool = AtomicBool::new(false);
/// scale * 1000，避免浮点原子缺失
static SCALE_MILLI: AtomicU32 = AtomicU32::new(1000);
/**
 * true = 使用 `SetWindowRgn`（默认）；false = 只做 `WM_NCHITTEST`。
 *
 * 为什么默认改成 region（这是「球外有一大圈 576×576 点不穿」的根因）：
 * `WM_NCHITTEST` 是发给**最上层子窗口**的。WebView2 叠了四层子窗口
 * （`WRY_WEBVIEW` → `Chrome_WidgetWin_0/1` → `Chrome_RenderWidgetHostHWND`
 * → D3D），它们铺满整个窗口且默认全答 `HTCLIENT`；系统问到它们就停了，
 * **根本不会回到主窗口**问我们的子类化，于是主窗口答的 `HTTRANSPARENT`
 * 永远没机会生效。
 *
 * 从外部给那些子窗口挂子类化也试过：wry 自己也子类化了它们，
 * 两套 `DefSubclassProc` 链会互相覆盖，结果反而退化成整窗不可穿透。
 *
 * `SetWindowRgn` 从**窗口形状**层面裁剪，子窗口随窗口一起被裁掉，
 * 是唯一不依赖 WebView2 内部结构的可靠做法。
 * 代价：二值裁剪 ⇒ 圆边有锯齿、阴影被切掉（所以区域比球略大，留一点余量）。
 */
static REGION_MODE: AtomicBool = AtomicBool::new(true);

fn scale() -> f64 {
    SCALE_MILLI.load(Ordering::Relaxed) as f64 / 1000.0
}

pub fn set_scale(s: f64) {
    let v = if s > 0.1 { s } else { 1.0 };
    SCALE_MILLI.store((v * 1000.0).round() as u32, Ordering::Relaxed);
}

/// 安装：保存句柄、装子类过程、贴扩展样式、建立初始区域。
pub fn install(hwnd_raw: isize, scale_factor: f64) {
    HWND_RAW.store(hwnd_raw, Ordering::SeqCst);
    set_scale(scale_factor);

    unsafe {
        let _ = SetWindowSubclass(hwnd(hwnd_raw), Some(ball_subclass_proc), SUBCLASS_ID, 0);
    }

    apply_overlay_styles(hwnd_raw);
    apply_region(hwnd_raw, OPEN.load(Ordering::SeqCst));
}

/// 收起态只放行球心半径内的点，其余一律穿透。展开态整窗可命中。
fn hit_test(lparam: LPARAM) -> LRESULT {
    if OPEN.load(Ordering::Relaxed) {
        return LRESULT(HTCLIENT as isize);
    }

    // lParam 低 16 位是屏幕坐标，按 short 解析才能得到负坐标
    let x = (lparam.0 & 0xFFFF) as u16 as i16 as i32;
    let y = ((lparam.0 >> 16) & 0xFFFF) as u16 as i16 as i32;

    // 用主窗口的矩形算球心：子窗口和主窗口同尺寸同位置，但主窗口的
    // 句柄是全局稳定的，避免在子窗口上再算一次偏移。
    let main = HWND_RAW.load(Ordering::Relaxed);
    if main == 0 {
        return LRESULT(HTCLIENT as isize);
    }
    unsafe {
        let mut rect = RECT::default();
        if GetWindowRect(hwnd(main), &mut rect).is_ok() {
            let s = scale();
            let half = (WINDOW_LOGICAL / 2.0 * s).round() as i32;
            let cx = rect.left + half;
            let cy = rect.top + half;
            let r = HIT_RADIUS_LOGICAL * s + HIT_SLOP_PX;
            let dx = (x - cx) as f64;
            let dy = (y - cy) as f64;
            if dx * dx + dy * dy > r * r {
                return LRESULT(HTTRANSPARENT as isize);
            }
        }
    }
    LRESULT(HTCLIENT as isize)
}

/// `WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW`，并清掉 `WS_EX_APPWINDOW`。
///
/// 注意两点：
/// 1. tao 建窗时会加 `WS_EX_APPWINDOW`，它优先于 TOOLWINDOW，会让球出现在任务栏里，
///    必须显式清掉。
/// 2. tao 在可见性 / 置顶标志变化时会整体重写扩展样式，所以每次 show 之后都要重贴。
pub fn apply_overlay_styles(hwnd_raw: isize) {
    if hwnd_raw == 0 {
        return;
    }
    let h = hwnd(hwnd_raw);
    unsafe {
        let ex = GetWindowLongW(h, GWL_EXSTYLE);
        // 调试构建下不加 WS_EX_NOACTIVATE，允许窗口接收焦点以打开 DevTools（F12）。
        #[cfg(debug_assertions)]
        let want = (ex | (WS_EX_TOOLWINDOW.0) as i32) & !(WS_EX_APPWINDOW.0 as i32);
        #[cfg(not(debug_assertions))]
        let want = (ex | (WS_EX_NOACTIVATE.0 | WS_EX_TOOLWINDOW.0) as i32)
            & !(WS_EX_APPWINDOW.0 as i32);
        if want != ex {
            SetWindowLongW(h, GWL_EXSTYLE, want);
        }
        let _ = SetWindowPos(
            h,
            None,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
        );
    }
}

/// 无激活显示：不抢前台、不抢输入法焦点。
pub fn show_no_activate(hwnd_raw: isize) {
    if hwnd_raw == 0 {
        return;
    }
    unsafe {
        let _ = ShowWindow(hwnd(hwnd_raw), SW_SHOWNOACTIVATE);
    }
    apply_overlay_styles(hwnd_raw);
}

/// 隐藏。必须和显示走同一条路（原生 `ShowWindow`）。
///
/// 球从来不是通过 Tauri 的 `show()` 显示的，所以 tao 的可见性标志一直是「隐藏」。
/// Tauri 的 `WebviewWindow::hide()` 只是比较前后标志，发现没变化就直接返回，
/// 不会调 `SW_HIDE` —— 球其实还在屏幕上（打开重命名 / 设置窗口时压在最上面）。
pub fn hide(hwnd_raw: isize) {
    if hwnd_raw == 0 {
        return;
    }
    unsafe {
        let _ = ShowWindow(hwnd(hwnd_raw), SW_HIDE);
    }
}

pub fn set_open(open: bool) {
    OPEN.store(open, Ordering::SeqCst);
    apply_region(HWND_RAW.load(Ordering::Relaxed), open);
}

/// 球此刻是否真的在屏幕上（问的是系统，不是 tao 的标志）。
///
/// 和 [`hide`] 同一个原因：球走原生 `ShowWindow` 显示，tao 的可见性标志一直停在
/// 「隐藏」，`WebviewWindow::is_visible()` 永远是 false，判断不了「球是不是被面板盖住了」。
pub fn is_shown(hwnd_raw: isize) -> bool {
    if hwnd_raw == 0 {
        return false;
    }
    unsafe { IsWindowVisible(hwnd(hwnd_raw)).as_bool() }
}

pub fn is_open() -> bool {
    OPEN.load(Ordering::Relaxed)
}

/// 切换穿透实现，用于 L3 的 A1 / A2 对比。
pub fn set_region_mode(enabled: bool) {
    REGION_MODE.store(enabled, Ordering::SeqCst);
    apply_region(HWND_RAW.load(Ordering::Relaxed), OPEN.load(Ordering::Relaxed));
}

fn apply_region(hwnd_raw: isize, open: bool) {
    if hwnd_raw == 0 {
        return;
    }
    let h = hwnd(hwnd_raw);

    // 访问 hittest 模式：清掉区域、整窗参与绘制。
    // （保留给对比调试：?passthrough=hittest）
    if !REGION_MODE.load(Ordering::Relaxed) {
        unsafe {
            let _ = SetWindowRgn(h, None, true);
        }
        return;
    }

    let s = scale();
    unsafe {
        let rgn = if open {
            let d = (WINDOW_LOGICAL * s).round() as i32;
            let r = (EXPANDED_REGION_RADIUS_LOGICAL * s).round() as i32;
            CreateRoundRectRgn(0, 0, d + 1, d + 1, r * 2, r * 2)
        } else {
            // 区域坐标是**相对窗口左上角**的，球心在窗口正中，
            // 所以必须居中（之前直接写 (0,0) 会把球整个切掉）。
            let d = (COLLAPSED_REGION_LOGICAL * s).round() as i32;
            let full = (WINDOW_LOGICAL * s).round() as i32;
            let off = (full - d) / 2;
            CreateRoundRectRgn(off, off, off + d + 1, off + d + 1, d, d)
        };

        if rgn.0.is_null() {
            return;
        }
        // 成功后 region 归系统所有，不能再 DeleteObject
        if SetWindowRgn(h, Some(rgn), true) == 0 {
            let _ = DeleteObject(HGDIOBJ(rgn.0));
        }
    }
}

unsafe extern "system" fn ball_subclass_proc(
    h: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    _data: usize,
) -> LRESULT {
    if msg == WM_NCHITTEST {
        // 与子窗口共用同一套判断，避免两处逻辑分叉
        return hit_test(lparam);
    }

    unsafe { DefSubclassProc(h, msg, wparam, lparam) }
}
