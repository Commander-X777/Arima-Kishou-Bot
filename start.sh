#!/data/data/com.termux/files/usr/bin/bash
# ============================================================
#  start.sh — Arranca el bot en Termux (y en Linux)
#  Uso:  bash start.sh        o        ./start.sh
#  Si se cae, este script lo reinicia solo cada 5 segundos.
# ============================================================
cd "$(dirname "$0")" || exit 1

while true; do
  echo "=================================================="
  echo "  Iniciando el bot...  ($(date '+%Y-%m-%d %H:%M:%S'))"
  echo "=================================================="
  node index.js
  codigo=$?
  echo ""
  echo "El bot se detuvo (código $codigo). Reiniciando en 5 segundos..."
  echo "Para detenerlo para siempre: pulsa Ctrl+C dos veces."
  sleep 5
done
