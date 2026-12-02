# Unimux shell integration for PowerShell 5.1 and 7 (passed with -NoExit -EncodedCommand,
# after the user's profile has loaded). Emits:
#   OSC 133;A / 133;B  around the prompt
#   OSC 133;C          when a command line is accepted (needs PSReadLine)
#   OSC 133;D;<exit>   when that command has finished
#   OSC 9;9;"<path>"   current directory
if ($Global:__UnimuxShellIntegration) { return }
$Global:__UnimuxShellIntegration = $true
$Global:__UnimuxOriginalPrompt = $function:prompt
$Global:__UnimuxCommandRan = $false
$Global:__UnimuxHasCommandStart = $false

function Global:__UnimuxOsc([string]$Body) { "$([char]27)]$Body$([char]7)" }

function Global:prompt {
  $ok = $?
  $native = $Global:LASTEXITCODE
  $out = ''
  # Without PSReadLine there's no command-start marker; report every prompt after the first.
  if ($Global:__UnimuxCommandRan -or (-not $Global:__UnimuxHasCommandStart -and $Global:__UnimuxSeenPrompt)) {
    $exit = 0
    if (-not $ok) {
      if ($native -is [int] -and $native -ne 0) { $exit = $native } else { $exit = 1 }
    }
    $out += __UnimuxOsc "133;D;$exit"
  }
  $Global:__UnimuxCommandRan = $false
  $Global:__UnimuxSeenPrompt = $true
  try {
    $loc = $ExecutionContext.SessionState.Path.CurrentLocation
    if ($loc.Provider.Name -eq 'FileSystem') { $out += __UnimuxOsc "9;9;`"$($loc.ProviderPath)`"" }
  } catch { }
  $out += __UnimuxOsc '133;A'
  if ($Global:__UnimuxOriginalPrompt) {
    $out += [string](& $Global:__UnimuxOriginalPrompt)
  } else {
    $out += "PS $($ExecutionContext.SessionState.Path.CurrentLocation)$('>' * ($NestedPromptLevel + 1)) "
  }
  $Global:LASTEXITCODE = $native
  $out + (__UnimuxOsc '133;B')
}

# Command start: hook Enter, unless the user already bound it to something else.
if (Get-Module -Name PSReadLine) {
  $enter = Get-PSReadLineKeyHandler -Chord Enter -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $enter -or $enter.Function -eq 'AcceptLine') {
    $Global:__UnimuxHasCommandStart = $true
    Set-PSReadLineKeyHandler -Chord Enter -ScriptBlock {
      $line = $null
      $cursor = $null
      [Microsoft.PowerShell.PSConsoleReadLine]::GetBufferState([ref]$line, [ref]$cursor)
      [Microsoft.PowerShell.PSConsoleReadLine]::AcceptLine()
      if ($line -and $line.Trim()) {
        $Global:__UnimuxCommandRan = $true
        [Console]::Write("$([char]27)]133;C$([char]7)")
      }
    }
  }
}
