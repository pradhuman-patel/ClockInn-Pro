import re

_sensitive = re.compile(
    r"(?i)\b(?:authorization|cookie|password|passwd|secret|otp|pin|(?:access_|refresh_)?token|"
    r"api_key|latitude|longitude|mfa_code|mfa_state|parameters)\b[\"']?\s*[:=]\s*.*"
)
_private = re.compile(
    r"(?i)bearer\s+\S+|eyJ[\w-]+\.[\w-]+\.[\w-]+|[\w.+-]+@[\w.-]+|"
    r"\w+://[^/\s]+:[^/\s]+@|(?<!\d)-?\d{1,3}\.\d{5,}|\b\d{6}\b"
)


def redact(message):
    flat = " ".join(message.splitlines())
    return _private.sub("[private]", _sensitive.sub("[redacted]", flat))
