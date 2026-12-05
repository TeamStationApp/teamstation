# Security

TeamStation holds game video, rosters and the names of children. We treat a
vulnerability report as the most valuable message we can receive, and we pay
for the good ones.

The whole app and its server are open source, so you can read every line we
ship. That is deliberate: it lets researchers find flaws and be rewarded for
them before anyone malicious gets the chance.

## Reporting a vulnerability

Report privately. Do not open a public issue, pull request or discussion.

- **Preferred:** [GitHub private vulnerability reporting](https://github.com/TeamStationApp/teamstation/security/advisories/new)
- **Email:** security@teamstation.app

Include what you found, the steps to reproduce it, the accounts or IDs you
used, and what an attacker could do with it. A short proof of concept helps.

We will:

- acknowledge your report within 3 business days,
- tell you within 10 business days whether we confirm it and how we rate it,
- keep you updated until it is fixed, and
- credit you in the advisory unless you ask us not to.

Please give us 90 days, or until a fix ships if that is sooner, before you
disclose publicly.

## Bug bounty

We pay for confirmed vulnerabilities in the TeamStation app, its API and its
production servers. We run the program ourselves, with no third-party
platform: report through GitHub or email as above, and we pay confirmed
reports directly.

| Level | What you reached | Reward |
| --- | --- | --- |
| Critical | Administrative access to a TeamStation server: a shell, the database as an administrator, or the cloud account that runs production | up to $5,000 |
| High | Administrative access to a league, season or team you were never made an administrator of | up to $3,000 |
| Medium | Data your account should not be able to see or change: another team's private video, a child's full name outside the roles allowed to see it, someone else's chat messages, another account's email or settings | up to $2,000 |

The amount within a level depends on the impact, how many accounts it
reaches, and the quality of the report. The first report of a given issue
receives the reward. Several reports with one root cause are one issue.

### Out of scope

- Denial of service, load testing, and missing or generous rate limits
- Social engineering, phishing, and physical attacks on our staff, offices or devices
- Findings in third-party services we use, unless our configuration causes them
- Missing security headers, cookie flags or TLS settings with no demonstrated exploit
- Self-XSS, clickjacking on pages with no sensitive action, and logout CSRF
- The absence of two-factor sign-in or passkeys, which we are adding
- Reports from automated scanners without a working proof of concept
- Live camera video in transit, which we already document as unencrypted and are working to encrypt

### Rules of engagement

- Test only against accounts you created, or against your own self-hosted copy.
  The repository's fixtures make it easy to stand up a league of your own.
- Never access, change or keep real users' data beyond the minimum needed to
  prove the issue. Stop and report as soon as you have.
- Never view or keep information about real children.
- Do not degrade the service for other users.
- Do not disclose the issue until we have fixed it or the 90 days have passed.

### Safe harbor

If you follow this policy in good faith, we will not pursue or support legal
action against you for your research, and we will ask others not to either.
If you are unsure whether something is allowed, ask us first.

## How we build securely

- **Adversarial AI review before every commit.** Each change is reviewed by AI
  models working as attackers, during development and before it is committed.
  Findings are fixed or answered before the change merges.
- **Gates on every change.** Signed commits; lint, type checks and a test suite
  that must cover 95% of the changed lines; CodeQL with no medium-or-higher
  alert; no force-pushes to `develop` or `master`.
- **Supply chain.** Exact versions in `package-lock.json`, install scripts
  disabled (`.npmrc`), Socket's dependency alerts on every pull request,
  Dependabot security updates and GitHub secret scanning.
- **Developer machines.** Every package installed on a machine that works on
  TeamStation is checked first by Aikido Safe Chain.

## Supported versions

We fix security issues in the current release of the app and server only.
Self-hosted copies should track `master`.
