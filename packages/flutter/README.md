# datacub for Flutter

Product analytics for Flutter apps on Android and iOS. See which screens people use, where they drop off and what they do, in Arabic or English. Data is stored in Saudi Arabia.

- **No dependencies.** Only Flutter itself, so it never clashes with your other packages. Works with Flutter 3.10 and later.
- **Small and fast.** Events are queued, saved to a private file and sent in small batches. Nothing blocks the UI and no call ever throws.
- **Private by default.** No advertising IDs or device identifiers, no fingerprinting. Emails, phone numbers, Saudi national and Iqama IDs, card numbers and tokens are removed on the device before anything is sent.
- **Works offline.** Unsent events survive restarts and go out when the app is back in the foreground.

## Install

```sh
flutter pub add datacub
```

Then stop the app and run it again. A hot restart does not load the native part.

## Start

```dart
import 'package:datacub/datacub.dart';

void main() {
  Datacub.init('YOUR_PROJECT_ID'); // from datacub: Settings → Integrations
  runApp(MyApp());
}
```

## Screens

Add the observer to your app. It sends a screen view each time a named route comes to the front.

```dart
MaterialApp(navigatorObservers: [DatacubObserver()], ...)

// go_router
GoRouter(observers: [DatacubObserver()], routes: [...])
```

Name your routes (`'Home'`, `'Product/:id'`). Routes without a name, dialogs and bottom sheets are not counted. With go_router's `ShellRoute` or `StatefulShellRoute` (bottom tabs), give each shell its own observer, `ShellRoute(observers: [DatacubObserver()], ...)`, and give nested routes a `name`. Queries and fragments (`?token=...`, `#...`) are never sent. Without named routes, send screens yourself:

```dart
Datacub.screen('Product/:id');
```

Ids in screen names are replaced, so `Product/4512` arrives as `Product/:id`.

## Events

```dart
Datacub.track('signup_completed', {'plan': 'pro'});
Datacub.track('order_placed', {'total': 149.5, 'currency': 'SAR'});
```

## Users

```dart
// after login: your own user ID, never an email or phone number
Datacub.identify(user.id, email: user.email, name: user.name, account: user.orgId);

// at logout
Datacub.reset();
```

## Consent

Only if your project has **Ask for consent first** turned on:

```dart
Datacub.init('YOUR_PROJECT_ID', requireConsent: true);

Datacub.consent.grant(); // nothing is stored or sent before this
Datacub.consent.revoke(); // deletes what is queued and stops tracking on this device
```

## Send now

Events are sent every 10 seconds and when the app goes to the background. To send at once:

```dart
await Datacub.flush();
```

## Before you ship

- Add your app's package name (Android) and bundle ID (iOS) under **Settings → General** in datacub if your project limits which apps can send.
- Android needs no setup: the package adds the internet permission release builds need.
- iOS: the package includes its privacy manifest.

Full guide, with an AI install prompt: [docs.datacub.to/sdk/flutter](https://docs.datacub.to/sdk/flutter). Source: [datacub/sdk](https://github.com/datacub/sdk/tree/main/packages/flutter).
