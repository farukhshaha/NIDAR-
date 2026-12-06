"""Standalone & Remote Rehearsal CLI Runner for VEGAPilot Telemetry Simulator (Computer B)."""
import argparse
import asyncio
import os
import sys

root_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
backend_dir = os.path.join(root_dir, "backend")

if root_dir not in sys.path:
    sys.path.insert(0, root_dir)
if backend_dir not in sys.path:
    sys.path.insert(0, backend_dir)

from simulator.simulator import TelemetrySimulator, run_simulator_loop


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="VEGAPilot Telemetry Simulator Runner (Remote Rehearsal or Free-Flight)"
    )
    parser.add_argument(
        "positional_rate",
        nargs="?",
        type=float,
        default=None,
        help="Optional positional telemetry rate in Hz (for backward compatibility)",
    )
    parser.add_argument(
        "--interface",
        choices=["udp"],
        default="udp",
        help="Link interface (udp supported in this build)",
    )
    parser.add_argument(
        "--mode",
        choices=["rehearsal", "free-flight"],
        default="rehearsal",
        help="rehearsal = start on ground waiting for GCS route & start; free-flight = standalone autonomous loop",
    )
    parser.add_argument("--bind-host", default="0.0.0.0", help="Local IP to bind for incoming GCS MAVLink traffic")
    parser.add_argument("--bind-port", type=int, default=14555, help="Local UDP port to bind for incoming GCS traffic")
    parser.add_argument("--gcs-host", default="127.0.0.1", help="Remote GCS / UDP bridge IP address")
    parser.add_argument("--gcs-port", type=int, default=14550, help="Remote GCS / UDP bridge listen port")
    parser.add_argument("--system-id", type=int, default=1, help="MAVLink source system ID (1-255)")
    parser.add_argument("--component-id", type=int, default=1, help="MAVLink source component ID (1-255)")
    parser.add_argument("--drone-id", default="VEGAPilot-SIM", help="Simulator identity label")
    parser.add_argument("--rate-hz", type=float, default=10.0, help="Telemetry publish rate in Hz")
    parser.add_argument(
        "--message-mix",
        choices=["FULL", "LORA_COMPACT"],
        default="FULL",
        help="Telemetry message mix (FULL or LORA_COMPACT)",
    )
    parser.add_argument("--wind-north", type=float, default=0.0, help="Simulated wind north component (m/s)")
    parser.add_argument("--wind-east", type=float, default=0.0, help="Simulated wind east component (m/s)")
    parser.add_argument("--battery-pct", type=float, default=100.0, help="Initial simulated battery percentage")
    parser.add_argument("--home-lat", type=float, default=19.876543, help="Simulated home latitude")
    parser.add_argument("--home-lon", type=float, default=75.343210, help="Simulated home longitude")
    parser.add_argument(
        "--no-json-recovery",
        action="store_true",
        help="Disable JSON recovery frames so link stays pure MAVLink binary",
    )
    return parser


def main() -> int:
    parser = build_arg_parser()
    args = parser.parse_args()
    rate_hz = args.positional_rate if args.positional_rate is not None else args.rate_hz
    rehearsal = args.mode == "rehearsal"

    print("=" * 68)
    print(" VEGAPILOT TELEMETRY SIMULATOR RUNNER")
    print("=" * 68)
    print(f" Mode               : {'REMOTE REHEARSAL (GROUND STANDBY)' if rehearsal else 'STANDALONE FREE-FLIGHT'}")
    print(f" Link Interface     : {args.interface.upper()}")
    print(f" Local Bind         : {args.bind_host}:{args.bind_port}")
    print(f" Remote GCS Target  : {args.gcs_host}:{args.gcs_port}")
    print(f" Simulator Identity : {args.drone_id} (sysid={args.system_id}, compid={args.component_id})")
    print(f" Rate / Mix / JSON  : {rate_hz} Hz | {args.message_mix} | json_recovery={not args.no_json_recovery}")
    print(f" Initial State      : home=({args.home_lat}, {args.home_lon}) bat={args.battery_pct}% wind=({args.wind_north}, {args.wind_east}) m/s")
    print("=" * 68)

    sim = TelemetrySimulator(
        target_host=args.gcs_host,
        target_port=args.gcs_port,
        listen_port=args.bind_port,
        bind_host=args.bind_host,
        drone_id=args.drone_id,
        system_id=args.system_id,
        component_id=args.component_id,
        rehearsal=rehearsal,
        message_mix=args.message_mix,
        json_recovery_enabled=not args.no_json_recovery,
        home_lat=args.home_lat,
        home_lon=args.home_lon,
        battery_pct=args.battery_pct,
        wind_north_mps=args.wind_north,
        wind_east_mps=args.wind_east,
        strict_bind=True,
    )
    try:
        asyncio.run(run_simulator_loop(sim, rate_hz=rate_hz))
        return 0
    except OSError as exc:
        print(f"STARTUP FAILED: could not bind {args.bind_host}:{args.bind_port} ({exc})", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("\nSimulator stopped by user.")
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
