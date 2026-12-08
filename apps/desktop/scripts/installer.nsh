; Telo NSIS Custom Macros
; 1. Guarantees Desktop shortcut (`Telo.lnk`) is ALWAYS created/refreshed on both fresh install
;    and silent `/S` in-app upgrade, pointing to Telo.exe's embedded Telo icon and AppUserModelId.
; 2. Calls SHChangeNotify(SHCNE_ASSOCCHANGED) so Windows Explorer & Taskbar refresh icons immediately.

!macro customInstall
  SetOutPath "$INSTDIR"
  CreateShortCut "$DESKTOP\Telo.lnk" "$INSTDIR\Telo.exe" "" "$INSTDIR\Telo.exe" 0 "" "" "${APP_DESCRIPTION}"
  ClearErrors
  WinShell::SetLnkAUMI "$DESKTOP\Telo.lnk" "${APP_ID}"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro customUnInstall
  Delete "$DESKTOP\Telo.lnk"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
