# MusiScan iOS Build & Signing Guide

MusiScan uses **Tauri 2.0** with a shared Rust + ONNX Runtime core (`frontend/src-tauri/`). The web UI already configures `viewport-fit=cover`, safe-area CSS insets, touch-first gestures, and WKWebView-compatible WebAudio/Microphone tracking.

## Prerequisites (macOS with Xcode)
- macOS with **Xcode 15+** and iOS SDK / Simulator installed
- **Node.js 22+** and **Rust** with Apple targets:
  ```bash
  rustup target add aarch64-apple-ios aarch64-apple-ios-sim
  ```
- Install dependencies inside `frontend/`:
  ```bash
  npm ci
  ```

## Initialize the iOS Project
```bash
cd frontend
npx tauri ios init --ci
npx tauri icon src-tauri/icons/icon.png
```

## Required `Info.plist` Keys
Add the following keys to `src-tauri/gen/apple/musiscan_iOS/Info.plist`:
- `NSCameraUsageDescription`: `"MusiScan nutzt die Kamera zum Fotografieren und Einscannen von Notenblättern."`
- `NSMicrophoneUsageDescription`: `"MusiScan nutzt das Mikrofon für Echtzeit-Intonation und Stimmgenauigkeit beim Üben."`
- `NSPhotoLibraryUsageDescription`: `"MusiScan lädt gespeicherte Notenbilder zum Einscannen."`
- `UIFileSharingEnabled`: `true`
- `LSSupportsOpeningDocumentsInPlace`: `true`

## Run on Simulator or Signed Device
- **Simulator (unsigned)**:
  ```bash
  npx tauri ios build --target aarch64-sim --ci
  ```
- **Physical iPhone / iPad (TestFlight / App Store)**:
  1. Open the generated Xcode project (`src-tauri/gen/apple/musiscan.xcodeproj`).
  2. Set your **Apple Development Team ID** under **Signing & Capabilities**.
  3. Archive via **Product → Archive** and upload to App Store Connect / TestFlight.

## GitHub Actions CI
The `build-ios` job in `.github/workflows/native-builds.yml` automatically:
1. Checks Rust compilation for `aarch64-apple-ios`.
2. Injects the required `Info.plist` permissions with `PlistBuddy`.
3. Builds an unsigned iOS Simulator app artifact (`MusiScan-iOS-Simulator-App`).
To enable signed `.ipa` exports in CI later, add your Apple Developer Team ID, distribution certificate (`.p12`), and provisioning profile as GitHub repository secrets.
