# PowerShell 7 native argument completion. Dot-source this file from your profile.
# Completion is local and static: it never executes Sash, npm, or a network request.
Register-ArgumentCompleter -Native -CommandName sash, sash.cmd, sash.ps1 -ScriptBlock {
    param($wordToComplete, $commandAst, $cursorPosition)

    $commands = [ordered]@{
        start = 'Start Sash and Core'
        stop = 'Stop Sash and restore the prior proxy'
        restart = 'Apply the saved configuration to Core'
        auto = 'Inspect or set start at login'
        status = 'Observe runtime state'
        doctor = 'Check installation and runtime diagnostics'
        profile = 'Manage saved profiles'
        proxy = 'Inspect or set the system proxy'
        tun = 'Inspect or set TUN and manage its privilege helper'
        mode = 'Change the running routing mode'
        logs = 'Read runtime logs'
        update = 'Update Core'
        upgrade = 'Upgrade Sash through npm and restart it'
        web = 'Open WebUI'
        version = 'Print the Sash version'
        help = 'Show command help'
    }
    $profiles = [ordered]@{
        list = 'List saved profiles'
        use = 'Select a profile by ID or exact name'
        add = 'Download and save a remote profile'
        update = 'Update saved remote profiles'
        rename = 'Rename a saved profile'
        remove = 'Remove a saved profile'
        help = 'Show profile command help'
    }
    $flags = @{
        '' = @('-v', '--version')
        stop = @('--core')
        auto = @('--json')
        status = @('--json', '--watch', '--delay', '--verbose')
        doctor = @('--json')
        'profile list' = @('--json')
        'profile use' = @('--default', '--json')
        'profile add' = @('--name', '--use', '--json')
        'profile update' = @('--all', '--json')
        'profile rename' = @('--json')
        'profile remove' = @('--json')
        proxy = @('--json')
        tun = @('--json')
        'tun helper' = @('--json')
        mode = @('--json')
        logs = @('-n', '--lines', '-f', '--follow', '--errors', '--daemon', '--startup', '--json')
        update = @('--check', '--cancel', '--json')
        upgrade = @('--check', '--no-restart', '--json')
        web = @('--no-open', '--json')
    }
    $descriptions = @{
        '--version' = 'Print the Sash version'
        '--help' = 'Show command help'
        '--core' = 'Stop Core and keep Sash available'
        '--json' = 'Output machine-readable JSON'
        '--verbose' = 'Show profile, versions, download transport and paths'
        '--no-restart' = 'Install without restarting Sash'
        '--watch' = 'Watch status changes; JSON uses one snapshot per line'
        '--delay' = 'Test an exact node or group name; watch samples every 30 seconds'
        '--default' = 'Select the built-in configuration'
        '--name' = 'Set the saved profile display name'
        '--use' = 'Select the profile after saving'
        '--all' = 'Update every remote profile'
        '--lines' = 'Number of log lines to print'
        '--follow' = 'Follow appended log output'
        '--errors' = 'Read stderr logs'
        '--daemon' = 'Read Sash logs'
        '--startup' = 'Read login startup diagnostics'
        '--check' = 'Check the release without installing or starting Sash'
        '--cancel' = 'Cancel the Core download in progress'
        '--no-open' = 'Print the WebUI URL without opening a browser'
    }
    $aliases = @{ '-v' = '--version'; '-h' = '--help'; '-n' = '--lines'; '-f' = '--follow' }
    $valueFlags = @('--delay', '--name', '--lines')
    $arguments = [System.Collections.Generic.List[string]]::new()
    foreach ($element in @($commandAst.CommandElements | Select-Object -Skip 1)) {
        if ($element.Extent.StartOffset -ge $cursorPosition) { break }
        if ($wordToComplete -and $element.Extent.EndOffset -ge $cursorPosition) { break }
        # Read literal AST values only. Never evaluate expressions in an unfinished command.
        if ($element -is [System.Management.Automation.Language.StringConstantExpressionAst]) {
            $arguments.Add($element.Value)
        } else {
            $arguments.Add($element.Extent.Text)
        }
    }

    $command = ''
    $operands = [System.Collections.Generic.List[string]]::new()
    $used = @{}
    $expectsFlagValue = $false
    $endOptions = $false
    foreach ($argument in $arguments) {
        if ($expectsFlagValue) { $expectsFlagValue = $false; continue }
        if ($argument -eq '--') { $endOptions = $true; continue }
        if (-not $endOptions -and $argument.StartsWith('-')) {
            $flag = ($argument -split '=', 2)[0]
            if ($aliases.ContainsKey($flag)) { $flag = $aliases[$flag] }
            $used[$flag] = $true
            $expectsFlagValue = $valueFlags -contains $flag -and -not $argument.Contains('=')
            continue
        }
        if (-not $command) {
            if (-not $commands.Contains($argument)) { return }
            $command = $argument
        } elseif ($command -eq 'profile' -and $profiles.Contains($argument)) {
            $command = "profile $argument"
        } elseif ($command -eq 'tun' -and $argument -eq 'helper') {
            $command = 'tun helper'
        } else {
            $operands.Add($argument)
        }
    }
    if ($expectsFlagValue -or $wordToComplete -match '^--[^=]+=') { return }
    $prefix = $wordToComplete -replace '^["'']', '' -replace '["'']$', ''
    $candidates = [ordered]@{}
    if ($command -eq '' -or ($command -eq 'help' -and $operands.Count -eq 0)) {
        foreach ($entry in $commands.GetEnumerator()) { $candidates[$entry.Key] = $entry.Value }
    } elseif ($command -eq 'profile' -or ($command -eq 'profile help' -and $operands.Count -eq 0)) {
        foreach ($entry in $profiles.GetEnumerator()) { $candidates[$entry.Key] = $entry.Value }
    } elseif ($operands.Count -eq 0 -and $command -in @('auto', 'proxy')) {
        $candidates['on'] = 'Enable'
        $candidates['off'] = 'Disable'
        $candidates['status'] = 'Inspect current state'
    } elseif ($operands.Count -eq 0 -and $command -eq 'tun') {
        $candidates['on'] = 'Enable TUN'
        $candidates['off'] = 'Disable TUN'
        $candidates['status'] = 'Inspect TUN state'
        $candidates['helper'] = 'Manage the TUN privilege helper'
    } elseif ($operands.Count -eq 0 -and $command -eq 'tun helper') {
        $candidates['install'] = 'Install or replace the helper'
        $candidates['uninstall'] = 'Remove the helper grant'
        $candidates['status'] = 'Inspect helper state'
    } elseif ($operands.Count -eq 0 -and $command -eq 'mode') {
        $candidates['rule'] = 'Use routing rules'
        $candidates['global'] = 'Use the global outbound'
        $candidates['direct'] = 'Use direct connections'
    }
    if (-not $endOptions) {
        foreach ($flag in @('-h', '--help') + @($flags[$command])) {
            if (-not $flag) { continue }
            $canonical = if ($aliases.ContainsKey($flag)) { $aliases[$flag] } else { $flag }
            if ($used.ContainsKey($canonical)) { continue }
            if ($operands.Count -gt 0 -and (
                ($command -eq 'profile use' -and $flag -eq '--default') -or
                ($command -eq 'profile update' -and $flag -eq '--all')
            )) { continue }
            $candidates[$flag] = $descriptions[$canonical]
        }
    }
    foreach ($entry in $candidates.GetEnumerator()) {
        if (-not $entry.Key.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) { continue }
        $kind = if ($entry.Key.StartsWith('-')) { 'ParameterName' } else { 'ParameterValue' }
        [System.Management.Automation.CompletionResult]::new($entry.Key, $entry.Key, $kind, $entry.Value)
    }
}
