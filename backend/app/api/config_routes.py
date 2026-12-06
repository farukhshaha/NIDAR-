"""Network and GCS configuration API routes with resilient OS fallback."""
import logging
import platform
import socket
import subprocess
from typing import Dict, Any, Optional, List
from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field
from app.config import get_settings, update_settings
from app.api.telemetry import get_pipeline

logger = logging.getLogger("vegapilot.config")

router = APIRouter(tags=["config"])


SUPPORTED_LINK_INTERFACES = [
    {
        "id": "UDP",
        "label": "UDP Bridge / Socket",
        "available": True,
        "description": "Generic UDP endpoint for direct network or external LoRa-to-UDP bridge.",
    }
]
UNAVAILABLE_INTERFACES_NOTE = (
    "Serial/COM is hidden because no documented LoRa module serial framing/port spec "
    "or pyserial adapter exists in this build."
)


class NetworkConfigUpdate(BaseModel):
    gcs_ip: Optional[str] = None
    gcs_bind_host: Optional[str] = None
    drone_ip: Optional[str] = None
    drone_port: Optional[int] = Field(None, ge=1024, le=65535)
    subnet_mask: Optional[str] = None
    telemetry_port: Optional[int] = Field(None, ge=1024, le=65535)
    telemetry_transport: Optional[str] = None
    vehicle_source: Optional[str] = None
    operation_mode: Optional[str] = None
    drone_id: Optional[str] = None
    expected_system_id: Optional[int] = Field(None, ge=1, le=255)
    expected_component_id: Optional[int] = Field(None, ge=1, le=255)
    telemetry_rate_hz: Optional[float] = Field(None, gt=0.0, le=50.0)
    telemetry_message_mix: Optional[str] = None
    json_recovery_enabled: Optional[bool] = None
    stale_threshold_degraded_ms: Optional[int] = None
    stale_threshold_stale_ms: Optional[int] = None
    disconnected_timeout_ms: Optional[int] = None


def get_safe_os_network_info() -> Dict[str, Any]:
    """Inspects OS network interfaces safely with strict timeouts and exception guards.
    
    Ensures that if OS commands like nmcli, ip, or wpa_cli are missing, fail, or lack
    root permissions during local development, the call never hangs and returns clean fallback data.
    """
    info: Dict[str, Any] = {
        "os_platform": platform.system(),
        "hostname": socket.gethostname(),
        "detected_ip": None,
        "wifi_interface": None,
        "wifi_ssid": None,
        "os_tools_available": False,
        "interfaces": [],
    }

    # 1. Non-blocking local IP discovery via UDP socket trick (requires no external connection)
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.settimeout(0.2)
        try:
            s.connect(("10.255.255.255", 1))
            info["detected_ip"] = s.getsockname()[0]
        except Exception:
            info["detected_ip"] = "127.0.0.1"
        finally:
            s.close()
    except Exception as e:
        logger.debug(f"Socket IP discovery fallback: {e}")
        info["detected_ip"] = "127.0.0.1"

    # 2. Safe OS-level network command inspection (Linux nmcli / wpa_cli / ip)
    current_os = platform.system().lower()
    if "linux" in current_os:
        # Check nmcli with 0.5s timeout
        try:
            res = subprocess.run(
                ["nmcli", "-t", "-f", "DEVICE,TYPE,STATE,CONNECTION", "dev"],
                capture_output=True,
                text=True,
                timeout=0.5,
            )
            if res.returncode == 0 and res.stdout:
                info["os_tools_available"] = True
                for line in res.stdout.strip().split("\n"):
                    parts = line.split(":")
                    if len(parts) >= 4:
                        dev, dev_type, state, conn = parts[0], parts[1], parts[2], parts[3]
                        info["interfaces"].append({
                            "device": dev,
                            "type": dev_type,
                            "state": state,
                            "connection": conn,
                        })
                        if dev_type == "wifi" and state == "connected":
                            info["wifi_interface"] = dev
                            info["wifi_ssid"] = conn
        except (FileNotFoundError, PermissionError, subprocess.TimeoutExpired, Exception) as err:
            logger.debug(f"nmcli inspection skipped or unavailable: {err}")

        # Check wpa_cli fallback if nmcli was absent
        if not info["wifi_ssid"]:
            try:
                res = subprocess.run(
                    ["wpa_cli", "status"],
                    capture_output=True,
                    text=True,
                    timeout=0.5,
                )
                if res.returncode == 0 and res.stdout:
                    info["os_tools_available"] = True
                    for line in res.stdout.strip().split("\n"):
                        if line.startswith("ssid="):
                            info["wifi_ssid"] = line.split("=", 1)[1]
            except (FileNotFoundError, PermissionError, subprocess.TimeoutExpired, Exception):
                pass

    return info


@router.get("/api/config/network")
@router.get("/api/network/status")
@router.get("/api/network/config")
@router.get("/api/network")
async def get_network_config() -> Dict[str, Any]:
    """Returns the current network and transport configuration and live socket status.
    
    Guaranteed to return a complete, valid JSON structure even when hardware or
    OS tools are offline.
    """
    try:
        s = get_settings()
        pipeline = get_pipeline()
        transport_stats = pipeline.transport.get_stats() if pipeline else {}
        health = pipeline.reliability.get_data_health() if pipeline else None
        os_info = get_safe_os_network_info()

        latest_state = pipeline.latest_state if pipeline else None
        return {
            "gcs_ip": getattr(s, "gcs_ip", "192.168.50.20"),
            "gcs_bind_host": getattr(s, "gcs_bind_host", "0.0.0.0"),
            "drone_ip": getattr(s, "drone_ip", "192.168.50.10"),
            "drone_port": getattr(s, "drone_port", 14550),
            "subnet_mask": getattr(s, "subnet_mask", "255.255.255.0"),
            "telemetry_transport": getattr(s, "telemetry_transport", "UDP"),
            "telemetry_port": getattr(s, "telemetry_port", 14550),
            "websocket_host": getattr(s, "websocket_host", "127.0.0.1"),
            "websocket_port": getattr(s, "websocket_port", 8080),
            "vehicle_source": getattr(s, "vehicle_source", "LOCAL_SIMULATOR"),
            "operation_mode": getattr(s, "operation_mode", "SIMULATOR"),
            "drone_id": getattr(s, "drone_id", "VEGAPilot-01"),
            "expected_system_id": getattr(s, "expected_system_id", 1),
            "expected_component_id": getattr(s, "expected_component_id", 1),
            "telemetry_rate_hz": getattr(s, "telemetry_rate_hz", 10.0),
            "telemetry_message_mix": getattr(s, "telemetry_message_mix", "FULL"),
            "json_recovery_enabled": getattr(s, "json_recovery_enabled", True),
            "supported_interfaces": SUPPORTED_LINK_INTERFACES,
            "unavailable_interfaces_note": UNAVAILABLE_INTERFACES_NOTE,
            "stale_threshold_degraded_ms": getattr(s, "stale_threshold_degraded_ms", 1000),
            "stale_threshold_stale_ms": getattr(s, "stale_threshold_stale_ms", 3000),
            "disconnected_timeout_ms": getattr(s, "disconnected_timeout_ms", 10000),
            "is_configured": True,
            "socket_status": transport_stats.get("socket_state", "STANDBY"),
            "packets_received": transport_stats.get("packets_received", 0),
            "bytes_received": transport_stats.get("bytes_received", 0),
            "transport_latency_ms": health.transport_latency_ms if health else None,
            "connection_state": health.status if health else "DISCONNECTED",
            "connection_stage": latest_state.connection_stage if latest_state else "OFFLINE",
            "observed_system_id": latest_state.observed_system_id if latest_state else None,
            "observed_component_id": latest_state.observed_component_id if latest_state else None,
            "observed_endpoint": latest_state.observed_endpoint if latest_state else None,
            "identity_mismatch": latest_state.identity_mismatch if latest_state else False,
            "mismatch_reason": latest_state.mismatch_reason if latest_state else None,
            "transport": transport_stats,
            "system_network": os_info,
        }
    except Exception as e:
        logger.error(f"Error reading network configuration, using fallback: {e}", exc_info=True)
        # Safe fallback response guaranteeing valid JSON and preventing client hang
        return {
            "gcs_ip": "192.168.50.20",
            "gcs_bind_host": "0.0.0.0",
            "drone_ip": "192.168.50.10",
            "drone_port": 14550,
            "subnet_mask": "255.255.255.0",
            "telemetry_transport": "UDP",
            "telemetry_port": 14550,
            "websocket_host": "127.0.0.1",
            "websocket_port": 8080,
            "vehicle_source": "LOCAL_SIMULATOR",
            "operation_mode": "SIMULATOR",
            "drone_id": "VEGAPilot-01",
            "expected_system_id": 1,
            "expected_component_id": 1,
            "telemetry_rate_hz": 10.0,
            "telemetry_message_mix": "FULL",
            "json_recovery_enabled": True,
            "supported_interfaces": SUPPORTED_LINK_INTERFACES,
            "unavailable_interfaces_note": UNAVAILABLE_INTERFACES_NOTE,
            "stale_threshold_degraded_ms": 1000,
            "stale_threshold_stale_ms": 3000,
            "disconnected_timeout_ms": 10000,
            "is_configured": False,
            "is_fallback": True,
            "socket_status": "STANDBY",
            "packets_received": 0,
            "bytes_received": 0,
            "transport_latency_ms": None,
            "connection_state": "DISCONNECTED",
            "connection_stage": "OFFLINE",
            "transport": {},
            "system_network": {"os_platform": platform.system(), "detected_ip": "127.0.0.1"},
        }


@router.post("/api/config/network")
@router.post("/api/network/config")
async def update_network_config(req: NetworkConfigUpdate) -> Dict[str, Any]:
    """Updates network and transport configuration with dynamic socket rebinding."""
    data = req.model_dump(exclude_unset=True)
    if not data:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No configuration fields provided for update",
        )
    if "telemetry_transport" in data and data["telemetry_transport"] is not None:
        if str(data["telemetry_transport"]).strip().upper() != "UDP":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Unsupported link interface '{data['telemetry_transport']}'. Available interfaces in this build: UDP.",
            )
    try:
        prev = get_settings()
        updated = update_settings(**data)
        pipeline = get_pipeline()

        session_fields = (
            "vehicle_source",
            "operation_mode",
            "gcs_bind_host",
            "telemetry_port",
            "drone_ip",
            "drone_port",
            "expected_system_id",
            "expected_component_id",
            "drone_id",
        )
        session_changed = any(getattr(prev, f) != getattr(updated, f) for f in session_fields)

        if updated.vehicle_source != "LOCAL_SIMULATOR" or updated.operation_mode == "HARDWARE":
            from app.services.simulator_service import get_simulator_service
            await get_simulator_service().stop()

        if updated.operation_mode == "HARDWARE" or updated.vehicle_source == "REAL_ARIES":
            if pipeline:
                if pipeline.get_replay_status().get("is_replaying"):
                    await pipeline.stop_replay()
                if getattr(pipeline, "_mock_gnss_enabled", False):
                    pipeline.set_mock_gnss(enabled=False)

        if pipeline:
            pipeline.settings = updated
            pipeline.reliability.settings = updated
            if session_changed and hasattr(pipeline, "reset_vehicle_session"):
                await pipeline.reset_vehicle_session(reason="Connection, source, or vehicle identity changed")

        # Dynamically rebind socket if port, bind host, or target changed
        rebound_stats = {}
        if pipeline and any(k in data for k in ("telemetry_port", "gcs_bind_host", "drone_ip", "drone_port")):
            try:
                rebound_stats = await pipeline.rebind_transport(
                    bind_host=updated.gcs_bind_host,
                    bind_port=updated.telemetry_port,
                    target_host=updated.drone_ip,
                    target_port=updated.drone_port,
                )
            except Exception as rebind_err:
                logger.warning(f"Socket rebind warning (continuing with saved config): {rebind_err}")

        return {
            "status": "updated",
            "config": {
                "gcs_ip": updated.gcs_ip,
                "gcs_bind_host": updated.gcs_bind_host,
                "drone_ip": updated.drone_ip,
                "drone_port": updated.drone_port,
                "subnet_mask": updated.subnet_mask,
                "telemetry_port": updated.telemetry_port,
                "telemetry_transport": updated.telemetry_transport,
                "vehicle_source": updated.vehicle_source,
                "operation_mode": updated.operation_mode,
                "drone_id": updated.drone_id,
                "expected_system_id": updated.expected_system_id,
                "expected_component_id": updated.expected_component_id,
                "telemetry_rate_hz": updated.telemetry_rate_hz,
                "telemetry_message_mix": updated.telemetry_message_mix,
                "json_recovery_enabled": updated.json_recovery_enabled,
                "stale_threshold_degraded_ms": updated.stale_threshold_degraded_ms,
                "stale_threshold_stale_ms": updated.stale_threshold_stale_ms,
                "disconnected_timeout_ms": updated.disconnected_timeout_ms,
            },
            "transport_stats": rebound_stats,
            "connection_stage": pipeline.latest_state.connection_stage if pipeline else "OFFLINE",
            "session_epoch": pipeline.latest_state.session_epoch if pipeline else 0,
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Configuration update failed: {e}", exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Configuration update failed: {str(e)}",
        )


@router.post("/api/config/session/reset")
async def reset_connection_session() -> Dict[str, Any]:
    """Explicitly clears cached vehicle state, readiness, and mission acceptance without starting a simulator."""
    pipeline = get_pipeline()
    if pipeline and hasattr(pipeline, "reset_vehicle_session"):
        await pipeline.reset_vehicle_session(reason="Manual operator session reset")
    return {"status": "reset"}
