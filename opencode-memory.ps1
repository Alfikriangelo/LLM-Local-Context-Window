# opencode-memory.ps1
# Convenience wrapper to retrieve project memory before coding.
#
# Usage:
#   .\opencode-memory.ps1 -Task "Fix upload validation"
#   "Fix upload validation" | .\opencode-memory.ps1
#   .\opencode-memory.ps1 -Task "upload foto gagal" -Project auto -Json

param(
  [Parameter(ValueFromPipeline = $true)]
  [string]$Task,

  [string]$Project = "auto",

  [int]$Limit = 8,

  [int]$TokenBudget = 1200,

  [double]$MinConfidence = 0.5,

  [double]$MinQuality = 0.25,

  [switch]$Json,

  [switch]$Quiet,

  [string]$AnalyticsRepo = ""
)

begin {
  if (-not $AnalyticsRepo) {
    Write-Error "-AnalyticsRepo is required. Set it to your opencode-analytics checkout path, e.g. C:\codingan\tools\opencode-analytics"
    exit 1
  }

  $script = Join-Path $AnalyticsRepo "src\memory\retrieveForTask.js"

  if (-not (Test-Path $script)) {
    Write-Error "retrieveForTask.js not found at: $script"
    exit 1
  }

  $taskBuffer = [System.Collections.Generic.List[string]]::new()
}

process {
  if ($Task) {
    $taskBuffer.Add($Task)
  }
}

end {
  $inputTask = if ($taskBuffer.Count -gt 0) { $taskBuffer -join " " } else { $null }

  if (-not $inputTask) {
    Write-Error "Task is required. Use -Task or pipe input."
    exit 1
  }

  $args = @("--project", $Project, "--limit", $Limit, "--token-budget", $TokenBudget,
            "--min-confidence", $MinConfidence, "--min-quality", $MinQuality)

  if ($Json) { $args += "--json" }
  if ($Quiet) { $args += "--quiet" }

  $args += "--task", $inputTask

  & node $script @args
}
