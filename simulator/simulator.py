"""VEGAPilot Telemetry Simulator.
Generates realistic physics and flight profiles (takeoff, climb, cruise, descent, landing),
packs real MAVLink v2 binary frames, listens for recovery requests, and simulates network anomalies.
"""
import asyncio
import json
import logging
import math
import os
import random
import socket
import sys
import time
from typing import Any, Dict, List, Optional, Tuple
from pymavlink.dialects.v20 import common as mavlink2

_BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "backend"))
if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)

from app.telemetry.pipeline import calculate_distance_and_bearing

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
logger = logging.getLogger("vegapilot.simulator")


class FlightState:
    """Simulates realistic quadrotor physics and trajectory."""

    def __init__(self, home_lat: float = 19.876543, home_lon: float = 75.343210) -> None:
        self.home_lat = home_lat
        self.home_lon = home_lon
        self.latitude = home_lat
        self.longitude = home_lon
        self.altitude_m = 0.0
        self.relative_altitude_m = 0.0
        self.roll_deg = 0.0
        self.pitch_deg = 0.0
        self.yaw_deg = 0.0
        self.ground_speed_mps = 0.0
        self.vertical_speed_mps = 0.0
        self.battery_pct = 100.0
        self.battery_voltage_v = 16.8  # 4S LiPo fully charged
        self.battery_current_a = 0.0
        self.armed = False
        self.flight_mode = "STABILIZE"
        self.phase = "PREFLIGHT"  # PREFLIGHT, TAKEOFF, CLIMB, CRUISE, DESCENT, LANDING, GROUND
        self.phase_time = 0.0
        self.heading_rad = 0.0
        self.mission_waypoints: List[Dict[str, Any]] = []
        self.current_wp_idx: int = 0
        self.rehearsal = False
        self.rehearsal_completed = False
        self.wind_north_mps = 0.0
        self.wind_east_mps = 0.0

    def track_target(self, lat: float, lon: float, dt: float) -> bool:
        """Track a ground target with a bounded, wind-compensated airspeed."""
        lon_scale = 111000.0 * math.cos(math.radians(self.latitude))
        north = (lat - self.latitude) * 111000.0
        east = ((lon - self.longitude + 180.0) % 360.0 - 180.0) * lon_scale
        distance = math.hypot(north, east)
        if distance <= 1.0:
            self.latitude, self.longitude = lat, lon
            self.ground_speed_mps = 0.0
            return True

        desired_speed = min(8.0, distance / dt)
        air_north = desired_speed * north / distance - self.wind_north_mps
        air_east = desired_speed * east / distance - self.wind_east_mps
        scale = max(1.0, math.hypot(air_north, air_east) / 10.0)
        ground_north = air_north / scale + self.wind_north_mps
        ground_east = air_east / scale + self.wind_east_mps
        self.latitude += ground_north * dt / 111000.0
        self.longitude = (self.longitude + ground_east * dt / lon_scale + 180.0) % 360.0 - 180.0
        self.yaw_deg = math.degrees(math.atan2(air_east, air_north)) % 360.0
        self.ground_speed_mps = math.hypot(ground_north, ground_east)
        return False

    def step(self, dt: float = 0.1) -> None:
        self.phase_time += dt

        # State machine for flight profile
        if self.phase == "PREFLIGHT":
            self.battery_current_a = 0.5
            if self.phase_time > 3.0:
                self.armed = True
                self.flight_mode = "AUTO"
                self.phase = "TAKEOFF"
                self.phase_time = 0.0

        elif self.phase == "TAKEOFF":
            self.battery_current_a = 18.0
            self.vertical_speed_mps = 2.5
            self.altitude_m += self.vertical_speed_mps * dt
            self.relative_altitude_m = self.altitude_m
            self.pitch_deg = -3.0
            launch_altitude = min(15.0, self.mission_waypoints[0]["alt_m"]) if self.rehearsal else 15.0
            if self.relative_altitude_m >= launch_altitude:
                self.phase = "CRUISE" if self.rehearsal else "CLIMB"
                self.phase_time = 0.0

        elif self.phase == "CLIMB":
            self.battery_current_a = 15.0
            self.vertical_speed_mps = 1.8
            self.ground_speed_mps = 4.0
            self.altitude_m += self.vertical_speed_mps * dt
            self.relative_altitude_m = self.altitude_m
            self.yaw_deg = (self.yaw_deg + 2.0 * dt) % 360.0
            if self.relative_altitude_m >= 35.0:
                self.phase = "CRUISE"
                self.phase_time = 0.0

        elif self.phase == "CRUISE" and self.rehearsal:
            waypoint = self.mission_waypoints[self.current_wp_idx]
            error = waypoint["alt_m"] - self.altitude_m
            delta = max(-1.5 * dt, min(1.5 * dt, error))
            self.altitude_m += delta
            self.relative_altitude_m = self.altitude_m
            self.vertical_speed_mps = delta / dt
            self.battery_current_a = 12.5
            if self.track_target(waypoint["lat"], waypoint["lon"], dt) and abs(error) <= 0.5:
                self.current_wp_idx += 1
                if self.current_wp_idx == len(self.mission_waypoints):
                    self.phase = "RETURN_HOME"
                    self.flight_mode = "RTL"

        elif self.phase == "RETURN_HOME":
            self.vertical_speed_mps = 0.0
            if self.track_target(self.home_lat, self.home_lon, dt):
                self.phase = "LANDING"
                self.flight_mode = "LAND"

        elif self.phase == "CRUISE":
            if self.mission_waypoints and self.current_wp_idx < len(self.mission_waypoints):
                target_wp = self.mission_waypoints[self.current_wp_idx]
                target_lat = float(target_wp.get("lat", target_wp.get("latitude", self.home_lat)))
                target_lon = float(target_wp.get("lon", target_wp.get("longitude", self.home_lon)))
                target_alt = float(target_wp.get("alt_m", target_wp.get("altitude", 30.0)))

                d_lat = target_lat - self.latitude
                d_lon = target_lon - self.longitude
                dist_m = math.sqrt((d_lat * 111000.0) ** 2 + (d_lon * 111000.0 * math.cos(math.radians(self.latitude))) ** 2)

                if dist_m < 5.0:
                    self.current_wp_idx += 1
                    logger.info(f"[SIMULATOR] Reached waypoint #{self.current_wp_idx} of {len(self.mission_waypoints)}")
                    if self.current_wp_idx >= len(self.mission_waypoints):
                        self.phase = "DESCENT"
                        self.flight_mode = "RTL"
                else:
                    bearing_rad = math.atan2(d_lon * math.cos(math.radians(self.latitude)), d_lat)
                    self.yaw_deg = (math.degrees(bearing_rad) + 360.0) % 360.0
                    speed = 10.0
                    self.ground_speed_mps = speed
                    self.latitude += (speed * math.cos(bearing_rad) * dt) / 111000.0
                    self.longitude += (speed * math.sin(bearing_rad) * dt) / (111000.0 * math.cos(math.radians(self.latitude)))
                    d_alt = target_alt - self.altitude_m
                    if abs(d_alt) > 0.5:
                        self.vertical_speed_mps = 1.5 if d_alt > 0 else -1.5
                        self.altitude_m += self.vertical_speed_mps * dt
                        self.relative_altitude_m = self.altitude_m
            else:
                self.vertical_speed_mps = 0.1 * math.sin(self.phase_time)
                self.ground_speed_mps = 8.5 + 1.2 * math.sin(self.phase_time * 0.5)
                self.altitude_m += self.vertical_speed_mps * dt
                self.relative_altitude_m = self.altitude_m

                # Figure-8 / circle trajectory
                self.yaw_deg = (self.yaw_deg + 4.0 * dt) % 360.0
                self.roll_deg = 8.0 * math.sin(self.phase_time * 0.8)
                self.pitch_deg = -2.0 + 1.5 * math.cos(self.phase_time * 0.5)
                self.battery_current_a = 12.5 + 2.0 * math.sin(self.phase_time)

                # Move lat/lon
                rad = math.radians(self.yaw_deg)
                # 1 deg lat ~ 111,000m
                self.latitude += (self.ground_speed_mps * math.cos(rad) * dt) / 111000.0
                self.longitude += (self.ground_speed_mps * math.sin(rad) * dt) / (111000.0 * math.cos(math.radians(self.latitude)))

                if self.phase_time > 40.0:
                    self.phase = "DESCENT"
                    self.phase_time = 0.0

        elif self.phase == "DESCENT":
            self.battery_current_a = 10.0
            self.vertical_speed_mps = -2.0
            self.ground_speed_mps = 3.0
            self.altitude_m = max(2.0, self.altitude_m + self.vertical_speed_mps * dt)
            self.relative_altitude_m = self.altitude_m
            self.roll_deg = 2.0 * math.sin(self.phase_time)
            if self.relative_altitude_m <= 2.5:
                self.phase = "LANDING"
                self.phase_time = 0.0

        elif self.phase == "LANDING":
            self.battery_current_a = 8.0
            self.vertical_speed_mps = -0.5
            self.ground_speed_mps = 0.0 if self.rehearsal else 0.5
            self.altitude_m = max(0.0, self.altitude_m + self.vertical_speed_mps * dt)
            self.relative_altitude_m = self.altitude_m
            if self.relative_altitude_m <= 0.05:
                self.altitude_m = 0.0
                self.relative_altitude_m = 0.0
                self.armed = False
                self.flight_mode = "STABILIZE"
                self.phase = "GROUND"
                self.phase_time = 0.0
                if self.rehearsal and self.mission_waypoints and self.current_wp_idx >= len(self.mission_waypoints):
                    self.rehearsal_completed = True

        # Battery drain simulation
        drain_pct = (self.battery_current_a * (dt / 3600.0) / 4.5) * 100.0  # 4.5Ah battery
        self.battery_pct = max(5.0, self.battery_pct - drain_pct)
        # Voltage curve 16.8V down to 13.6V
        self.battery_voltage_v = 13.6 + (self.battery_pct / 100.0) * 3.2


class TelemetrySimulator:
    """Transmits realistic MAVLink streams over UDP and handles retransmission requests."""

    def __init__(
        self,
        target_host: str = "127.0.0.1",
        target_port: int = 14550,
        listen_port: int = 14555,
        bind_host: str = "0.0.0.0",
        drone_id: str = "VEGAPilot-01",
        system_id: int = 1,
        component_id: int = 1,
        rehearsal: bool = False,
        message_mix: str = "FULL",
        json_recovery_enabled: bool = True,
        home_lat: float = 19.876543,
        home_lon: float = 75.343210,
        battery_pct: float = 100.0,
        wind_north_mps: float = 0.0,
        wind_east_mps: float = 0.0,
        strict_bind: bool = False,
    ) -> None:
        self.target_host = target_host
        self.target_port = target_port
        self.listen_port = listen_port
        self.bind_host = bind_host
        self.drone_id = drone_id
        self.system_id = system_id
        self.component_id = component_id
        self.message_mix = message_mix.upper()
        self.json_recovery_enabled = json_recovery_enabled
        self.strict_bind = strict_bind or rehearsal

        self.mav = mavlink2.MAVLink(None, srcSystem=self.system_id, srcComponent=self.component_id)
        self.flight = FlightState(home_lat=home_lat, home_lon=home_lon)
        self.flight.battery_pct = float(battery_pct)
        self.flight.battery_voltage_v = 13.6 + (max(0.0, min(100.0, float(battery_pct))) / 100.0) * 3.2
        self.flight.wind_north_mps = float(wind_north_mps)
        self.flight.wind_east_mps = float(wind_east_mps)
        if rehearsal:
            self.flight.rehearsal = True
            self.flight.phase = "GROUND"
            self.flight.armed = False
            self.flight.flight_mode = "STABILIZE"

        self.sequence_number: int = 0
        self._frame_counter: int = 0
        self.is_running: bool = False
        self._sim_target_count: int = 0
        self._sim_incoming_wps: List[Dict[str, Any]] = []

        # Fault Injection Flags
        self.packet_loss_rate: float = 0.0  # 0.0 to 1.0
        self.injected_gap_sequence: Optional[int] = None
        self.injected_duplicate_sequence: Optional[int] = None
        self.injected_out_of_order_sequence: Optional[int] = None
        self.is_disconnected: bool = False
        self.corrupt_next_packet: bool = False
        self.injected_latency_ms: float = 0.0

        # Packet Cache for Retransmission: seq -> packet_bytes
        self.packet_cache: Dict[int, bytes] = {}
        self.packet_metadata_cache: Dict[int, Dict[str, Any]] = {}

        # Sockets
        self.sock: Optional[socket.socket] = None
        self.recv_sock: Optional[socket.socket] = None

    def start(self) -> None:
        self.is_running = True
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.recv_sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            self.recv_sock.bind((self.bind_host, self.listen_port))
            self.recv_sock.setblocking(False)
            if self.flight.rehearsal or self.strict_bind:
                self.sock.close()
                self.sock = self.recv_sock
            logger.info(
                f"Simulator UDP listener active on {self.bind_host}:{self.listen_port} -> target {self.target_host}:{self.target_port} (sysid={self.system_id}, compid={self.component_id})"
            )
        except Exception as e:
            if self.strict_bind or self.flight.rehearsal:
                self.stop()
                raise
            logger.warning(f"Could not bind recovery listen port {self.bind_host}:{self.listen_port}: {e}")

    def stop(self) -> None:
        self.is_running = False
        if self.sock:
            self.sock.close()
        if self.recv_sock and self.recv_sock is not self.sock:
            self.recv_sock.close()
        logger.info("Simulator stopped.")

    def _pack_next_message(self, msg: Any) -> bytes:
        """Packs a MAVLink message with monotonic wire sequence and stores it in the recovery cache."""
        self.sequence_number += 1
        seq = self.sequence_number
        self.mav.seq = seq % 256
        raw = msg.pack(self.mav)
        self.packet_cache[seq] = raw
        self.packet_metadata_cache[seq] = {
            "latitude": self.flight.latitude,
            "longitude": self.flight.longitude,
            "altitude_m": self.flight.altitude_m,
            "roll_deg": self.flight.roll_deg,
            "pitch_deg": self.flight.pitch_deg,
            "yaw_deg": self.flight.yaw_deg,
            "battery": {"percentage": self.flight.battery_pct},
        }
        if len(self.packet_cache) > 1000:
            oldest = min(self.packet_cache.keys())
            del self.packet_cache[oldest]
            self.packet_metadata_cache.pop(oldest, None)
        return raw

    def _send_statustext(self, severity: int, text: str) -> None:
        if not self.sock:
            return
        encoded = text[:50].encode("utf-8", errors="ignore")
        msg = self.mav.statustext_encode(severity=severity, text=encoded)
        self.sock.sendto(self._pack_next_message(msg), (self.target_host, self.target_port))

    def _validate_rehearsal_waypoints(self, waypoints: List[Dict[str, Any]]) -> Tuple[bool, str]:
        if not waypoints:
            return False, "Route contains 0 waypoints."
        if self.flight.phase != "GROUND" or self.flight.armed:
            return False, f"Simulator is not on ground (phase={self.flight.phase}, armed={self.flight.armed})."
        for idx, wp in enumerate(waypoints):
            cmd = int(wp.get("command", 16))
            if cmd != mavlink2.MAV_CMD_NAV_WAYPOINT:
                return False, f"WP#{idx + 1} command {cmd} unsupported in rehearsal (only NAV_WAYPOINT allowed)."
            alt = float(wp.get("alt_m", 0.0))
            if alt < 2.0 or alt > 120.0:
                return False, f"WP#{idx + 1} altitude {alt:.1f}m outside rehearsal range (2-120m)."
            dist_m, _ = calculate_distance_and_bearing(
                self.flight.home_lat, self.flight.home_lon, float(wp["lat"]), float(wp["lon"])
            )
            if dist_m > 500.0:
                return False, f"WP#{idx + 1} is {dist_m:.1f}m from simulated home (>500m limit)."
        return True, "Route validated."

    def _run_rehearsal_preflight(self) -> Tuple[bool, str]:
        if self.flight.phase != "GROUND" or self.flight.armed:
            return False, f"Ground check failed: phase={self.flight.phase}, armed={self.flight.armed}."
        if self.flight.battery_pct < 35.0:
            return False, f"Battery check failed: {self.flight.battery_pct:.1f}% (<35% minimum)."
        wind = math.hypot(self.flight.wind_north_mps, self.flight.wind_east_mps)
        if wind > 6.0:
            return False, f"Wind check failed: {wind:.2f} m/s exceeds 6.0 m/s limit."
        ok, msg = self._validate_rehearsal_waypoints(self.flight.mission_waypoints)
        if not ok:
            return False, f"Route check failed: {msg}"
        return True, "Preflight checks passed."

    def inject_gap(self, sequence_to_drop: int) -> None:
        """Configures simulator to drop a specific sequence number."""
        self.injected_gap_sequence = sequence_to_drop
        logger.info(f"[FAULT INJECTION] Configured to DROP sequence #{sequence_to_drop}")

    def inject_duplicate(self, sequence_to_duplicate: int) -> None:
        self.injected_duplicate_sequence = sequence_to_duplicate

    def inject_out_of_order(self, sequence_to_delay: int) -> None:
        self.injected_out_of_order_sequence = sequence_to_delay

    def set_loss_rate(self, rate: float) -> None:
        self.packet_loss_rate = max(0.0, min(1.0, rate))
        logger.info(f"[FAULT INJECTION] Packet loss rate set to {self.packet_loss_rate * 100}%")

    def set_disconnected(self, disconnected: bool) -> None:
        self.is_disconnected = disconnected
        logger.info(f"[FAULT INJECTION] Telemetry connection state: {'DISCONNECTED' if disconnected else 'RECONNECTED'}")

    def check_incoming_recovery_requests(self) -> None:
        """Polls for RECOVERY_REQUEST messages and MAVLink COMMAND_LONG frames from GCS."""
        if not self.recv_sock:
            return
        try:
            while True:
                data, addr = self.recv_sock.recvfrom(4096)
                if not data:
                    break

                # 1. Check for JSON Recovery Request frame
                if data.strip().startswith(b"{") and data.strip().endswith(b"}"):
                    if not self.json_recovery_enabled:
                        continue
                    try:
                        msg = json.loads(data.decode("utf-8"))
                        if msg.get("type") == "RECOVERY_REQUEST":
                            missing = msg.get("missing", [])
                            logger.info(f"[RECOVERY REQUEST RECEIVED] From GCS {addr} for sequences: {missing}")
                            for seq in missing:
                                self._retransmit_packet(seq, addr)
                    except Exception as e:
                        logger.debug(f"Error handling recovery request: {e}")
                    continue

                # 2. Check for binary MAVLink frames (e.g. COMMAND_LONG from GCS)
                try:
                    parsed_msgs = self.mav.parse_buffer(data)
                    if parsed_msgs:
                        for p_msg in parsed_msgs:
                            if not hasattr(p_msg, "get_type"):
                                continue
                            msg_type = p_msg.get_type()
                            target_sys = getattr(p_msg, "target_system", 0)
                            if target_sys not in (0, self.system_id):
                                continue

                            if msg_type == "COMMAND_LONG":
                                cmd = getattr(p_msg, "command", 0)
                                p1 = getattr(p_msg, "param1", 0.0)
                                p3 = getattr(p_msg, "param3", 0.0)
                                p5 = getattr(p_msg, "param5", 0.0)
                                p6 = getattr(p_msg, "param6", 0.0)
                                logger.info(f"[SIMULATOR] Received MAVLink COMMAND_LONG: {cmd} (param1={p1}) from {addr}")

                                result = mavlink2.MAV_RESULT_ACCEPTED
                                if self.flight.rehearsal and cmd == mavlink2.MAV_CMD_COMPONENT_ARM_DISARM and int(p1) == 1:
                                    result = mavlink2.MAV_RESULT_DENIED
                                elif cmd == mavlink2.MAV_CMD_COMPONENT_ARM_DISARM:
                                    if int(p1) == 1:
                                        self.flight.armed = True
                                        self.flight.flight_mode = "AUTO"
                                        self.flight.phase = "TAKEOFF"
                                        logger.info("[SIMULATOR] Vehicle ARMED via MAVLink command")
                                    else:
                                        self.flight.armed = False
                                        self.flight.flight_mode = "STABILIZE"
                                        self.flight.phase = "GROUND"
                                        logger.info("[SIMULATOR] Vehicle DISARMED via MAVLink command")

                                elif cmd == mavlink2.MAV_CMD_NAV_RETURN_TO_LAUNCH:
                                    self.flight.flight_mode = "RTL"
                                    self.flight.phase = "RETURN_HOME" if self.flight.rehearsal else "DESCENT"
                                    logger.info("[SIMULATOR] Flight mode set to RTL via MAVLink command")

                                elif cmd == mavlink2.MAV_CMD_NAV_LAND:
                                    self.flight.flight_mode = "LAND"
                                    self.flight.phase = "LANDING"
                                    logger.info("[SIMULATOR] Flight mode set to LAND via MAVLink command")

                                elif cmd == mavlink2.MAV_CMD_MISSION_START:
                                    if self.flight.rehearsal:
                                        if float(p3) == 1.0:
                                            self.flight.wind_north_mps = float(p5)
                                            self.flight.wind_east_mps = float(p6)
                                        ok, preflight_reason = self._run_rehearsal_preflight()
                                        if not ok:
                                            result = mavlink2.MAV_RESULT_DENIED
                                            self._send_statustext(mavlink2.MAV_SEVERITY_ERROR, f"PREFLIGHT FAILED: {preflight_reason}")
                                            logger.warning(f"[SIMULATOR] Rehearsal preflight rejected: {preflight_reason}")
                                        else:
                                            self.flight.armed = True
                                            self.flight.flight_mode = "AUTO"
                                            self.flight.phase = "TAKEOFF"
                                            self.flight.phase_time = 0.0
                                            self.flight.current_wp_idx = 0
                                            self.flight.rehearsal_completed = False
                                            self._send_statustext(mavlink2.MAV_SEVERITY_INFO, "PREFLIGHT PASS: TAKING OFF")
                                    else:
                                        self.flight.armed = True
                                        self.flight.flight_mode = "AUTO"
                                        self.flight.phase = "CLIMB"
                                        self.flight.phase_time = 0.0
                                else:
                                    result = mavlink2.MAV_RESULT_UNSUPPORTED

                                ack_msg = self.mav.command_ack_encode(command=cmd, result=result)
                                self.sock.sendto(self._pack_next_message(ack_msg), (self.target_host, self.target_port))
                                logger.info(f"[SIMULATOR] Transmitted MAVLink COMMAND_ACK for command {cmd} (result={result}) to {self.target_host}:{self.target_port}")

                            elif msg_type == "MISSION_COUNT":
                                count = getattr(p_msg, "count", 0)
                                self._sim_target_count = count
                                self._sim_incoming_wps = []
                                logger.info(f"[SIMULATOR] Received MISSION_COUNT: {count}. Requesting WP #0")
                                if count <= 0:
                                    ack_msg = self.mav.mission_ack_encode(
                                        target_system=1,
                                        target_component=1,
                                        type=mavlink2.MAV_MISSION_INVALID,
                                        mission_type=mavlink2.MAV_MISSION_TYPE_MISSION,
                                    )
                                    self.sock.sendto(self._pack_next_message(ack_msg), (self.target_host, self.target_port))
                                else:
                                    req_msg = self.mav.mission_request_int_encode(
                                        target_system=1,
                                        target_component=1,
                                        seq=0,
                                        mission_type=mavlink2.MAV_MISSION_TYPE_MISSION,
                                    )
                                    self.sock.sendto(self._pack_next_message(req_msg), (self.target_host, self.target_port))

                            elif msg_type in ("MISSION_ITEM", "MISSION_ITEM_INT"):
                                seq = getattr(p_msg, "seq", 0)
                                raw_x = getattr(p_msg, "x", 0)
                                raw_y = getattr(p_msg, "y", 0)
                                lat = raw_x / 1e7 if abs(raw_x) > 1000 else raw_x
                                lon = raw_y / 1e7 if abs(raw_y) > 1000 else raw_y
                                alt = getattr(p_msg, "z", 25.0)
                                cmd = getattr(p_msg, "command", 16)
                                wp_data = {"id": seq + 1, "lat": lat, "lon": lon, "alt_m": alt, "command": cmd}
                                self._sim_incoming_wps.append(wp_data)
                                logger.info(f"[SIMULATOR] Stored WP #{seq} (lat={lat:.6f}, lon={lon:.6f}, alt={alt}m)")

                                if seq + 1 < getattr(self, "_sim_target_count", 0):
                                    req_msg = self.mav.mission_request_int_encode(
                                        target_system=1,
                                        target_component=1,
                                        seq=seq + 1,
                                        mission_type=mavlink2.MAV_MISSION_TYPE_MISSION,
                                    )
                                    self.sock.sendto(self._pack_next_message(req_msg), (self.target_host, self.target_port))
                                else:
                                    if self.flight.rehearsal:
                                        ok, reject_reason = self._validate_rehearsal_waypoints(self._sim_incoming_wps)
                                        if not ok:
                                            self._send_statustext(mavlink2.MAV_SEVERITY_ERROR, f"ROUTE REJECTED: {reject_reason}")
                                            ack_msg = self.mav.mission_ack_encode(
                                                target_system=1,
                                                target_component=1,
                                                type=mavlink2.MAV_MISSION_INVALID,
                                                mission_type=mavlink2.MAV_MISSION_TYPE_MISSION,
                                            )
                                            self.sock.sendto(self._pack_next_message(ack_msg), (self.target_host, self.target_port))
                                            logger.warning(f"[SIMULATOR] Rehearsal route rejected: {reject_reason}")
                                            continue

                                    self.flight.mission_waypoints = self._sim_incoming_wps
                                    self.flight.current_wp_idx = 0
                                    self.flight.rehearsal_completed = False
                                    ack_msg = self.mav.mission_ack_encode(
                                        target_system=1,
                                        target_component=1,
                                        type=mavlink2.MAV_MISSION_ACCEPTED,
                                        mission_type=mavlink2.MAV_MISSION_TYPE_MISSION,
                                    )
                                    self.sock.sendto(self._pack_next_message(ack_msg), (self.target_host, self.target_port))
                                    if self.flight.rehearsal:
                                        self._send_statustext(
                                            mavlink2.MAV_SEVERITY_INFO,
                                            f"ROUTE ACCEPTED: {len(self.flight.mission_waypoints)} CHECKPOINTS",
                                        )
                                    logger.info(f"[SIMULATOR] Mission upload COMPLETE! Loaded {len(self.flight.mission_waypoints)} waypoints.")

                            elif msg_type == "MISSION_REQUEST_LIST":
                                count = len(self.flight.mission_waypoints)
                                cnt_msg = self.mav.mission_count_encode(
                                    target_system=1,
                                    target_component=1,
                                    count=count,
                                    mission_type=mavlink2.MAV_MISSION_TYPE_MISSION,
                                )
                                self.sock.sendto(self._pack_next_message(cnt_msg), (self.target_host, self.target_port))

                            elif msg_type in ("MISSION_REQUEST", "MISSION_REQUEST_INT"):
                                req_seq = getattr(p_msg, "seq", 0)
                                if req_seq < len(self.flight.mission_waypoints):
                                    wp = self.flight.mission_waypoints[req_seq]
                                    item_msg = self.mav.mission_item_int_encode(
                                        target_system=1,
                                        target_component=1,
                                        seq=req_seq,
                                        frame=mavlink2.MAV_FRAME_GLOBAL_RELATIVE_ALT,
                                        command=wp.get("command", 16),
                                        current=1 if req_seq == self.flight.current_wp_idx else 0,
                                        autocontinue=1,
                                        param1=0.0,
                                        param2=2.0,
                                        param3=0.0,
                                        param4=0.0,
                                        x=int(wp["lat"] * 1e7),
                                        y=int(wp["lon"] * 1e7),
                                        z=float(wp["alt_m"]),
                                        mission_type=mavlink2.MAV_MISSION_TYPE_MISSION,
                                    )
                                    self.sock.sendto(self._pack_next_message(item_msg), (self.target_host, self.target_port))
                except Exception as e:
                    logger.debug(f"Error parsing incoming MAVLink frame in simulator: {e}")
        except (BlockingIOError, socket.error):
            pass

    def _retransmit_packet(self, seq: int, target_addr: Tuple[str, int]) -> None:
        """Retransmits cached packet or recovery response."""
        now_ms = int(time.time() * 1000)
        if seq in self.packet_cache:
            raw_pkt = self.packet_cache[seq]
            # Send cached MAVLink packet
            self.sock.sendto(raw_pkt, (self.target_host, self.target_port))
            logger.info(f"[RETRANSMISSION] Retransmitted cached MAVLink packet #{seq} to {self.target_host}:{self.target_port}")
        else:
            # Fallback to recovery response JSON frame
            meta = self.packet_metadata_cache.get(seq, {
                "latitude": self.flight.latitude,
                "longitude": self.flight.longitude,
                "altitude_m": self.flight.altitude_m,
                "roll_deg": self.flight.roll_deg,
                "pitch_deg": self.flight.pitch_deg,
                "yaw_deg": self.flight.yaw_deg,
                "battery": {"percentage": self.flight.battery_pct},
            })
            resp = {
                "type": "RECOVERY_RESPONSE",
                "sequence": seq,
                "source_timestamp": now_ms,
                "payload": meta,
            }
            raw = json.dumps(resp).encode("utf-8")
            self.sock.sendto(raw, (self.target_host, self.target_port))
            logger.info(f"[RETRANSMISSION] Sent application recovery response for sequence #{seq}")

    def generate_and_send_frame(self, dt: float = 0.1) -> Optional[int]:
        """Steps physics, generates MAVLink packets, and transmits according to fault injection settings."""
        self.check_incoming_recovery_requests()

        if self.is_disconnected:
            return None

        previous_waypoint = self.flight.current_wp_idx
        previous_phase = self.flight.phase
        self.flight.step(dt)
        self._frame_counter += 1
        frame_start_seq = self.sequence_number + 1
        now_ms = int(time.time() * 1000)

        lat_int = int(self.flight.latitude * 1e7)
        lon_int = int(self.flight.longitude * 1e7)
        alt_int = int(self.flight.altitude_m * 1000.0)
        rel_alt_int = int(self.flight.relative_altitude_m * 1000.0)
        roll_rad = math.radians(self.flight.roll_deg)
        pitch_rad = math.radians(self.flight.pitch_deg)
        yaw_rad = math.radians(self.flight.yaw_deg)
        vx = int(self.flight.ground_speed_mps * math.cos(yaw_rad) * 100.0)
        vy = int(self.flight.ground_speed_mps * math.sin(yaw_rad) * 100.0)
        vz = int(-self.flight.vertical_speed_mps * 100.0)

        compact = self.message_mix == "LORA_COMPACT"
        chunks: List[bytes] = []

        # 1. HEARTBEAT (every frame in FULL, every 2nd frame or state change in LORA_COMPACT)
        phase_changed = self.flight.phase != previous_phase
        if not compact or phase_changed or (self._frame_counter % 2 == 1):
            base_mode = mavlink2.MAV_MODE_FLAG_CUSTOM_MODE_ENABLED
            if self.flight.armed:
                base_mode |= mavlink2.MAV_MODE_FLAG_SAFETY_ARMED
            mode_map = {"STABILIZE": 0, "AUTO": 3, "GUIDED": 4, "LOITER": 5, "RTL": 6, "LAND": 9}
            custom_mode = mode_map.get(self.flight.flight_mode, 0)
            msg_hb = self.mav.heartbeat_encode(
                type=mavlink2.MAV_TYPE_QUADROTOR,
                autopilot=mavlink2.MAV_AUTOPILOT_GENERIC,
                base_mode=base_mode,
                custom_mode=custom_mode,
                system_status=mavlink2.MAV_STATE_ACTIVE if self.flight.armed else mavlink2.MAV_STATE_STANDBY,
            )
            chunks.append(self._pack_next_message(msg_hb))

        # 2. ATTITUDE
        if not compact or (self._frame_counter % 2 == 0):
            msg_att = self.mav.attitude_encode(
                time_boot_ms=now_ms % 100000000,
                roll=roll_rad,
                pitch=pitch_rad,
                yaw=yaw_rad,
                rollspeed=0.0,
                pitchspeed=0.0,
                yawspeed=0.0,
            )
            chunks.append(self._pack_next_message(msg_att))

        # 3. GLOBAL_POSITION_INT (always included)
        msg_pos = self.mav.global_position_int_encode(
            time_boot_ms=now_ms % 100000000,
            lat=lat_int,
            lon=lon_int,
            alt=alt_int,
            relative_alt=rel_alt_int,
            vx=vx,
            vy=vy,
            vz=vz,
            hdg=int(self.flight.yaw_deg * 100.0),
        )
        chunks.append(self._pack_next_message(msg_pos))

        # 4. SYS_STATUS
        if not compact or (self._frame_counter % 5 == 1):
            msg_sys = self.mav.sys_status_encode(
                onboard_control_sensors_present=0,
                onboard_control_sensors_enabled=0,
                onboard_control_sensors_health=0,
                load=250,
                voltage_battery=int(self.flight.battery_voltage_v * 1000.0),
                current_battery=int(self.flight.battery_current_a * 100.0),
                battery_remaining=int(self.flight.battery_pct),
                drop_rate_comm=0,
                errors_comm=0,
                errors_count1=0,
                errors_count2=0,
                errors_count3=0,
                errors_count4=0,
            )
            chunks.append(self._pack_next_message(msg_sys))

        # 5. GPS_RAW_INT
        if not compact or (self._frame_counter % 5 == 1):
            msg_gps = self.mav.gps_raw_int_encode(
                time_usec=now_ms * 1000,
                fix_type=3,
                lat=lat_int,
                lon=lon_int,
                alt=alt_int,
                eph=120,
                epv=180,
                vel=int(self.flight.ground_speed_mps * 100),
                cog=int(self.flight.yaw_deg * 100),
                satellites_visible=14,
            )
            chunks.append(self._pack_next_message(msg_gps))

        # 6. Periodic HOME_POSITION
        if self._frame_counter == 1 or self._frame_counter % 10 == 0:
            msg_home = self.mav.home_position_encode(
                latitude=int(self.flight.home_lat * 1e7),
                longitude=int(self.flight.home_lon * 1e7),
                altitude=0,
                x=0.0,
                y=0.0,
                z=0.0,
                q=[1.0, 0.0, 0.0, 0.0],
                approach_x=0.0,
                approach_y=0.0,
                approach_z=0.0,
            )
            chunks.append(self._pack_next_message(msg_home))

        # 7. MISSION_CURRENT & MISSION_ITEM_REACHED & milestone STATUSTEXT
        if self.flight.mission_waypoints and (not self.flight.rehearsal or self.flight.armed):
            current = min(self.flight.current_wp_idx, len(self.flight.mission_waypoints) - 1)
            msg_cur = self.mav.mission_current_encode(seq=current)
            chunks.append(self._pack_next_message(msg_cur))

        if self.flight.current_wp_idx > previous_waypoint:
            msg_reached = self.mav.mission_item_reached_encode(seq=previous_waypoint)
            chunks.append(self._pack_next_message(msg_reached))
            if self.flight.rehearsal:
                st = self.mav.statustext_encode(
                    severity=mavlink2.MAV_SEVERITY_INFO,
                    text=f"CHECKPOINT {previous_waypoint + 1}/{len(self.flight.mission_waypoints)} REACHED".encode("utf-8"),
                )
                chunks.append(self._pack_next_message(st))

        if self.flight.rehearsal and phase_changed:
            if self.flight.phase == "RETURN_HOME":
                st = self.mav.statustext_encode(severity=mavlink2.MAV_SEVERITY_INFO, text=b"RETURNING TO HOME")
                chunks.append(self._pack_next_message(st))
            elif self.flight.phase == "LANDING":
                st = self.mav.statustext_encode(severity=mavlink2.MAV_SEVERITY_INFO, text=b"LANDING AT HOME")
                chunks.append(self._pack_next_message(st))
            elif self.flight.phase == "GROUND" and previous_phase == "LANDING" and self.flight.rehearsal_completed:
                st = self.mav.statustext_encode(severity=mavlink2.MAV_SEVERITY_NOTICE, text=b"REHEARSAL COMPLETE: LANDED AT HOME")
                chunks.append(self._pack_next_message(st))

        packed_bytes = b"".join(chunks)
        frame_end_seq = self.sequence_number

        # Check Fault Injections
        if self.injected_gap_sequence is not None and frame_start_seq <= self.injected_gap_sequence <= frame_end_seq:
            logger.warning(f"[FAULT INJECTION] Dropping packet #{self.injected_gap_sequence} to create gap!")
            self.injected_gap_sequence = None
            return frame_start_seq

        if self.packet_loss_rate > 0.0 and random.random() < self.packet_loss_rate:
            logger.warning(f"[FAULT INJECTION] Randomly dropped packet #{frame_start_seq} (loss rate: {self.packet_loss_rate})")
            return frame_start_seq

        if self.corrupt_next_packet:
            self.corrupt_next_packet = False
            corrupted = bytearray(packed_bytes)
            corrupted[3] ^= 0xFF
            corrupted[7] ^= 0xAA
            self.sock.sendto(bytes(corrupted), (self.target_host, self.target_port))
            logger.warning(f"[FAULT INJECTION] Sent corrupted packet #{frame_start_seq}")
            return frame_start_seq

        if self.injected_duplicate_sequence is not None and frame_start_seq <= self.injected_duplicate_sequence <= frame_end_seq:
            self.injected_duplicate_sequence = None
            self.sock.sendto(packed_bytes, (self.target_host, self.target_port))
            self.sock.sendto(packed_bytes, (self.target_host, self.target_port))
            logger.warning(f"[FAULT INJECTION] Sent duplicate copies of packet #{frame_start_seq}")
            return frame_start_seq

        self.sock.sendto(packed_bytes, (self.target_host, self.target_port))
        return frame_start_seq


async def run_simulator_loop(
    sim: TelemetrySimulator,
    duration_sec: Optional[float] = None,
    rate_hz: float = 10.0,
) -> None:
    dt = 1.0 / rate_hz
    start_time = time.time()
    sim.start()
    try:
        while sim.is_running:
            sim.generate_and_send_frame(dt)
            await asyncio.sleep(dt)
            if duration_sec and (time.time() - start_time) >= duration_sec:
                break
    finally:
        sim.stop()


if __name__ == "__main__":
    host = sys.argv[1] if len(sys.argv) > 1 else "127.0.0.1"
    port = int(sys.argv[2]) if len(sys.argv) > 2 else 14550
    simulator = TelemetrySimulator(target_host=host, target_port=port)
    logger.info(f"Starting VEGAPilot Telemetry Simulator streaming to {host}:{port} at 10Hz...")
    try:
        asyncio.run(run_simulator_loop(simulator))
    except KeyboardInterrupt:
        logger.info("Simulator terminated by user.")
