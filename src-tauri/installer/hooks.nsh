; DCC Buddy NSIS installer hooks
!include WinCore.nsh
!include Win\WinError.nsh

!define DCC_BUDDY_PROTOCOL_KEY "Software\Classes\dcc-buddy"

!macro NSIS_HOOK_POSTINSTALL
  ; Only claim an absent scheme. HKCR sees both user and machine handlers.
  Push $0
  Push $1
  System::Call 'advapi32::RegOpenKeyExW(p ${HKEY_CLASSES_ROOT}, w "dcc-buddy", i 0, i 1, *p .r1) i .r0'
  ${If} $0 = ${ERROR_FILE_NOT_FOUND}
    ClearErrors
    WriteRegStr HKCU "${DCC_BUDDY_PROTOCOL_KEY}\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" --protocol "%1"'
    ${IfNot} ${Errors}
      WriteRegStr HKCU "${DCC_BUDDY_PROTOCOL_KEY}" "" "URL:DCC Buddy"
      WriteRegStr HKCU "${DCC_BUDDY_PROTOCOL_KEY}" "URL Protocol" ""
    ${EndIf}
  ${ElseIf} $0 = 0
    System::Call 'advapi32::RegCloseKey(p r1)'
  ${EndIf}
  Pop $1
  Pop $0
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Push $0
  ClearErrors
  ReadRegStr $0 HKCU "${DCC_BUDDY_PROTOCOL_KEY}\shell\open\command" ""
  ${IfNot} ${Errors}
  ${AndIf} $0 S== '"$INSTDIR\${MAINBINARYNAME}.exe" --protocol "%1"'
    DeleteRegValue HKCU "${DCC_BUDDY_PROTOCOL_KEY}\shell\open\command" ""
    DeleteRegKey /ifempty HKCU "${DCC_BUDDY_PROTOCOL_KEY}\shell\open\command"
    DeleteRegKey /ifempty HKCU "${DCC_BUDDY_PROTOCOL_KEY}\shell\open"
    DeleteRegKey /ifempty HKCU "${DCC_BUDDY_PROTOCOL_KEY}\shell"
    ReadRegStr $0 HKCU "${DCC_BUDDY_PROTOCOL_KEY}" ""
    ${If} $0 S== "URL:DCC Buddy"
      DeleteRegValue HKCU "${DCC_BUDDY_PROTOCOL_KEY}" ""
    ${EndIf}
    ClearErrors
    ReadRegStr $0 HKCU "${DCC_BUDDY_PROTOCOL_KEY}" "URL Protocol"
    ${IfNot} ${Errors}
    ${AndIf} $0 S== ""
      DeleteRegValue HKCU "${DCC_BUDDY_PROTOCOL_KEY}" "URL Protocol"
    ${EndIf}
    DeleteRegKey /ifempty HKCU "${DCC_BUDDY_PROTOCOL_KEY}"
  ${EndIf}
  Pop $0
!macroend
