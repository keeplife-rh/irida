#!/usr/bin/env bash
# End to end on Linux, the way the node runs in production: setuid bubblewrap sandbox, seccomp, gate through the in-box
# bridge, a node user without root, the CLI on the outside. Uses the real internet (example.com, postman-echo.com).
#   bash test/e2e-linux.sh        (needs Docker; runs everything inside a throwaway privileged Debian container)
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
docker run --rm -i --privileged -v "$HERE:/src:ro" node:24-bookworm bash -s <<'INNER'
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null && apt-get install -y -qq bubblewrap python3-seccomp util-linux curl >/dev/null
chmod u+s /usr/bin/bwrap
cp -r /src /app && rm -rf /app/node_modules
python3 - <<'PY'
import seccomp, errno
f = seccomp.SyscallFilter(defaction=seccomp.ALLOW)
for s in ["unshare", "setns", "mount", "ptrace", "bpf", "keyctl", "io_uring_setup"]:
    f.add_rule(seccomp.ERRNO(errno.EPERM), s)
with open("/tmp/seccomp.bpf", "wb") as o: f.export_bpf(o)
PY
mkdir -p /var/lib/irida && chown node:node /var/lib/irida
su node -s /bin/bash -c 'cd /app && IRIDA_RUNNER=bwrap IRIDA_DATA=/var/lib/irida/data IRIDA_BOXES=/var/lib/irida/boxes IRIDA_SECCOMP=/tmp/seccomp.bpf \
  IRIDA_GATE_NODE=/usr/local/bin IRIDA_PORT=8787 IRIDA_ANCHOR_EVERY=3600 node server/main.js > /tmp/node.log 2>&1 &'
for i in $(seq 1 30); do curl -fs http://127.0.0.1:8787/v1/node >/dev/null && break; sleep 0.5; done
fail() { echo "FAIL: $*"; cat /tmp/node.log; echo ---; cat /tmp/run.err 2>/dev/null; exit 1; }
curl -s http://127.0.0.1:8787/v1/node | grep -q '"gate":true' || fail "node has no gate"

export HOME=/tmp/u IRIDA_CLOUD=http://127.0.0.1:8787; mkdir -p $HOME
L="node /app/bin/irida.js"
ACCT=$($L account --cloud $IRIDA_CLOUD --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).account))')
su node -s /bin/bash -c "cd /app && IRIDA_DATA=/var/lib/irida/data node server/main.js credit $ACCT 1" >/dev/null
echo "Bearer lmn-e2e-7c1d7c1d7c1d7c1d7c1d" | $L secret add echo https://postman-echo.com --only "GET /headers" --max 3 >/dev/null

OUT=$($L run --cloud $IRIDA_CLOUD --budget 0.1 --allow example.com --secret echo -- sh -c '
  echo "allowed=$(curl -s -o /dev/null -w %{http_code} -m 15 https://example.com)"
  echo "denied=$(curl -s -o /dev/null -w %{http_code} -m 15 https://github.com)"
  echo "direct=$(curl -s --noproxy "*" -o /dev/null -w %{http_code} -m 5 https://1.1.1.1 || true)"
  echo "echo=$(curl -s -m 20 -A irida-e2e $IRIDA_GATE/echo/headers | tr -d "\n")"
  echo "post=$(curl -s -o /dev/null -w %{http_code} -m 15 -X POST $IRIDA_GATE/echo/post)"
  echo "keyinenv=$(env | grep -c 7c1d7c1d || true)"
' 2>/tmp/run.err) || true
echo "$OUT"
echo "$OUT" | grep -q "allowed=200" || fail "allowed host"
echo "$OUT" | grep -Eq "denied=(000|403)" || fail "denied host"
echo "$OUT" | grep -q "direct=000" || fail "direct socket"
echo "$OUT" | grep -q "irida:redacted" || fail "scrub"
echo "$OUT" | grep -q "7c1d7c1d" && fail "key reached the sandbox"
echo "$OUT" | grep -q "post=403" || fail "key rule"
echo "$OUT" | grep -q "keyinenv=0" || fail "key in env"
# a fork flood stops at the per-user process cap inside the box (dash gives up at the first refused fork)
$L run --cloud $IRIDA_CLOUD --budget 0.05 -- sh -c 'for i in $(seq 1 200); do sleep 3 & done; echo all-started' >/tmp/bomb.out 2>/tmp/bomb.err || true
grep -q all-started /tmp/bomb.out && fail "200 processes started: no process cap"
grep -qi "fork" /tmp/bomb.err || { cat /tmp/bomb.err; fail "process cap inside the box"; }
echo "process cap: fork refused inside the box"
R=$(ls -t $HOME/.irida/receipts/*.json | tail -1)
$L verify "$R" --cloud $IRIDA_CLOUD --log | tee /tmp/verify.txt
grep -q "valid" /tmp/verify.txt || fail "verify"
su node -s /bin/bash -c "cd /app && IRIDA_DATA=/var/lib/irida/data node server/main.js anchor-seal"
$L verify "$R" --cloud $IRIDA_CLOUD | grep -q "in batch #1" || fail "anchor proof"
echo "E2E OK"
INNER
