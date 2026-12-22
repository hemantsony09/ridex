# ridex-content

The content of goridex.in: `blog/*.md`, `seo/*.json`, `robots.json`, `uploads/`. Edit it at
https://admin.goridex.in. Every change to `main` is built, checked and published by
`.github/workflows/publish.yml`; if a check fails, the live website stays as it was.

## Creating the repository (once)

Create an empty **private** repository `lakhansoni126/ridex-content` on GitHub (no README), then
from the `ridex` checkout, in Git Bash:

```bash
cp -r website/content-repo ../ridex-content
cd ../ridex-content
git init -b main
git add -A
git commit -m "Seed website content"
git remote add origin https://github.com/lakhansoni126/ridex-content.git
git push -u origin main
```

Pushing a workflow file needs a login with the "workflow" permission. The first run fails until
the secrets are set; run it again from the Actions tab.

## Secrets (Settings, Secrets and variables, Actions)

| Name | Value |
|---|---|
| `DEPLOY_SSH_KEY` | private half of the publishing key |
| `DEPLOY_KNOWN_HOSTS` | the line `setup.sh` prints at the end |
| `RIDEX_READ_KEY` | only if `ridex` is private: private half of a read-only deploy key added to `ridex` |

## Signing in to the editor

Create a fine-grained personal access token (GitHub, Settings, Developer settings) with access to
**only** `ridex-content` and the repository permission **Contents: Read and write**. Give it an
expiry date. Open the editor and choose "Sign In Using Access Token".
