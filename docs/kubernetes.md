# Kubernetes with Helm

Use Helm v3.8 or later, `kubectl`, and a Kubernetes cluster with a default StorageClass or explicitly configured storage classes. The chart creates single-replica services for Linux `amd64` and `arm64` clusters, including k3s and kind. Set the namespace and release name independently of each other.

## Install from GHCR

Check out the same OpenEgiz tag to get the example values and smoke script. Choose a namespace and set values for the credentials.

```bash
git switch --detach v2.0.0
version=2.0.0
chart=oci://ghcr.io/openegiz-io/charts/openegiz

mkdir -p ~/openegiz-deploy
cp charts/openegiz/secrets.values.yaml.example ~/openegiz-deploy/secrets.values.yaml
chmod 600 ~/openegiz-deploy/secrets.values.yaml
```

Replace the placeholders in your copy with strong, distinct values before installing. Generate values with `openssl rand -hex 24`. For Grafana the admin username is `admin`. TimescaleDB uses the `postgres` superuser for init, plus the `openegiz_writer` and `openegiz_reader` roles. Ditto uses `ditto` for the API and `devops` for platform initialization.

```bash
helm upgrade --install plant "$chart" --version "$version" \
  --namespace twins --create-namespace \
  -f ~/openegiz-deploy/secrets.values.yaml --wait --timeout 15m
```

The default chart uses ClusterIP Services and anonymous MQTT. Use the port-forward commands printed by Helm to access it locally. You can also retrieve them with `helm get notes plant -n twins`.

## Production Profile

Create a namespace and supply a Secret managed outside Helm, for example with an external secrets controller. The Secret belongs in the release namespace and uses the keys below.

- `ditto-password`, `ditto-devops-password`, `grafana-admin-password`, `timescaledb-password`, `telemetry-writer-password`, and `telemetry-reader-password`.
- `mqtt-username` and `mqtt-password` when enabling MQTT authentication.
- `extended-api-auth-token` when enforcing a shared secret for the Extended API. See the [authentication guide](security.md#extended-api-authentication).

Apply [`values-prod.yaml`](../charts/openegiz/values-prod.yaml) for authenticated MQTT, larger PVC requests, and TLS Ingress. With Ingress enabled, create or arrange issuance of a TLS Secret for all three hostnames in the release namespace. Point DNS to your Ingress controller and replace the example hostnames and class below. For separate certificates, clear `ingress.tls.secretName` and supply the three per-host Secret names instead.

```bash
helm upgrade --install plant "$chart" --version "$version" \
  --namespace twins --create-namespace \
  -f charts/openegiz/values-prod.yaml \
  --set credentials.existingSecret=plant-credentials \
  --set ingress.className=nginx \
  --set ingress.hosts.grafana=grafana.example.com \
  --set ingress.hosts.ditto=ditto.example.com \
  --set ingress.hosts.sceneServer=scenes.example.com \
  --set ingress.tls.secretName=plant-tls \
  --wait --timeout 15m
```

Grafana uses its own hostname, Ditto serves `/api/2` and `/ws/2` on its hostname, and the 3D Scene server serves `/build/<filename>` on its hostname. For an internal deployment without an Ingress controller, use the same Production values with `--set ingress.enabled=false` and forward the required ports. MQTT stays on a separate ClusterIP Service. For an external MQTT client, provide a dedicated TLS gateway or private network access.

## Per-User OIDC Auth Mode

Enable OIDC with the Production Profile. Put the Grafana OAuth client secret
in the release namespace under the key `oidc-client-secret`. Set
`oidc.existingSecret` to that Secret's name. You can use the same Secret as
`credentials.existingSecret`.

Add these values to the Production Profile install command:

```bash
--set oidc.enabled=true \
--set oidc.issuer=https://idp.example.com/realms/openegiz \
--set oidc.clientId=openegiz-grafana \
--set oidc.audience=openegiz-grafana \
--set oidc.existingSecret=plant-oidc
```

Register the Grafana callback at `/login/generic_oauth` on its public URL. The
chart derives this URL from the Grafana Ingress or takes `grafana.rootUrl` when
set. Configure `oidc.authUrl`, `oidc.tokenUrl`, and `oidc.apiUrl` for providers
that use endpoints other than Keycloak's. The Extended API requires the
configured audience in the access token. Ditto uses the token's `groups`
claim in its Policy subjects. The default Policies use the group names in
[ADR-0010](adr/0010-per-user-oidc-and-ditto-policy-enforcement.md).

For local testing and CI, set `oidc.keycloak.enabled=true` and
`oidc.dittoProtocol=http`. The issuer defaults to the Keycloak Service URL
inside the cluster. Also add `keycloak-admin-password`,
`oidc-admin-user-password`, `oidc-alice-password`, and `oidc-bob-password` to
the OIDC Secret. Keycloak imports its realm into an ephemeral database when
the pod starts. For browser access via Ingress, set `ingress.hosts.keycloak`
and `oidc.keycloak.publicUrl` to the corresponding public HTTPS URL, use
`oidc.dittoProtocol=https`, and provide a certificate for that host. The same
issuer URL must be reachable by browsers and workloads in the cluster.

Run the Reference IdP Policy smoke test after installation with
`OIDC=1 RELEASE_NAME=plant NAMESPACE=twins bash scripts/helm-smoke.sh`. It
requires `jq`, read access to the OIDC Secret, and permission to exec into
the gateway pod.

## Verify and operate

```bash
make status RELEASE_NAME=plant NAMESPACE=twins
make endpoints RELEASE_NAME=plant NAMESPACE=twins
make helm-smoke RELEASE_NAME=plant NAMESPACE=twins SECRET_NAME=plant-credentials
```

Omit `SECRET_NAME` when Helm creates the Secret. The smoke test forwards local ports, sends Telemetry, checks Ditto, TimescaleDB, and Grafana proxy responses, and verifies persistence after restarting the TimescaleDB and 3D Scene pods. The invoking Kubernetes identity needs access to the release Secret, pod port forwarding, and permission to delete those pods and watch the TimescaleDB StatefulSet. See the [3D Scene guide](3d-scenes.md) for uploads.

For source work, use `charts/openegiz` as the chart path, or run `make install` with `RELEASE_NAME`, `NAMESPACE`, and either `SECRETS_FILE` or `EXISTING_SECRET`. Source-based CI loads local images and sets `extendedApi.image.tag` and `grafana.pluginsImage.tag` to their local tag.

## Upgrade an existing v2 release

Back up the datasets and credentials. Check out the new tag and run `helm upgrade` for the same release and namespace, passing the new `--version` and your values again. The chart uses its app version for both first-party images. Remove explicit image tag overrides if you want the new chart to select them. Reapply your original Secret reference. Review storage sizes and classes separately because Kubernetes restricts changes to StatefulSet volume claim templates.

Review `helm history plant -n twins` and run the smoke test after upgrading. `helm rollback` can restore an earlier chart revision. If a component changed its on-disk format, follow its recovery procedure using the backup. For v1, use the [migration guide](../MIGRATION.md).
