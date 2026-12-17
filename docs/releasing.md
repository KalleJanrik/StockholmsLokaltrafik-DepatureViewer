# Releasing

Versions follow [semver](https://semver.org): `MAJOR.MINOR.PATCH`.

- **Patch** (`1.0.1`): bug fixes only.
- **Minor** (`1.1.0`): new features; existing URLs and config keep working.
- **Major** (`2.0.0`): something you must change on the HA host or in saved
  view URLs (renamed env vars, changed URL parameters, removed pages).

## Cut a release

From an up-to-date `main` with a clean working tree:

```sh
npm version minor          # or patch / major: bumps package.json, commits, tags v1.1.0
git push --follow-tags     # pushes the commit and the tag
```

The tag starts the **Publish Docker image** workflow, which:

1. Checks the tag matches the version in `package.json`.
2. Builds amd64 + arm64 images tagged `1.1.0`, `1.1`, `1` and `latest`.
3. Creates a GitHub release with notes generated from the merged PRs.

Then update `image:` in the HA host's `docker-compose.yml` to the new version
(see [home-assistant.md](home-assistant.md#5-update-or-roll-back)).

If `main` ever gets branch protection, run `npm version --no-git-tag-version`
on a branch, merge its PR, then tag the merge commit:

```sh
git checkout main && git pull
git tag v1.1.0 && git push origin v1.1.0
```

## Between releases

Every merge to `main` publishes a preview image tagged `main` and
`sha-<commit>`. It never moves `latest` or a version tag, so the HA host only
changes when you change its pinned version.
