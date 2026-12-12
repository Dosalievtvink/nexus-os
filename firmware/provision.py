"""Initial setup of a physically connected, unconfigured board. No secrets in argv or logs."""
import argparse
import json
import os
import time
import uuid
from pathlib import Path

import serial

parser = argparse.ArgumentParser()
parser.add_argument("role", choices=("gateway", "oled"))
parser.add_argument("port")
args = parser.parse_args()
fields = {"lan": "NEXUS_LAN_SSID", "lanPass": "NEXUS_LAN_PASSWORD", "secret": "NEXUS_LAN_SECRET"}
if args.role == "gateway":
    fields.update(phone="NEXUS_PHONE_SSID", phonePass="NEXUS_PHONE_PASSWORD",
                  broker="NEXUS_MQTT_HOST", mqttUser="NEXUS_NODE_USER", mqttPass="NEXUS_NODE_PASSWORD")
try:
    config = {field: os.environ[var] for field, var in fields.items()}
    config.update(role=args.role, device=str(uuid.UUID(os.environ["NEXUS_DEVICE_ID"])))
    if args.role == "gateway":
        config["ca"] = Path(os.environ["NEXUS_NODE_CA_FILE"]).read_text(encoding="ascii").strip() + "\n"
except (KeyError, ValueError, OSError):
    raise SystemExit("Check the required environment variables, device UUID and broker CA file.") from None
if (not 12 <= len(config["lanPass"].encode()) <= 63 or len(config["secret"]) < 32
        or len(config["lan"].encode()) > 32 or not all(config.values())
        or config["secret"] == config["lanPass"]):
    raise SystemExit("Invalid SSID, passphrase or independent LAN key.")
packet = json.dumps(config, ensure_ascii=False, separators=(",", ":")).encode() + b"\n"
if len(packet) > 3800:
    raise SystemExit("Setup exceeds the board limit. Supply only the required root CA.")
with serial.Serial(args.port, 115200, timeout=1, write_timeout=3) as board:
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        if board.readline().strip() == ("NEXUS-SETUP " + args.role).encode():
            board.write(packet)
            for _ in range(6):
                result = board.readline().strip()
                if result == b"NEXUS-SAVED":
                    print("NEXUS-SAVED", args.role)
                    raise SystemExit(0)
                if result == b"NEXUS-INVALID":
                    break
            raise SystemExit("No confirmation. Check parameters and NVS.")
    raise SystemExit("No matching setup prompt. Check board role and port, then reset the board.")
