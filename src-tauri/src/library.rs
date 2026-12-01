use crate::artwork;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_store::StoreExt;

const MAX_COVER_BYTES: u64 = 8 * 1024 * 1024;
const MAX_EXECUTABLE_DEPTH: usize = 4;
const SKIPPED_EXECUTABLE_DIRECTORIES: [&str; 5] =
    ["redist", "_redist", "directx", "support", "__installer"];
const ART_NAMES: [&str; 5] = ["cover", "poster", "artwork", "banner", "folder"];
const ART_EXTENSIONS: [&str; 4] = ["png", "jpg", "jpeg", "webp"];
const ART_DIRECTORIES: [&str; 5] = ["covers", "art", "artwork", "images", "media"];

#[derive(Serialize)]
pub(crate) struct ExecutableCandidate {
    path: String,
    name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GameFolder {
    path: String,
    name: String,
    cover_path: Option<String>,
    icon_data_url: Option<String>,
    executables: Vec<ExecutableCandidate>,
}

#[derive(Serialize)]
pub(crate) struct ScanResult {
    games: Vec<GameFolder>,
    warnings: Vec<String>,
}

#[tauri::command]
pub(crate) fn backup_preferences_file(app: AppHandle) -> Result<String, String> {
    let source = app
        .path()
        .app_config_dir()
        .map_err(|error| format!("Could not locate Nyx settings: {error}"))?
        .join("nyx-settings.json");
    if !source.is_file() {
        return Err("Nyx settings file does not exist to back up.".into());
    }
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| format!("Could not timestamp settings backup: {error}"))?
        .as_secs();
    let destination = source.with_file_name(format!("nyx-settings.json.corrupt-{timestamp}.bak"));
    fs::copy(&source, &destination)
        .map_err(|error| format!("Could not back up Nyx settings: {error}"))?;
    Ok(display_path(&destination))
}

#[tauri::command]
pub(crate) async fn scan_games(app: AppHandle) -> Result<ScanResult, String> {
    let library_roots = configured_library_roots(&app)?;
    tauri::async_runtime::spawn_blocking(move || scan_games_blocking(app, library_roots))
        .await
        .map_err(|error| format!("Could not complete library scan: {error}"))
}

#[tauri::command]
pub(crate) async fn scan_game(app: AppHandle, game_path: String) -> Result<ScanResult, String> {
    let library_roots = configured_library_roots(&app)?;
    let roots = canonical_library_roots(&library_roots)?;
    let game_path = fs::canonicalize(&game_path)
        .map_err(|error| format!("Cannot access game folder {game_path}: {error}"))?;
    if !game_path.is_dir()
        || !roots.iter().any(|root| {
            game_path.parent().is_some_and(|parent| {
                parent
                    .to_string_lossy()
                    .eq_ignore_ascii_case(&root.to_string_lossy())
            })
        })
    {
        return Err(
            "Game folder must be an immediate child of a configured library folder.".into(),
        );
    }
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        let _com_apartment = ComApartment::initialize().ok();
        let mut warnings = Vec::new();
        let games = scan_game_folder(&app, &game_path, &mut warnings)
            .into_iter()
            .collect();
        ScanResult { games, warnings }
    })
    .await
    .map_err(|error| format!("Could not scan game folder: {error}"))
}

pub(crate) fn configured_library_roots(app: &AppHandle) -> Result<Vec<String>, String> {
    let store = app
        .store("nyx-settings.json")
        .map_err(|error| format!("Could not read Nyx settings for library paths: {error}"))?;
    let preferences = store
        .get("preferences")
        .ok_or("Nyx settings do not contain saved preferences yet.")?;
    let roots = preferences
        .get("libraryPaths")
        .and_then(serde_json::Value::as_array)
        .ok_or("Nyx settings do not contain valid library paths.")?;
    let roots: Vec<String> = roots
        .iter()
        .filter_map(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .map(str::to_owned)
        .collect();
    if roots.is_empty() {
        return Err("Add a library folder in Nyx settings before scanning games.".into());
    }
    Ok(roots)
}

fn scan_games_blocking(app: AppHandle, library_roots: Vec<String>) -> ScanResult {
    #[cfg(windows)]
    let _com_apartment = match ComApartment::initialize() {
        Ok(apartment) => Some(apartment),
        Err(error) => {
            eprintln!("Nyx could not initialize COM for game icons: {error}");
            None
        }
    };

    let mut warnings = Vec::new();
    let mut folders = Vec::new();

    for configured_root in library_roots {
        let root = match fs::canonicalize(&configured_root) {
            Ok(root) if root.is_dir() => root,
            Ok(_) => {
                warnings.push(format!(
                    "Library location is not a folder: {configured_root}"
                ));
                continue;
            }
            Err(error) => {
                warnings.push(format!(
                    "Cannot access library folder {configured_root}: {error}"
                ));
                continue;
            }
        };
        let entries = match fs::read_dir(&root) {
            Ok(entries) => entries,
            Err(error) => {
                warnings.push(format!(
                    "Cannot read library folder {}: {error}",
                    root.display()
                ));
                continue;
            }
        };
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(error) => {
                    warnings.push(format!(
                        "Cannot inspect a folder in {}: {error}",
                        root.display()
                    ));
                    continue;
                }
            };
            let file_type = match entry.file_type() {
                Ok(file_type) => file_type,
                Err(error) => {
                    warnings.push(format!(
                        "Cannot inspect {}: {error}",
                        entry.path().display()
                    ));
                    continue;
                }
            };
            if !file_type.is_dir() || file_type.is_symlink() {
                continue;
            }
            let path = entry.path();
            if let Some(game) = scan_game_folder(&app, &path, &mut warnings) {
                folders.push(game);
            }
        }
    }
    folders.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    ScanResult {
        games: folders,
        warnings,
    }
}

fn scan_game_folder(
    app: &AppHandle,
    path: &Path,
    warnings: &mut Vec<String>,
) -> Option<GameFolder> {
    let executables = find_executables(path, warnings);
    if executables.is_empty() {
        return None;
    }
    let cover_path = match artwork::cached_cover(app, path) {
        Ok(Some(cover)) => Some(cover),
        Ok(None) => find_cover(path),
        Err(error) => {
            warnings.push(format!(
                "Could not load cached artwork for {}: {error}",
                display_path(path)
            ));
            find_cover(path)
        }
    };
    let cover_path = cover_path.and_then(|cover_path| {
        match app.asset_protocol_scope().allow_file(&cover_path) {
            Ok(()) => Some(cover_path),
            Err(error) => {
                warnings.push(format!(
                    "Could not expose artwork for {}: {error}",
                    display_path(path)
                ));
                None
            }
        }
    });
    Some(GameFolder {
        name: path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
        cover_path,
        icon_data_url: preferred_executable(path, &executables)
            .and_then(|candidate| executable_icon(Path::new(&candidate.path))),
        executables,
        path: display_path(path),
    })
}

pub(crate) fn canonical_library_roots(paths: &[String]) -> Result<Vec<PathBuf>, String> {
    let mut roots = Vec::new();
    for path in paths {
        let root = fs::canonicalize(path)
            .map_err(|error| format!("Cannot access library folder {path}: {error}"))?;
        if !root.is_dir() {
            return Err(format!(
                "Library location is not a folder: {}",
                root.display()
            ));
        }
        if !roots.iter().any(|existing: &PathBuf| {
            existing
                .to_string_lossy()
                .eq_ignore_ascii_case(&root.to_string_lossy())
        }) {
            roots.push(root);
        }
    }
    Ok(roots)
}

fn find_executables(game_root: &Path, warnings: &mut Vec<String>) -> Vec<ExecutableCandidate> {
    let mut pending = vec![(game_root.to_path_buf(), 0usize)];
    let mut candidates = Vec::new();
    while let Some((directory, depth)) = pending.pop() {
        let entries = match fs::read_dir(&directory) {
            Ok(entries) => entries,
            Err(error) => {
                warnings.push(format!("Cannot scan {}: {error}", directory.display()));
                continue;
            }
        };
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(error) => {
                    warnings.push(format!("Cannot inspect {}: {error}", directory.display()));
                    continue;
                }
            };
            let kind = match entry.file_type() {
                Ok(kind) => kind,
                Err(error) => {
                    warnings.push(format!(
                        "Cannot inspect {}: {error}",
                        entry.path().display()
                    ));
                    continue;
                }
            };
            if kind.is_symlink() {
                continue;
            }
            if kind.is_dir() {
                let directory_name = entry.file_name();
                if depth < MAX_EXECUTABLE_DEPTH
                    && !SKIPPED_EXECUTABLE_DIRECTORIES
                        .iter()
                        .any(|name| directory_name.to_string_lossy().eq_ignore_ascii_case(name))
                {
                    pending.push((entry.path(), depth + 1));
                }
                continue;
            }
            if kind.is_file() && is_game_executable(&entry.path()) {
                candidates.push(ExecutableCandidate {
                    name: entry.file_name().to_string_lossy().into_owned(),
                    path: display_path(&entry.path()),
                });
            }
        }
    }
    candidates.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    candidates
}

fn is_game_executable(path: &Path) -> bool {
    if !is_exe(path) {
        return false;
    }
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    !(name.starts_with("unins")
        || name.starts_with("vc_redist")
        || name.starts_with("unitycrashhandler")
        || name.contains("crashreport")
        || name.starts_with("dxsetup")
        || name.starts_with("dxwebsetup"))
}

fn preferred_executable<'a>(
    game_root: &Path,
    candidates: &'a [ExecutableCandidate],
) -> Option<&'a ExecutableCandidate> {
    let game_name = game_root
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect::<String>();
    candidates.iter().min_by_key(|candidate| {
        let executable_name = Path::new(&candidate.name)
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .chars()
            .filter(|character| character.is_ascii_alphanumeric())
            .flat_map(char::to_lowercase)
            .collect::<String>();
        let path = Path::new(&candidate.path);
        let depth = path.components().count();
        let release_directory = candidate.path.to_ascii_lowercase().contains("\\binaries\\")
            || candidate.path.to_ascii_lowercase().contains("\\win64\\")
            || candidate.path.to_ascii_lowercase().contains("\\shipping\\");
        (
            !(!game_name.is_empty()
                && (executable_name.contains(&game_name) || game_name.contains(&executable_name))),
            !release_directory,
            depth,
            candidate.name.to_ascii_lowercase(),
        )
    })
}

#[cfg(windows)]
struct ComApartment;

#[cfg(windows)]
impl ComApartment {
    fn initialize() -> Result<Self, String> {
        use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }
            .ok()
            .map_err(|error| format!("COM initialization failed: {error}"))?;
        Ok(Self)
    }
}

#[cfg(windows)]
impl Drop for ComApartment {
    fn drop(&mut self) {
        unsafe { windows::Win32::System::Com::CoUninitialize() };
    }
}

fn display_path(path: &Path) -> String {
    let path = path.to_string_lossy();
    if let Some(unc_path) = path.strip_prefix("\\\\?\\UNC\\") {
        return format!("\\\\{unc_path}");
    }
    path.strip_prefix("\\\\?\\").unwrap_or(&path).to_string()
}

fn is_exe(path: &Path) -> bool {
    path.extension()
        .is_some_and(|extension| extension.to_string_lossy().eq_ignore_ascii_case("exe"))
}

fn find_cover(root: &Path) -> Option<String> {
    let canonical_root = fs::canonicalize(root).ok()?;
    let folder_name = root.file_name()?.to_string_lossy();
    let candidates = ART_NAMES
        .iter()
        .flat_map(|name| {
            ART_EXTENSIONS
                .iter()
                .map(move |extension| root.join(format!("{name}.{extension}")))
        })
        .chain(
            ART_EXTENSIONS
                .iter()
                .map(|extension| root.join(format!("{folder_name}.{extension}"))),
        )
        .chain(ART_DIRECTORIES.iter().flat_map(|directory| {
            ART_NAMES.iter().flat_map(move |name| {
                ART_EXTENSIONS
                    .iter()
                    .map(move |extension| root.join(directory).join(format!("{name}.{extension}")))
            })
        }));
    for path in candidates {
        let Ok(metadata) = fs::symlink_metadata(&path) else {
            continue;
        };
        if metadata.file_type().is_symlink()
            || !metadata.is_file()
            || metadata.len() > MAX_COVER_BYTES
        {
            continue;
        }
        let Ok(canonical_path) = fs::canonicalize(&path) else {
            continue;
        };
        if !canonical_path.starts_with(&canonical_root) {
            continue;
        }
        return Some(canonical_path.to_string_lossy().into_owned());
    }
    None
}

#[cfg(windows)]
fn executable_icon(path: &Path) -> Option<String> {
    use std::{mem, os::windows::ffi::OsStrExt};
    use windows::{
        core::PCWSTR,
        Win32::{
            Graphics::Gdi::{
                CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, SelectObject,
                BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HGDIOBJ,
            },
            UI::{
                Shell::{SHGetFileInfoW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON},
                WindowsAndMessaging::{DestroyIcon, DrawIconEx, DI_NORMAL},
            },
        },
    };

    const SIZE: i32 = 128;
    let wide_path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut file_info = SHFILEINFOW::default();
    unsafe {
        if SHGetFileInfoW(
            PCWSTR(wide_path.as_ptr()),
            Default::default(),
            Some(&mut file_info),
            mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON,
        ) == 0
            || file_info.hIcon.is_invalid()
        {
            return None;
        }
        let bitmap_info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: SIZE,
                biHeight: -SIZE,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut pixels = std::ptr::null_mut();
        let bitmap =
            match CreateDIBSection(None, &bitmap_info, DIB_RGB_COLORS, &mut pixels, None, 0) {
                Ok(bitmap) => bitmap,
                Err(_) => {
                    let _ = DestroyIcon(file_info.hIcon);
                    return None;
                }
            };
        let dc = CreateCompatibleDC(None);
        if dc.is_invalid() {
            let _ = DeleteObject(HGDIOBJ(bitmap.0));
            let _ = DestroyIcon(file_info.hIcon);
            return None;
        }
        let previous = SelectObject(dc, HGDIOBJ(bitmap.0));
        let drawn = DrawIconEx(dc, 0, 0, file_info.hIcon, SIZE, SIZE, 0, None, DI_NORMAL).is_ok();
        let _ = SelectObject(dc, previous);
        let _ = DeleteDC(dc);
        let _ = DestroyIcon(file_info.hIcon);
        if !drawn || pixels.is_null() {
            let _ = DeleteObject(HGDIOBJ(bitmap.0));
            return None;
        }
        let bgra = std::slice::from_raw_parts(pixels.cast::<u8>(), (SIZE * SIZE * 4) as usize);
        let rgba: Vec<u8> = bgra
            .chunks_exact(4)
            .flat_map(|pixel| [pixel[2], pixel[1], pixel[0], pixel[3]])
            .collect();
        let mut png_bytes = Vec::new();
        let encoded = (|| {
            let mut encoder = png::Encoder::new(&mut png_bytes, SIZE as u32, SIZE as u32);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            encoder.write_header().ok()?.write_image_data(&rgba).ok()?;
            Some(())
        })();
        let _ = DeleteObject(HGDIOBJ(bitmap.0));
        encoded?;
        Some(format!(
            "data:image/png;base64,{}",
            STANDARD.encode(png_bytes)
        ))
    }
}

#[cfg(not(windows))]
fn executable_icon(_path: &Path) -> Option<String> {
    None
}

#[tauri::command]
pub(crate) fn launch_game(app: AppHandle, executable_path: String) -> Result<(), String> {
    let library_roots = configured_library_roots(&app)?;
    #[cfg(windows)]
    {
        launch_game_windows(app, executable_path, library_roots)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, executable_path, library_roots);
        Err("Game launching is only supported on Windows.".into())
    }
}

#[cfg(windows)]
fn launch_game_windows(
    app: AppHandle,
    executable_path: String,
    library_roots: Vec<String>,
) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::{
        Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT},
        System::Threading::{WaitForSingleObject, INFINITE},
        UI::{
            Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW},
            WindowsAndMessaging::SW_SHOWNORMAL,
        },
    };

    let roots = canonical_library_roots(&library_roots)?;
    let executable = fs::canonicalize(&executable_path)
        .map_err(|error| format!("Cannot find the selected game executable: {error}"))?;
    if !roots.iter().any(|root| executable.starts_with(root))
        || !executable.is_file()
        || !is_exe(&executable)
    {
        return Err("The selected executable is outside the configured library folders.".into());
    }
    let working_directory: PathBuf = executable
        .parent()
        .ok_or("The executable has no parent folder")?
        .to_path_buf();
    let wide_verb: Vec<u16> = "open".encode_utf16().chain(Some(0)).collect();
    let wide_executable: Vec<u16> = executable
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    let wide_directory: Vec<u16> = working_directory
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    let mut launch_info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS,
        lpVerb: windows::core::PCWSTR(wide_verb.as_ptr()),
        lpFile: windows::core::PCWSTR(wide_executable.as_ptr()),
        lpDirectory: windows::core::PCWSTR(wide_directory.as_ptr()),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    unsafe { ShellExecuteExW(&mut launch_info) }
        .map_err(|error| format!("Windows could not open {}: {error}", executable.display()))?;
    let process = launch_info.hProcess;
    let process_handle = process.0 as usize;

    if let Err(error) = app.emit("game-started", &executable_path) {
        eprintln!("Nyx could not notify the launcher that the game started: {error}");
    }

    if let Some(window) = app.get_webview_window("main") {
        if let Err(error) = window.hide() {
            eprintln!("Nyx could not hide its window while the game runs: {error}");
        }
    }

    std::thread::spawn(move || {
        let process = HANDLE(process_handle as _);
        if !process.is_invalid() {
            let startup_wait = unsafe { WaitForSingleObject(process, 10_000) };
            if startup_wait == WAIT_TIMEOUT {
                let exit_wait = unsafe { WaitForSingleObject(process, INFINITE) };
                if exit_wait == WAIT_OBJECT_0 {
                    crate::show_main_window(&app);
                    if let Err(error) = app.emit("game-exited", ()) {
                        eprintln!(
                            "Nyx could not notify the launcher that the game exited: {error}"
                        );
                    }
                } else {
                    eprintln!("Nyx could not wait for the game process to exit.");
                }
            } else if startup_wait == WAIT_OBJECT_0 {
                eprintln!(
                    "The selected game launcher exited within 10 seconds; Nyx remains hidden."
                );
            } else {
                eprintln!("Nyx could not wait for the game process to start.");
            }
            let _ = unsafe { CloseHandle(process) };
        }
    });
    Ok(())
}
