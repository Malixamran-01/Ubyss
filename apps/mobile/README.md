# Ubyss for phones

The Android and iOS app, in Flutter. It works with Ubyss Cloud and with a Ubyss on your own computer.
What was chosen and why, the structure and the phases: [docs/after-mvp.md](../../docs/after-mvp.md#the-mobile-app).
How screens look: [docs/design/ui-redesign.md](../../docs/design/ui-redesign.md), section 8.

## Run it

Needs Flutter 3.50 or newer, and for Android a Java 21 kit and Android SDK 36.

```
flutter pub get
flutter run
```

Pair it from Ubyss on the computer: Settings, Phones, Show code. Over the same network nothing else is needed.
From other networks the computer needs a relay: `UBYSS_RELAY=on` on a hosted Ubyss, and `UBYSS_RELAY_URL` pointing to
it on the computer.

## Check it

```
dart analyze
flutter test --exclude-tags server
```

The rest runs against two real, throwaway Ubyss servers (one hosted with a relay, one as someone's computer). Build
the web app once (`npm run build:web`), then start them from the repository root, and stop them when done:

```
node apps/mobile/tool/test-server.mjs
flutter test --tags server
curl http://127.0.0.1:8794/stop
```

`flutter test tool/screens_test.dart --dart-define=OUT=<folder>` draws every screen from those servers as pictures;
add `--dart-define=TEXT=2` for the largest text. Look at both after changing a screen.

On an emulator, `adb reverse tcp:8791 tcp:8791` lets the app reach the test relay, and `http://127.0.0.1:8794/pair`
gives a pairing link to paste.

## Made by scripts

- `node tool/assets.mjs`: icons and avatars, copied from the web app. Run it after either changes there.
- `flutter test tool/icons_test.dart`: the app's own icons.

## Before a release

- Android is signed with the debug key; make a real one and keep it out of the repository.
- iPhone builds need a Mac.
- `com.ubyss.mobile` cannot change once the app is in a store.
