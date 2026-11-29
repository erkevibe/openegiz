#!/usr/bin/env python3
"""Lightweight simulated OPC UA server for the OpenEgiz Industrial Gateway Reference Example.

Exposes three live process variables under namespace index 2:
  - ns=2;s=temperature_c
  - ns=2;s=pressure_bar
  - ns=2;s=flow_m3h

Telegraf's `inputs.opcua` polls these nodes and publishes plain-JSON Telemetry
to `devices/org.openegiz.opcua/pump-01/telemetry` on Mosquitto.
"""

from __future__ import annotations

import asyncio
import logging
import math
import os
import signal

from asyncua import Server, ua

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("opcua-sim")


async def run_server() -> None:
    endpoint = os.environ.get("OPCUA_LISTEN_ENDPOINT", "opc.tcp://0.0.0.0:4840/freeopcua/server/")
    interval = float(os.environ.get("OPCUA_UPDATE_INTERVAL", "1.0"))

    server = Server()
    await server.init()
    server.set_endpoint(endpoint)
    server.set_server_name("OpenEgiz Simulated OPC UA Pump")
    server.set_security_policy([ua.SecurityPolicyType.NoSecurity])

    ns_idx = await server.register_namespace("urn:openegiz:opcua:pump")
    pump_obj = await server.nodes.objects.add_object(ns_idx, "Pump01")

    temp_var = await pump_obj.add_variable(ua.NodeId("temperature_c", ns_idx), "temperature_c", 48.5, ua.VariantType.Double)
    pres_var = await pump_obj.add_variable(ua.NodeId("pressure_bar", ns_idx), "pressure_bar", 4.2, ua.VariantType.Double)
    flow_var = await pump_obj.add_variable(ua.NodeId("flow_m3h", ns_idx), "flow_m3h", 125.0, ua.VariantType.Double)

    stop_event = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop_event.set)
        except NotImplementedError:
            pass

    step = 0
    async with server:
        log.info("OPC UA simulator listening on %s (ns=%d)", endpoint, ns_idx)
        while not stop_event.is_set():
            step += 1
            phase = step * 0.2
            temp = round(48.5 + 3.5 * math.sin(phase), 2)
            pres = round(4.2 + 0.4 * math.cos(phase), 2)
            flow = round(125.0 + 10.0 * math.sin(phase * 0.5), 2)

            await temp_var.write_value(temp)
            await pres_var.write_value(pres)
            await flow_var.write_value(flow)

            try:
                await asyncio.wait_for(stop_event.wait(), timeout=interval)
            except asyncio.TimeoutError:
                pass


if __name__ == "__main__":
    asyncio.run(run_server())
