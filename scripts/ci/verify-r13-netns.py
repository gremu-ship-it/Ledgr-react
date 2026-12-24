#!/usr/bin/env python3
"""Fail-closed proof of loopback-only R13 networking, including DNS denial."""

import errno
import ipaddress
import json
import os
import socket
import struct
import subprocess
import sys
import threading
from pathlib import Path


def blocked(message):
    print(f"BLOCKED: {message}", file=sys.stderr)
    raise SystemExit(2)


def ip_json(*args):
    return json.loads(subprocess.check_output(["ip", "-j", *args], text=True))


def verify_dns_denied():
    nameservers = []
    for line in Path("/etc/resolv.conf").read_text(encoding="utf-8").splitlines():
        line = line.split("#", 1)[0].split(";", 1)[0].strip()
        fields = line.split()
        if fields and fields[0] == "nameserver" and len(fields) >= 2:
            raw_address = fields[1].split("%", 1)[0]
            try:
                address = ipaddress.ip_address(raw_address)
            except ValueError:
                blocked("R13 DNS control found an invalid configured resolver address.")
            family = socket.AF_INET6 if address.version == 6 else socket.AF_INET
            endpoint = (str(address), 53, 0, 0) if family == socket.AF_INET6 else (str(address), 53)
            nameservers.append((family, endpoint))

    if not nameservers:
        blocked("R13 DNS control cannot run because no resolver is configured.")

    query_id = os.urandom(2)
    query_name = "r13-egress-canary.invalid"
    encoded_name = b"".join(bytes((len(part),)) + part.encode("ascii") for part in query_name.split(".")) + b"\x00"
    query = query_id + struct.pack("!HHHHH", 0x0100, 1, 0, 0, 0) + encoded_name + struct.pack("!HH", 1, 1)
    denied_errors = {
        errno.ECONNREFUSED,
        errno.EHOSTDOWN,
        errno.EHOSTUNREACH,
        errno.ENETDOWN,
        errno.ENETUNREACH,
        errno.ETIMEDOUT,
    }

    for family, endpoint in nameservers:
        probe = socket.socket(family, socket.SOCK_DGRAM)
        probe.settimeout(0.75)
        try:
            probe.sendto(query, endpoint)
            try:
                probe.recvfrom(4096)
            except socket.timeout:
                continue
            except OSError as error:
                if error.errno in denied_errors:
                    continue
                blocked("R13 DNS control encountered an unexpected resolver error.")
            blocked("R13 DNS negative control received a response from a configured resolver.")
        except OSError as error:
            if error.errno not in denied_errors:
                blocked("R13 DNS control could not establish that configured resolvers are unreachable.")
        finally:
            probe.close()


def verify(parent_netns):
    current_netns = os.readlink("/proc/self/ns/net")
    if current_netns == parent_netns:
        blocked("R13 network namespace is not distinct from the caller.")

    links = ip_json("link", "show")
    if [link.get("ifname") for link in links] != ["lo"]:
        blocked("R13 namespace has a non-loopback or missing interface.")

    addresses = ip_json("address", "show")
    observed = set()
    for link in addresses:
        if link.get("ifname") != "lo":
            blocked("R13 namespace has an address on a non-loopback interface.")
        for address in link.get("addr_info", []):
            observed.add((address.get("family"), address.get("local"), address.get("prefixlen")))
    expected = {("inet", "127.0.0.1", 8), ("inet6", "::1", 128)}
    if observed != expected:
        blocked("R13 loopback addresses differ from the expected IPv4/IPv6 localhost pair.")

    for family in ("-4", "-6"):
        routes = subprocess.check_output(["ip", family, "route", "show"], text=True).strip()
        if routes:
            blocked(f"R13 namespace has a {family} route outside loopback.")

    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.settimeout(2)
    listener.bind(("127.0.0.1", 0))
    listener.listen(1)
    port = listener.getsockname()[1]
    server_error = []

    def serve_one():
        try:
            connection, _ = listener.accept()
            with connection:
                connection.settimeout(2)
                if connection.recv(8) != b"R13ping":
                    raise RuntimeError("loopback request payload mismatch")
                connection.sendall(b"R13pong")
        except Exception as error:  # surfaced below as a sanitized BLOCKED result
            server_error.append(error)

    thread = threading.Thread(target=serve_one, daemon=True)
    thread.start()
    try:
        client = socket.create_connection(("127.0.0.1", port), timeout=2)
        with client:
            client.sendall(b"R13ping")
            if client.recv(8) != b"R13pong":
                blocked("local TCP loopback positive control failed.")
    finally:
        listener.close()
    thread.join(timeout=2)
    if thread.is_alive() or server_error:
        blocked("local TCP loopback positive control did not complete cleanly.")

    for family, address in (
        (socket.AF_INET, ("203.0.113.1", 443)),
        (socket.AF_INET6, ("2001:db8::1", 443, 0, 0)),
    ):
        probe = socket.socket(family, socket.SOCK_STREAM)
        probe.settimeout(1)
        try:
            result = probe.connect_ex(address)
        finally:
            probe.close()
        if result != errno.ENETUNREACH:
            blocked("external IPv4/IPv6 egress negative control did not fail with ENETUNREACH.")

    verify_dns_denied()
    print(
        f"R13 isolation proof: PASS netns={current_netns}; only lo; IPv4/IPv6 routes empty; "
        "loopback TCP positive control PASS; IPv4/IPv6 egress controls ENETUNREACH; "
        "configured DNS resolvers returned no response."
    )


if __name__ == "__main__":
    if len(sys.argv) != 2:
        blocked("R13 network probe requires the parent network namespace identity.")
    try:
        verify(sys.argv[1])
    except SystemExit:
        raise
    except Exception:
        blocked("R13 network proof raised an unexpected error; isolation is not verified.")
