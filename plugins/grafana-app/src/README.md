# OpenEgiz App Plugin

The **OpenEgiz App Plugin** serves as the central Grafana operator interface for the [OpenEgiz](https://github.com/openegiz-io/openegiz) industrial digital twin platform, derived from [OpenTwins](https://github.com/ertis-research/opentwins) (Apache-2.0, ERTIS Research Group, University of Malaga).

It connects Grafana directly to **Eclipse Ditto** and the **OpenEgiz Extended API** via Grafana's server-side plugin proxy, providing a unified workspace to manage, compose, and monitor Digital Twins.

## Key Features

- **Digital Twin Management:** Create, view, edit, copy, and delete Twins and Twin Types.
- **Instantiation & Composition:** Instantiate Twins from Twin Types and manage parent/child hierarchies.
- **Connections:** Manage and debug Eclipse Ditto MQTT 5 and custom connections.
- **Policies:** Full CRUD management for Eclipse Ditto access-control Policies.

## Configuration

1. **Connectivity:** Set the **Eclipse Ditto URL** (base URL without `/api/2`) and **Extended API URL** (base URL without `/api`).
2. **Authentication:** Enter **Standard Access** (`ditto`) and **DevOps Access** (`devops`) credentials. Passwords are stored encrypted in Grafana's secure plugin settings.
3. **Apply Changes:** Click **Save Configuration** and verify the **Plugin Enabled** banner appears.

## License & Upstream Attribution

This plugin is licensed under the **Apache License, Version 2.0** (see `LICENSE`).
Derived from [ertis-research/grafana-app-opentwins](https://github.com/ertis-research/grafana-app-opentwins) (v2.0.2), Copyright ERTIS Research Group, University of Malaga.

## Identity Proxy

Per-User OIDC Auth Mode uses the nested `openegiz-identity-datasource`.
Provision it with `oauthPassThru: true`, the Ditto and Extended API base URLs
(`dittoURL` and `extendedURL`), and the `dittoDevopsPassword` secure setting.
Set the app's `authMode` to `oidc` and set `identityDatasourceUid` if the
datasource UID differs from `openegiz-identity`.

The proxy forwards the user's access token by default. The optional
`forwardToken: id` setting requires JWT access and ID tokens with the same
issuer and subject, and a target that accepts ID tokens. Use access tokens with
the Extended API in Per-User OIDC Auth Mode.

Connection administration requires the Grafana Admin role and an unexpired
access token with a configured admin group. The default claim is `groups` and
the default allowed group is `openegiz-admins`. Override these with
`groupsClaim` and `adminGroups`. The Ditto credential used for those routes
defaults to the username `devops` (`dittoDevopsUsername`).
