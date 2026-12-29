param()

$ErrorActionPreference = 'Stop'

# The built-in Windows PowerShell Start-menu registration provides this AppUserModelID.
# It remains the default and fallback identity; custom identities use a per-user
# AppUserModelId registry key with DisplayName and IconUri (PNG).
$builtInAppId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
$appId = $builtInAppId

$customAppId = $env:HYPERNOTIFICATION_POPUP_APP_USER_MODEL_ID
$requireIdentity = $env:HYPERNOTIFICATION_POPUP_REQUIRE_IDENTITY -eq '1'

function Fail-Toast ([string]$message) {
  [Console]::Error.WriteLine('Hypernotification toast error: ' + $message)
  exit 1
}

if (-not [string]::IsNullOrWhiteSpace($customAppId)) {
  try {
    $registryPath = 'HKCU:\Software\Classes\AppUserModelId\' + $customAppId
    if (-not (Test-Path -LiteralPath $registryPath)) {
      Fail-Toast ('app identity registry key is missing: ' + $registryPath)
    }
    $identity = Get-ItemProperty -LiteralPath $registryPath
    if ([string]::IsNullOrWhiteSpace([string]$identity.DisplayName) -and [string]::IsNullOrWhiteSpace([string]$identity.IconUri)) {
      Fail-Toast ('app identity registry key has no DisplayName or IconUri: ' + $registryPath)
    }
    if (-not [string]::IsNullOrWhiteSpace([string]$identity.IconUri)) {
      if (-not (Test-Path -LiteralPath ([string]$identity.IconUri) -PathType Leaf)) {
        Fail-Toast ('app identity icon is missing: ' + [string]$identity.IconUri)
      }
    }
    $appId = $customAppId
  } catch {
    Fail-Toast $_.Exception.Message
  }
} elseif ($requireIdentity) {
  Fail-Toast 'custom app identity was required but no AppUserModelID was supplied'
}

$title = $env:HYPERNOTIFICATION_POPUP_TITLE
if ([string]::IsNullOrEmpty($title)) {
  $title = 'Hypernotification'
}

$body = $env:HYPERNOTIFICATION_POPUP_BODY
if ([string]::IsNullOrEmpty($body)) {
  $body = 'Hypernotification'
}

try {
  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  [Windows.UI.Notifications.ToastNotification, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null

  $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
  $toastNode = $xml.CreateElement('toast')
  $visualNode = $xml.CreateElement('visual')
  $bindingNode = $xml.CreateElement('binding')
  $bindingNode.SetAttribute('template', 'ToastGeneric') | Out-Null

  $titleNode = $xml.CreateElement('text')
  $titleNode.AppendChild($xml.CreateTextNode($title)) | Out-Null
  $bodyNode = $xml.CreateElement('text')
  $bodyNode.AppendChild($xml.CreateTextNode($body)) | Out-Null

  $bindingNode.AppendChild($titleNode) | Out-Null
  $bindingNode.AppendChild($bodyNode) | Out-Null
  $visualNode.AppendChild($bindingNode) | Out-Null
  $toastNode.AppendChild($visualNode) | Out-Null
  $xml.AppendChild($toastNode) | Out-Null

  $toast = New-Object -TypeName Windows.UI.Notifications.ToastNotification -ArgumentList $xml
  $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId)
  # An empty notifier Setting means notifications are not blocked; it is not an error.
  if ($null -ne $notifier -and [string]::IsNullOrWhiteSpace([string]$notifier.Setting)) {
    $notifier.Show($toast)
  } else {
    $notifier.Show($toast)
  }
} catch {
  $message = $_.Exception.Message
  if ($_.Exception.InnerException -and $_.Exception.InnerException.Message) {
    $message = $message + ' (' + $_.Exception.InnerException.Message + ')'
  }
  [Console]::Error.WriteLine('Hypernotification toast error: ' + $message)
  exit 1
}
