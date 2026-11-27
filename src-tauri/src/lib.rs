mod commands;
mod gdrive;
mod otpauth;
mod providers;
mod settings;
mod state;
mod totp;
mod vault;
mod window;

use std::time::Duration;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use state::AppState;

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open easy2fa", true, None::<&str>)?;
    let add = MenuItem::with_id(app, "add", "Add account…", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "Settings…", true, None::<&str>)?;
    let lock = MenuItem::with_id(app, "lock", "Lock vault", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit easy2fa", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[&open, &add, &settings, &PredefinedMenuItem::separator(app)?, &lock, &PredefinedMenuItem::separator(app)?, &quit],
    )?;
    let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?;
    TrayIconBuilder::with_id("main")
        .icon(icon)
        .icon_as_template(true)
        .tooltip("easy2fa")
        .menu(&menu)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => window::show_main(app),
            "add" => window::navigate(app, "add"),
            "settings" => window::navigate(app, "settings"),
            "lock" => {
                app.state::<AppState>().peek().lock_vault();
                let _ = app.emit("locked", ());
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app)?;
    Ok(())
}

/// Locks the vault after the configured idle time.
fn spawn_auto_lock(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(15)).await;
            let state = app.state::<AppState>();
            let mut inner = state.peek();
            let minutes = inner.settings.auto_lock_minutes;
            if minutes > 0 && inner.session.is_some() && inner.last_activity.elapsed() >= Duration::from_secs(minutes as u64 * 60) {
                inner.lock_vault();
                drop(inner);
                let _ = app.emit("locked", ());
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| window::show_main(app)))
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec!["--hidden"])))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        window::toggle_main(app);
                    }
                })
                .build(),
        )
        .setup(|app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            app.manage(AppState::new(dir));

            let shortcut = app.state::<AppState>().peek().settings.shortcut.clone();
            if let Err(e) = app.global_shortcut().register(shortcut.as_str()) {
                eprintln!("easy2fa: couldn't register shortcut {shortcut}: {e}");
            }

            build_tray(app.handle())?;
            spawn_auto_lock(app.handle().clone());

            if !std::env::args().any(|a| a == "--hidden") {
                window::show_main(app.handle());
            }
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::Focused(false) => {
                let hide = window.app_handle().state::<AppState>().peek().hide_on_blur;
                if hide {
                    let _ = window.hide();
                }
            }
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = window.hide();
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            commands::status,
            commands::create_vault,
            commands::unlock,
            commands::lock,
            commands::change_password,
            commands::list_items,
            commands::copy_code,
            commands::add_account,
            commands::import_uri,
            commands::update_account,
            commands::toggle_favorite,
            commands::delete_account,
            commands::account_uri,
            commands::update_settings,
            commands::set_hide_on_blur,
            commands::hide_window,
            commands::open_url,
            commands::export_backup,
            commands::import_backup,
            commands::set_sync_folder,
            commands::sync_now,
            commands::onepassword_connect,
            commands::onepassword_disconnect,
            commands::bitwarden_connect,
            commands::bitwarden_disconnect,
            commands::gdrive_connect,
            commands::gdrive_disconnect,
            commands::gdrive_inspect,
            commands::gdrive_restore,
            commands::gdrive_backup,
        ])
        .run(tauri::generate_context!())
        .expect("error while running easy2fa");
}
