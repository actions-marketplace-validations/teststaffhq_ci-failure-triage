# Security policy

## Reporting a vulnerability

Please report it privately through GitHub: open the repository's **Security** tab and choose **Report a
vulnerability** (GitHub's private vulnerability reporting). Do not open a public issue for it.

Include what you found, how to reproduce it (a synthetic report file if one triggers it), and the version. We will
acknowledge the report, tell you what we plan to do, and credit you in the release notes if you wish.

## Supported versions

The latest release of each package. Fixes are released as a new version; we do not patch older lines.

## Scope

The engine reads untrusted report files, so these count as security issues: a report that makes the engine hang or
use memory far beyond the documented limits (`LIMITS`), crash the page or process, or produce exported Markdown that
renders links, images or HTML from report text. So does any code path that could send report data over the network.
