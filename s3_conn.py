"""S3-CONN: object storage bucket connector (env-configured, optional boto3)."""



from __future__ import annotations



import json

import os

from typing import Any





def _config() -> dict[str, str]:

    return {

        "endpoint": os.environ.get("AUDIOTHECA_S3_ENDPOINT", ""),

        "bucket": os.environ.get("AUDIOTHECA_S3_BUCKET", ""),

        "region": os.environ.get("AUDIOTHECA_S3_REGION", "us-east-1"),

        "prefix": os.environ.get("AUDIOTHECA_S3_PREFIX", ""),

    }





def connect_bucket(*, endpoint: str | None = None, bucket: str | None = None) -> dict[str, Any]:

    cfg = _config()

    endpoint = endpoint or cfg["endpoint"]

    bucket = bucket or cfg["bucket"]

    if not endpoint or not bucket:

        return {

            "endpoint": endpoint,

            "bucket": bucket,

            "connected": False,

            "objects_indexed": 0,

            "mode": "unconfigured",

            "hint": "Set AUDIOTHECA_S3_ENDPOINT and AUDIOTHECA_S3_BUCKET",

        }



    try:

        import boto3  # type: ignore[import-untyped]

    except ImportError:

        return {

            "endpoint": endpoint,

            "bucket": bucket,

            "connected": False,

            "objects_indexed": 0,

            "mode": "boto3_missing",

        }



    client = boto3.client("s3", endpoint_url=endpoint, region_name=cfg["region"])

    prefix = cfg["prefix"]

    # list_objects_v2 returns at most 1000 keys per call; follow the continuation
    # token so the index covers the whole bucket (up to a configurable cap).
    try:
        max_keys = max(1, int(os.environ.get("AUDIOTHECA_S3_MAX_KEYS", "100000")))
    except ValueError:
        max_keys = 100000
    keys: list[str] = []
    token: str | None = None
    truncated = False
    while True:
        kwargs: dict[str, Any] = {"Bucket": bucket, "Prefix": prefix, "MaxKeys": min(1000, max_keys - len(keys))}
        if token:
            kwargs["ContinuationToken"] = token
        response = client.list_objects_v2(**kwargs)
        keys.extend(item["Key"] for item in response.get("Contents") or [] if item.get("Key"))
        token = response.get("NextContinuationToken")
        if not response.get("IsTruncated") or not token:
            break
        if len(keys) >= max_keys:
            truncated = True
            break
    return {
        "endpoint": endpoint,
        "bucket": bucket,
        "connected": True,
        "objects_indexed": len(keys),
        "truncated": truncated,

        "sample_keys": keys[:20],

        "mode": "boto3",

    }





def save_index(keys: list[str], *, output: str) -> dict[str, Any]:

    from pathlib import Path



    target = Path(output)

    target.parent.mkdir(parents=True, exist_ok=True)

    target.write_text(json.dumps({"keys": keys}, indent=2), encoding="utf-8")

    return {"output": str(target), "count": len(keys), "ok": True}


def s3_status() -> dict[str, Any]:
    """Report S3 connector configuration without listing objects."""
    cfg = _config()
    configured = bool(cfg["endpoint"] and cfg["bucket"])
    try:
        import boto3  # type: ignore[import-untyped]

        boto3_available = True
    except ImportError:
        boto3_available = False
    return {
        "endpoint": cfg["endpoint"],
        "bucket": cfg["bucket"],
        "region": cfg["region"],
        "prefix": cfg["prefix"],
        "configured": configured,
        "boto3_available": boto3_available,
        "mode": "boto3" if configured and boto3_available else ("unconfigured" if not configured else "boto3_missing"),
    }

