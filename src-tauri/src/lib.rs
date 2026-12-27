//! Tauri v2 application shell. Product identity lives in `brand.json` (see `brand`).

use std::path::PathBuf;
use std::sync::Mutex;

pub mod analytics;
pub mod brand;
pub mod commands;
pub mod continuation;
pub mod data_management;
pub mod db;
pub mod developer_search;
pub mod device_sync;
mod export_format;
pub mod features;
pub mod headless_index;
pub mod importer;
pub mod indexer;
mod library_revision;
mod memory;
mod message_bookmarks;
mod paths;
pub mod pricing;
pub mod project_activity;
pub mod project_export;
pub mod remote;
pub mod resume;
mod session_navigation;
mod session_review;
pub mod sync;
pub mod updates;

/// Shared application state managed by Tauri.
#[derive(Debug, Default)]
pub struct AppState {
    /// Database path resolved at startup (`db::db_path()`).
    pub db_path: Mutex<PathBuf>,
}

fn show_main_window(app: &tauri::AppHandle) {
    use tauri::Manager;
    #[cfg(target_os = "macos")]
    let _ = app.show();
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(target_os = "linux")]
        {
            // Tao can drop focus while its cached minimized state awaits a GTK
            // event. Present on the UI thread to restore and activate together.
            let main = window.clone();
            let diagnostic =
                std::env::var_os("HESSION_NATIVE_SMOKE_ISOLATED").is_some_and(|value| value == "1");
            if diagnostic {
                eprintln!("Native activation queued");
            }
            let _ = window.run_on_main_thread(move || {
                use gtk::prelude::GtkWindowExt;
                if let Ok(window) = main.gtk_window() {
                    use gtk::prelude::{Cast, WidgetExt};
                    // A launcher request has no GTK input event timestamp.
                    // CURRENT_TIME can become a stale cached user time; ask
                    // X11 for a fresh timestamp for this explicit activation.
                    let native = window.window();
                    let timestamp = native
                        .as_ref()
                        .and_then(|native| native.downcast_ref::<gdkx11::X11Window>())
                        .map(gdkx11::functions::x11_get_server_time)
                        .unwrap_or(gtk::gdk::ffi::GDK_CURRENT_TIME as u32);
                    // The WM can already be iconic while GTK still caches a
                    // mapped window. Remap that same widget to bypass the stale
                    // mapping state; hiding does not destroy its webview.
                    let wm_state = native.as_ref().and_then(|native| {
                        native.downcast_ref::<gdkx11::X11Window>()?;
                        let atom = gtk::gdk::Atom::intern("WM_STATE");
                        gtk::gdk::property_get(native, &atom, &atom, 0, 16, 0).and_then(
                            |(_, format, bytes)| {
                                (format == 32 && bytes.len() >= 4)
                                    .then(|| u32::from_ne_bytes(bytes[..4].try_into().unwrap()))
                            },
                        )
                    });
                    if diagnostic {
                        eprintln!(
                            "Native activation running: WM state {wm_state:?}, GTK state {:?}",
                            native.as_ref().map(|native| native.state())
                        );
                    }
                    if wm_state == Some(3) {
                        window.hide();
                    }
                    window.deiconify();
                    window.present_with_time(timestamp);
                    if let Some(native) = native {
                        native.focus(timestamp);
                        native.display().flush();
                    }
                }
            });
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }
}

pub fn run() {
    let db_path = db::db_path();
    let db_path_for_setup = db_path.clone();
    tauri::Builder::default()
        // CLI dispatch happens in main before this builder. Only desktop launches
        // share an instance, including launches from a different app version.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            show_main_window(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(commands::ExportState::default())
        .manage(project_export::ProjectArchiveState::default())
        .manage(AppState {
            db_path: Mutex::new(db_path),
        })
        .setup(move |app| {
            use tauri::Manager;
            if let Some(w) = app.get_webview_window("main") {
                #[cfg(target_os = "linux")]
                let _ = w.with_webview(|webview| {
                    use webkit2gtk::{SettingsExt, WebContextExt, WebViewExt};
                    let view = webview.inner();
                    // This app keeps one local document; browser navigation
                    // caches retain resources we cannot navigate back to.
                    if let Some(context) = view.context() {
                        context.set_cache_model(webkit2gtk::CacheModel::DocumentViewer);
                    }
                    if let Some(settings) = view.settings() {
                        settings.set_enable_page_cache(false);
                    }
                });
                let _ = w.show();
            }
            // Initialize on a blocking worker; the frontend starts sync after its first library paint.
            let path = db_path_for_setup.clone();
            tauri::async_runtime::spawn_blocking(move || {
                if let Err(error) = db::open_db(&path) {
                    eprintln!(
                        "{} could not initialize the database at {}: {error}",
                        brand::NAME,
                        path.display()
                    );
                } else {
                    analytics::request_refresh(&path, false);
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            message_bookmarks::list_message_bookmarks,
            message_bookmarks::inspect_message_bookmark,
            message_bookmarks::save_message_bookmark,
            message_bookmarks::edit_message_bookmark,
            message_bookmarks::resolve_message_bookmark,
            features::get_optional_features,
            features::set_continuation_enabled,
            continuation::get_continuation_info,
            continuation::launch_continuation,
            continuation::list_continuation_packages,
            continuation::cleanup_continuation_packages,
            device_sync::get_device_sync_settings,
            device_sync::get_device_sync_status,
            device_sync::preview_device_sync,
            device_sync::test_device_sync_relay,
            device_sync::setup_device_sync,
            device_sync::join_device_sync,
            device_sync::set_device_sync_enabled,
            device_sync::run_device_sync,
            device_sync::stop_device_sync,
            device_sync::create_device_sync_invitation,
            device_sync::disconnect_device_sync,
            device_sync::export_device_sync_recovery_key,
            device_sync::reset_device_sync_checkpoint,
            project_export::prepare_project_archive,
            project_export::write_project_archive,
            project_export::cancel_project_archive,
            project_export::release_project_archive,
            project_activity::project_catalog,
            project_activity::project_files,
            project_activity::project_activity,
            project_activity::file_history,
            project_activity::recorded_git,
            project_activity::inspect_git,
            commands::ping,
            indexer::start_indexing,
            indexer::indexing_status,
            indexer::pause_indexing,
            indexer::session_delta,
            indexer::recent_local_sessions,
            indexer::observed_library_revision,
            commands::get_health,
            commands::search_sessions,
            developer_search::developer_search,
            commands::search_session_entries,
            session_navigation::get_recently_opened_sessions,
            session_navigation::get_session_quick_look,
            session_navigation::get_branch_sessions,
            commands::get_session,
            commands::read_transcript_entry,
            commands::update_session_annotations,
            session_review::get_session_review,
            session_review::edit_session_review,
            session_review::open_session_work_link,
            commands::begin_export,
            commands::cancel_export,
            commands::finish_export,
            commands::preview_transcript_export,
            commands::export_sessions,
            commands::get_agents,
            commands::get_projects,
            commands::get_facets,
            commands::get_stats,
            commands::get_analytics,
            commands::refresh_analytics,
            commands::get_pricing_status,
            commands::sync_pricing,
            commands::get_pricing_overrides,
            commands::save_pricing_override,
            commands::delete_pricing_override,
            commands::get_sync_status,
            commands::get_sync_checkpoints,
            commands::start_sync,
            commands::stop_sync,
            resume::get_resume_info,
            resume::resume_session,
            resume::list_terminals,
            resume::get_terminal_preference,
            resume::set_terminal_preference,
            resume::open_in_editor,
            remote::get_remote_hosts,
            remote::set_remote_hosts,
            remote::test_remote_host,
            updates::app_version,
            updates::restart_after_update,
            updates::open_release_page,
            updates::open_project_link,
            data_management::preview_saved_data,
            data_management::export_saved_data,
            data_management::preview_data_import,
            data_management::import_saved_data,
            data_management::delete_saved_data,
        ])
        .build(tauri::generate_context!())
        .unwrap_or_else(|error| panic!("error while running {}: {error}", brand::NAME))
        .run(|_app, _event| {
            #[cfg(target_os = "macos")]
            if matches!(_event, tauri::RunEvent::Reopen { .. }) {
                show_main_window(_app);
            }
        });
}
