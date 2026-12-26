# Verification

Run `npm run check` for formatting, lint, import cycles, unit tests and a production client build. Run `npm run test:browser` for desktop and mobile offline/login and assistant consent checks. The assistant tests mount the real panel against a simulated room, not a live stream. Browser tests stub API responses and do not establish a live room.

For end-to-end verification, start the Neko runtime as described in the README and run the retained `client/e2e.mjs` smoke test with two users. Real WebRTC also requires reachable UDP ports and the correct public IP.

An opt-in CI example is provided in `docs/ci.example.yml`.

## Live two-user acceptance checklist (requires an actual server)

- Sign in from two independent browsers and confirm both see the same live video and hear audio.
- Enable file transfer deliberately; upload from one user and download with the other, then disable it again if not needed.
- Request and hand off control; verify only the controller can interact and that lock/revocation stops input.
- Configure a real vision-capable provider and check that text-only prompts contain no image; preview and cancel a screenshot, then explicitly send one.
- Reject a proposed action and verify no input happens; approve another individually and verify it on the shared screen. Check stale screenshots and lost-control cases are refused.
- Exercise sign-out, reconnect, provider errors, and per-session limits. Do not use real secrets in screenshots.

These steps require reachable WebRTC UDP ports and have not been performed in the local sandbox.
