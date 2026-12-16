; Custom NSIS definitions for the Veylora installer.
;
; electron-builder names the per-user install folder after the npm package name
; ("veylora") for one-click installers. The product is "Veylora", so the folder
; must match: %LOCALAPPDATA%\Programs\Veylora. APP_FILENAME also drives the
; shortcut names, the uninstall registry entry and the uninstall data folder.
!undef APP_FILENAME
!define APP_FILENAME "Veylora"
