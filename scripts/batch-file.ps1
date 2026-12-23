function Test-TerminalRow($Row) {
  return [bool]($Row.firstDataMs -and $Row.quitAndRestored -and $Row.processExited -and -not $Row.leftoverProcesses -and $Row.widestLine -le $Row.seenColumns)
}
function Write-BatchFile([string]$Path, [string[]]$Lines) {
  $text = (@('@echo off', 'chcp 65001 >nul') + $Lines) -join "`r`n"
  [IO.File]::WriteAllText($Path, "$text`r`n", (New-Object Text.UTF8Encoding($false)))
}
