# Workout Sync (iOS)

Native HealthKit → backend sync. Plan and decisions: `../docs/ios-backlog.md`.

## First run (free Apple ID, your Mac)

```bash
cd ios
cp Local.xcconfig.example Local.xcconfig   # then edit: team ID + bundle prefix
xcodegen
open WorkoutSync.xcodeproj
```

In Xcode pick your iPhone as the run destination and press Run (⌘R). The first install
needs the phone to trust the certificate: Settings → General → VPN & Device Management →
your Apple ID → Trust.

**After every `git pull`:** close the project in Xcode, run `xcodegen`, reopen. The
`.xcodeproj` is generated and gitignored and only lists the files that existed when it was
generated — a new Swift file shows up as "Cannot find 'X' in scope" until you regenerate.

The console fills with iOS system noise (`Client not entitled`, `cannot add handler`…);
ignore it. "Debug session ended with code 9: killed" means the app was stopped from outside
(swiped away, re-run, Health permission changed), not that it crashed.

## Every 7 days (free account)

The free signing profile expires after 7 days and the app stops launching. Plug the phone
in (or same Wi-Fi), open the project, press Run. Data already synced is unaffected.

## Recording a workout (heart-rate strap)

Heart button over the dashboard → pick the activity → the strap connects (first time: tap it in
the list; Polar OH1: press its button until the light blinks) → Start. Lock the phone and put it
away. Afterwards: End → Save to Health. Don't also record the session in Polar Flow, or the
same class arrives twice (the backend's dedupe would merge them, but it's cleaner not to).
For a class that starts later than you put the strap on, turn on "Training starts later" and set
the time: the clock starts then. It records until you tap End in the app, however long the strap is
out of range; if you switched the strap off earlier, choose "End at last reading".
Don't swipe the app away mid-session: that stops Bluetooth in the background.

## Asking a question (Ask)

Needs iOS 26 and Apple Intelligence on (Settings → Apple Intelligence & Siri). Ask button
bottom-left over the dashboard → tap the microphone, speak, tap again to send (or type). The
first time, iOS downloads its English speech model, which takes a moment. The answer is worked
out on the phone; "Data used" under it shows exactly what the server sent. "New" starts a fresh
conversation; follow-ups otherwise keep the earlier ones in mind until the model runs out of
room, when it starts over by itself. Backlog item 16; README "Asking the phone".

## Xcode Cloud → TestFlight (paid account)

Builds on Apple's machines from GitHub and lands in TestFlight: no Mac, no cable, and a
build lasts 90 days instead of 7. `ci_scripts/ci_post_clone.sh` does the repo's part — it
writes `Local.xcconfig` from the workflow's environment, sets the build number to Xcode
Cloud's own counter and runs XcodeGen, because the project is not in the repo.

One-time setup:

1. Xcode → Settings → Accounts: the paid team. In `Local.xcconfig` set `DEVELOPMENT_TEAM` to
   it (and `BUNDLE_ID_PREFIX`, if the free-team prefix should change), `xcodegen`, then Run
   on the phone once — automatic signing registers the app ID with HealthKit, background
   delivery and the Bluetooth background mode under the paid team.
2. App Store Connect → Apps → + → New App: iOS, any name, the bundle ID from step 1. It is
   never published; TestFlight needs the record.
3. Xcode → Integrate → Create Workflow… (Product → Xcode Cloud), product WorkoutSync. Grant
   access to the GitHub repository when asked.
4. Edit the workflow:
   - **Environment**: Xcode 26 (latest release); variables `DEVELOPMENT_TEAM` and
     `BUNDLE_ID_PREFIX` with the values from `Local.xcconfig`.
   - **Start condition**: branch changes on `main`, *files and folders* → `ios/` only, so a
     backend push does not spend build minutes.
   - **Action**: Archive, iOS, distribution **TestFlight (Internal Testing Only)**.
   - **Post-action**: TestFlight Internal Testing, add yourself as a tester.
5. Start a build. On the phone: TestFlight app → Workout Sync → Install. Later builds
   update from there (or automatically).

The sync screen's last line says which build is installed: `0.6 (1003) · commit 5f1628f`
for a cloud build (1000 + Xcode Cloud's build number, and the commit it was built from — the
same short hash GitHub shows), `0.6 (18) · built on the Mac` for a build from Xcode.

Release notes per build are not needed for internal testers. A failed build mails you the
log; the usual causes are a missing environment variable (the script names it) or a Swift
error.
