#!/usr/bin/env bash
# Keeps the paper logger running on the box: restarts it 10 s after any crash. Simulation only.
cd "$(dirname "$0")/.." || exit 1
while true; do node logger/sage-logger.mjs; echo "$(date -Is) logger exited ($?), restarting in 10s"; sleep 10; done
