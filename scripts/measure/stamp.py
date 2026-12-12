#!/usr/bin/env python3
"""Copy stdin to stdout and put the UTC time in front of each line, as the CI runner does."""
import sys
from datetime import datetime, timezone

for line in sys.stdin.buffer:
    now = datetime.now(timezone.utc)
    sys.stdout.buffer.write(now.strftime("%Y-%m-%dT%H:%M:%S.%f").encode() + b"0Z " + line)
    sys.stdout.buffer.flush()
