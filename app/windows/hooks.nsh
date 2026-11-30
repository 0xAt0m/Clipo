; Avant de copier ou de supprimer les fichiers : ferme tout programme lancé depuis le
; dossier de Clipo (Clipo.exe, ffmpeg.exe de la capture ou d'un export, whisper-cli,
; reconnaissance des voix). Sinon Windows refuse d'écrire resources\ffmpeg.exe
; (« Erreur lors de l'ouverture du fichier en écriture »).
!macro CLIPO_KILL_PROCESSES
  DetailPrint "Fermeture de Clipo et de ses outils…"
  nsExec::Exec `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$d = '$INSTDIR\'; Get-Process | Where-Object { $$_.Path -and $$_.Path.StartsWith($$d, [StringComparison]::OrdinalIgnoreCase) -and $$_.Name -notlike 'uninstall*' } | ForEach-Object { Add-Content -Path (Join-Path $$env:TEMP 'clipo-maj.log') -Value ('fermé : ' + $$_.Path); Stop-Process -Id $$_.Id -Force -ErrorAction SilentlyContinue }; Add-Content -Path (Join-Path $$env:TEMP 'clipo-maj.log') -Value ('dossier : ' + $$d)"`
  Pop $0
  Sleep 800
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro CLIPO_KILL_PROCESSES
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro CLIPO_KILL_PROCESSES
!macroend
