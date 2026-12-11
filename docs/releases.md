# Publishing releases

The `Publish to npm` workflow starts when a `v*` tag reaches GitHub.
The workflow uses Trusted Publishing to authenticate with npm through OIDC, a protocol for service identity.
GitHub issues an identity token for the workflow, and npm exchanges it for a short-lived publish credential.

The publish job uses a GitHub-hosted runner, Node 24, and npm 11.
It grants `id-token: write` and disables dependency caching for releases.
The package continues to support the Node versions declared in `package.json`.

## Configure npm once

Use the existing Trusted Publisher connection for later releases.
Create a new connection only when the package has no matching connection.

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
```

Make sure that the package version matches the tag without its leading `v`.
Make sure that `HEAD` matches `origin/main`.
Make sure that `vX.Y.Z` does not already exist before creating the tag.

```bash
git tag --list vX.Y.Z
git ls-remote --tags origin refs/tags/vX.Y.Z
```

If either command returns the tag, inspect the existing release instead of creating another tag.
If both commands return no tag, create and push it.

```bash
git tag vX.Y.Z
git push origin vX.Y.Z
```

The workflow installs dependencies, runs tests, builds the package, and calls `npm publish`.
It uses OIDC authentication without `NPM_TOKEN` or an interactive OTP.

```bash
git rev-parse 'vX.Y.Z^{commit}'
gh run list --repo WilliamLINWEN/bitbucket-mcp --workflow publish.yml --limit 10 --json databaseId,headBranch,headSha,status,conclusion,url
```

Select the run whose `headBranch` matches the tag and whose `headSha` matches the tag commit.
Use its `databaseId` as `RUN_ID` in the commands below.

```bash
gh run watch RUN_ID --repo WilliamLINWEN/bitbucket-mcp --exit-status
gh run view RUN_ID --repo WilliamLINWEN/bitbucket-mcp --json status,conclusion,attempt,headBranch,headSha,url
npm view bitbucket-mcp-server@X.Y.Z version dist.attestations --registry=https://registry.npmjs.org --prefer-online --json
npm view bitbucket-mcp-server dist-tags --registry=https://registry.npmjs.org --prefer-online --json
```

A successful release requires a successful publish attempt and the exact package version on the official npm registry.
For this public package, also make sure that npm exposes its provenance attestation, a signed statement of build origin.
The workflow publishes with the `latest` tag by default.

### Delayed registry metadata

Registry metadata can lag behind a successful publish job.
If the job succeeds but npm reports an older version or a 404, inspect the successful publish log.
Look for `+ bitbucket-mcp-server@X.Y.Z` and the provenance log entry.
Repeat the registry queries above after a short wait.
Do not rerun a successful publish job because metadata still shows the previous release.

For additional evidence, inspect the published tarball and its registry metadata.

```bash
curl --fail --head https://registry.npmjs.org/bitbucket-mcp-server/-/bitbucket-mcp-server-X.Y.Z.tgz
curl --fail https://registry.npmjs.org/bitbucket-mcp-server/X.Y.Z
```

If you download the tarball, make sure that its package version and hash match the successful publish log.
An HTTP 200 alone does not establish that the response contains the expected package.
Wait for the exact registry version and attestation before reporting complete verification.

### Retire unused tokens

After the first successful OIDC publish, revoke unused npm tokens.
Remove the unused GitHub `NPM_TOKEN` secret.
The npm option `Require two-factor authentication and disallow tokens` also permits Trusted Publishing.

## Failed releases

Inspect the failed job before changing the workflow or package.

```bash
gh run view RUN_ID --repo WilliamLINWEN/bitbucket-mcp --json status,conclusion,attempt,headBranch,headSha,url
gh run view RUN_ID --repo WilliamLINWEN/bitbucket-mcp --attempt ATTEMPT --log-failed
npm view bitbucket-mcp-server@X.Y.Z version dist.attestations --registry=https://registry.npmjs.org --prefer-online --json
```

Replace `RUN_ID` with the failed workflow run identifier and `ATTEMPT` with its attempt number.
Read the error code, its `cause`, and any HTTP status before selecting a recovery action.
If npm already exposes the version, inspect its provenance and dist-tag instead of publishing it again.
If registry metadata is uncertain after a successful job, follow the delayed metadata procedure above.

### Authentication failures

If authentication fails, make sure that the npm connection fields match the repository and workflow exactly.
Make sure that the connection permits `npm publish` and the job grants `id-token: write`.
Trusted Publishing requires npm CLI 11.5.1 or later and Node 22.14.0 or later.

### Temporary service failures

`TLOG_CREATE_ENTRY_ERROR` with a 5xx cause indicates a failed request to the transparency log.
The status alone does not identify the service-side cause.
Inspect the [Sigstore status page](https://status.sigstore.dev/) for a matching incident.
Keep provenance enabled.

If the service recovers or recommends retries, retry the original failed job after the version existence check above.
Keep the original tag and commit unchanged.

```bash
gh run rerun RUN_ID --repo WilliamLINWEN/bitbucket-mcp --failed
gh run watch RUN_ID --repo WilliamLINWEN/bitbucket-mcp --exit-status
gh run view RUN_ID --repo WilliamLINWEN/bitbucket-mcp --json status,conclusion,attempt,headBranch,headSha,url
```

Inspect the new attempt's result and repeat the registry and provenance queries after success.
A temporary 5xx failure does not require a new package version.
If the same error persists, wait for service recovery instead of repeatedly creating versions or jobs.

### Conflicts and content changes

For HTTP 409, identify whether the conflict comes from npm or the transparency log.
A 409 alone does not establish that npm published the package.
Inspect the exact registry version and the full error before selecting a recovery action.

If package contents, dependencies, or the publish workflow need changes, prepare a new version PR and a new tag.
Keep failed tags as records of their original commits.
Never move, overwrite, or delete an existing release tag to replace its contents.

### Successful recovery example

The `v3.3.2` release initially failed with a transparency log HTTP 500.
Its third attempt succeeded with the same tag and commit while provenance remained enabled.
The official registry then exposed version `3.3.2` and its SLSA provenance attestation.

Evidence: [v3.3.2 publish attempt 3](https://github.com/WilliamLINWEN/bitbucket-mcp/actions/runs/48759523809/attempts/3).

Reference: [npm Trusted Publishing documentation](https://docs.npmjs.com/trusted-publishers/).
