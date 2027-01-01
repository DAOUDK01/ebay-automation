# PartsBazar360 Hub: Android app

The phone version of the Hub website. Same server, same logins, same roles (Admin, WATI member).
Daily work has its own screens; the rest opens as signed-in pages of the website (`lib/web.dart`).

| File | What it is |
|---|---|
| `lib/api.dart` | Server address, sign-in, requests |
| `lib/ui.dart` | Colours and shared parts; `Live` loads and refreshes a page |
| `lib/call.dart` | Calls on the phone's dialer, and what came of them |
| `lib/screens/` | One file per section |

## Build

    flutter test
    flutter build apk --release --target-platform android-arm64,android-arm

Another server, for tests: add `--dart-define=HUB_URL=http://localhost:3100` and run
`adb reverse tcp:3100 tcp:3100`, so the phone reaches the website running on this computer.

Raise `version` in `pubspec.yaml` (also the number after `+`) for every release.

## Release key

Not in this repository, which is public. The build looks for `app-release-key/key.properties` and the `.jks`
file in a folder next to the repository. **Keep a safe copy of that folder:** without it, no update can be
installed over the app; everybody would have to uninstall it first.

If Gradle says "Unable to establish loopback connection", set
`JAVA_TOOL_OPTIONS=-Djdk.net.unixdomain.tmpdir=C:\Users\Public` first.
