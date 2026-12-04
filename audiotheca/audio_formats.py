"""Formats accepted for library playback and metadata discovery."""

from types import MappingProxyType

AUDIO_MIME_BY_SUFFIX = MappingProxyType({
    ".wav": "audio/wav",
    ".wave": "audio/wav",
    ".mp3": "audio/mpeg",
    ".flac": "audio/flac",
    ".ogg": "audio/ogg",
    ".opus": "audio/ogg",
    ".aif": "audio/aiff",
    ".aiff": "audio/aiff",
    ".m4a": "audio/mp4",
})
AUDIO_LIBRARY_EXTS = frozenset(AUDIO_MIME_BY_SUFFIX)
