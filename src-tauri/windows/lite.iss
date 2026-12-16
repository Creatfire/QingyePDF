; SPDX-License-Identifier: AGPL-3.0-only
[Setup]
AppId=com.qingye.pdf.tauri
AppName=QingyePDF Lite
AppVersion={#AppVersion}
DefaultDirName={localappdata}\Programs\QingyePDF Lite
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
UninstallDisplayIcon={app}\QingyePDF.exe
SetupIconFile=..\icons\icon.ico
OutputDir=..\..\dist\lite
OutputBaseFilename=QingyePDF-{#AppVersion}-Lite-Setup-x64
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
DisableProgramGroupPage=yes

[Files]
Source: "..\..\dist\tauri\win-x64\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{userprograms}\QingyePDF Lite"; Filename: "{app}\QingyePDF.exe"
