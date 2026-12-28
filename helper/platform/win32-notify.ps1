param()

$ErrorActionPreference = 'Stop'

# The built-in Windows PowerShell Start-menu shortcut provides this AppUserModelID.
# Toasts sent with it display as "Windows PowerShell" until the helper gets its own identity.
$appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'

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
  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)
} catch {
  $message = $_.Exception.Message
  if ($_.Exception.InnerException -and $_.Exception.InnerException.Message) {
    $message = $message + ' (' + $_.Exception.InnerException.Message + ')'
  }
  [Console]::Error.WriteLine('Hypernotification toast error: ' + $message)
  exit 1
}
