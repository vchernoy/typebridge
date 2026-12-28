# Live Share Pages opt-in (#692)

This changes only the build gate; it does not deploy the Worker, migrate D1,
create a GitHub variable, change account admission, or activate Live Share.

The production Pages workflow (main only) passes a boolean opt-in to the
reusable CI workflow when the repository variable `TYPEBRIDGE_LIVE_SHARE`
is exactly `1`. A missing variable or any other value leaves production
disabled. Normal CI never reads the deployment variable. The quality job
always builds with `VITE_LIVE_SHARE=0` and checks the default-off artifact.
An explicitly marked acceptance PR (`<!-- live-share-acceptance -->`) also
builds and checks the enabled artifact without uploading or deploying it.
Only the main Pages workflow can upload its checked artifact; an enabled
Pages run builds and checks both modes before uploading the enabled build.

Each build first verifies the actual build environment's production API,
Clerk publishable configuration, and explicit mode without printing supplied
values, in the same shell and environment as the build. The artifact verifier
checks the early scrub/launch order, expected gate, bundled launcher/export,
consistent API literal and absence of injected fixture/test markers across
shipped HTML and JavaScript. A canonical literal alone is not evidence of
correct build configuration. These are structural checks, not browser execution or proof of
production CORS/CSP, authentication, key containment, or billing readiness.
The separate real Worker/browser acceptance and ordinary full browser matrix
remain mandatory.

## Activation is a separate operator action

Before setting `TYPEBRIDGE_LIVE_SHARE=1`, the maintainer must approve a
pilot and verify the exact change, independent review, full CI, existing
Clerk admission, production account/API origin and CSP, quotas, recovery and
rollback. Follow the existing Worker deployment instructions in
[SHORT-LINKS-DEPLOY.md](SHORT-LINKS-DEPLOY.md) and Live Share rollout gates;
apply reviewed migrations 0004 and 0005 while the Worker gate is off,
provision the independently generated incarnation, deploy and verify the
reviewed Worker, then explicitly enable it. No new domain, database or
owner allowlist is needed. After the Worker is ready and the actual
enabled artifact passed independent verification, the maintainer may set
the repository variable to `1` and dispatch Deploy Pages on reviewed main.
Verify the deployed revision and perform the supervised disposable-document
pilot, not a real private document test.

## Disable

Turn off `LIVE_SHARE_ENABLED` at the Worker first, verify the Live API is
unavailable, then unset `TYPEBRIDGE_LIVE_SHARE` (or set it to `0`) and
dispatch a fresh Pages deployment on reviewed main. Check the Pages queue
for earlier builds: a variable change does not change a build already running.
Confirm the final deployed editor is the disabled artifact. Do not roll back
the database or delete retained encrypted data just to disable the feature.
A new enabled build or rollback is not authorized by this documentation.
