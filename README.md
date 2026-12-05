# Aoi Music Desktop — Windows installer project

Aoi Music is a local-first music player packaged as a Windows desktop application with Tauri 2.

## Project layout

- `frontend/` - Vite web application
- `frontend/src/` - application JavaScript and styles
- `frontend/public/` - assets copied directly into builds, including FFmpeg.wasm
- `src-tauri/` - Rust desktop-shell and Tauri configuration
- `.github/workflows/` - Windows installer build automation
- `.vscode/tasks.json` - VS Code development tasks

## Run from VS Code

Requirements are the same as the local Windows build below. From the repository root, install the frontend dependencies and Tauri CLI once:

```powershell
npm ci
cargo install tauri-cli --version "^2" --locked
```

In VS Code, choose **Terminal → Run Task → Run Aoi Music (Tauri)**. This starts the Vite development server and opens the desktop app. Stop it with **Terminal → Terminate Task**. To run only the web version in a browser, use `npm run dev` from the repository root.

## Build a Windows installer locally

Requirements:
- Windows 10/11
- Node.js 22 or later (for the bundled audio decoder)
- Rust stable (https://www.rust-lang.org/tools/install)
- Microsoft C++ Build Tools / Visual Studio Build Tools with the Desktop development with C++ workload
- WebView2 Runtime (normally already present on Windows 11)

Install the frontend dependencies from the repository root, then open PowerShell in `src-tauri` and build:

```powershell
npm ci
cargo install tauri-cli --version "^2" --locked
cargo tauri build --bundles nsis
```

The installer will be created under:

`src-tauri/target/release/bundle/nsis/`

## Build without installing the toolchain on your PC (GitHub Actions)

1. Create a GitHub repository and upload the contents of this folder.
2. Open the repository's **Actions** tab.
3. Select **Build Aoi Music Windows Installer**.
4. Click **Run workflow**.
5. When the run completes, open it and download the `Aoi-Music-Windows-Installer` artifact.
6. Extract the artifact ZIP; it contains `Aoi Music_1.0.0_x64-setup.exe` (the exact filename may vary slightly by Tauri version).

GitHub Actions performs the Windows build in the cloud, so Rust and Visual Studio build tools do not need to be downloaded to your PC. Uploading the source and downloading the finished installer still require internet data. GitHub account and repository required.

## Notes
- This folder is build-ready source, **not a compiled installer**.
- A Windows `.exe` must be built on Windows (or a configured Windows CI runner). This environment cannot produce or test a Windows installer.
- On first build, GitHub Actions downloads Rust crates and Tauri dependencies. Later builds can benefit from caches if configured.
- Imported music is stored in the app's local browser storage (WebView2 profile). Keep original audio files backed up.
- Embedded track tags and album art are displayed when available; tracks without cover art get a generated thumbnail.
- FFmpeg.wasm is bundled locally with the app and converts formats WebView2 cannot play into MP3 for playback. The first conversion can take longer and uses extra storage; support depends on the codecs included in the FFmpeg build. The bundled `@ffmpeg/core` 0.12.10 is licensed under GPL-2.0-or-later; its source is available at https://github.com/ffmpegwasm/ffmpeg.wasm/tree/v0.12.10.

## License
GNU General Public License v3.0. See `LICENSE`.
