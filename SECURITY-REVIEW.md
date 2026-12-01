# Historical SSC Roles and Authorization Review

> **Historical report:** This review predates Phase 2.1, which removed the proposal approval/review application workflow. Its proposal reviewer permissions, routes, assignments, compliance checks, and policy recommendations below are not current application behavior. Historical database structures and records were not changed in that phase. Re-verify any other authorization observations against the current source before relying on them.

## Scope and disposition

This review covers SSC roles, direct permissions, governance scopes, proposal-stage assignments, navigation visibility, route guards, and service-level authorization. It is based on the source code and read-only inspection of the current database.

No source code, permissions, seed accounts, database records, or workflows were changed. The follow-up selected was to commit a findings summary, not to implement fixes. The selected policy answers are recorded below for a later implementation review.

## Findings

| # | Severity | File | Lines | Vulnerability | Confidence |
|---|----------|------|-------|---------------|------------|
| 1 | 🟡 MEDIUM | [services/proposal-approval.service.js](./services/proposal-approval.service.js#L58) | 58, 397, 504, 681 | Assigned SSC-stage reviewer eligibility excludes the proposal creator but does not exclude active officers or presidents of the proposal's originating organization. A reviewer explicitly assigned the SSC-stage permission could therefore review another member's proposal from their own organization. The current live configuration has no SSC-stage permission holders, no SSC or SSC-policy assignments, and no proposals awaiting approval, so this is a latent, policy-dependent risk and was not currently reachable. | 9/10 |

### Other authorization inconsistencies and policy decisions

- **SSC policy reviewer boundary:** [services/proposal-approval.service.js](./services/proposal-approval.service.js#L58) and [controllers/admin.controller.js](./controllers/admin.controller.js#L221) require `organization.proposal_ssc_policy_review` for the `ssc_policy` reviewer but do not require an SSC global role or active SSC membership. The role/organization boundary is controlled by who receives that exact permission and the system-admin-only assignment interface.
- **President approval grant versus staged workflow:** the live President grant `organization.proposal_approve` is catalogued, but staged review rejects a direct `approve` action until every required stage is complete ([services/proposal-approval.service.js](./services/proposal-approval.service.js)). The grant does not qualify its holder for the separate assigned SSC stage, which requires `organization.proposal_ssc_stage_review`. No SSC account currently has that stage permission.
- **Uncatalogued event grants:** the live President account has `organization.event_review` and `organization.event_approve`. Neither key is in [config/permission-keys.js](./config/permission-keys.js), and neither is referenced by production authorization code. Event publishing instead requires the catalogued publish/submit permissions and an active Approved Event Document from the event-owning organization's documents; supporting-proposal approval is not an event publication requirement.
- **Navigation visibility is not authorization:** proposal-review links are not an authorization boundary; review actions continue to enforce active assignments and stage eligibility server-side.

## Live SSC role-permission matrix

All ten inspected accounts and their SSC organization memberships are active. Each carries the `supreme_student_council` role. The President additionally carries `ssc_admin`; the other nine carry `ssc_staff`. None carries `system_admin`. The position labels below are mapped from the seeded account aliases because the live `organization_members.position_title` values are null.

| SSC position | SSC membership role | Additional global role | Live direct organization permissions | Active governance scope |
|---|---|---|---|---|
| President | `president` | `ssc_admin` | `organization.proposal_view`, `organization.proposal_review`, `organization.proposal_start_review`, `organization.proposal_request_revision`, `organization.proposal_reject`, `organization.proposal_approve`, `organization.proposal_decision_record`, plus uncatalogued `organization.event_review` and `organization.event_approve` | Supreme Student Council and six College Student Councils |
| Vice President, Internal Affairs | `officer` | `ssc_staff` | `organization.proposal_review_internal`, `organization.proposal_start_review`, `organization.proposal_request_revision`, `organization.proposal_reject` | Six College Student Councils |
| Vice President, External Affairs | `officer` | `ssc_staff` | `organization.proposal_review_external`, `organization.proposal_start_review`, `organization.proposal_request_revision`, `organization.proposal_reject` | Six College Student Councils |
| Executive Secretary | `officer` | `ssc_staff` | `organization.proposal_view`, `organization.proposal_decision_record` | Six College Student Councils |
| Chief Finance Officer | `officer` | `ssc_staff` | `organization.proposal_view`, `organization.proposal_review_finance`, `organization.proposal_start_review`, `organization.proposal_request_revision`, `organization.proposal_reject`, `organization.proposal_finance_review` | Six College Student Councils |
| Deputy Finance Officer | `officer` | `ssc_staff` | `organization.proposal_view`, `organization.proposal_review_finance`, `organization.proposal_start_review`, `organization.proposal_request_revision` | Six College Student Councils |
| Audit Commissioner | `member` | `ssc_staff` | None | None |
| Business Manager | `officer` | `ssc_staff` | None | None |
| Public Relations Officer | `officer` | `ssc_staff` | None | Supreme Student Council only |
| Ethics Officer | `member` | `ssc_staff` | None | None |

No inspected SSC account has `organization.proposal_ssc_stage_review` or `organization.proposal_ssc_policy_review`. The source seed defines broadly matching direct grants for the first six officers, but skips existing accounts without reconciling their grants or scopes. The live President account has the two additional uncatalogued event keys noted above.

## Verified authorization behavior

- `/admin/*` requires the exact `system_admin` role. SSC roles, SSC membership, and governance scopes do not grant that role ([routes/admin.routes.js](./routes/admin.routes.js#L9)).
- Auth context loads direct `user_permissions` rows; permissions are not automatically inherited from ordinary roles ([services/user.service.js](./services/user.service.js#L164)). `system_admin` is the exception for which the admin controller ensures the four system permission rows, but the admin route role guard still applies ([controllers/admin.controller.js](./controllers/admin.controller.js#L23)).
- Assigned stage review excludes the creator and requires the assigned reviewer to pass stage eligibility, but does not apply the same organization-leadership exclusion ([services/proposal-approval.service.js](./services/proposal-approval.service.js)).
- Assigned-stage review and compliance actions resolve the current assigned reviewer in the service; stage status and compliance requirements remain enforced. Event publishing remains separately gated by publish permission and the completed, matching approval workflow.
- The President's active organization membership is SSC only. The President's additional six council permissions are explicit governance scopes, not memberships or unrestricted access to those organizations' private workspaces.
- Read-only live checks found no global SSC or SSC-policy stage assignments and no non-deleted proposals currently awaiting any approval stage.

## Prioritized recommendations

1. **After policy confirmation, apply the originating-organization leadership conflict rule to assigned SSC-stage review**, including compliance review paths, if SSC reviewers are intended to follow the same separation rule as central governance.
2. **Retain the current central SSC route role guard** unless the organization explicitly decides that `supreme_student_council` alone should grant access.
3. **Require SSC role and active SSC membership for `ssc_policy` eligibility**, if the designated policy authority is intended to be an SSC office rather than any explicitly permissioned institutional reviewer.
4. **Keep the staged approval workflow and treat the President's authority as assignment-based**, unless a distinct final-approval policy is approved. Do not use `organization.proposal_approve` to bypass approval stages.
5. **Review and remove the President's uncatalogued event permission rows only after confirming they are not needed by an external integration or deployment-specific policy.**
6. Configure SSC and SSC-policy stage assignments and grant their specific permissions only when the intended reviewer policy is approved. No current assignments or pending approvals were found.

## Policy answers recorded for follow-up

- Central SSC route access: keep the current `ssc_staff`/`ssc_admin` requirement.
- SSC-stage organizational conflict: block active originating-organization officers/presidents.
- SSC policy-stage eligibility: require SSC role and active SSC membership.
- President approval authority: keep the staged workflow; the President acts only if separately assigned.

These choices were recorded only. No authorization changes were made.

## Tests and commit status

Executed:

```text
node --test .\tests\ssc-demo-accounts.test.js .\tests\admin-permissions.test.js .\tests\proposal-approval.test.js .\tests\navigation.test.js .\tests\event-publishing.test.js
```

Result: 57 passed, 0 failed. The test-runner integration did not discover the supplied absolute paths; the direct Node test invocation above executed the suites successfully.

The requested Git commit could not be created because the workspace is not inside a Git repository (`git rev-parse --show-toplevel` returned “not a git repository”). This report was created, but it remains uncommitted.
