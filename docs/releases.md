# Publishing releases

The `Publish to npm` workflow starts when a `v*` tag reaches GitHub.
The workflow uses Trusted Publishing to authenticate with npm through OIDC, a protocol for service identity.
GitHub issues an identity token for the workflow, and npm exchanges it for a short-lived publish credential.

The publish job uses a GitHub-hosted runner, Node 24, and npm 11.
It grants `id-token: write` and disables dependency caching for releases.
The package continues to support the Node versions declared in `package.json`.

## Configure npm

1. Open the [package settings](https://www.npmjs.com/package/bitbucket-mcp-server/access).
2. Open the Trusted publishing section.
3. Add a GitHub Actions publisher with the values below.
4. Allow direct publishing with `npm publish`.
5. Save the connection and complete npm authentication if requested.

| Field | Value |
| --- | --- |
| Organization or user | `WilliamLINWEN` |
| Repository | `bitbucket-mcp` |
| Workflow filename | `publish.yml` |
| Environment name | Leave empty |

The fields are case-sensitive.
The workflow filename excludes the `.github/workflows/` directory.
New connections allow staged publishing by default, so direct publishing requires its own permission.
The first successful publish must occur within two days after connection creation.

## Prepare a release

Use a separate branch from the latest `main` commit.

```bash
git switch main
git pull --ff-only origin main
git switch -c bump-version-X.Y.Z
npm version X.Y.Z --no-git-tag-version
npm run test:run
npm run build
npm audit --package-lock-only
npm pack --dry-run --ignore-scripts
```

Replace `X.Y.Z` with the release version.
Submit `package.json` and `package-lock.json` in a version PR.
Merge the version PR after CI passes.

## Publish and inspect the result

If the version PR is merged, synchronize `main` before reading the version or creating a tag.

```bash
git switch main
git pull --ff-only origin main
node -p "require('./package.json').version"
git rev-parse HEAD origin/main
git tag vX.Y.Z
git push origin vX.Y.Z
```

Make sure that the package version matches the tag without its leading `v`.
Make sure that `HEAD` matches `origin/main`.
The workflow installs dependencies, runs tests, builds the package, and calls `npm publish`.
It uses OIDC authentication without `NPM_TOKEN` or an interactive OTP.

```bash
gh run list --repo WilliamLINWEN/bitbucket-mcp --workflow publish.yml --limit 5
npm view bitbucket-mcp-server version
```

A successful release requires both a successful publish job and the expected version on npm.
After the first successful OIDC publish, revoke unused npm tokens.
Remove the unused GitHub `NPM_TOKEN` secret.
The npm option `Require two-factor authentication and disallow tokens` also permits Trusted Publishing.

## Failed releases

Inspect the failed job before changing the workflow or package.

```bash
gh run view RUN_ID --repo WilliamLINWEN/bitbucket-mcp --log-failed
```

Replace `RUN_ID` with the failed workflow run identifier.
If authentication fails, make sure that the npm connection fields match the repository and workflow exactly.
Make sure that the connection permits `npm publish` and the job grants `id-token: write`.
Trusted Publishing requires npm CLI 11.5.1 or later and Node 22.14.0 or later.

The repository release skill requires a new version after a failed release tag.
Keep the failed tag and prepare the next version after correcting the failure.

Reference: [npm Trusted Publishing documentation](https://docs.npmjs.com/trusted-publishers/).
