#!/usr/bin/env bash
# 안전한 인계 ZIP 생성: 커밋된 파일만(git archive) 포함하므로 content/private, .env, node_modules, data/는 들어가지 않는다.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$ROOT/handoff}"
cd "$ROOT"
if [ -n "$(git status --porcelain)" ]; then echo "커밋되지 않은 변경이 있습니다. 먼저 커밋하세요." >&2; exit 1; fi
SHA="$(git rev-parse --short HEAD)"
NAME="SAFETY_BLITZ_60_DEV_${SHA}"
mkdir -p "$OUT"
git archive --format=zip --prefix="${NAME}/" -o "$OUT/${NAME}.zip" HEAD
# 검사: 실제 콘텐츠·비밀 파일이 없어야 한다
if unzip -l "$OUT/${NAME}.zip" | grep -E 'content/private/[^R]|\.env$|node_modules/' ; then echo "금지 파일 포함" >&2; exit 1; fi
git bundle create "$OUT/${NAME}.bundle" HEAD >/dev/null 2>&1
git log --oneline "$(git rev-list --max-parents=0 HEAD)"..HEAD > "$OUT/${NAME}_CHANGES.txt"
( cd "$OUT" && sha256sum "${NAME}.zip" "${NAME}.bundle" "${NAME}_CHANGES.txt" > SHA256SUMS.txt )
echo "$OUT/${NAME}.zip"
cat "$OUT/SHA256SUMS.txt"
