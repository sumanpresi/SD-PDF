"""Rebuild the SD-PDF permanent signing key from one secret passphrase.

The same passphrase always produces exactly the same key and certificate, so every APK the
GitHub build makes is signed identically and installs over the previous one. Nothing secret is
stored in this repo: the passphrase lives only in the repo secret SDPDF_SIGNING_PASSPHRASE
(and wherever its owner wrote it down, which is also the key's backup).

Usage (in the workflow):  SDPDF_SIGNING_PASSPHRASE=... python3 derive_signing_key.py OUT.p12
Prints the keystore password (masked in the workflow log) on stdout.
"""
import datetime
import hashlib
import os
import sys

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.x509.oid import NameOID

P256_ORDER = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551


def main() -> None:
    passphrase = os.environ.get("SDPDF_SIGNING_PASSPHRASE", "")
    if len(passphrase) < 20:
        sys.exit("SDPDF_SIGNING_PASSPHRASE must be at least 20 characters long.")
    out_path = sys.argv[1]

    # Slow, memory-hard stretching so the passphrase cannot be guessed quickly.
    material = hashlib.scrypt(
        passphrase.encode("utf-8"),
        salt=b"sd-pdf android signing key v1",
        n=2**17, r=8, p=1, maxmem=256 * 1024 * 1024, dklen=96,
    )
    scalar = int.from_bytes(material[:48], "big") % (P256_ORDER - 1) + 1
    key = ec.derive_private_key(scalar, ec.SECP256R1())
    store_password = material[48:72].hex()

    name = x509.Name([
        x509.NameAttribute(NameOID.COMMON_NAME, "SD-PDF"),
        x509.NameAttribute(NameOID.ORGANIZATION_NAME, "sumanpresi"),
    ])
    pub_der = key.public_key().public_bytes(
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
    serial = int.from_bytes(hashlib.sha256(pub_der).digest()[:16], "big") | 1
    # Every field is fixed and the signature is deterministic (RFC 6979), so the certificate is
    # byte-for-byte identical on every build.
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(serial)
        .not_valid_before(datetime.datetime(2026, 1, 1, tzinfo=datetime.timezone.utc))
        .not_valid_after(datetime.datetime(2076, 1, 1, tzinfo=datetime.timezone.utc))
        .sign(key, hashes.SHA256(), ecdsa_deterministic=True)
    )

    p12 = pkcs12.serialize_key_and_certificates(
        b"sdpdf", key, cert, None,
        serialization.BestAvailableEncryption(store_password.encode()),
    )
    with open(out_path, "wb") as f:
        f.write(p12)
    print(store_password)


if __name__ == "__main__":
    main()
