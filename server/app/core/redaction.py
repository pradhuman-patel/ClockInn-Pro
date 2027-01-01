import re

_sensitive = re.compile(
    r"(?i)\b(?:authorization|cookie|(?:[\w-]+[_-])?(?:password|passwd|secret|otp|pin|token|code)|"
    r"api_key|latitude|longitude|mfa_state|recovery_codes|state|parameters)\b[\"']?\s*[:=]\s*.*"
)
_private = re.compile(
    r"(?i)bearer\s+\S+|eyJ[\w-]+\.[\w-]+\.[\w-]+|[\w.+-]+@[\w.-]+|"
    r"\w+://[^/\s]+:[^/\s]+@|(?<!\d)-?\d{1,3}\.\d{5,}|\b\d{6}\b"
)


def redact(message):
    flat = " ".join(message.splitlines())
    return _private.sub("[private]", _sensitive.sub("[redacted]", flat))
