# Signing releases with SignPath (maintainer notes)

Releases are built by GitHub Actions ([`.github/workflows/release.yml`](../.github/workflows/release.yml)).
Until SignPath is set up, the workflow still publishes the exe, just unsigned.

## One-time setup

1. **Turn on two-factor authentication** on GitHub (Settings → Password and authentication).
2. **Apply** for free open-source signing at <https://signpath.org/apply>:
   - Repository: `https://github.com/patrickky-io/simple-pdf-step-viewer`
   - License: MIT
   - Build system: GitHub Actions
   - Code signing policy: `https://github.com/patrickky-io/simple-pdf-step-viewer/blob/main/CODE_SIGNING_POLICY.md`
3. When SignPath approves the project, they create your organization on <https://app.signpath.io>. Then:
   1. **Turn on MFA** for your SignPath account.
   2. **Connect GitHub:** under *Trusted Build Systems*, link the predefined GitHub.com build system.
   3. **Create the project:** create (or check) a project with the slug `simple-pdf-step-viewer`. Link it to this repository, and enable *GitHub.com* as its trusted build system.
   4. **Artifact configuration:** in the project, add one with the slug `initial`, using the contents of [`.signpath/artifact-configuration.xml`](../.signpath/artifact-configuration.xml).
   5. **Signing policy:** create one with the slug `release-signing`. Use the Foundation's certificate, put yourself as approver, and allow only the GitHub.com build system.
   6. **API token:** create one for your user (or a CI user) with the *Submitter* role on the project.
4. **Add the SignPath settings on GitHub.** Go to the repository → Settings → Secrets and variables → Actions, and add:
   - Secret `SIGNPATH_API_TOKEN`: the API token from step 3.6.
   - Variable `SIGNPATH_ORGANIZATION_ID`: the organization ID from SignPath → Settings.

## Making a release

```bat
git tag -a v1.2.0 -m "Simple PDF STEP Viewer 1.2.0"
git push origin v1.2.0
```

The workflow then runs these steps:

1. Builds the exe and checks that it starts.
2. Sends the exe to SignPath. You get an e-mail and approve the signing request in SignPath.
3. Publishes `SimplePdfStepViewer.exe` and its SHA-256 checksum on the GitHub release for that tag.

The exe's version comes from the tag.

Signing doesn't stop the SmartScreen warning at once. The warning goes away as the signed exe gets downloads (reputation).
