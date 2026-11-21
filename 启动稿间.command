#!/bin/zsh
# 双击启动稿间；服务在后台运行，关闭终端窗口不会停止它。
set -u
cd -- "${0:A:h}" || exit 1
APP_DIR="$PWD"
APP_URL='http://127.0.0.1:8787/'

fail() {
  print -r -- "启动失败：$1"
  print -r -- '请查看 data/server-error.log。按回车关闭窗口。'
  read -r
  exit 1
}

ROOT_HASH="$(printf '%s' "$APP_DIR" | /usr/bin/shasum -a 256 | /usr/bin/awk '{print $1}')"
app_info() {
  /usr/bin/curl --noproxy '*' --max-time 2 -fsS "${APP_URL}api/app-info" 2>/dev/null
}
is_workbench() {
  local info
  info="$(app_info)" || return 1
  [[ "$info" == *'"app":"gaojian-workbench"'* && "$info" == *"\"rootHash\":\"$ROOT_HASH\""* ]]
}

if is_workbench; then
  print '当前文件夹中的稿间已经在运行，正在打开页面。'
else
  if /usr/sbin/lsof -nP -iTCP:8787 -sTCP:LISTEN >/dev/null 2>&1; then
    # Only recover the known old launcher left in the Trash after moving the folder.
    OLD_PID="$(/usr/sbin/lsof -tiTCP:8787 -sTCP:LISTEN | head -n 1)"
    OLD_CWD="$(/usr/sbin/lsof -a -p "$OLD_PID" -d cwd -Fn 2>/dev/null | /usr/bin/sed -n 's/^n//p')"
    OLD_CMD="$(/bin/ps -p "$OLD_PID" -o command= 2>/dev/null)"
    if [[ "$OLD_CWD" == "$HOME/.Trash/wechat-workbench" && "$OLD_CMD" == */node\ server.js ]]; then
      print '发现回收站中的旧稿间进程，正在关闭并切换到当前文件夹。'
      kill "$OLD_PID" || fail '无法关闭旧稿间进程。'
      for wait_attempt in {1..30}; do
        /usr/sbin/lsof -nP -iTCP:8787 -sTCP:LISTEN >/dev/null 2>&1 || break
        sleep 0.2
      done
    fi
    if /usr/sbin/lsof -nP -iTCP:8787 -sTCP:LISTEN >/dev/null 2>&1; then
      fail '8787 端口正在被其他程序或另一份稿间占用，请先关闭该程序。'
    fi
  fi
  NODE_BIN=''
  for candidate in /usr/local/bin/node /opt/homebrew/bin/node "$(command -v node 2>/dev/null || true)"; do
    if [[ -n "$candidate" && -x "$candidate" ]]; then NODE_BIN="$candidate"; break; fi
  done
  [[ -n "$NODE_BIN" ]] || fail '找不到 Node.js，请先安装 Node.js 18 或更新版本。'
  NODE_MAJOR="$($NODE_BIN -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null)" || fail '无法运行 Node.js。'
  (( NODE_MAJOR >= 18 )) || fail 'Node.js 版本过低，请安装 Node.js 18 或更新版本。'
  # The local HTTPS proxy is used only for the Codex child and GitStock requests.
  MAC_HTTPS_PROXY_PORT="$(/usr/sbin/scutil --proxy | /usr/bin/awk '
    $1 == "HTTPSEnable" { enabled=$3 }
    $1 == "HTTPSProxy" { host=$3 }
    $1 == "HTTPSPort" { port=$3 }
    END { if (enabled == 1 && (host == "127.0.0.1" || host == "localhost") && port ~ /^[0-9]+$/) print port }
  ')"
  if [[ -z "${RING0_CODEX_PROXY:-}${HTTPS_PROXY:-}${https_proxy:-}${ALL_PROXY:-}${all_proxy:-}" ]]; then
    if [[ -n "$MAC_HTTPS_PROXY_PORT" ]]; then
      export RING0_CODEX_PROXY="http://127.0.0.1:$MAC_HTTPS_PROXY_PORT"
    fi
  fi
  if [[ -z "${RING0_GITSTOCK_PROXY:-}" && -n "$MAC_HTTPS_PROXY_PORT" ]]; then
    export RING0_GITSTOCK_PROXY="http://127.0.0.1:$MAC_HTTPS_PROXY_PORT"
  fi
  mkdir -p "$APP_DIR/data" || fail '无法创建数据目录。'
  SERVICE_PID="$(/usr/bin/perl -MPOSIX -e '
    my ($node, $server, $log, $err) = @ARGV;
    my $pid = fork(); defined($pid) or die "fork failed: $!";
    if ($pid) { print $pid; exit 0; }
    POSIX::setsid() >= 0 or die "setsid failed: $!";
    open(STDIN, "<", "/dev/null") or die "stdin: $!";
    open(STDOUT, ">>", $log) or die "log: $!";
    open(STDERR, ">>", $err) or die "error log: $!";
    exec {$node} $node, $server or die "exec: $!";
  ' "$NODE_BIN" "$APP_DIR/server.js" "$APP_DIR/data/server.log" "$APP_DIR/data/server-error.log")" || fail '无法启动后台进程。'
  for attempt in {1..30}; do
    if is_workbench; then break; fi
    kill -0 "$SERVICE_PID" 2>/dev/null || fail '服务进程已退出。'
    sleep 0.3
  done
  is_workbench || fail '服务未能在规定时间内启动。'
  print '稿间已启动，正在打开页面。'
fi
/usr/bin/open "$APP_URL" || fail '服务已启动，但无法自动打开浏览器。请手动访问 http://127.0.0.1:8787/'
print '服务正在后台运行，可以关闭此窗口。'
