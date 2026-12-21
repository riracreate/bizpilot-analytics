#!/usr/bin/env bash
# Reproduce the local workspace from a fresh checkout on macOS or Linux.
set -euo pipefail
cd "$(dirname "$0")/.."
python3.12 -m venv .venv
.venv/bin/python -m pip install --disable-pip-version-check --no-cache-dir -r requirements.txt
npm ci --no-fund --no-audit
