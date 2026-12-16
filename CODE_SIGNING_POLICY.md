# Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

## What is signed

Only `SimplePdfStepViewer.exe`, attached to this repository's [GitHub releases](https://github.com/patrickky-io/simple-pdf-step-viewer/releases), is signed.

It is built from the source code in this repository by the [GitHub Actions workflow](.github/workflows/release.yml), which runs on GitHub-hosted runners. It is never built on a personal computer. Each signed file corresponds to a tagged release (`v*`).

The exe bundles these unmodified open-source libraries, each under its own license (see [LICENSE](LICENSE)):

- pdf.js
- three.js
- occt-import-js (Open CASCADE)
- the Python runtime packed in by PyInstaller

## Team roles

| Role | Members |
| --- | --- |
| Committers and reviewers | [@patrickky-io](https://github.com/patrickky-io) |
| Approvers | [@patrickky-io](https://github.com/patrickky-io) |

Every signing request is approved by hand in SignPath by an approver. All team members use multi-factor authentication for GitHub and SignPath.

## Privacy policy

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.

In detail, Simple PDF STEP Viewer:

- opens only the files you choose;
- runs a small web server that only this computer can reach (`127.0.0.1`), which serves the app's own files to the app window;
- stores your review marks, notes and settings only in that window's local browser storage on your PC;
- sends nothing to the internet. All libraries and font data are bundled, so the app works fully offline.
