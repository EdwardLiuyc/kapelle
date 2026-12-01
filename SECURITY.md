# Security policy

## Report a vulnerability

Do not open a public issue for a security problem. Report it in private through
GitHub's private vulnerability reporting:

<https://github.com/EdwardLiuyc/kapelle/security/advisories/new>

Say what you found, the version (`kapelle --version`), and the steps that show it.
You get a reply on the advisory.

## Supported versions

Only the latest published release gets fixes.

## Scope

kapelle starts coding agents and decides what they may ask for. Its policy is a filter,
not a sandbox: an agent that edits files through its own shell is outside kapelle's
reach. A report that kapelle let a request through that its mode should refuse, or that
its path guard let a write leave the workspace, is in scope. A report that an agent did
something through its own tools is a report for that agent.

Since M11-8, a daemon can have several people and hashed access keys. Every agent still
runs as the daemon's one system user. An agent's own shell can read and write any file
that user can, including another room's checkout and the key file. It can replace a
stored key hash with one it knows and so act as any person. The daemon never sees those
file operations and cannot refuse them. Room ownership and membership are planned for
M11-10. They will keep rooms out of sight in the API, but they will not keep files or
agents apart. A person key is also accepted by every daemon route, including
`POST /harnesses/install`, which runs npm as the daemon's user. That route takes only
agent ids the find calls `main_only`; the registry pin is the only version it can
install. This is not a sandbox; M11's D8 in `docs/stories/M11.md` is the trust boundary.
