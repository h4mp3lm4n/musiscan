# MusiScan – Plattformübergreifende Noten-OCR (PWA + OMR-Backend)

**MusiScan** wandelt gedruckte und handgeschriebene Notenblätter (Bilder, mehrseitige PDFs oder Kamera-Aufnahmen) über Open-Source-OMR in **MusicXML** und **MIDI** um – inklusive **Mehrseiten-Projekten**, **Noten-Vorschau** und **Audio-Wiedergabe** direkt im Browser.

## Funktionen
- **Installierbare PWA:** Läuft im Browser (Desktop, Android, iOS) und lässt sich direkt als App installieren.
- **Mehrseiten-Projekte:** Mehrere Einzelbilder, Kamera-Fotos oder mehrseitige PDFs zu einem Projekt zusammenfassen, Seiten sortieren und zu einer gemeinsamen `.musicxml` & `.mid` zusammenführen.
- **2-Modi-OMR-Architektur:**
  - **Standard / Schnell (`homr` über ONNX Runtime):** Läuft zuverlässig auch ohne GPU auf Scans, PDFs & Smartphone-Fotos.
  - **Handschrift / Tiefenanalyse (`SMT++` über PyTorch/Hugging Face):** Optional zuschaltbar (`uv sync --extra pro`) für handgeschriebene Noten & komplexe Klavier-Partituren.
- **Audio- & Noten-Kontrolle:** Integrierter Noten-Renderer (*OpenSheetMusicDisplay*) + Web-Audio-Player (*Tone.js*) mit Tempo-Regler (50 % – 150 %) und Klang-Auswahl (Klavier, E-Piano, Orgel).

## Lokal starten (Windows)
```powershell
.\start.ps1
```
Anschließend im Browser öffnen: `http://localhost:8000`

### Optional: Pro / Handschrift-Modus (SMT++) aktivieren
```powershell
cd backend
uv sync --extra pro
```

## GitHub Pages
Die installierbare PWA wird über `.github/workflows/pages.yml` automatisch auf GitHub Pages bereitgestellt (inkl. interaktiver **Bach-Demo** mit Original-Scan, MusicXML-Vorschau und Audio-Wiedergabe sowie Eingabefeld zur Verbindung mit einem lokalen/eigenen OMR-Backend).
