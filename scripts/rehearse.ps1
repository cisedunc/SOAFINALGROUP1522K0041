<#
  Bếp Trưa: setup and demo runbook, step by step in the terminal.

  From the smart-canteen folder:
    npm run rehearse                      setup checks, reset, then the 10 demo steps with a timer
    npm run rehearse -- -SkipSetup        straight to the demo (stack already up and data reset)
    npm run rehearse -- -FullCheck        also run all automated tests before the reset
    npm run rehearse -- -RebuildWeb       rebuild the web image first (new login page)
    npm run rehearse -- -Rehearsal        force the all-day menu reset even between 08:00 and 20:00

  Without npm:  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\rehearse.ps1
  The script never prints anything from .env.
#>
param(
  [switch]$SkipSetup,
  [switch]$FullCheck,
  [switch]$RebuildWeb,
  [switch]$Rehearsal
)

$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
Set-Location (Split-Path $PSScriptRoot -Parent)

$Web = 'http://localhost:3000'
$Grafana = 'http://localhost:3001'
$script:Out = ''

# ------------------------------------------------------------------ helpers
function Title([string]$text) {
  Write-Host ''
  Write-Host ('=' * 72) -ForegroundColor DarkCyan
  Write-Host " $text" -ForegroundColor Cyan
  Write-Host ('=' * 72) -ForegroundColor DarkCyan
}
function Ok([string]$text)   { Write-Host "  OK    $text" -ForegroundColor Green }
function Bad([string]$text)  { Write-Host "  LỖI   $text" -ForegroundColor Red }
function Todo([string]$text) { Write-Host "  LÀM   $text" -ForegroundColor Yellow }
function Info([string]$text) { Write-Host "        $text" -ForegroundColor Gray }

function Invoke-Cmd([string]$cmd) {
  # Runs a command, shows its output live, keeps it in $script:Out, returns the exit code.
  Write-Host "  PS> $cmd" -ForegroundColor DarkGray
  $lines = New-Object System.Collections.Generic.List[string]
  Invoke-Expression "$cmd 2>&1" | ForEach-Object { $s = "$_"; Write-Host "      $s"; $lines.Add($s) }
  $code = $LASTEXITCODE
  $script:Out = $lines -join "`n"
  return $code
}

function Wait-Enter([string]$prompt = 'Enter để tiếp tục, q để dừng') {
  $a = Read-Host "  > $prompt"
  if ($a -eq 'q') { Write-Host '  Dừng.' -ForegroundColor DarkGray; exit 0 }
  return $a
}

function Confirm-Continue([string]$what) {
  $a = Read-Host "  > $what Vẫn tiếp tục? (y/N)"
  if ($a -ne 'y') { Write-Host '  Dừng để sửa. Chạy lại script khi xong.' -ForegroundColor DarkGray; exit 1 }
}

function Wait-Until([scriptblock]$test, [int]$seconds) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    if (& $test) { return $true }
    Start-Sleep -Seconds 2
  }
  return [bool](& $test)
}

function Get-Json([string]$url) {
  try { return Invoke-RestMethod -UseBasicParsing -TimeoutSec 5 -Uri $url } catch { return $null }
}

function Reset-Data {
  $hhmm = (Get-Date).ToString('HH:mm')
  $inWindow = ($hhmm -ge '08:00') -and ($hhmm -lt '20:00')
  $name = if ($inWindow -and -not $Rehearsal) { 'db:reset' } else { 'db:reset:rehearsal' }
  Info "Bây giờ là $hhmm -> npm run $name"
  $code = Invoke-Cmd "npm run $name"
  if ($code -eq 0 -and $script:Out -match 'Data reset to seed' -and $script:Out -match 'Stock job:') {
    if ($script:Out -match '"expiredLotsWrittenOff":1' -and $script:Out -match '"purchaseOrdersSent":1') {
      Ok 'Dữ liệu mới: 1 lô đùi gà quá hạn đã huỷ, 1 đơn đặt hàng sườn đã gửi'
    } else {
      Ok 'Dữ liệu mới (job kho tự chạy trước một nhịp, kết quả vẫn đúng)'
    }
  } else {
    Bad 'Reset chưa xong hoặc chưa chạy được job kho'
    Info 'Nếu báo "Services not running yet": đợi 30 giây rồi chạy lại script.'
    Confirm-Continue 'Dữ liệu có thể chưa đúng.'
  }
}

# ------------------------------------------------------------------ setup
if (-not $SkipSetup) {
  Title 'CHUẨN BỊ 1/8 · File và cấu hình'
  if (Select-String -Path package.json -Pattern '"demo:rush"' -Quiet) { Ok 'package.json có lệnh demo:rush' }
  else { Bad 'package.json chưa có demo:rush: chép package.json mới vào thư mục này'; exit 1 }
  if (Test-Path .env) {
    foreach ($k in 'SMTP_USER', 'SMTP_PASS', 'NGROK_AUTHTOKEN', 'JWT_SECRET') {
      if (Select-String -Path .env -Pattern "^$k=\S+" -Quiet) { Ok "$k đã điền" } else { Bad "$k còn trống trong .env" }
    }
  } else { Bad 'Không có file .env (copy .env.example thành .env rồi điền)'; exit 1 }
  Todo 'Tắt chế độ ngủ (sleep) và thông báo của laptop.'

  Title 'CHUẨN BỊ 2/8 · Docker Desktop'
  docker info *> $null
  if ($LASTEXITCODE -ne 0) {
    $exe = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
    if (Test-Path $exe) { Info 'Đang mở Docker Desktop...'; Start-Process $exe } else { Todo 'Mở Docker Desktop.' }
    $up = Wait-Until { docker info *> $null; $LASTEXITCODE -eq 0 } 180
    if (-not $up) { Bad 'Docker chưa chạy sau 3 phút.'; exit 1 }
  }
  Ok 'Docker Engine đang chạy'

  Title 'CHUẨN BỊ 3/8 · Khởi động hệ thống'
  if ($RebuildWeb) { [void](Invoke-Cmd 'docker compose --profile public up -d --build web') }
  [void](Invoke-Cmd 'docker compose --profile public up -d')
  $expected = 'postgres', 'api-gateway', 'account-service', 'menu-service', 'order-service', 'notification-service',
              'inventory-service', 'kitchen-service', 'report-service', 'web', 'prometheus', 'grafana', 'ngrok'
  $script:missing = @()
  $allUp = Wait-Until {
    $running = @(docker compose --profile public ps --services --status running 2>$null)
    $script:missing = @($expected | Where-Object { $running -notcontains $_ })
    $script:missing.Count -eq 0
  } 90
  [void](Invoke-Cmd 'docker compose --profile public ps')
  if ($allUp) { Ok 'Cả 13 container đang chạy' }
  else {
    Bad ('Chưa chạy: ' + ($script:missing -join ', '))
    Info 'Xem lỗi: docker compose logs <tên service> --tail 30'
    Confirm-Continue 'Có service chưa chạy.'
  }

  Title 'CHUẨN BỊ 4/8 · Gmail SMTP'
  $script:smtp = ''
  [void](Wait-Until {
    $hit = docker compose logs notification-service 2>&1 | ForEach-Object { "$_" } |
      Select-String 'SMTP ready|SMTP check failed|Gmail not configured' | Select-Object -Last 1
    $script:smtp = "$hit"
    $script:smtp -ne ''
  } 30)
  if ($script:smtp -match 'SMTP ready') { Ok 'SMTP ready' }
  else {
    Bad 'Gmail chưa sẵn sàng.'
    Info 'Sai hoặc thiếu App Password: sửa SMTP_PASS (16 ký tự, không dấu cách), rồi'
    Info '  docker compose up -d --force-recreate notification-service'
    Confirm-Continue 'Email sẽ không đến điện thoại.'
  }

  Title 'CHUẨN BỊ 5/8 · Prometheus (8 target UP)'
  $script:upCount = 0
  $ok = Wait-Until {
    $t = Get-Json 'http://localhost:9090/api/v1/targets'
    $script:upCount = if ($t) { @($t.data.activeTargets | Where-Object { $_.health -eq 'up' }).Count } else { 0 }
    $script:upCount -ge 8
  } 45
  if ($ok) { Ok "$($script:upCount)/8 target UP (localhost:9090/targets)" }
  else { Bad "Chỉ $($script:upCount)/8 target UP"; Info 'docker compose restart <service> cho service bị DOWN'; Confirm-Continue 'Grafana sẽ thiếu số liệu.' }

  if ($FullCheck) {
    Title 'CHUẨN BỊ 5b · Toàn bộ kiểm thử tự động'
    if ((Invoke-Cmd 'npm run test:all') -eq 0) { Ok 'test:all đạt' } else { Bad 'test:all có lỗi'; Confirm-Continue 'Có kiểm thử không đạt.' }
  }

  Title 'CHUẨN BỊ 6/8 · Reset dữ liệu'
  Reset-Data

  Title 'CHUẨN BỊ 7/8 · Link ngrok'
  $tun = Get-Json 'http://localhost:4040/api/tunnels'
  $url = if ($tun) { ($tun.tunnels | Where-Object { $_.public_url -like 'https*' } | Select-Object -First 1).public_url } else { $null }
  if ($url) {
    Ok "Link công khai: $url"
    try { Set-Clipboard -Value $url; Info '(đã chép vào clipboard)' } catch { }
    Todo 'Mở link trên điện thoại bằng 4G/5G (không dùng Wi-Fi), bấm Visit Site nếu có, đăng nhập một lần.'
  } else {
    Bad 'Không lấy được link từ localhost:4040'
    Info 'docker compose logs ngrok --tail 20  (ERR_NGROK_4018: token sai; ERR_NGROK_108: đang có phiên ngrok khác)'
    Confirm-Continue 'Không có link Internet.'
  }
  [void](Wait-Enter)

  Title 'CHUẨN BỊ 8/8 · Mở sẵn các cửa sổ'
  $a = Read-Host '  > Mở 3 tab web + Grafana trong trình duyệt? (Y/n)'
  if ($a -ne 'n') {
    Start-Process $Web; Start-Sleep -Milliseconds 700
    Start-Process $Web; Start-Sleep -Milliseconds 700
    Start-Process $Web; Start-Sleep -Milliseconds 700
    Start-Process $Grafana
  }
  Todo 'Tab 1: đăng nhập an · Tab 2: bep · Tab 3: quanly · mật khẩu 123456 (mỗi tab giữ phiên riêng)'
  Todo 'Grafana: admin / admin, bấm Skip khi hỏi đổi mật khẩu, khoảng thời gian "Last 30 minutes"'
  Todo 'Mở Gmail trên điện thoại.'
  Todo 'KHÔNG đặt đơn trước khi trình bày. KHÔNG mở .env trên máy chiếu.'
  [void](Wait-Enter 'Enter khi sẵn sàng bắt đầu demo')
}

# ------------------------------------------------------------------ demo
$steps = @(
  @{ W = 'an'; Do = 'Mở thực đơn.'
     See = 'Cơm sườn: Còn 5 phần (750 g ÷ 150 g)'
     Say = 'Cơm sườn ghi còn 5 phần. Con số này không ai nhập tay: kho còn 750 g sườn, công thức 150 g một phần.' },
  @{ W = 'an'; Do = 'Thêm 1 Cơm gà + 1 Cơm sườn, ghi chú "thêm cơm", bấm Đặt món. Mở Gmail trên điện thoại.'
     See = 'Ví 427.000 đ (−73.000), có mã nhận món, Cơm sườn Còn 4 phần; email có mã đã về'
     Say = 'Ví trừ 73.000 đ, em nhận mã nhận món, Cơm sườn còn 4 phần.' },
  @{ W = 'quanly'; Do = 'Mở Kho.'
     See = 'Đùi gà: đang giữ 180 g, tồn chưa giảm'
     Say = 'Đùi gà đang giữ 180 g cho đơn này nhưng tồn chưa giảm, vì món chưa giao.' },
  @{ W = 'bep'; Do = 'Bảng bếp: Bắt đầu nấu, rồi Đã xong. Mở Gmail.'
     See = 'Phiếu có ghi chú "thêm cơm", dòng "Cần nấu:"; email "món đã sẵn sàng"'
     Say = 'Phiếu có ghi chú thêm cơm, dòng trên cùng cho bếp biết cần nấu bao nhiêu phần mỗi món.' },
  @{ W = 'bep'; Do = 'Nhập mã ZZZZZZ -> Giao khay. Nhập mã đúng -> Giao khay. Nhập lại mã đúng.'
     See = 'Mã sai bị từ chối; "Đã giao khay cho Nguyễn Văn An"; lần hai "Mã này đã nhận món rồi"'
     Say = 'Mã sai bị từ chối. Đúng mã thì giao khay, và chỉ lúc này kho mới trừ. Mỗi mã chỉ giao một lần.' },
  @{ W = 'quanly'; Do = 'Kho -> Rau cải. Huỷ hỏng 200 g trên lô hôm nay, lý do "rau dập".'
     See = 'Rau lấy từ lô hết hạn hôm nay trước; lô đùi gà quá hạn đã tự huỷ'
     Say = 'Rau lấy từ lô hết hạn hôm nay trước, không lấy lô mới. Lô đùi gà hết hạn hôm qua đã tự huỷ.' },
  @{ W = 'quanly'; Do = 'Đơn đặt hàng NCC -> mở Gmail (email đơn đặt hàng) -> Nhận hàng, đơn giá 92.'
     See = 'PO-1: 8.000 g sườn gửi Lò mổ Tân Thành; lô mới, đơn đóng, Cơm sườn tăng lên (57 phần)'
     Say = 'Sườn dưới mức đặt hàng nên hệ thống đã tự gửi đơn cho nhà cung cấp.' },
  @{ W = 'quanly'; Do = 'Báo cáo. Chỉ mục hao hụt.'
     See = 'Cơm gà 15.240 đ (43,5%) · Cơm sườn 21.850 đ (57,5%) · hao hụt 114.000 đ'
     Say = 'Cơm gà giá vốn 15.240 đ, tức 43,5%. Cơm sườn 57,5%: món giá cao nhất lại lãi ít nhất. Đây là điều nhà hàng hiện không biết.' },
  @{ W = 'terminal'; Do = 'Script sẽ chạy npm run demo:rush (reset rồi chạy 5 kịch bản tranh chấp).'
     See = 'Tất cả kiểm tra đều đạt.'
     Say = 'Bảy người cùng đặt 5 phần cuối: đúng 5 đơn, 2 người báo hết món và không bị trừ tiền. Bấm năm lần vẫn một đơn. Hai quầy quét cùng mã vẫn giao một lần.'
     Rush = $true },
  @{ W = 'Grafana'; Do = 'Mở dashboard "Bếp Trưa – services and business" (Last 30 minutes).'
     See = 'Panel đơn, phiếu bếp, biến động kho, đơn đặt hàng đang chạy'
     Say = 'Đây là phần giám sát: đơn theo kết quả, phiếu bếp, biến động kho. Không bỏ bước này.' }
)

Title 'DEMO · 10 bước (mục tiêu khoảng 5 phút)'
Info 'Đồng hồ bắt đầu khi bấm Enter ở bước 1.'
$clock = $null
for ($i = 0; $i -lt $steps.Count; $i++) {
  $s = $steps[$i]
  $t = if ($clock) { '{0:m\:ss}' -f $clock.Elapsed } else { '0:00' }
  Write-Host ''
  Write-Host ("[{0}/10]  {1}   ({2})" -f ($i + 1), $s.W, $t) -ForegroundColor Cyan
  Write-Host "  Làm:  $($s.Do)" -ForegroundColor Yellow
  Write-Host "  Thấy: $($s.See)" -ForegroundColor White
  Write-Host "  Nói:  $($s.Say)" -ForegroundColor Magenta
  if (-not $clock) { $clock = [System.Diagnostics.Stopwatch]::StartNew() }
  if ($s.Rush) {
    [void](Wait-Enter 'Enter để chạy npm run demo:rush')
    $code = Invoke-Cmd 'npm run demo:rush'
    if ($code -eq 0 -and $script:Out -match 'Tất cả kiểm tra đều đạt') { Ok 'Tất cả kiểm tra đều đạt' }
    else { Bad 'Có kiểm tra không đạt: xem phía trên' }
  }
  [void](Wait-Enter)
}
$clock.Stop()
Title ('XONG · demo mất {0:m\:ss} (mục tiêu khoảng 5:00)' -f $clock.Elapsed)

$a = Read-Host '  > Reset dữ liệu cho lần tập tiếp theo? (Y/n)'
if ($a -ne 'n') { Reset-Data }
