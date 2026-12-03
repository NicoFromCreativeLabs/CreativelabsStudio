# Security policy

CreativelabsStudio runs locally: a desktop app (Electron) talking to a backend on `localhost`. It does not upload your images or models anywhere, and it has no accounts.

## Reporting a vulnerability

Please report security problems **privately**, not in a public issue:

1. Open the repository's **Security** tab and choose **Report a vulnerability** (GitHub private vulnerability reporting), or
2. If that is unavailable, open an issue titled "Security contact request" without any details, and a maintainer will reply with a private channel.

Include what you found, how to reproduce it and the version (see `desktop/package.json`). We aim to acknowledge reports within a few days.

## Scope

In scope: the app in `desktop/`, the backend in `backend/app/`, the installer in `installer/` and the Blender add-on in `blender_addon/`.
Out of scope: vulnerabilities in third-party models and libraries (report those upstream), and issues that need physical access to your machine.

The backend listens on `127.0.0.1` only. If you expose it to a network you are on your own.
