; MarsNav.iss — installateur Windows de Mars Nav (Inno Setup 6).
;   "%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe" outils\MarsNav.iss      ->  livraison\MarsNav-Setup.exe
; Il installe le logiciel seul (sans droits d'administrateur). La carte (15 Go) n'est pas dedans : Mars Nav la
; télécharge à son premier lancement, d'après resources\app\donnees.json (voir outils\empaqueter.js).

#define Source "..\MarsNav-win32-x64"
#define Version "1.0.0"

[Setup]
AppId={{6C0B1F4E-3A52-4E0B-9D0C-7B3E5A2F9C11}
AppName=Mars Nav
AppVersion={#Version}
AppVerName=Mars Nav {#Version}
AppPublisher=Mars Nav
DefaultDirName={localappdata}\Programs\MarsNav
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\livraison
OutputBaseFilename=MarsNav-Setup
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
UninstallDisplayIcon={app}\MarsNav.exe
UninstallDisplayName=Mars Nav

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "fr"; MessagesFile: "compiler:Languages\French.isl"

[CustomMessages]
en.SupprimerCarte=Also delete the downloaded map of Mars (about 15 GB)?%n%n%1
fr.SupprimerCarte=Supprimer aussi la carte de Mars téléchargée (environ 15 Go) ?%n%n%1

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "{#Source}\*"; DestDir: "{app}"; Excludes: "*.avant_*,*.fr,*.orig"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{autoprograms}\Mars Nav"; Filename: "{app}\MarsNav.exe"
Name: "{autodesktop}\Mars Nav"; Filename: "{app}\MarsNav.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\MarsNav.exe"; Description: "{cm:LaunchProgram,Mars Nav}"; Flags: nowait postinstall skipifsilent

[Code]
// À la désinstallation : la carte est dans %LOCALAPPDATA%\MarsNav (hors du dossier du logiciel) ; on demande.
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var d: String;
begin
  if CurUninstallStep = usPostUninstall then begin
    d := ExpandConstant('{localappdata}\MarsNav');
    if DirExists(d) then
      if SuppressibleMsgBox(FmtMessage(CustomMessage('SupprimerCarte'), [d]), mbConfirmation, MB_YESNO, IDNO) = IDYES then
        DelTree(d, True, True, True);
  end;
end;
