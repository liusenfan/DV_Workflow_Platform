#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")"
nohup nice -n 10 python3 -u monitor.py </dev/null >>service.log 2>&1 &
