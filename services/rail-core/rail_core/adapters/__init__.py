"""Adapters for the rail ingestion pipeline.

Each module here owns one transport and one optional dependency. Importing this
package must stay safe when psycopg or paho-mqtt is not installed.
"""
