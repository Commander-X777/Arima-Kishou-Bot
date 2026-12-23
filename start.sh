#!/usr/bin/env bash
# ============================================================
#  start.sh — Arranca Arima Kishou en Termux, Linux y Cloud Shell
#  Uso:  bash start.sh
#  Si se cae, este script lo reinicia solo cada 5 segundos.
# ============================================================
cd "$(dirname "$0")" || exit 1
export PATH="$HOME/.local/bin:$PATH"

while true; do
  echo "=================================================="
  echo "  Iniciando Arima Kishou...  ($(date '+%Y-%m-%d %H:%M:%S'))"
  echo "=================================================="
  node index.js
  codigo=$?
  echo ""
  echo "El bot se detuvo (código $codigo). Reiniciando en 5 segundos..."
  echo "Para detenerlo para siempre: pulsa Ctrl+C dos veces."
  sleep 5
done
