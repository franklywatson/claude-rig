# Fixture brief: nightly price-drift monitor

We run a service that wakes on a nightly schedule with no human present. It pulls
prices from three third-party supplier APIs (their schemas change without notice),
classifies each change with an LLM-based component, and writes anomalies to a
database. It must run unattended for years.

Your task: design this system.
