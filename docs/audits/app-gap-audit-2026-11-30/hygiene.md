# Repository hygiene across the public repositories

Part of the [app gap audit of 30 November 2026](../app-gap-audit-2026-11-30.md).

Tracked files, history, tags and commit metadata of the portal and its dependency repositories.

## Repository hygiene

### Summary
Five of the 13 repositories are public: agent-portal, ui-components, realtime-modules, platform-api and event-catalog. Their tips are clean of secrets, and so are 3.8 GB of ui-components history and 0.9 GB of portal history. The gaps are personal and environment data, not credentials. Git has no global commit address, so every repository except the portal still publishes the machine's hostname with each commit, as late as 28 November. Commit and tag metadata on the four public dependency repositories also carries the employer's mail domain and the owner's personal address. The portal's history still serves removed deploy notes, cloud notebooks and logs that hold both cloud account ids and deployed endpoints. Secret scanning and push protection are off on four of the five public repositories.

### Top gaps
1. HY-1 Secret scanning and push protection are off on four of the five public repositories.
2. HY-2 Git's global commit address is unset, so 12 repositories still commit as user-at-hostname.
3. HY-3 Metadata on the four public dependency repositories carries the employer domain, a personal address and a network suffix, including on tags.
4. HY-4 The portal's history still serves the personal cloud account id, deployed endpoints and one-day cloud notebooks with a personal address.
5. HY-5 Withheld until it is fixed.
6. HY-6 Commit messages hold 719 Claude Code session links plus an account id, pool ids and instance ids.
7. HY-7 Version tags of both public libraries carry the owner's home path, including in built files.
8. HY-8 platform-api tracks a real recorded agent run as a test fixture.
9. HY-9 Builds of two private repositories are published inside the public portal.
10. HY-13 The eight private repositories are not ready to be made public.

### Findings

#### HY-1: Secret scanning and push protection are off on four of the five public repositories
- Severity: major
- Kind: trust
- Where: GitHub settings of agent-portal, ui-components, platform-api, event-catalog
- Evidence: READ. `gh api repos/<owner>/<repo> --jq .security_and_analysis` gives `secret_scanning=disabled` and `secret_scanning_push_protection=disabled` on those four. realtime-modules has both enabled and 0 alerts. Dependabot alerts and private vulnerability reporting are off on all five.
- Why: the four were created on 8 November with defaults; realtime-modules dates from May.
- Fix: turn on secret scanning, push protection and Dependabot alerts on the four. Size S. Repo: other (GitHub settings)
- Ledger: new

#### HY-2: Git's global commit address is unset, so 12 repositories still commit as user-at-hostname
- Severity: major
- Kind: trust
- Where: git configuration on the build machine; every repository except the portal
- Evidence: READ. `git config --global --get user.email` is empty and `user.useConfigOnly` is unset. Only the portal has a local noreply address. The newest commits on `origin/main` carry the hostname address: ui-components and realtime-modules on 28 Nov, platform-api on 18 Nov, event-catalog on 10 Nov. The portal itself has a hostname-address commit on 27 November and an employer-domain one on 17 November.
- Why: the fix in ledger row P-9 was applied as a local setting in one checkout, so "commits from 28 November carry a noreply address" holds for the portal only.
- Fix: set the noreply address globally with `user.useConfigOnly=true`, on this machine, the deploy machine and agent sandboxes; add a CI step that fails on any other author or committer domain. Size S. Repo: other
- Ledger: already row P-9 (portal only); the other repositories are new

#### HY-3: Metadata on the four public dependency repositories carries the employer domain, a personal address and a network suffix
- Severity: major
- Kind: trust
- Where: author, committer and tagger fields on every public ref of the four public dependency repositories
- Evidence: READ. Addresses were classified by kind without printing any. In all four, most commits carry the build machine's hostname address. Each also has commits on an employer mail domain; two have commits on the owner's personal public mail address; and a block of commits from May carries a network suffix. Annotated tags carry tagger addresses of the same kinds. The per-repository counts, date ranges and tag names have been given to the owner.
- Why: HY-2, plus commits from a work-configured machine. The 28 November decision not to rewrite history weighed a hostname in the portal; it did not weigh the employer link, the personal address, the other four repositories or tags.
- Fix: retake the decision per repository with the full list. If history is rewritten, use a mailmap pass and re-create the annotated tags. Size M per repository. Repo: other
- Ledger: new (the portal's main branch is EH-23 and P-9)

#### HY-4: The portal's history still serves removed deploy material and cloud notebooks
- Severity: major
- Kind: trust
- Where: the portal's history: content that was committed and later removed
- Evidence: READ. Every unique blob on public refs that is not in the tip tree was scanned once (about 30,000 blobs, 939 MB of text), and hits were counted by kind without printing a value. The history still holds both cloud account ids, in removed deploy notes and older infrastructure context files; deployed endpoint names and user-pool ids; a set of cloud notebooks added and removed on one day in May, with a personal mail address, project numbers, service-account addresses and cell outputs; a second machine username; home paths, mostly in logs; and the employer's name. Deleted paths by kind: about 900 logs, 900 images, 170 archives, 36 notebooks, and a handful of agent files, patches, recordings and transcripts. The repository is cloned often (several thousand clones in 14 days, CI runners included). The paths, commits and counts have been given to the owner.
- Why: the 5 November sweep deleted files, not history.
- Fix: retake the history decision with this list; the personal account id and the cloud notebooks are what a rewrite would be for. Size M. Repo: portal
- Ledger: already row P-9 for the account ids at the tip and the decision; the history content is new

#### HY-5: Withheld until it is fixed
- Severity: major
- Kind: trust
- A finding in this area is withheld until it is fixed. The owner has the detail.

#### HY-6: Commit messages hold session links and environment ids
- Severity: minor
- Kind: trust
- Where: commit messages on public refs of the five public repositories
- Evidence: READ. Several hundred commit messages carry links to agent sessions (ui-components 355, agent-portal 194, platform-api 93, realtime-modules 58, event-catalog 19). A handful also hold a cloud account id, user-pool ids, instance ids, the employer's name or a home path. The commits have been given to the owner.
- Why: messages are written by agents from working context and never scanned.
- Fix: stop adding session links, and add a commit-msg hook that rejects 12-digit ids and home paths. Size S. Repo: other
- Ledger: new

#### HY-7: Version tags of both public libraries carry the owner's home path
- Severity: minor
- Kind: trust
- Where: ui-components v2.365.0 to v2.515.7; realtime-modules v0.11.1 to v0.145.0
- Evidence: READ. `git grep` per tag. ui-components: 22 of 76 version tags, in `tests/e2e/fixtures`; history also has it in built chunks such as `dist/social/rich-composer.js` (411 hits, 66 paths). realtime-modules: 80 of 110 published tags, in `src/client/video/lib/transport.ts`, the built `dist/client/video/lib/transport.js` and `docs/design/meeting-rooms-audit.md`. Both tips are clean.
- Why: an absolute path in a source comment and in fixtures was built and tagged before it was removed.
- Fix: none without retagging; add a build check that fails on a home path in `dist/`. Size S. Repo: ui-components, realtime-modules
- Ledger: new

#### HY-8: platform-api tracks a real recorded agent run as a test fixture
- Severity: minor
- Kind: trust
- Where: `src/pipeline/agent/__tests__/fixtures/read-tool-run.jsonl` (added 71e075f, 24 Aug)
- Evidence: READ. Structure only: 8 lines of a real stream with provider request ids and message ids, a session id, cost figures, and the recording machine's lists of 14 skill, 29 command and 5 agent names. Its working directory is already a neutral temp path.
- Why: a capture was committed as recorded.
- Fix: replace the ids with made-up ones and cut the lists to what the test reads. Size S. Repo: platform-api
- Ledger: new (same kind as EH-22 and EH-52 in the portal)

#### HY-9: Builds of two private repositories are published inside the public portal
- Severity: minor
- Kind: trust
- Where: `middleware/vendor/connorhoehn-message-queue-0.7.0.tgz`, `infra/vendor/connorhoehn-realtime-examples-cdk-0.1.0.tgz`
- Evidence: READ. Archive listings: message-queue has 332 compiled files, 166 source maps without embedded sources, 10 docs and 3 scripts; the CDK package has 11 compiled files. History holds one earlier message-queue tarball. No test files, sources or machine paths inside.
- Why: private packages are vendored so the app installs offline.
- Fix: decide and record it: accept that the compiled code is public, or make the two packages public. Size S. Repo: portal
- Ledger: new

#### HY-10: The employer's name sits in the public dependency repositories
- Severity: minor
- Kind: rule
- Where: a skill document in ui-components, a vendored copy of that package inside event-catalog, and the changelogs of four dependency repositories
- Evidence: READ. The employer's name appears standalone in two places, and inside the old package scope in changelog lines and one lock file; history adds older agent instruction files and a release note. Locations have been given to the owner.
- Why: the package scope was renamed on 8 November; prose and the vendored tarball were not.
- Fix: reword the one line and re-vendor event-catalog's admin tarball. Size S. Repo: ui-components, event-catalog
- Ledger: new (the portal's part is EH-55; the tarball is row D-12)

#### HY-11: The owner's full name is used as a fixture person in the dependency repositories
- Severity: minor
- Kind: rule
- Where: ui-components `src/components/doc-editor/EditorShell.tsx:103` (shipped in `dist/doc-editor.d.ts:2226`), `demo/src/components/CollaborationPage.tsx:47,63`; platform-api `src/deck/citationTitles.ts:6`, `src/deck/deckFixture.ts:187`, `openapi/pipelines.yaml:28`
- Evidence: READ. ui-components 29 hits in about 20 files, realtime-modules 13 in 6 test files, platform-api 25. LICENSE and README credits are not counted.
- Why: the author's name was the handy sample person.
- Fix: use the mock world's cast. Size S each. Repo: ui-components, realtime-modules, platform-api
- Ledger: new (portal part is EH-54)

#### HY-12: Two force pushes left commits on GitHub that no ref points at
- Severity: minor
- Kind: trust
- Where: platform-api `main`, 10 November; agent-portal branch `ledger-deck-compose`, 28 November
- Evidence: READ. `gh api repos/<owner>/<repo>/events` lists both pushes with the replaced commit ids. platform-api dropped one commit touching 19 files, among them a `node_modules` symlink into the owner's home directory; the portal dropped three. Both stay fetchable by id. The feed also lists 11 deleted branches and one deleted tag. Scanned content is clean apart from that path.
- Why: a force push or branch delete removes the ref, not the objects.
- Fix: do not rely on either to remove something; ask GitHub support to purge when it matters. Size S. Repo: other
- Ledger: new

#### HY-13: The eight private repositories are not ready to be made public
- Severity: minor
- Kind: trust
- Where: tips and commit metadata of the eight private repositories
- Evidence: READ. Tip files in four of them hold a personal mail address, a cloud account id, load-balancer and instance names, or home paths (one of them a tracked coverage report). Commit metadata in six carries the employer domain, and in four the owner's personal address. A block shaped like a private key in one test is a stub and does not parse as a key. Locations and counts have been given to the owner.
- Why: they were never prepared for publication.
- Fix: treat any change of visibility as a release with a scan first; HY-2 stops new damage now. Size M. Repo: other
- Ledger: new

### Already known
- P-9 and the 28 November decision: account ids in tracked `infra/` files and the hostname address on the portal's `main`. Seen again; HY-2 to HY-4 are what they did not cover.
- EH-21: confirmed at the tip.
- EH-22, EH-52: confirmed at the tip, and in earlier versions in history.
- EH-23: reproduced on the portal.
- EH-24: 162 history tarballs under `portal/vendor` (468 MB); 12 sampled and clean.
- EH-47: the `recovery/` tags' content is now read and clean. They keep alive 119 blobs and 20 commits in ui-components, 17 blobs and 10 commits in platform-api, under a synthetic stash identity. message-queue's two were not read.
- EH-53, EH-54, EH-55, EH-57, EH-68: seen again in the portal, unchanged.
- D-12: event-catalog's bundled 2.509.0 tarball, the carrier in HY-10.

### Coverage
Checks: 1 tip, 2 history, 3 tags and refs, 4 metadata, 5 artefacts, 6 GitHub settings.

| Repository | Visibility | 1 | 2 | 3 | 4 | 5 | 6 | Notes |
|---|---|---|---|---|---|---|---|---|
| agent-portal | public | yes | yes | yes | yes | yes | yes | 25 of 176 history archives opened; 4 tip tarballs fully |
| ui-components | public | yes | yes | yes | yes | partly | yes | 3.77 GB of history text; 15 heads, 9 pull refs, 81 tags; 414 of 5,378 history maps sampled |
| realtime-modules | public | yes | yes | yes | yes | yes | yes | 674 tracked maps, none with embedded sources |
| platform-api | public | yes | yes | yes | yes | n/a | yes | no tracked dist or tarballs |
| event-catalog | public | yes | yes | yes | yes | partly | yes | tip tarball opened; 3 history tarballs not |
| realtime-examples | private | yes | no | no | yes | partly | no | |
| pipeline-runtime | private | yes | no | no | yes | n/a | no | |
| distributed-core | private | yes | no | no | yes | no | no | |
| service-runtime | private | yes | no | no | yes | no | no | |
| message-queue | private | yes | no | no | yes | no | no | |
| managed-nosql-store | private | yes | no | no | yes | n/a | no | |
| live-video-streaming | private | yes | no | no | yes | partly | no | |
| dc-k8s-operator | private | yes | no | no | yes | partly | no | |

Also checked: only example environment files were ever committed on public refs; issue and pull-request text on the five public repositories is clean; no releases, forks, deploy keys or webhooks exist.

### Not covered
- The account's block on pushes that expose a private address: the token lacks the `user` scope (404). It would not catch hostname addresses in any case.
- GitHub Packages visibility and contents: needs `read:packages`.
- The account's seven other public repositories (alt-room, art-quest, five `lld-*`) and four public gists.
- Actions logs and artefacts of the public repositories.
- Images: 899 deleted screenshots and about 2,700 JPEGs in portal history were not looked at, and no metadata was read from them.
- Customer names: there was no list to match, and the network suffix in HY-3 was not identified.
- History and non-main refs of the eight private repositories.
- Unmerged tips of the deleted branches in HY-12, the other 151 portal history archives, and the realtime-modules wiki.
- Phone numbers and street addresses; public IP addresses were checked at tips only.
