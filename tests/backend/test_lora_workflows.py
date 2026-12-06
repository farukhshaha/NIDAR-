"""Tests for Remote Simulator over LoRa/UDP, Real ARIES profile isolation, and connection state machine."""
import asyncio
import json
import os
import socket
import subprocess
import sys
import time
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient
from pymavlink.dialects.v20 import common as mavlink2

from app.api.telemetry import set_pipeline
from app.config import get_settings, update_settings
from app.database.session import init_db
from app.main import app
from app.services.simulator_service import get_simulator_service
from app.telemetry.pipeline import TelemetryPipeline
from app.transport.udp import UdpTelemetryTransport
from tests.integration.test_pipeline_e2e import MockTransport


def _free_udp_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


@pytest.fixture(autouse=True)
def reset_settings_after_test():
    orig = get_settings().model_dump()
    yield
    update_settings(**orig)


@pytest.mark.asyncio
async def test_connection_config_interfaces_and_stages():
    """Verify supported interfaces, separate bind/destination ports, and 4-stage connection progression."""
    await init_db()
    update_settings(
        vehicle_source="REMOTE_SIMULATOR",
        gcs_bind_host="127.0.0.1",
        telemetry_port=14550,
        drone_ip="192.168.50.30",
        drone_port=14555,
        expected_system_id=2,
        expected_component_id=1,
    )
    transport = MockTransport()
    pipeline = TelemetryPipeline(transport=transport, mission_id="TEST-CONN-STAGE")
    await pipeline.start()
    set_pipeline(pipeline)

    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            cfg_res = await client.get("/api/config/network")
            assert cfg_res.status_code == 200
            cfg = cfg_res.json()
            assert [i["id"] for i in cfg["supported_interfaces"] if i["available"]] == ["UDP"]
            assert cfg["telemetry_port"] == 14550
            assert cfg["drone_port"] == 14555
            assert cfg["vehicle_source"] == "REMOTE_SIMULATOR"

            bad_iface = await client.post("/api/config/network", json={"telemetry_transport": "SERIAL"})
            assert bad_iface.status_code == 400

        # Stage 1: Listening (no packets yet)
        assert pipeline.latest_state.connection_stage == "LISTENING"

        # Stage 2: Non-heartbeat telemetry before heartbeat -> Waiting for MAVLink heartbeat
        mav = mavlink2.MAVLink(None, srcSystem=2, srcComponent=1)
        now_ms = int(time.time() * 1000)
        att = mav.attitude_encode(1000, 0.05, -0.02, 1.0, 0.0, 0.0, 0.0)
        mav.seq = 1
        await pipeline._on_raw_packet_received(att.pack(mav), ("192.168.50.30", 14555), now_ms)
        await asyncio.sleep(0.05)
        assert pipeline.latest_state.connection_stage == "WAITING_FOR_HEARTBEAT"

        # Reset and send heartbeat first -> Vehicle detected, then telemetry -> Receiving telemetry
        await pipeline.reset_vehicle_session("Clean stage check")
        assert pipeline.latest_state.connection_stage == "LISTENING"

        hb = mav.heartbeat_encode(
            mavlink2.MAV_TYPE_QUADROTOR,
            mavlink2.MAV_AUTOPILOT_GENERIC,
            mavlink2.MAV_MODE_FLAG_CUSTOM_MODE_ENABLED,
            0,
            mavlink2.MAV_STATE_STANDBY,
        )
        mav.seq = 1
        await pipeline._on_raw_packet_received(hb.pack(mav), ("192.168.50.30", 14555), now_ms)
        await asyncio.sleep(0.05)
        assert pipeline.latest_state.connection_stage == "VEHICLE_DETECTED"
        assert pipeline.latest_state.observed_system_id == 2
        assert pipeline.latest_state.observed_component_id == 1

        mav.seq = 2
        await pipeline._on_raw_packet_received(att.pack(mav), ("192.168.50.30", 14555), now_ms + 20)
        await asyncio.sleep(0.05)
        assert pipeline.latest_state.connection_stage == "RECEIVING_TELEMETRY"
        assert pipeline.latest_state.data_source == "REMOTE_SIMULATOR"
    finally:
        await pipeline.stop()
        set_pipeline(None)


@pytest.mark.asyncio
async def test_two_process_remote_simulator_rehearsal_and_link_loss():
    """Run GCS pipeline and simulator runner as two independent OS processes over UDP."""
    await init_db()
    await get_simulator_service().stop()

    gcs_port = _free_udp_port()
    sim_port = _free_udp_port()
    update_settings(
        vehicle_source="REMOTE_SIMULATOR",
        gcs_bind_host="127.0.0.1",
        telemetry_port=gcs_port,
        drone_ip="127.0.0.1",
        drone_port=sim_port,
        expected_system_id=2,
        expected_component_id=1,
        stale_threshold_degraded_ms=300,
        stale_threshold_stale_ms=600,
        disconnected_timeout_ms=1200,
    )

    transport = UdpTelemetryTransport(
        bind_host="127.0.0.1",
        bind_port=gcs_port,
        default_target_host="127.0.0.1",
        default_target_port=sim_port,
    )
    pipeline = TelemetryPipeline(transport=transport, mission_id="TEST-REMOTE-2PROC")
    await pipeline.start()
    set_pipeline(pipeline)

    repo_root = Path(__file__).resolve().parents[2]
    sim_script = repo_root / "scripts" / "run_simulator.py"
    proc = subprocess.Popen(
        [
            sys.executable,
            str(sim_script),
            "--mode",
            "rehearsal",
            "--interface",
            "udp",
            "--bind-host",
            "127.0.0.1",
            "--bind-port",
            str(sim_port),
            "--gcs-host",
            "127.0.0.1",
            "--gcs-port",
            str(gcs_port),
            "--system-id",
            "2",
            "--component-id",
            "1",
            "--rate-hz",
            "20",
            "--no-json-recovery",
        ],
        cwd=str(repo_root),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )

    try:
        # 1. Wait for two-process heartbeat & telemetry (must be tagged REMOTE_SIMULATOR)
        async with asyncio.timeout(8):
            while pipeline.latest_state.connection_stage != "RECEIVING_TELEMETRY":
                await asyncio.sleep(0.05)

        assert pipeline.latest_state.data_source == "REMOTE_SIMULATOR"
        assert pipeline.latest_state.observed_system_id == 2
        assert pipeline.latest_state.flight.armed is False
        assert pipeline.latest_state.home.is_set is True

        # 2. Send 2 checkpoints, reject excessive wind first, then accept & start rehearsal
        two_checkpoints = [
            {"lat": 19.87668, "lon": 75.34321, "alt_m": 2.5},
            {"lat": 19.87668, "lon": 75.34338, "alt_m": 2.5},
        ]
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            bad_wind = await client.post(
                "/api/simulator/remote-rehearsal/upload",
                json={"waypoints": two_checkpoints, "wind_east_mps": 7.5},
            )
            assert bad_wind.status_code == 422

            upload_res = await client.post(
                "/api/simulator/remote-rehearsal/upload",
                json={"waypoints": two_checkpoints, "wind_north_mps": 1.0, "wind_east_mps": 2.0},
            )
            assert upload_res.status_code == 200, upload_res.text
            assert upload_res.json()["status"] == "ACKNOWLEDGED"
            assert upload_res.json()["source"] == "REMOTE_SIMULATOR"

            # Simulator must still be on ground before explicit start
            await asyncio.sleep(0.15)
            assert pipeline.latest_state.flight.armed is False

            start_res = await client.post(
                "/api/simulator/remote-rehearsal/start",
                json={"wind_north_mps": 1.0, "wind_east_mps": 2.0},
            )
            assert start_res.status_code == 200, start_res.text
            assert start_res.json()["status"] == "STARTED"
            assert start_res.json()["checks"]["route"] == "ACCEPTED"

        # 3. Observe both checkpoints reached, RTL, landing at home, and completion
        observed_modes = set()
        reached_seqs = set()
        async with asyncio.timeout(25):
            while True:
                st = pipeline.latest_state
                assert st.data_source == "REMOTE_SIMULATOR"
                if st.flight.mode:
                    observed_modes.add(st.flight.mode)
                if st.mission_progress.reached_seq is not None:
                    reached_seqs.add(st.mission_progress.reached_seq)
                if st.mission_progress.mission_state == "COMPLETED":
                    break
                await asyncio.sleep(0.05)

        assert {0, 1} <= reached_seqs
        assert {"AUTO", "RTL", "LAND", "STABILIZE"} <= observed_modes
        assert pipeline.latest_state.flight.armed is False
        assert pipeline.latest_state.navigation.distance_to_home_m is not None
        assert pipeline.latest_state.navigation.distance_to_home_m <= 2.0

        # 4. Terminate remote simulator process and verify link loss without fabricating state
        proc.terminate()
        proc.wait(timeout=5)
        last_bat = pipeline.latest_state.battery.percentage

        async with asyncio.timeout(4):
            while pipeline.latest_state.data_health.status != "DISCONNECTED":
                await asyncio.sleep(0.1)

        assert pipeline.latest_state.connection_stage == "LINK_LOST"
        assert pipeline.latest_state.battery.percentage == last_bat
        assert pipeline.latest_state.flight.mode == "STABILIZE"
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
        await pipeline.stop()
        set_pipeline(None)


@pytest.mark.asyncio
async def test_remote_simulator_preflight_failure_leaves_on_ground():
    """Low battery in remote simulator must fail 30s preflight and keep simulator on ground."""
    await init_db()
    gcs_port = _free_udp_port()
    sim_port = _free_udp_port()
    update_settings(
        vehicle_source="REMOTE_SIMULATOR",
        gcs_bind_host="127.0.0.1",
        telemetry_port=gcs_port,
        drone_ip="127.0.0.1",
        drone_port=sim_port,
        expected_system_id=3,
        expected_component_id=1,
    )
    transport = UdpTelemetryTransport("127.0.0.1", gcs_port, "127.0.0.1", sim_port)
    pipeline = TelemetryPipeline(transport=transport, mission_id="TEST-REMOTE-FAIL")
    await pipeline.start()
    set_pipeline(pipeline)

    repo_root = Path(__file__).resolve().parents[2]
    proc = subprocess.Popen(
        [
            sys.executable,
            str(repo_root / "scripts" / "run_simulator.py"),
            "--mode",
            "rehearsal",
            "--bind-host",
            "127.0.0.1",
            "--bind-port",
            str(sim_port),
            "--gcs-host",
            "127.0.0.1",
            "--gcs-port",
            str(gcs_port),
            "--system-id",
            "3",
            "--component-id",
            "1",
            "--battery-pct",
            "20",
            "--rate-hz",
            "20",
        ],
        cwd=str(repo_root),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        async with asyncio.timeout(8):
            while pipeline.latest_state.connection_stage != "RECEIVING_TELEMETRY":
                await asyncio.sleep(0.05)

        wps = [
            {"lat": 19.87665, "lon": 75.34321, "alt_m": 3.0},
            {"lat": 19.87665, "lon": 75.34335, "alt_m": 3.0},
        ]
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            up = await client.post("/api/simulator/remote-rehearsal/upload", json={"waypoints": wps})
            assert up.status_code == 200
            start = await client.post("/api/simulator/remote-rehearsal/start", json={})
            assert start.status_code == 409
            assert "battery" in start.json()["detail"].lower()

        await asyncio.sleep(0.2)
        assert pipeline.latest_state.flight.armed is False
        assert (pipeline.latest_state.position.relative_altitude_m or 0.0) <= 0.1
    finally:
        if proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=3)
        await pipeline.stop()
        set_pipeline(None)


@pytest.mark.asyncio
async def test_real_aries_fixture_isolation_and_session_reset():
    """Verify Real ARIES fixture telemetry and strict rejection of simulator, mismatched IDs, and stale replies."""
    await init_db()
    # First simulate an accepted mission in REMOTE_SIMULATOR mode
    update_settings(
        vehicle_source="REMOTE_SIMULATOR",
        gcs_bind_host="127.0.0.1",
        telemetry_port=14550,
        drone_ip="192.168.50.30",
        drone_port=14555,
        expected_system_id=2,
        expected_component_id=1,
    )
    transport = MockTransport()
    pipeline = TelemetryPipeline(transport=transport, mission_id="TEST-ARIES-FIXTURE")
    await pipeline.start()
    set_pipeline(pipeline)

    try:
        # Mock an accepted upload in REMOTE_SIMULATOR session
        sim_mav = mavlink2.MAVLink(None, srcSystem=2, srcComponent=1)
        upload_task = asyncio.create_task(
            pipeline.upload_mission_mavlink(
                [{"lat": 19.8766, "lon": 75.3433, "alt_m": 15.0}],
                target_addr=("192.168.50.30", 14555),
            )
        )
        await asyncio.sleep(0.02)
        await pipeline._on_raw_packet_received(
            sim_mav.mission_ack_encode(1, 1, mavlink2.MAV_MISSION_ACCEPTED, 0).pack(sim_mav),
            ("192.168.50.30", 14555),
            int(time.time() * 1000),
        )
        up_res = await upload_task
        assert up_res["status"] == "ACKNOWLEDGED"
        assert pipeline._mission_upload_state == "UPLOADED"

        # Switch to REAL_ARIES via API -> must clear old acceptance, state, and block sim/replay/mock
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            cfg = await client.post(
                "/api/config/network",
                json={
                    "vehicle_source": "REAL_ARIES",
                    "drone_ip": "192.168.50.10",
                    "drone_port": 14550,
                    "expected_system_id": 1,
                    "expected_component_id": 1,
                },
            )
            assert cfg.status_code == 200
            assert pipeline._mission_upload_state == "IDLE"
            assert pipeline.latest_state.data_source == "UNKNOWN"
            assert pipeline.latest_state.last_heartbeat_at is None

            # Simulator, remote rehearsal, mock GNSS, and replay must all be blocked
            assert (await client.post("/api/simulator/start", json={"rate_hz": 10})).status_code == 409
            assert (
                await client.post(
                    "/api/simulator/remote-rehearsal/upload",
                    json={"waypoints": [{"lat": 19.8766, "lon": 75.3433, "alt_m": 10}]},
                )
            ).status_code == 409
            assert (await client.post("/api/telemetry/mock-gps", json={"enabled": True})).status_code == 409

        now_ms = int(time.time() * 1000)

        # 1. Simulator packet (from loopback or simulator endpoint or wrong sysid=2) must NOT update ARIES state
        await pipeline._on_raw_packet_received(
            sim_mav.heartbeat_encode(2, 0, 128, 3, 4).pack(sim_mav),
            ("127.0.0.1", 14555),
            now_ms,
        )
        await pipeline._on_raw_packet_received(
            sim_mav.heartbeat_encode(2, 0, 128, 3, 4).pack(sim_mav),
            ("192.168.50.10", 14550),
            now_ms,
        )
        # Unsolicited MISSION_ACK from simulator must NOT accept mission
        await pipeline._on_raw_packet_received(
            sim_mav.mission_ack_encode(1, 1, mavlink2.MAV_MISSION_ACCEPTED, 0).pack(sim_mav),
            ("192.168.50.10", 14550),
            now_ms,
        )
        # JSON recovery frame must be ignored in REAL_ARIES mode
        await pipeline._on_raw_packet_received(
            json.dumps({"type": "RECOVERY_RESPONSE", "sequence": 99, "payload": {"latitude": 12.0, "longitude": 77.0}}).encode("utf-8"),
            ("192.168.50.10", 14550),
            now_ms,
        )
        await asyncio.sleep(0.08)
        assert pipeline.latest_state.identity_mismatch is True
        assert pipeline.latest_state.data_source == "UNKNOWN"
        assert pipeline.latest_state.last_heartbeat_at is None
        assert pipeline._mission_upload_state == "IDLE"

        # 2. Authentic ARIES v3 fixture packet (matching endpoint & sysid=1, compid=1)
        aries_mav = mavlink2.MAVLink(None, srcSystem=1, srcComponent=1)
        aries_mav.seq = 1
        hb = aries_mav.heartbeat_encode(
            mavlink2.MAV_TYPE_QUADROTOR,
            mavlink2.MAV_AUTOPILOT_ARDUPILOTMEGA,
            mavlink2.MAV_MODE_FLAG_CUSTOM_MODE_ENABLED | mavlink2.MAV_MODE_FLAG_SAFETY_ARMED,
            4,  # GUIDED
            mavlink2.MAV_STATE_ACTIVE,
        )
        aries_mav.seq = 2
        pos = aries_mav.global_position_int_encode(
            time_boot_ms=5000,
            lat=int(19.877100 * 1e7),
            lon=int(75.344200 * 1e7),
            alt=int(115.4 * 1000),
            relative_alt=int(24.5 * 1000),
            vx=300,
            vy=400,
            vz=0,
            hdg=9000,
        )
        aries_mav.seq = 3
        sys_msg = aries_mav.sys_status_encode(0, 0, 0, 150, 15800, 1120, 82, 0, 0, 0, 0, 0, 0)
        aries_mav.seq = 4
        stat = aries_mav.statustext_encode(mavlink2.MAV_SEVERITY_CRITICAL, b"FAILSAFE: RC LOST RTL")

        await pipeline._on_raw_packet_received(
            hb.pack(aries_mav) + pos.pack(aries_mav) + sys_msg.pack(aries_mav) + stat.pack(aries_mav),
            ("192.168.50.10", 14550),
            now_ms + 50,
        )
        await asyncio.sleep(0.1)

        st = pipeline.latest_state
        assert st.data_source == "HARDWARE"
        assert st.connection_stage == "RECEIVING_TELEMETRY"
        assert st.identity_mismatch is False
        assert st.observed_system_id == 1
        assert st.observed_component_id == 1
        assert st.flight.armed is True
        assert st.flight.mode == "GUIDED"
        assert st.position.latitude == 19.8771
        assert st.position.relative_altitude_m == 24.5
        assert st.battery.percentage == 82
        assert st.last_status_text == "FAILSAFE: RC LOST RTL"
        # Missing firmware fields (e.g. GPS raw satellites / roll / pitch not emitted by fixture) remain unavailable (None)
        assert st.gps.satellites is None
        assert st.attitude.roll_deg is None
        # Ensure GCS did not send any JSON recovery requests in REAL_ARIES mode
        assert not any(b"RECOVERY_REQUEST" in pkt for pkt, _ in transport.sent_packets)
    finally:
        await pipeline.stop()
        set_pipeline(None)


@pytest.mark.asyncio
async def test_header_source_switching_sends_no_commands_and_keeps_browser_separate():
    """Switching sources via /api/config/network must never start simulator or transmit any MAVLink command."""
    await init_db()
    sim_svc = get_simulator_service()
    await sim_svc.stop()

    transport = MockTransport()
    pipeline = TelemetryPipeline(transport=transport, mission_id="TEST-STAGE1-SWITCH")
    await pipeline.start()
    set_pipeline(pipeline)

    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            for src in ("LOCAL_SIMULATOR", "REMOTE_SIMULATOR", "REAL_ARIES", "LOCAL_SIMULATOR"):
                res = await client.post(
                    "/api/config/network",
                    json={
                        "vehicle_source": src,
                        "operation_mode": "HARDWARE" if src == "REAL_ARIES" else "SIMULATOR",
                    },
                )
                assert res.status_code == 200
                body = res.json()
                assert body["config"]["vehicle_source"] == src
                assert body["connection_stage"] == "LISTENING"
                assert sim_svc.is_active is False
                assert len(transport.sent_packets) == 0
                assert pipeline.latest_state.data_source == "UNKNOWN"
                assert pipeline.latest_state.last_heartbeat_at is None

            health = (await client.get("/api/health")).json()
            assert health["connection_stage"] == "LISTENING"
            assert health["data_health"]["status"] == "DISCONNECTED"
    finally:
        await sim_svc.stop()
        await pipeline.stop()
        set_pipeline(None)


@pytest.mark.asyncio
async def test_unmapped_mode_and_failsafe_decoding_and_same_radio_source_distinction():
    """Unmapped MAVLink modes stay UNKNOWN, failsafe signals decode honestly, and same-endpoint sources stay distinct."""
    await init_db()
    shared_endpoint = ("192.168.50.10", 14550)
    update_settings(
        vehicle_source="REMOTE_SIMULATOR",
        operation_mode="SIMULATOR",
        gcs_bind_host="127.0.0.1",
        telemetry_port=14550,
        drone_ip=shared_endpoint[0],
        drone_port=shared_endpoint[1],
        expected_system_id=1,
        expected_component_id=1,
    )
    transport = MockTransport()
    pipeline = TelemetryPipeline(transport=transport, mission_id="TEST-DECODE-SEPARATION")
    await pipeline.start()
    set_pipeline(pipeline)

    try:
        mav = mavlink2.MAVLink(None, srcSystem=1, srcComponent=1)
        now_ms = int(time.time() * 1000)

        # 1. Under REMOTE_SIMULATOR over shared LoRa bridge endpoint -> data_source must stay REMOTE_SIMULATOR
        mav.seq = 1
        hb_remote = mav.heartbeat_encode(
            mavlink2.MAV_TYPE_QUADROTOR,
            mavlink2.MAV_AUTOPILOT_GENERIC,
            mavlink2.MAV_MODE_FLAG_CUSTOM_MODE_ENABLED,
            99,  # unmapped firmware custom mode
            mavlink2.MAV_STATE_ACTIVE,
        )
        await pipeline._on_raw_packet_received(hb_remote.pack(mav), shared_endpoint, now_ms)
        await asyncio.sleep(0.06)

        assert pipeline.latest_state.data_source == "REMOTE_SIMULATOR"
        assert pipeline.latest_state.flight.mode == "UNKNOWN"
        assert pipeline.latest_state.flight.system_status == "ACTIVE"
        assert pipeline.latest_state.flight.failsafe_active is None

        # 2. Switch to REAL_ARIES on the exact same radio endpoint -> state clears cleanly, packet becomes HARDWARE
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            res = await client.post(
                "/api/config/network",
                json={
                    "vehicle_source": "REAL_ARIES",
                    "drone_ip": shared_endpoint[0],
                    "drone_port": shared_endpoint[1],
                    "expected_system_id": 1,
                    "expected_component_id": 1,
                },
            )
            assert res.status_code == 200
            assert pipeline.latest_state.data_source == "UNKNOWN"
            assert pipeline.latest_state.flight.system_status is None

        # 3. Real ARIES HEARTBEAT with MAV_STATE_CRITICAL + STATUSTEXT FAILSAFE establishes failsafe status
        mav.seq = 2
        hb_crit = mav.heartbeat_encode(
            mavlink2.MAV_TYPE_QUADROTOR,
            mavlink2.MAV_AUTOPILOT_ARDUPILOTMEGA,
            mavlink2.MAV_MODE_FLAG_CUSTOM_MODE_ENABLED | mavlink2.MAV_MODE_FLAG_SAFETY_ARMED,
            6,  # RTL
            mavlink2.MAV_STATE_CRITICAL,
        )
        mav.seq = 3
        st_fs = mav.statustext_encode(mavlink2.MAV_SEVERITY_CRITICAL, b"FAILSAFE: BATTERY LOW RTL")
        await pipeline._on_raw_packet_received(hb_crit.pack(mav) + st_fs.pack(mav), shared_endpoint, now_ms + 100)
        await asyncio.sleep(0.08)

        assert pipeline.latest_state.data_source == "HARDWARE"
        assert pipeline.latest_state.flight.mode == "RTL"
        assert pipeline.latest_state.flight.system_status == "CRITICAL"
        assert pipeline.latest_state.flight.failsafe_active is True
        assert "FAILSAFE" in (pipeline.latest_state.flight.failsafe_reason or "")
    finally:
        await pipeline.stop()
        set_pipeline(None)
