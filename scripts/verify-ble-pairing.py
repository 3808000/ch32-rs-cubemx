#!/usr/bin/env python3
"""Pair a CH582M test peripheral and verify the BlueZ bond."""

import argparse
import re
import time

from gi.repository import Gio, GLib


BLUEZ = "org.bluez"
DEVICE = f"{BLUEZ}.Device1"
AGENT_MANAGER = f"{BLUEZ}.AgentManager1"
AGENT = "/org/bluez/cubemx_m19_test_agent"
AGENT_XML = """
<node><interface name="org.bluez.Agent1">
  <method name="Release"/>
  <method name="Cancel"/>
  <method name="RequestAuthorization"><arg type="o" direction="in"/></method>
  <method name="RequestConfirmation">
    <arg type="o" direction="in"/><arg type="u" direction="in"/>
  </method>
  <method name="AuthorizeService">
    <arg type="o" direction="in"/><arg type="s" direction="in"/>
  </method>
</interface></node>
"""


def call(bus, path, interface, method, parameters=None, timeout=8000):
    return bus.call_sync(BLUEZ, path, interface, method, parameters, None,
                         Gio.DBusCallFlags.NONE, timeout, None)


def properties(bus, device):
    reply = call(bus, device, "org.freedesktop.DBus.Properties", "GetAll",
                 GLib.Variant("(s)", (DEVICE,)))
    return reply.unpack()[0]


def pair(bus, device, connect_first):
    def authorize(_bus, _sender, _path, _interface, method, parameters, invocation):
        if method in ("Release", "Cancel") or parameters.unpack()[0] == device:
            invocation.return_value(None)
        else:
            invocation.return_dbus_error(f"{BLUEZ}.Error.Rejected", "Outside this test")

    loop = GLib.MainLoop()
    errors = []

    def finish(source, result):
        try:
            source.call_finish(result)
        except GLib.Error as error:
            errors.append(error)
        finally:
            loop.quit()

    node = Gio.DBusNodeInfo.new_for_xml(AGENT_XML)
    registration = bus.register_object(AGENT, node.interfaces[0], authorize)
    try:
        call(bus, "/org/bluez", AGENT_MANAGER, "RegisterAgent",
             GLib.Variant("(os)", (AGENT, "NoInputNoOutput")))
        try:
            print("BlueZ test agent registered with NoInputNoOutput", flush=True)
            if connect_first:
                call(bus, device, DEVICE, "Connect", timeout=12000)
                time.sleep(1)

            bus.call(BLUEZ, device, DEVICE, "Pair", None, None,
                     Gio.DBusCallFlags.NONE, 30000, None, finish)
            loop.run()
            if errors:
                raise errors[0]
        finally:
            call(bus, "/org/bluez", AGENT_MANAGER, "UnregisterAgent",
                 GLib.Variant("(o)", (AGENT,)))
    finally:
        bus.unregister_object(registration)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("address", type=str.upper, help="Address of the scanned test peripheral")
    parser.add_argument("--adapter", default="hci0", help="BlueZ adapter name")
    parser.add_argument("--connect-first", action="store_true",
                        help="Connect before pairing to allow the link parameters to update")
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9A-F]{2}(?::[0-9A-F]{2}){5}", args.address):
        parser.error("address must have six hexadecimal octets")
    if not re.fullmatch(r"hci[0-9]+", args.adapter):
        parser.error("adapter must be a BlueZ adapter name such as hci0")

    bus = Gio.bus_get_sync(Gio.BusType.SYSTEM, None)
    device = f"/org/bluez/{args.adapter}/dev_{args.address.replace(':', '_')}"
    try:
        current = properties(bus, device)
        if current.get("Paired") or current.get("Bonded"):
            raise SystemExit("The test peripheral already has a bond")
        pair(bus, device, args.connect_first)
        current = properties(bus, device)
    except GLib.Error as error:
        raise SystemExit(str(error)) from error

    if not current.get("Paired") or not current.get("Bonded"):
        raise SystemExit("BlueZ did not report both pairing and bonding")
    print("BlueZ paired and bonded", flush=True)


if __name__ == "__main__":
    main()
