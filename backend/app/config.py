"""VEGAPilot GCS Configuration Module
Centralized, validated configuration reading from environment and supporting runtime updates.
"""
from ipaddress import IPv4Address
from pathlib import Path
from typing import Literal, Optional
from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

VehicleSource = Literal["LOCAL_SIMULATOR", "REMOTE_SIMULATOR", "REAL_ARIES"]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore"
    )

    # Network Bindings (Local bind vs Remote destination/bridge are kept separate)
    gcs_bind_host: str = Field(default="0.0.0.0", description="Local IP host interface to bind UDP listener")
    gcs_ip: str = Field(default="192.168.50.20", description="GCS laptop static IP on mission Wi-Fi")
    drone_ip: str = Field(default="192.168.50.10", description="Remote vehicle / simulator / LoRa bridge destination IP")
    drone_port: int = Field(default=14550, ge=1024, le=65535, description="Remote vehicle / simulator / LoRa bridge destination UDP port")
    subnet_mask: str = Field(default="255.255.255.0", description="Local subnet mask")

    # Telemetry Transport (telemetry_port = local bind UDP port)
    telemetry_transport: str = Field(default="UDP")
    telemetry_port: int = Field(default=14550, ge=1024, le=65535, description="Local GCS UDP bind port")

    # Web & WebSocket Server
    websocket_host: str = Field(default="127.0.0.1")
    websocket_port: int = Field(default=8080, ge=1024, le=65535)

    # Database
    database_url: str = Field(default="sqlite+aiosqlite:///./data/vegapilot.db")

    # Explicit Vehicle Source Profile & Operating Mode
    vehicle_source: VehicleSource = Field(default="LOCAL_SIMULATOR")
    operation_mode: Literal["DEMO", "SIMULATOR", "HARDWARE"] = Field(default="SIMULATOR")
    drone_id: str = Field(default="VEGAPilot-01")
    expected_system_id: int = Field(default=1, ge=1, le=255, description="Expected MAVLink source system ID")
    expected_component_id: int = Field(default=1, ge=1, le=255, description="Expected MAVLink source component ID")

    # Configurable Link Rate / Mix / Recovery Policy (not LoRa-tested until measured)
    telemetry_rate_hz: float = Field(default=10.0, gt=0.0, le=50.0)
    telemetry_message_mix: Literal["FULL", "LORA_COMPACT"] = Field(default="FULL")
    json_recovery_enabled: bool = Field(default=True, description="Allow JSON recovery frames when both endpoints support it (never sent in REAL_ARIES)")

    # Latency and Staleness Thresholds (milliseconds - Section 12: LIVE <1s, DEGRADED 1-3s, STALE 3-10s, DISCONNECTED >10s)
    stale_threshold_degraded_ms: int = Field(default=1000, description="Threshold for DEGRADED state")
    stale_threshold_stale_ms: int = Field(default=3000, description="Threshold for STALE state")
    disconnected_timeout_ms: int = Field(default=10000, description="Threshold for DISCONNECTED state")

    # Offline Satellite Map Imagery & Sovereign Boundary
    satellite_mbtiles_path: str = Field(default="data/satellite.mbtiles", description="Path to local MBTiles SQLite database")
    satellite_tiles_dir: str = Field(default="data/tiles", description="Path to local XYZ tile directory")
    soi_boundary_path: str = Field(default="data/assets/map/india_boundary_soi.geojson", description="Path to Survey of India sovereign boundary GeoJSON")

    # Tactical & External Map Tile Authentication
    carto_api_key: Optional[str] = Field(default=None, description="Carto Basemaps API key for authenticated online Dark Ops tiles")
    vite_carto_api_key: Optional[str] = Field(default=None, description="Vite Carto Basemaps API key")

    @field_validator("gcs_ip", "drone_ip")
    @classmethod
    def validate_ip(cls, v: str) -> str:
        if v == "localhost":
            return v
        try:
            IPv4Address(v)
            return v
        except ValueError:
            raise ValueError(f"Invalid IPv4 address: {v}")

    @field_validator("gcs_bind_host")
    @classmethod
    def validate_bind_host(cls, v: str) -> str:
        if v in ("0.0.0.0", "127.0.0.1", "localhost"):
            return v
        try:
            IPv4Address(v)
            return v
        except ValueError:
            raise ValueError(f"Invalid bind host: {v}")

    @field_validator("telemetry_transport")
    @classmethod
    def normalize_transport(cls, v: str) -> str:
        norm = v.strip().upper()
        if norm != "UDP":
            raise ValueError(f"Unsupported telemetry_transport '{v}'. Supported interfaces in this build: UDP")
        return norm


# Global settings singleton
settings = Settings()


def get_settings() -> Settings:
    return settings


def update_settings(**kwargs) -> Settings:
    """Safely update configuration at runtime (e.g. via Settings page)."""
    global settings
    new_data = settings.model_dump()
    has_source = "vehicle_source" in kwargs and kwargs["vehicle_source"] is not None
    has_mode = "operation_mode" in kwargs and kwargs["operation_mode"] is not None

    new_data.update(kwargs)

    # Keep vehicle_source and operation_mode consistent
    if has_source and not has_mode:
        src = new_data["vehicle_source"]
        new_data["operation_mode"] = "HARDWARE" if src == "REAL_ARIES" else "SIMULATOR"
    elif has_mode and not has_source:
        mode = new_data["operation_mode"]
        if mode == "HARDWARE":
            new_data["vehicle_source"] = "REAL_ARIES"
        elif mode == "SIMULATOR" and new_data.get("vehicle_source") == "REAL_ARIES":
            new_data["vehicle_source"] = "LOCAL_SIMULATOR"

    new_settings = Settings(**new_data)
    settings = new_settings
    return settings
