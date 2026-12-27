# 个人工作台 · Windows 本机计划任务（docs/07 S5.1）
# 注册 3 条任务：
#   Workbench-DailyBackup        每日 02:00  npm run backup
#   Workbench-DailyCleanupRecycle 每日 02:30 npm run cleanup:recycle
#   Workbench-WeeklyOffsiteBackup 每周日 02:45 npm run backup:offsite（需在 .env 配 OFFSITE_BACKUP_DIR）
# 用法（在项目根目录的 PowerShell 里，不需要管理员）：
#   powershell -ExecutionPolicy Bypass -File deploy\windows-schedule.ps1
# 查看：
#   Get-ScheduledTask -TaskName 'Workbench-*' | Format-Table TaskName,State
# 卸载：
#   powershell -ExecutionPolicy Bypass -File deploy\windows-schedule.ps1 -Unregister
# 注意：
#   - 默认以当前用户、仅在登录时运行；本机（ThinkPad + WorkBuddy）日常保持登录即可。
#   - node 路径取注册时 `Get-Command node` 的结果；换 Node 版本后需重新注册一次。
#   - 本脚本只创建任务，不改变业务数据；任务产生的备份在 backups/ 下。

param(
  [string]$ProjectDir = (Split-Path -Parent $PSScriptRoot),
  [switch]$Unregister
)

$ErrorActionPreference = 'Stop'

$tasks = @(
  @{ Name = 'Workbench-DailyBackup';          Script = 'scripts\backup.js';            At = '02:00'; Weekly = $false; Desc = '个人工作台：每日备份数据库与 uploads' },
  @{ Name = 'Workbench-DailyCleanupRecycle';  Script = 'scripts\cleanup-recycle.js';  At = '02:30'; Weekly = $false; Desc = '个人工作台：每日清理回收站过期记录（只删超过 30 天的已删记录）' },
  @{ Name = 'Workbench-WeeklyOffsiteBackup';  Script = 'scripts\offsite-backup.js';   At = '02:45'; Weekly = $true;  Desc = '个人工作台：每周日把最新备份复制到 OFFSITE_BACKUP_DIR' }
)

if ($Unregister) {
  foreach ($t in $tasks) {
    if (Get-ScheduledTask -TaskName $t.Name -ErrorAction SilentlyContinue) {
      Unregister-ScheduledTask -TaskName $t.Name -Confirm:$false
      Write-Output ('[schedule] 已删除任务 ' + $t.Name)
    }
  }
  return
}

if (-not (Test-Path (Join-Path $ProjectDir 'server.js'))) {
  throw ('项目目录不正确（找不到 server.js）：' + $ProjectDir + '；请用 -ProjectDir 指定项目根目录')
}
$node = (Get-Command node -ErrorAction Stop).Source
Write-Output ('[schedule] 项目目录：' + $ProjectDir)
Write-Output ('[schedule] node：' + $node)

foreach ($t in $tasks) {
  $scriptPath = Join-Path $ProjectDir $t.Script
  $action = New-ScheduledTaskAction -Execute $node -Argument ('"' + $scriptPath + '"') -WorkingDirectory $ProjectDir
  if ($t.Weekly) {
    $trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Sunday -At $t.At
  } else {
    $trigger = New-ScheduledTaskTrigger -Daily -At $t.At
  }
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName $t.Name -Action $action -Trigger $trigger -Settings $settings -Description $t.Desc -Force | Out-Null
  Write-Output ('[schedule] 已注册 ' + $t.Name + '（' + $t.At + ' · ' + $t.Script + '）')
}

Write-Output '[schedule] 完成。查看：Get-ScheduledTask -TaskName ''Workbench-*'' | Format-Table TaskName,State'
Write-Output '[schedule] 手动触发一次验证：Start-ScheduledTask -TaskName Workbench-DailyBackup'
