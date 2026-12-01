; Avant de copier ou de supprimer les fichiers : ferme tout programme lancé depuis le
; dossier de Clipo (Clipo.exe, ffmpeg.exe de la capture ou d'un export, whisper-cli,
; reconnaissance des voix). Sinon Windows refuse d'écrire resources\ffmpeg.exe
; (« Erreur lors de l'ouverture du fichier en écriture »).
; Ferme aussi les processus WebView2 de Clipo (dossier app.clipo.desktop\EBWebView) :
; restés ouverts, ils gardent son profil et le Clipo relancé après la mise à jour
; peut rester sur une fenêtre blanche qui ne répond pas.
; L'installateur est un programme 32 bits : son PowerShell ne voit pas le chemin des
; processus 64 bits avec Get-Process, d'où Win32_Process (ExecutablePath).
!macro CLIPO_KILL_PROCESSES
  DetailPrint "Fermeture de Clipo et de ses outils..."
  nsExec::Exec `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$d = '$INSTDIR\'; $$log = Join-Path $$env:TEMP 'clipo-maj.log'; Get-CimInstance Win32_Process | Where-Object { $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$d, [StringComparison]::OrdinalIgnoreCase) -and $$_.Name -notlike 'uninstall*' -or ($$_.Name -eq 'msedgewebview2.exe' -and $$_.CommandLine -like '*app.clipo.desktop*') } | ForEach-Object { Add-Content -Path $$log -Value ('ferme : ' + $$_.ExecutablePath); Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }"`
  Pop $0
  Sleep 800
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro CLIPO_KILL_PROCESSES
!macroend

; Mise à jour lancée depuis Clipo (/UPDATE) : Clipo redémarre tout seul, fenêtre ouverte,
; même si le redémarrage prévu par l'installateur (/R, en fin d'installation) n'a pas lieu.
; S'il a lieu aussi, l'instance unique de Clipo ramène simplement la fenêtre.
!macro NSIS_HOOK_POSTINSTALL
  ${If} $UpdateMode = 1
    DetailPrint "Redémarrage de Clipo..."
    !insertmacro CLIPO_KILL_PROCESSES
    nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" ""
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro CLIPO_KILL_PROCESSES
!macroend
