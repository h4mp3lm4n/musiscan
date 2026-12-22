# MusiScan iOS Build, Sideloading & Signing Guide

MusiScan uses **Tauri 2.0** with a shared Rust + ONNX Runtime 1.22.0 core (`frontend/src-tauri/`). The web UI configures `viewport-fit=cover`, safe-area CSS insets, touch-first gestures, and WKWebView-compatible WebAudio/Microphone tracking.

## Prerequisites (macOS with Xcode)
- macOS with **Xcode 15+**, `xcodegen`, and iOS SDK installed
- **Node.js 22+** and **Rust** with Apple targets:
  ```bash
  rustup target add aarch64-apple-ios aarch64-apple-ios-sim
  ```
- Install dependencies inside `frontend/`:
  ```bash
  npm ci
  ```

## Static ONNX Runtime 1.22.0 (`ORT_IOS_LIB_DIR`)
`ort-sys 2.0.0-rc.10` does not ship prebuilt `aarch64-apple-ios` binaries in `download-binaries`. For iOS, `Cargo.toml` enables `disable-linking` on `ort-sys` and `build.rs` links directly against Microsoft's official static `onnxruntime.xcframework` (1.22.0):

```bash
mkdir -p /tmp/ort-ios/lib
curl -fL -o /tmp/ort-ios/ort.nupkg https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime/1.22.0/microsoft.ml.onnxruntime.1.22.0.nupkg
unzip -qo /tmp/ort-ios/ort.nupkg runtimes/ios/native/onnxruntime.xcframework.zip -d /tmp/ort-ios
unzip -qo /tmp/ort-ios/runtimes/ios/native/onnxruntime.xcframework.zip -d /tmp/ort-ios
lipo -thin arm64 /tmp/ort-ios/onnxruntime.xcframework/ios-arm64/onnxruntime.framework/onnxruntime \
  -output /tmp/ort-ios/lib/libonnxruntime.a || \
  cp /tmp/ort-ios/onnxruntime.xcframework/ios-arm64/onnxruntime.framework/onnxruntime /tmp/ort-ios/lib/libonnxruntime.a
export ORT_IOS_LIB_DIR=/tmp/ort-ios/lib
```

## Initialize the iOS Project
```bash
cd frontend
npm run build
npx tauri ios init --ci
npx tauri icon src-tauri/icons/icon.png
```

## Required `Info.plist` Keys
Add the following keys to `src-tauri/gen/apple/musiscan_iOS/Info.plist`:
- `NSCameraUsageDescription`: `"MusiScan benötigt Kamerazugriff zum Scannen von Notenblättern."`
- `NSMicrophoneUsageDescription`: `"MusiScan benötigt Mikrofonzugriff zur Tonhöhenerkennung im Übe-Modus."`
- `NSPhotoLibraryUsageDescription`: `"MusiScan benötigt Zugriff auf Fotos zum Importieren von Notenblättern."`
- `NSPhotoLibraryAddUsageDescription`: `"MusiScan speichert exportierte Noten und PDFs."`
- `UIFileSharingEnabled`: `true`
- `LSSupportsOpeningDocumentsInPlace`: `true`

## Sideloading on iPad / iPhone (Unsigned `.ipa` from GitHub Actions)
The `build-ios` job in `.github/workflows/native-builds.yml` automatically:
1. Downloads Microsoft's official static ONNX Runtime 1.22.0 `onnxruntime.xcframework` and exports `ORT_IOS_LIB_DIR`.
2. Builds the frontend, initializes Tauri iOS, patches `Info.plist`, and links `onnxruntime.xcframework` (plus `-lc++`, `Foundation`, `Accelerate`, weak `CoreML`).
3. Verifies Rust compilation with `cargo check --target aarch64-apple-ios --lib`.
4. Builds an unsigned ARM64 device app (`xcodebuild -sdk iphoneos -arch arm64 CODE_SIGNING_ALLOWED=NO`) and packages it as **`MusiScan-iOS-arm64-unsigned.ipa`** (artifact **`MusiScan-iOS-Unsigned-IPA`**).

To install on your iPad (no Mac needed):
1. Download **`MusiScan-iOS-arm64-unsigned.ipa`** from the GitHub Actions run artifacts.
2. Open **Sideloadly** (Windows/macOS) or **SideStore**, drag in the `.ipa`, and sign with your Apple ID.
3. On the iPad: enable *Settings → Privacy & Security → Developer Mode*, then trust your Apple ID under *Settings → General → VPN & Device Management*.
   - Free Apple ID: valid for 7 days (refresh via Sideloadly Wi-Fi or SideStore on-device).
   - Paid Apple Developer Account: valid for 1 year, or upload via Xcode/TestFlight for 90-day OTA builds.

## Signed Builds (Xcode / TestFlight / App Store)
1. Open `src-tauri/gen/apple/*.xcodeproj` in Xcode.
2. Set your **Apple Development Team ID** under **Signing & Capabilities**.
3. Archive via **Product → Archive** and upload to App Store Connect / TestFlight.
