//! The floating command-palette window.

use tauri::{AppHandle, Emitter, Manager, PhysicalPosition};

const LABEL: &str = "main";
const WIDTH: f64 = 720.0;
const HEIGHT: f64 = 480.0;

/// Centers the palette horizontally on the monitor under the cursor,
/// a little above the middle (like Spotlight/Raycast).
fn position_on_active_monitor(app: &AppHandle, window: &tauri::WebviewWindow) {
    let monitor = app
        .cursor_position()
        .ok()
        .and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten())
        .or_else(|| window.current_monitor().ok().flatten());
    let Some(monitor) = monitor else {
        let _ = window.center();
        return;
    };
    // Hidden windows can report a bogus size on Linux, so use the configured one.
    let size = tauri::LogicalSize::new(WIDTH, HEIGHT).to_physical::<u32>(monitor.scale_factor());
    let area = monitor.size();
    let origin = monitor.position();
    let x = origin.x + (area.width as i32 - size.width as i32) / 2;
    let y = origin.y + ((area.height as i32 - size.height as i32) as f64 * 0.32) as i32;
    let _ = window.set_position(PhysicalPosition::new(x, y.max(origin.y)));
}

pub fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        position_on_active_monitor(app, &window);
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        let _ = app.emit("window-shown", ());
    }
}

pub fn hide_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.hide();
    }
    // Hand focus back to the app the user was typing in.
    #[cfg(target_os = "macos")]
    let _ = app.hide();
}

pub fn toggle_main(app: &AppHandle) {
    let visible = app
        .get_webview_window(LABEL)
        .map(|w| w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false))
        .unwrap_or(false);
    if visible {
        hide_main(app);
    } else {
        show_main(app);
    }
}

pub fn navigate(app: &AppHandle, view: &str) {
    show_main(app);
    let _ = app.emit("navigate", view);
}
