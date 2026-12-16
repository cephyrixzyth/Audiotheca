# Audiotheca in Unraid Community Applications

The Community Applications (CA) template lives in the shared templates repo, next to Oneirodex:

- Repo: https://github.com/cephyrixzyth/unraid-templates (already listed in CA as "Cephyrix Zyth's Repository")
- Template: `audiotheca/audiotheca.xml`
- Icon: `audiotheca/icon.png`
- Raw template URL: https://raw.githubusercontent.com/cephyrixzyth/unraid-templates/main/audiotheca/audiotheca.xml

Because that repo is already in CA, a template merged to its `main` branch is picked up on CA's next feed refresh. No new submission is needed.

## Requirements

- **The image must be public.** CA users pull anonymously. Package settings: https://github.com/users/cephyrixzyth/packages/container/audiotheca/settings → Danger Zone → Change visibility → Public. The repo being public does not make the package public.
  Check: `docker logout ghcr.io; docker pull ghcr.io/cephyrixzyth/audiotheca:latest`.
- The template uses `ghcr.io/cephyrixzyth/audiotheca:latest`. `.github/workflows/docker-publish.yml` moves `latest` on every `v*` tag, so releases reach CA users through Unraid's normal update check with no template change.

## Docker Hub mirror

The Docker Hub mirror of the all-in-one image is `docker.io/cephyrixzyth/audiotheca`. It copies the versioned GHCR image and verifies the manifest digest. The mirror advances `latest` when the copied image is also current on GHCR. The Community Applications template pulls from GHCR. The mirror also sets the Docker Hub short description and overview from `deploy/dockerhub/README.md`, so edit that file to change what Docker Hub shows.

Configure the repository variable `DOCKERHUB_USERNAME` and add `DOCKERHUB_TOKEN` as a secret in the `DOCKERHUB` GitHub Actions environment. The token needs Read, Write & Delete scope (Write is enough for the images, but Docker Hub only accepts description updates from a Read, Write & Delete token). Create the `audiotheca` repository on Docker Hub first if it does not exist yet. To retry after configuring access, run **Docker Hub Mirror** from the default branch and provide the published release tag.

## Changing the template

Edit `audiotheca/audiotheca.xml` in the templates repo through a PR. `my-audiotheca.xml` in this folder stays as the self-build template (local image `audiotheca/unraid:latest`).

Reference: https://ca.unraid.net/submit/help
