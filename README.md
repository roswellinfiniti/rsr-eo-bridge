# rsr-eo-bridge

Tiny HTTPS-to-FTPS relay so the n8n order workflows can reach RSR DirectConnect
EO (n8n's FTP node cannot speak FTPS/TLS). Companion service to the existing
feed `ftps-bridge`; this one handles **orders**: upload EORD, list/download
ECONF / EERR / ESHIP from the account's `eo` directory.

No state, no secrets in code. All config via environment variables (see
`render.yaml`). Callers authenticate with the `x-bridge-key` header.

Endpoints:

- `GET /` - health / cold-start warmup (no auth)
- `GET /eo/probe` - one-time setup helper: shows the directory tree the FTP
  login actually sees, to correct `RSR_EO_DIR_IN` / `RSR_EO_DIR_OUT`
- `GET /eo/list` - files in the outgoing directory
- `GET /eo/download?file=NAME` - `{filename, content}` of one outgoing file
- `POST /eo/upload` - `{filename, content}` written to the incoming directory

Deployed on Render (free plan spins down when idle; the n8n workflows use 90s
timeouts to ride out cold starts - upgrade to Starter if that ever flakes).
