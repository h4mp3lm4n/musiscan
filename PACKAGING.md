# MusiScan Packaging & Release Checklist (`v0.9.22`)

## 1. Version Synchronization
Before creating a release tag or store upload, ensure the same version string is set in:
- `frontend/package.json`
- `frontend/src-tauri/Cargo.toml`
- `frontend/src-tauri/tauri.conf.json`
- `frontend/src/App.tsx` (About / Licenses badge)

## 2. Android (APK / AAB)
- **CI Workflow**: `.github/workflows/native-builds.yml` builds `aarch64` release APK using `com.microsoft.onnxruntime:onnxruntime-android:1.22.0` (with **XNNPACK** FP32 SIMD acceleration and graceful CPU fallback).
- **Permissions declared**: `INTERNET`, `CAMERA`, `RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS`.
- **Signing**:
  - For internal/sideload updates: uses `src-tauri/android-signing/musiscan.keystore` (keep secret keys out of public repos for Play Store production!).
  - For Google Play Store: generate an upload keystore, configure `KEYSTORE_*` CI secrets, and build an AAB (`npx tauri android build --aab --target aarch64`).

## 3. iOS / iPadOS (Sideload, TestFlight & App Store)
- **CI Workflow**: `.github/workflows/native-builds.yml` builds static `libmusiscan_lib.a` (`aarch64-apple-ios`, `IPHONEOS_DEPLOYMENT_TARGET=15.0`) linked against static `onnxruntime 1.22.0` with **CoreML** (`MLProgram`, `All` compute units) + **Accelerate** frameworks and graceful CPU fallback.
- **Required `Info.plist` usage descriptions** (automatically patched in CI):
  - `NSCameraUsageDescription`: Scanning sheet music
  - `NSMicrophoneUsageDescription`: Practice-mode pitch detection
  - `NSPhotoLibraryUsageDescription` / `NSPhotoLibraryAddUsageDescription`: Importing/exporting sheet music images and PDFs
  - `UIFileSharingEnabled` & `LSSupportsOpeningDocumentsInPlace`: Local file access and sideload support
- **App Store / TestFlight**: Configure Apple Developer Team ID, Bundle Identifier, and provisioning profile (or use AltStore/Sideloadly for unsigned IPA testing on M1 iPad).

## 4. Windows (MSI / NSIS)
- Built via `npm run tauri:build` in `frontend/` using `ort` with `download-binaries` and **XNNPACK** enabled (zero quality loss, automatic CPU fallback).

## 5. Model Weights Separation
- Large ONNX model weights (`segnet`, `encoder`, `decoder`, optional `handwriting_v6`/`v7`, optional `chord_ocr_v1.onnx`) are **never bundled** inside the app binaries. They are downloaded once into the user's local app cache directory on demand.
- Confirm attribution and license notices in `THIRD_PARTY_NOTICES.md` and the in-app **Über MusiScan & Open-Source Lizenzen** card remain up to date.
