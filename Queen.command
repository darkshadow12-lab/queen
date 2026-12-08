#!/bin/bash
# Queen'i başlatır: küçük bir yerel sunucu açar ve Chrome'da gösterir.
# Bu dosyaya çift tıklaman yeterli.
cd "$(dirname "$0")" || exit 1
PORT=8765
if ! lsof -iTCP:$PORT -sTCP:LISTEN >/dev/null 2>&1; then
  nohup python3 -m http.server $PORT --bind 127.0.0.1 >/dev/null 2>&1 &
  sleep 0.6
fi
open -a "Google Chrome" "http://localhost:$PORT" 2>/dev/null || open "http://localhost:$PORT"
echo "Queen açıldı: http://localhost:$PORT  (bu pencereyi kapatabilirsin)"
