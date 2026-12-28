# Third-Party Notices — MusiScan

This document lists open-source software libraries, frameworks, and optional model weights used by MusiScan.

## Core Runtime & UI Libraries

| Component | License | Source |
| :--- | :--- | :--- |
| Tauri 2.x | MIT / Apache-2.0 | https://github.com/tauri-apps/tauri |
| React & ReactDOM | MIT | https://github.com/facebook/react |
| Vite | MIT | https://github.com/vitejs/vite |
| TypeScript | Apache-2.0 | https://github.com/microsoft/TypeScript |
| OpenSheetMusicDisplay (OSMD) | BSD-3-Clause | https://github.com/opensheetmusicdisplay/opensheetmusicdisplay |
| VexFlow | MIT | https://github.com/0xfe/vexflow |
| Tone.js & @tonejs/midi | MIT | https://github.com/Tonejs/Tone.js |
| smplr | MIT | https://github.com/danigb/smplr |
| pdfjs-dist | Apache-2.0 | https://github.com/mozilla/pdf.js |
| lucide-react | ISC | https://github.com/lucide-icons/lucide |
| ONNX Runtime (`ort` / `onnxruntime-web` / Android AAR / iOS staticlib) | MIT | https://github.com/microsoft/onnxruntime |
| XNNPACK | BSD-3-Clause | https://github.com/google/XNNPACK |
| Rust `image`, `ndarray`, `serde`, `ureq`, `zip`, `base64` | MIT / Apache-2.0 | https://crates.io |

## Optical Music Recognition & Model Weights

- **homr** (`https://github.com/liebharc/homr`): AGPL-3.0 (with homr app distribution permission).
- **homr ONNX model weights**: CC BY-SA 4.0 by the homr contributors (`https://github.com/liebharc/homr`).
- **MusiScan Handwriting & Chord-OCR models** (optional downloads, stored outside the app binary): loaded on demand into the app cache directory.

## Commercial Distribution Note

All engraving and rendering in MusiScan uses **OSMD (BSD-3-Clause) + VexFlow (MIT)** — no LGPL engraving libraries are bundled.
