param(
  [int]$WaitSeconds = 8
)

$ErrorActionPreference = 'Stop'

$runId = [Guid]::NewGuid().ToString('N').Substring(0, 8)
$appId = 'Hypernotification.ToastTest.Standalone'
$appName = 'Hypernotification Toast Test ' + $runId
$startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$shortcutPath = Join-Path $startMenu ($appName + '.lnk')
$tempDir = Join-Path ([System.IO.Path]::GetTempPath()) ('hypernotification-toast-test-' + $runId)
$iconPath = Join-Path $tempDir 'test-icon.ico'
$toastTag = 'HypernotificationToastTest'
$toastGroup = 'HypernotificationToastTest'

if (Test-Path -LiteralPath $shortcutPath) {
  throw "Refusing to overwrite existing shortcut: $shortcutPath"
}

try {
  New-Item -ItemType Directory -Path $tempDir | Out-Null

  # Create a small test icon (blue square with a white circle) so the test does not
  # depend on or modify any app's real icon file.
  Add-Type -AssemblyName System.Drawing
  $bitmap = New-Object System.Drawing.Bitmap 32, 32
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.Clear([System.Drawing.Color]::FromArgb(255, 32, 120, 220))
  $graphics.FillEllipse([System.Drawing.Brushes]::White, 6, 6, 20, 20)
  $graphics.Dispose()
  $hIcon = $bitmap.GetHicon()
  $icon = [System.Drawing.Icon]::FromHandle($hIcon)
  $stream = [System.IO.File]::Open($iconPath, [System.IO.FileMode]::CreateNew)
  try {
    $icon.Save($stream)
  } finally {
    $stream.Dispose()
    $icon.Dispose()
    $bitmap.Dispose()
  }

  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

public static class ToastShortcutTest {
  [ComImport, Guid("00021401-0000-0000-C000-000000000046")] class ShellLink {}

  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("000214F9-0000-0000-C000-000000000046")]
  interface IShellLinkW {
    void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszFile, int cchMaxPath, IntPtr pfd, int fFlags);
    void GetIDList(out IntPtr ppidl);
    void SetIDList(IntPtr pidl);
    void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszName, int cchMaxName);
    void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string pszName);
    void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszDir, int cchMaxPath);
    void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string pszDir);
    void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszArgs, int cchMaxPath);
    void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string pszArgs);
    void GetHotkey(out short pwHotkey);
    void SetHotkey(short wHotkey);
    void GetShowCmd(out int piShowCmd);
    void SetShowCmd(int iShowCmd);
    void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszIconPath, int cchIconPath, out int piIcon);
    void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string pszIconPath, int iIcon);
    void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string pszPathRel, int dwReserved);
    void Resolve(IntPtr hwnd, int fFlags);
    void SetPath([MarshalAs(UnmanagedType.LPWStr)] string pszFile);
  }

  [StructLayout(LayoutKind.Sequential)]
  struct PROPERTYKEY { public Guid fmtid; public uint pid; }

  [StructLayout(LayoutKind.Sequential)]
  struct PROPVARIANT {
    public ushort vt; public ushort r1; public ushort r2; public ushort r3;
    public IntPtr p; public IntPtr p2;
  }

  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
  interface IPropertyStore {
    void GetCount(out uint cProps);
    void GetAt(uint iProp, out PROPERTYKEY pkey);
    void GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
    void SetValue(ref PROPERTYKEY key, ref PROPVARIANT pv);
    void Commit();
  }

  [DllImport("ole32.dll")] static extern int PropVariantClear(ref PROPVARIANT pvar);
  [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr hIcon);

  public static void DestroyHIcon(IntPtr hIcon) {
    DestroyIcon(hIcon);
  }

  static PROPERTYKEY AppIdKey() {
    PROPERTYKEY k;
    k.fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
    k.pid = 5;
    return k;
  }

  public static void Create(string shortcut, string target, string args, string desc, string icon, string appId) {
    var link = (IShellLinkW)new ShellLink();
    link.SetPath(target);
    link.SetArguments(args);
    link.SetDescription(desc);
    if (!string.IsNullOrEmpty(icon)) link.SetIconLocation(icon, 0);
    var store = (IPropertyStore)link;
    var key = AppIdKey();
    var pv = new PROPVARIANT();
    pv.vt = 31; // VT_LPWSTR
    pv.p = Marshal.StringToCoTaskMemUni(appId);
    try {
      store.SetValue(ref key, ref pv);
      store.Commit();
    } finally {
      Marshal.FreeCoTaskMem(pv.p);
    }
    ((IPersistFile)link).Save(shortcut, true);
  }

  public static string ReadAppId(string shortcut) {
    var link = (IShellLinkW)new ShellLink();
    ((IPersistFile)link).Load(shortcut, 0);
    var store = (IPropertyStore)link;
    var key = AppIdKey();
    PROPVARIANT pv;
    store.GetValue(ref key, out pv);
    try {
      if (pv.vt != 31 || pv.p == IntPtr.Zero) throw new InvalidOperationException("AppUserModelID is missing");
      return Marshal.PtrToStringUni(pv.p);
    } finally {
      PropVariantClear(ref pv);
    }
  }
}
'@

  $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  [ToastShortcutTest]::Create(
    $shortcutPath,
    $powershell,
    '-NoProfile -NonInteractive -WindowStyle Hidden -Command "exit"',
    $appName,
    $iconPath,
    $appId
  )
  [ToastShortcutTest]::DestroyHIcon($hIcon)

  $actualAppId = [ToastShortcutTest]::ReadAppId($shortcutPath)
  if ($actualAppId -ne $appId) {
    throw "Shortcut AppUserModelID readback mismatch: $actualAppId"
  }

  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  [Windows.UI.Notifications.ToastNotification, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null

  $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
  $xml.LoadXml('<toast><visual><binding template="ToastGeneric"><text>Hypernotification test</text><text>Custom name and icon toast test.</text></binding></visual></toast>')
  $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId)
  $toast = New-Object -TypeName Windows.UI.Notifications.ToastNotification -ArgumentList $xml
  $toast.Tag = $toastTag
  $toast.Group = $toastGroup

  Write-Host ('Test name: {0}' -f $appName)
  Write-Host ('Test icon: {0}' -f $iconPath)
  Write-Host ('Shortcut: {0}' -f $shortcutPath)
  Write-Host ('AppUserModelID: {0}' -f $actualAppId)
  Write-Host ('Notifier setting: {0}' -f $notifier.Setting)
  $notifier.Show($toast)
  Write-Host ('Toast requested. Waiting {0} seconds before cleanup...' -f $WaitSeconds)
  Start-Sleep -Seconds $WaitSeconds
} finally {
  try {
    [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
    [Windows.UI.Notifications.ToastNotificationManager]::History.Remove($toastTag, $toastGroup, $appId)
  } catch {
    # Best-effort removal of the toast from Action Center/Notification Center.
  }
  if (Test-Path -LiteralPath $shortcutPath) {
    Remove-Item -LiteralPath $shortcutPath -Force
    Write-Host ('Removed shortcut: {0}' -f $shortcutPath)
  }
  if (Test-Path -LiteralPath $tempDir) {
    Remove-Item -LiteralPath $tempDir -Recurse -Force
    Write-Host ('Removed temp folder: {0}' -f $tempDir)
  }
}
