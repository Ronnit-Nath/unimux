# Unimux shell integration for PowerShell 5.1 and 7 (passed with -NoExit -EncodedCommand,
# after the user's profile has loaded). Emits:
#   OSC 133;A / 133;B  around the prompt
#   OSC 133;C;unimux-cmd=<name>  when a command line is accepted (needs PSReadLine, any
#                      version), with the program's name only (never the command line)
#   OSC 133;D;<exit>   when that command has finished
#   OSC 9;9;"<path>"   current directory
# Nothing here may ever print an error: every step is guarded, and a failure only means
# fewer markers.
if ($Global:__UnimuxShellIntegration) { return }
try {
  $Global:__UnimuxShellIntegration = $true
  $Global:__UnimuxOriginalPrompt = $function:prompt
  $Global:__UnimuxCommandRan = $false
  $Global:__UnimuxHasCommandStart = $false
  $Global:__UnimuxSeenPrompt = $false

  function Global:__UnimuxOsc([string]$Body) { "$([char]27)]$Body$([char]7)" }

  function Global:prompt {
    $ok = $?
    $native = $Global:LASTEXITCODE
    $out = ''
    try {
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
      $loc = $ExecutionContext.SessionState.Path.CurrentLocation
      if ($loc.Provider.Name -eq 'FileSystem') { $out += __UnimuxOsc "9;9;`"$($loc.ProviderPath)`"" }
      $out += __UnimuxOsc '133;A'
    } catch { }
    $userPrompt = $null
    if ($Global:__UnimuxOriginalPrompt) {
      try { $userPrompt = [string](& $Global:__UnimuxOriginalPrompt) } catch { }
    }
    if ($null -eq $userPrompt) {
      $userPrompt = "PS $($ExecutionContext.SessionState.Path.CurrentLocation)$('>' * ($NestedPromptLevel + 1)) "
    }
    $Global:LASTEXITCODE = $native
    $out + $userPrompt + (__UnimuxOsc '133;B')
  }

  # Command start: wrap PSReadLine's PSConsoleHostReadLine, which returns the accepted line.
  # This exists in every PSReadLine version (5.1 ships 2.0, which has no -Chord on
  # Get-PSReadLineKeyHandler) and leaves the user's key bindings alone.
  $readLine = Get-Item -Path Function:\PSConsoleHostReadLine -ErrorAction SilentlyContinue
  if ($readLine -and $readLine.ScriptBlock) {
    $Global:__UnimuxOriginalReadLine = $readLine.ScriptBlock
    function Global:PSConsoleHostReadLine {
      $line = & $Global:__UnimuxOriginalReadLine
      try {
        if ("$line".Trim()) {
          $Global:__UnimuxCommandRan = $true
          # The program's name only, so agents installed with npm (node.exe) are recognised.
          $name = ''
          try {
            $rest = "$line".Trim()
            # `& prog` / `. prog`: the program comes after the call operator.
            if ($rest -match '^[&.]\s+(.*)$') { $rest = $Matches[1] }
            # A quoted path may hold spaces: take it up to its closing quote.
            if ($rest -match '^"([^"]*)"' -or $rest -match "^'([^']*)'") { $first = $Matches[1] }
            else { $first = ($rest -split '\s+')[0] }
            $name = ([IO.Path]::GetFileNameWithoutExtension($first)).ToLowerInvariant() -replace '[^a-z0-9._-]', ''
            if ($name.Length -gt 64) { $name = '' }
          } catch { $name = '' }
          [Console]::Write("$([char]27)]133;C;unimux-cmd=$name$([char]7)")
        }
      } catch { }
      $line
    }
    $Global:__UnimuxHasCommandStart = $true
  }
} catch { }
