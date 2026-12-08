Write-Host "Starte MusiScan Server auf http://127.0.0.1:8000 ..." -ForegroundColor Cyan
Write-Host "Im Browser öffnen (auch als PWA installierbar): http://localhost:8000" -ForegroundColor Green
$env:PYTHONPATH = "$PSScriptRoot\backend"
& "$PSScriptRoot\backend\.venv\Scripts\uvicorn.exe" app.main:app --host 0.0.0.0 --port 8000 --app-dir "$PSScriptRoot\backend"
