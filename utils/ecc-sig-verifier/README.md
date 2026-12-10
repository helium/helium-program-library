# ecc-sig-verifier

Rust (Rocket) HTTP server that verifies Helium ECC (the hardware security module baked into every hotspot) signatures on transactions before co-signing them. Used by the issuance flow to prove a hotspot's on-device key really authorised the onboarding transaction.

Exposes a `/health` endpoint and signature-verification endpoints consumed by [`helium-entity-manager`](../../programs/helium-entity-manager) issuance flows.

## Configuration

| Variable | Default | Use |
| --- | --- | --- |
| `ANCHOR_WALLET` | `keypair.json` | Path of the verifier keypair. |
| `EXTRA_LOOKUP_TABLES` | unset | Comma-separated lookup tables to accept besides the two mainnet common tables. A data-only issue may load the HNT dao from entry 28 of any of them. Set it only where clients use another table, such as devnet (`FnqYkQ6ZKnVKdkvYCGsEeiP5qgGqVbcFUkGduy2ta4gA`). An invalid key stops the server at start. |

## Deployments

Image: `public.ecr.aws/v0j6k5v6/ecc-verifier`

| Cluster / env | Manifest |
| --- | --- |
| web-cluster / prod | [manifests/web-cluster/prod/helium/ecc-verifier.yaml](https://github.com/helium/helium-foundation-k8s/blob/master/manifests/web-cluster/prod/helium/ecc-verifier.yaml) |
| web-cluster / sdlc | [manifests/web-cluster/sdlc/helium/ecc-verifier.yaml](https://github.com/helium/helium-foundation-k8s/blob/master/manifests/web-cluster/sdlc/helium/ecc-verifier.yaml) |

Image release: push a `docker-web-ecc-verifier-<version>` tag by hand (see [repo README](../../README.md#deploying-docker-services)). The service deploy (the k8s bump) stays manual.

For generating test signatures locally, see [`../generate-test-gateway-txn`](../generate-test-gateway-txn).
