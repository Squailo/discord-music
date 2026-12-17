; 1.0 shipped FFmpeg with the app. It is now an optional download kept with the user's data.
!macro NSIS_HOOK_PREINSTALL
  Delete "$INSTDIR\resources\vendor\ffmpeg.exe"
  Delete "$INSTDIR\resources\vendor\LICENSE.ffmpeg.txt"
!macroend
