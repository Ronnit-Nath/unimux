; G1: extra NSIS steps for the Unimux installer (electron-builder `nsis.include`).

; The app-running check has already closed Unimux and its background host (every process
; running from $INSTDIR). Before the files go, Unimux.exe removes what it added outside its
; folder: agent hooks that run this install, and its Explorer "Open in Unimux" entry
; (electron/main/uninstallCleanup.ts). Not for an update: the new version keeps both.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --unimux-uninstall'
  ${endIf}
!macroend
